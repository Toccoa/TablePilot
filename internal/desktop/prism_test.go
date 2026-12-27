package desktop

import (
	"bytes"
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

func TestPrismArchive(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, ns string) {
		d := database.Design{Table: "prism_src", Schema: ns, Action: "create", Fields: []database.FieldSpec{{Name: "id", Type: "INTEGER", Primary: true}, {Name: "title", Type: "TEXT", Nullable: true}}}
		for _, table := range []string{"prism_src", "prism_dst", "prism_restore"} {
			d.Table = table
			v, e := s.PreviewMigration(p.ID, d)
			if e != nil {
				t.Fatal(e)
			}
			if s.ApplyDesign(v.Token, "", "") == nil {
				t.Fatal("missing proof")
			}
			v, e = s.PreviewMigration(p.ID, d)
			if e != nil {
				t.Fatal(e)
			}
			if e = s.ApplyDesign(v.Token, table, ""); e != nil {
				t.Fatal(e)
			}
		}
		d.Action = "drop"
		if _, e := s.PreviewMigration(p.ID, d); e == nil {
			t.Fatal("drop")
		}
		c, e := s.OpenConsole(p.ID, "prism", "", false)
		if e != nil {
			t.Fatal(e)
		}
		r, e := s.PreviewSQL(c.Token, "INSERT INTO prism_src (id,title) VALUES (123,'样例')")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = s.ApplyEdit(c.Token, r.ID, "", false); e != nil {
			t.Fatal(e)
		}
		s.CloseEdit(c.Token)
		q := ArchiveRequest{From: p.ID, To: p.ID, Schema: ns, Namespace: ns, Table: "prism_src", Target: "prism_dst"}
		v, e := s.PreviewArchive(q)
		if e != nil || v.Report.Rows != 1 {
			t.Fatal(v, e)
		}
		if s.ApplyArchive(v.Token, "oops", p.Name) == nil {
			t.Fatal("proof")
		}
		v, e = s.PreviewArchive(q)
		if e != nil {
			t.Fatal(e)
		}
		if e = s.ApplyArchive(v.Token, q.Target, p.Name); e != nil {
			t.Fatal(e)
		}
		if s.ApplyArchive(v.Token, q.Target, p.Name) == nil {
			t.Fatal("replay")
		}
		if _, e = s.PreviewArchive(q); e == nil {
			t.Fatal("nonempty target")
		}
		src, _ := s.source(p.ID)
		var buf bytes.Buffer
		if e = src.Archive(context.Background(), ns, "prism_src", &buf); e != nil {
			t.Fatal(e)
		}
		target := "prism_restore"
		report, e := src.Receive(context.Background(), ns, target, bytes.NewReader(buf.Bytes()), nil)
		if e != nil {
			t.Fatal(e)
		}
		bad := bytes.Replace(buf.Bytes(), []byte("样例"), []byte("变更"), 1)
		if _, e = src.Receive(context.Background(), ns, target, bytes.NewReader(bad), &report); e == nil {
			t.Fatal("stale source")
		}
		if _, e = src.Receive(context.Background(), ns, target, &buf, &report); e != nil {
			t.Fatal(e)
		}
		logs, e := s.AuditLog()
		if e != nil || len(logs) < 4 || logs[0].Status != "已完成" {
			t.Fatal(e, logs)
		}
	})
}
func TestPrismCopy(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	src, _ := s.source(p.ID)
	path := filepath.Join(t.TempDir(), "backup.sqlite")
	if e := sqliteCopy(src, path); e != nil {
		t.Fatal(e)
	}
	if sqliteCopy(src, path) == nil {
		t.Fatal("overwrite")
	}
	p.DB = path
	p.Remember = true
	p.AllowProduction = true
	b, e := s.ImportBundle(Bundle{Version: 1, Groups: []ProjectGroup{{ID: "g-a", Name: "Project"}}, Links: map[string]string{p.ID: "g-a"}, Profiles: []database.Profile{p}})
	if e != nil {
		t.Fatal(e)
	}
	x := b.Profiles[0]
	if x.ID == p.ID || x.Remember || x.AllowProduction || b.Links[x.ID] != "g-a" {
		t.Fatal("config leakage")
	}
	if _, e = s.source(x.ID); e == nil {
		t.Fatal("connected")
	}
	if _, e = s.Connect(x.ID, "", true); e != nil {
		t.Fatal(e)
	}
	copySource, _ := s.source(x.ID)
	if e = sqliteCopy(copySource, filepath.Join(t.TempDir(), "restored.sqlite")); e != nil {
		t.Fatal(e)
	}
	if r, e := copySource.Edit(context.Background(), "main", "orders"); e != nil || len(r.Rows) < 1 {
		t.Fatal(e)
	}
}
func TestWideMillion(t *testing.T) {
	if os.Getenv("TABLEPILOT_WIDE") != "1" {
		t.Skip("opt-in")
	}
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	var peak atomic.Uint64
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(20 * time.Millisecond):
				var st runtime.MemStats
				runtime.ReadMemStats(&st)
				if st.HeapAlloc > peak.Load() {
					peak.Store(st.HeapAlloc)
				}
			}
		}
	}()
	start := time.Now()
	token, e := s.StartCached(p.ID, "wide", "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<1000000) SELECT n"+strings.Repeat(",n%10", 31)+" FROM seq")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Cancel(token)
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
	if e != nil || len(first.Data.Cols) != 32 {
		t.Fatal(e)
	}
	t.Log("first", time.Since(start))
	if _, e = s.Next(token); e != nil {
		t.Fatal(e)
	}
	info, _ := s.CacheProgress(token)
	if info.Count != 1000000 {
		t.Fatal(info)
	}
	t.Log("all", info, time.Since(start), "heap", peak.Load())
	start = time.Now()
	page, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: 1, Secondary: true, Second: 0, Reverse: true, Rules: []condition{{1, "≥", "8"}, {2, "非空", ""}}})
	if e != nil || page.Total != 200000 || page.Data.Rows[0][0] != float64(999998) {
		t.Fatal(page.Total, e)
	}
	last, e := s.CachePage(token, page.Pages-1)
	if e != nil || last.Data.Rows[len(last.Data.Rows)-1][0] != float64(9) {
		t.Fatal(e)
	}
	t.Log("filter+sort", page.Total, time.Since(start), "peakHeap", peak.Load())
}

