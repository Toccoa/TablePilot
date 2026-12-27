package desktop

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"tablepilot/internal/database"
	"testing"
)

func TestCompositeResume(t *testing.T) {
	s, q, _ := copyFixture(t)
	for _, id := range []string{q.From, q.To} {
		src, _ := s.source(id)
		db, e := sql.Open("sqlite", database.SQLiteURI(src.Profile.DB, false))
		if e != nil {
			t.Fatal(e)
		}
		defer db.Close()
		ddl := "CREATE TABLE ledger(tenant TEXT NOT NULL,n INTEGER NOT NULL,note TEXT, PRIMARY KEY(tenant,n))"
		if id == q.From {
			ddl += "; INSERT INTO ledger SELECT '店铺'||(id%3),id,title FROM entries"
		}
		if _, e = db.Exec(ddl); e != nil {
			t.Fatal(e)
		}
	}
	q.Table = "ledger"
	q.Target = "ledger"
	plan, e := s.PreviewArchive(q)
	if e != nil {
		t.Fatal(e)
	}
	src, _ := s.source(q.From)
	dst, _ := s.source(q.To)
	spec := database.CopySpec{Schema: "main", Namespace: "main", Table: q.Table, Target: q.Target, Expected: plan.Report}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var n int
	e = src.CopyBlocks(ctx, dst, spec, 0, func(i int) error { n = i; cancel(); return nil })
	if n != 1000 || e == nil {
		t.Fatal(n, e)
	}
	if e = src.CopyBlocks(context.Background(), dst, spec, n, func(i int) error { n = i; return nil }); e != nil || n != 3001 {
		t.Fatal(e, n)
	}
}
func TestCopiesSafe(t *testing.T) {
	s, _ := sample(t, t.TempDir())
	dir := t.TempDir()
	out := t.TempDir()
	original := filepath.Join(dir, "query.sql")
	if e := os.WriteFile(original, []byte("SELECT a"), 0600); e != nil {
		t.Fatal(e)
	}
	root, e := s.grantDir(dir)
	if e != nil {
		t.Fatal(e)
	}
	files := []RewriteFile{{"../../query.sql", "SELECT b", "query.sql", "SELECT a"}, {"query.sql", "SELECT b", "", ""}}
	dest, e := s.writeCopies(out, root, files)
	if e != nil {
		t.Fatal(e)
	}
	list, e := os.ReadDir(dest)
	if e != nil || len(list) != 2 {
		t.Fatal(e)
	}
	if data, _ := os.ReadFile(original); string(data) != "SELECT a" {
		t.Fatal("modified original")
	}
	files[0].Before = "changed"
	if _, e = s.writeCopies(out, root, files); e == nil {
		t.Fatal("changed original accepted")
	}
	dirs, _ := os.ReadDir(out)
	if len(dirs) != 1 {
		t.Fatal("partial save")
	}
}

func TestNetworkComposite(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		if p.Kind == database.SQLite {
			return
		}
		q := ArchiveRequest{From: p.ID, To: p.ID, Schema: schema, Namespace: schema, Table: "qa_multi_src", Target: "qa_multi_dest"}
		plan, e := s.PreviewArchive(q)
		if e != nil {
			t.Fatal(e)
		}
		src, _ := s.source(p.ID)
		spec := database.CopySpec{Schema: schema, Namespace: schema, Table: q.Table, Target: q.Target, Expected: plan.Report}
		n := 0
		if e = src.CopyBlocks(context.Background(), src, spec, 0, func(i int) error { n = i; return nil }); e != nil || n != 4 {
			t.Fatal(e, n)
		}
	})
}

func TestDiskIndex(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	token, e := s.StartExtended(p.ID, "test-run", "WITH RECURSIVE x(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM x WHERE i<66000) SELECT i,CASE WHEN i%2=0 THEN 'b' ELSE 'a' END, i%3 FROM x")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Next(token); e != nil {
		t.Fatal(e)
	}
	for _, tc := range []struct {
		q  CacheFilter
		id float64
	}{
		{CacheFilter{Column: -1, Sort: 1}, 1},
		{CacheFilter{Column: -1, Sort: 1, Secondary: true, Second: 2, Reverse: true}, 5},
	} {
		result, e := s.FilterCache(token, tc.q)
		if e != nil || result.Data.Rows[0][0] != tc.id {
			t.Fatal(tc, e)
		}
		page, e := s.CachePage(token, result.Pages-1)
		if e != nil || len(page.Data.Rows) != 250 {
			t.Fatal(e)
		}
	}
	zero, e := s.FilterCache(token, CacheFilter{Sort: -1, Column: -1, Find: "missing"})
	if e != nil || zero.Total != 0 || zero.Pages != 1 {
		t.Fatal(zero, e)
	}
	f := s.caches[token].view.file.f
	if _, e = f.WriteAt([]byte("corrupt"), 0); e != nil {
		t.Fatal(e)
	}
	if _, e = s.CachePage(token, 0); e == nil {
		t.Fatal("corrupt index read")
	}
	s.Cancel(token)
	if _, e = os.Stat(f.Name()); !os.IsNotExist(e) {
		t.Fatal("file retained")
	}
}
