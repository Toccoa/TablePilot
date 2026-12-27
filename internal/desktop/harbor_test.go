package desktop

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"tablepilot/internal/database"
	"testing"
	"time"
)

func copyFixture(t *testing.T) (*Service, ArchiveRequest, database.Profile) {
	s, p := sample(t, t.TempDir())
	seed := func(path, sqlText string) {
		db, e := sql.Open("sqlite", database.SQLiteURI(path, false))
		if e != nil {
			t.Fatal(e)
		}
		defer db.Close()
		if _, e = db.Exec(sqlText); e != nil {
			t.Fatal(e)
		}
	}
	ddl := "CREATE TABLE entries(id INTEGER PRIMARY KEY,title TEXT);"
	seed(p.DB, ddl+"WITH RECURSIVE seq AS (SELECT 1 n UNION ALL SELECT n+1 FROM seq WHERE n<3001) INSERT INTO entries SELECT n, 'item-'||n FROM seq")
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	out := p
	out.DB = filepath.Join(t.TempDir(), "out.sqlite")
	out.Name = "dst"
	seed(out.DB, ddl)
	c, e := s.Create(out, "")
	if e != nil {
		t.Fatal(e)
	}
	return s, ArchiveRequest{From: p.ID, To: c.Profile.ID, Schema: "main", Namespace: "main", Table: "entries", Target: "entries"}, c.Profile
}
func TestResumeBlocks(t *testing.T) {
	s, q, p := copyFixture(t)
	v, e := s.PreviewArchive(q)
	if e != nil {
		t.Fatal(e)
	}
	src, _ := s.source(q.From)
	dst, _ := s.source(q.To)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	spec := database.CopySpec{Schema: "main", Namespace: "main", Table: q.Table, Target: q.Target, Expected: v.Report}
	n := 0
	e = src.CopyBlocks(ctx, dst, spec, 0, func(i int) error { n = i; cancel(); return nil })
	if e == nil || n != 1000 {
		t.Fatal(e, n)
	}
	m := marker{CopyStatus{ID: "resume", Name: p.Name, Table: q.Target, Rows: n, Total: v.Report.Rows, Blocks: true}, q, v.Report}
	if e = s.saveMark(m); e != nil {
		t.Fatal(e)
	}
	if _, e = s.ResumeCopy("resume", "wrong", p.Name); e == nil {
		t.Fatal("proof")
	}
	db, _ := sql.Open("sqlite", database.SQLiteURI(p.DB, false))
	defer db.Close()
	if _, e = db.Exec("UPDATE entries SET title='changed' WHERE id=1"); e != nil {
		t.Fatal(e)
	}
	if e = src.CopyBlocks(context.Background(), dst, spec, n, func(int) error { return nil }); e == nil {
		t.Fatal("target drift")
	}
	if _, e = db.Exec("UPDATE entries SET title='item-1' WHERE id=1"); e != nil {
		t.Fatal(e)
	}
	// Simulate a closed and reopened app. No in-memory session or job may be required.
	dir := filepath.Dir(s.statePath)
	Shutdown(s)
	s, _ = sample(t, dir)
	pending, err := s.Copies()
	if err != nil || len(pending) != 1 || pending[0].Rows != 1000 || pending[0].State != "暂停" {
		t.Fatal(pending, err)
	}
	if _, e = s.ResumeCopy("resume", q.Target, p.Name); e == nil {
		t.Fatal("offline resume")
	}
	for _, id := range []string{q.From, q.To} {
		if _, e = s.Connect(id, "", true); e != nil {
			t.Fatal(e)
		}
	}
	if _, e = s.ResumeCopy("resume", q.Target, p.Name); e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 500; i++ {
		rows, e := s.Copies()
		if e != nil {
			t.Fatal(e)
		}
		if rows[0].State == "完成" && rows[0].Rows == 3001 {
			return
		}
		if rows[0].State != "运行中" && rows[0].State != "排队中" {
			t.Fatal(rows)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("copy timeout")
}
func TestTenMillionMixed(t *testing.T) {
	if os.Getenv("TABLEPILOT_10M") != "1" {
		t.Skip("opt-in")
	}
	s, p := sample(t, t.TempDir())
	p.Timeout = 240
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	s.live[p.ID].Profile.Timeout = 240
	stop := make(chan struct{})
	defer close(stop)
	var peak atomic.Uint64
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(20 * time.Millisecond):
				var m runtime.MemStats
				runtime.ReadMemStats(&m)
				if m.HeapAlloc > peak.Load() {
					peak.Store(m.HeapAlloc)
				}
			}
		}
	}()
	start := time.Now()
	token, e := s.StartExtended(p.ID, "mixed", "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<10000001) SELECT n, n*0.5 amount, '产品-'||(n%100) label, CASE WHEN n%3=0 THEN NULL ELSE n%2 END flag, '2026-12-24' stamp FROM seq")
	if e != nil {
		t.Fatal(e)
	}
	for {
		info, e := s.CacheProgress(token)
		if e != nil {
			t.Fatal(e)
		}
		if info.Pages > 0 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	first, e := s.CachePage(token, 0)
	if e != nil || !strings.HasPrefix(first.Data.Rows[0][2].(string), "产品-") || first.Data.Rows[2][3] != nil {
		t.Fatal(e)
	}
	t.Log("first", time.Since(start))
	if _, e = s.Next(token); e != nil {
		t.Fatal(e)
	}
	last, e := s.CachePage(token, 39999)
	if e != nil || last.Total != 10000000 || !last.Data.Truncated || last.Data.Rows[249][0] != float64(10000000) {
		t.Fatal(e, last.Total)
	}
	t.Log("cached", time.Since(start), last.Bytes, "peak", peak.Load())
	start = time.Now()
	filtered, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: 1, Desc: true, Rules: []condition{{2, "=", "产品-9"}}})
	if e != nil || filtered.Total != 100000 || filtered.Data.Rows[0][0] != float64(9999909) {
		t.Fatal(e, filtered.Total)
	}
	t.Log("filter+sort", time.Since(start), "peak", peak.Load())
	start = time.Now()
	all, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: 1, Desc: true})
	if e != nil || all.Total != 10000000 || all.Data.Rows[0][0] != float64(10000000) {
		t.Fatal("full sort", all.Total, e)
	}
	last, e = s.CachePage(token, 39999)
	if e != nil || last.Data.Rows[249][0] != float64(1) {
		t.Fatal("last", e)
	}
	path := s.caches[token].view.file.f.Name()
	t.Log("full sort", time.Since(start), "peak", peak.Load(), "index", s.caches[token].view.file.size)
	start = time.Now()
	many, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: -1, Rules: []condition{{3, "非空", ""}}})
	if e != nil || many.Total != 6666667 || many.Data.Rows[0][0] != float64(1) {
		t.Fatal("global", e, many.Total)
	}
	if _, e = os.Stat(path); !os.IsNotExist(e) {
		t.Fatal("retained index")
	}
	t.Log("global", time.Since(start), "peak", peak.Load())
	s.Cancel(token)
	if _, e = s.CachePage(token, 0); e == nil {
		t.Fatal("cache retained")
	}
}

func TestTaskControl(t *testing.T) {
	s, q, p := copyFixture(t)
	v, e := s.PreviewArchive(q)
	if e != nil {
		t.Fatal(e)
	}
	id, e := s.BeginCopy(v.Token, q.Target, p.Name, true)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.BeginCopy(v.Token, q.Target, p.Name, true); e == nil {
		t.Fatal("replayed ticket")
	}
	if e = s.ControlCopy(id, false); e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 500; i++ {
		items, e := s.Copies()
		if e != nil || len(items) != 1 {
			t.Fatal(e, items)
		}
		if items[0].State == "暂停" || items[0].State == "已取消" {
			if e = s.ControlCopy(id, true); e != nil {
				t.Fatal(e)
			}
			if _, e = s.ResumeCopy(id, q.Target, p.Name); e == nil {
				t.Fatal("resumed forgotten task")
			}
			return
		}
		time.Sleep(time.Millisecond * 10)
	}
	t.Fatal("cancellation timeout")
}
