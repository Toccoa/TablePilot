package desktop

import (
	"os"
	"path/filepath"
	"tablepilot/internal/database"
	"testing"
	"time"
)

func TestDirGrant(t *testing.T) {
	s, _ := sample(t, t.TempDir())
	path := t.TempDir()
	os.Mkdir(filepath.Join(path, "release"), 0700)
	os.WriteFile(filepath.Join(path, "release", "one.SQL"), []byte("SELECT 42"), 0600)
	os.WriteFile(filepath.Join(path, ".private.sql"), []byte("x"), 0600)
	os.WriteFile(filepath.Join(path, "other.txt"), []byte("x"), 0600)
	os.Symlink(filepath.Join(path, "release"), filepath.Join(path, "shortcut"))
	key, e := s.grantDir(path)
	if e != nil {
		t.Fatal(e)
	}
	d, e := s.ProjectDirectory(key)
	if e != nil || len(d.Files) != 1 || d.Files[0] != "release/one.SQL" {
		t.Fatal(d, e)
	}
	text, e := s.ProjectSQL(key, d.Files[0])
	if e != nil || text != "SELECT 42" {
		t.Fatal(text, e)
	}
	for _, v := range []string{".private.sql", "../one.sql", "other.txt", "shortcut/one.SQL", "/etc/x.sql", "X:\\one.sql"} {
		if _, e = s.ProjectSQL(key, v); e == nil {
			t.Fatal(v)
		}
	}
	if e = s.ReleaseDirectory(key); e != nil {
		t.Fatal(e)
	}
	if _, e = s.ProjectSQL(key, d.Files[0]); e == nil {
		t.Fatal("grant retained")
	}
}
func TestOrderedCache(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		token, e := s.StartCached(p.ID, "global", "SELECT id, product FROM orders")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = s.Next(token); e != nil {
			t.Fatal(e)
		}
		page, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: 0, Desc: true})
		if e != nil || page.Total == 0 {
			t.Fatal(page, e)
		}
		if p.Kind != database.SQLite && page.Data.Rows[0][0] != "9007199254740993" {
			t.Fatal(page)
		}
		zero, e := s.FilterCache(token, CacheFilter{Column: 1, Sort: -1, Find: "absent-value"})
		if e != nil || zero.Total != 0 || len(zero.Data.Rows) != 0 || zero.Pages != 1 {
			t.Fatal(zero, e)
		}
		if _, e = s.FilterCache(token, CacheFilter{Column: -2}); e == nil {
			t.Fatal("invalid filter")
		}
		reset, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: -1})
		if e != nil || page.Total != reset.Total {
			t.Fatal(reset, e)
		}
		s.Cancel(token)
	})
}
func TestPartialCache(t *testing.T) {
	s, _ := sample(t, t.TempDir())
	c, e := newResultFile("test", "tab")
	if e != nil {
		t.Fatal(e)
	}
	s.caches = map[string]*resultFile{"demo": c}
	if e = c.append(database.Batch{Cols: []string{"n"}, Rows: [][]any{{1}, {2}}}); e != nil {
		t.Fatal(e)
	}
	p, e := s.CachePage("demo", 0)
	if e != nil || p.Data.Done || p.Total != 2 {
		t.Fatal(p, e)
	}
	if _, e = s.FilterCache("demo", CacheFilter{Sort: 0}); e == nil {
		t.Fatal("sorted partial rows")
	}
	if e = c.append(database.Batch{Done: true, Rows: [][]any{{3}, {4}}}); e != nil {
		t.Fatal(e)
	}
	p, e = s.FilterCache("demo", CacheFilter{Sort: 0, Desc: true})
	if e != nil || len(p.Data.Rows) != 4 || p.Data.Rows[3][0] != float64(1) {
		t.Fatal(p, e)
	}
}
func TestGlobalMillion(t *testing.T) {
	if os.Getenv("TABLEPILOT_CACHE_LOAD") != "1" {
		t.Skip("opt-in")
	}
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	start := time.Now()
	token, e := s.StartCached(p.ID, "global", "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n < 1000000) SELECT n,'ord-'||n AS label FROM seq")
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
	b, e := s.CachePage(token, 0)
	if e != nil || len(b.Data.Rows) != 250 {
		t.Fatal(e)
	}
	t.Logf("first page %v done=%v", time.Since(start), b.Data.Done)
	if _, e = s.Next(token); e != nil {
		t.Fatal(e)
	}
	t.Logf("all cached %v", time.Since(start))
	start = time.Now()
	page, e := s.FilterCache(token, CacheFilter{Column: 1, Find: "ORD-9", Sort: 0, Desc: true})
	if e != nil || page.Total != 111111 || page.Data.Rows[0][0] != float64(999999) {
		t.Fatal(page.Total, e)
	}
	t.Logf("global search and descending sort %v matches=%d pages=%d", time.Since(start), page.Total, page.Pages)
	last, e := s.CachePage(token, page.Pages-1)
	if e != nil || last.Data.Rows[len(last.Data.Rows)-1][0] != float64(9) {
		t.Fatal(e)
	}
	start = time.Now()
	page, e = s.FilterCache(token, CacheFilter{Column: -1, Sort: 0, Desc: true})
	if e != nil || page.Total != 1000000 || page.Data.Rows[0][0] != float64(1000000) {
		t.Fatal(page.Total, e)
	}
	t.Logf("global descending %v", time.Since(start))
	s.Cancel(token)
}