func TestPrismSchemaRestore(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	src, _ := s.source(p.ID)
	ctx := context.Background()
	var data bytes.Buffer
	if e := src.Archive(ctx, "main", "", &data); e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(t.TempDir(), "schema.tpdata")
	if e := os.WriteFile(path, data.Bytes(), 0600); e != nil {
		t.Fatal(e)
	}
	empty := filepath.Join(t.TempDir(), "empty.sqlite")
	db, e := sql.Open("sqlite", database.SQLiteURI(empty, false))
	if e != nil {
		t.Fatal(e)
	}
	for _, stmt := range strings.Split(sampleSQL, "\n") {
		if strings.HasPrefix(stmt, "CREATE TABLE ") {
			if _, e = db.Exec(stmt); e != nil {
				t.Fatal(e)
			}
		}
	}
	db.Close()
	p.DB = empty
	p.Name = "restore"
	c, e := s.Create(p, "")
	if e != nil {
		t.Fatal(e)
	}
	dst, _ := s.source(c.Profile.ID)
	ticket := &archiveTicket{dst: dst, path: path, req: ArchiveRequest{To: c.Profile.ID, Namespace: "main"}}
	preview, e := s.stageArchive(ticket)
	if e != nil || len(preview.Report.Tables) != 9 {
		t.Fatal(e, len(preview.Report.Tables))
	}
	if e = s.ApplyArchive(preview.Token, "main", p.Name); e != nil {
		t.Fatal(e)
	}
	var after bytes.Buffer
	if e = dst.Archive(ctx, "main", "", &after); e != nil || !bytes.Equal(after.Bytes(), data.Bytes()) {
		t.Fatal("archive round trip", e)
	}
	if _, e = s.stageArchive(ticket); e == nil {
		t.Fatal("non-empty restore")
	}
}
