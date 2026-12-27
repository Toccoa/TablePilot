package desktop

import (
	"bytes"
	"os"
	"strings"
	"tablepilot/internal/database"
	"testing"
	"time"
)

func TestVersionBoundary(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		v, e := s.SaveVersion(p.ID, schema, "before")
		if e != nil || v.Count < 2 {
			t.Fatal(v, e)
		}
		if _, e = s.SaveVersion(p.ID, schema, "before"); e == nil {
			t.Fatal("duplicate version")
		}
		if _, e = s.ReadVersion(p.ID, schema+"x", v.ID); e == nil {
			t.Fatal("schema isolation")
		}
		plan, e := s.PreviewDesign(p.ID, database.Design{Schema: schema, Table: "orbit_trial", Action: "create", Fields: []database.FieldSpec{{Name: "v", Type: "INTEGER", Nullable: true}}})
		if e != nil {
			t.Fatal(e)
		}
		if e = s.ApplyDesign(plan.Token, "orbit_trial", ""); e != nil {
			t.Fatal(e)
		}
		before, e := s.ReadVersion(p.ID, schema, v.ID)
		if e != nil || len(before) != v.Count {
			t.Fatal(e)
		}
		after, e := s.ReadVersion(p.ID, schema, "")
		if e != nil || len(after) != len(before)+1 {
			t.Fatal(len(after), e)
		}
		if s.DeleteVersion(p.ID, schema, v.ID, "bad") == nil {
			t.Fatal("confirmation")
		}
		if e = s.DeleteVersion(p.ID, schema, v.ID, v.Name); e != nil {
			t.Fatal(e)
		}
		if versions, e := s.Versions(p.ID, schema); e != nil || len(versions) != 0 {
			t.Fatal(versions, e)
		}
		token, e := s.Start(p.ID, "plan", "SELECT id FROM orders WHERE id>2", true)
		if e != nil {
			t.Fatal(e)
		}
		b, e := s.Next(token)
		if e != nil || len(b.Rows) == 0 {
			t.Fatal(b, e)
		}
		if p.Kind == database.MySQL && !strings.Contains(b.Rows[0][0].(string), "query_cost") {
			t.Fatal(b)
		}
		token, e = s.StartCached(p.ID, "read", "SELECT id FROM orders")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = s.Next(token); e != nil {
			t.Fatal(e)
		}
		first, e := s.CachePage(token, 0)
		if e != nil || first.Total == 0 {
			t.Fatal(first, e)
		}
		s.Cancel(token)
	})
}
func TestCacheLife(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	start := func(tab string) string {
		token, e := s.StartCached(p.ID, tab, "SELECT 'sensitive_marker' AS label,id FROM orders")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = s.Next(token); e != nil {
			t.Fatal(e)
		}
		return token
	}
	bad, e := s.StartCached(p.ID, "guard", "DELETE FROM orders")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Next(bad); e == nil {
		t.Fatal("allowed write")
	}
	if _, e = s.CachePage(bad, 0); e == nil {
		t.Fatal("failed query retained")
	}
	a := start("a")
	s.mu.Lock()
	c := s.caches[a]
	s.mu.Unlock()
	file := c.f.Name()
	raw, e := os.ReadFile(file)
	if e != nil || bytes.Contains(raw, []byte("sensitive_marker")) {
		t.Fatal("plaintext", e)
	}
	if _, e = s.CachePage(a, -1); e == nil {
		t.Fatal("bounds")
	}
	raw[0] ^= 1
	if _, e = c.f.WriteAt(raw[:1], 0); e != nil {
		t.Fatal(e)
	}
	if _, e = s.CachePage(a, 0); e == nil {
		t.Fatal("corrupt cache read")
	}
	s.Cancel(a)
	if _, e = os.Stat(file); !os.IsNotExist(e) {
		t.Fatal("not removed")
	}
	_, e = HoldWindow(s, p.ID, "win-ui")
	if e != nil {
		t.Fatal(e)
	}
	k := start("win-ui:query-1")
	CloseWindow(s, "win-ui", true)
	if _, e = s.CachePage(k, 0); e == nil {
		t.Fatal("window leak")
	}
	b := start("b")
	start("c")
	start("d")
	if _, e = s.StartCached(p.ID, "e", "SELECT 1"); e == nil {
		t.Fatal("capacity")
	}
	if e = s.Disconnect(p.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = s.CachePage(b, 0); e == nil {
		t.Fatal("disconnect leak")
	}
}
func TestMillionCache(t *testing.T) {
	if os.Getenv("TABLEPILOT_CACHE_LOAD") != "1" {
		t.Skip("explicit load test")
	}
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	at := time.Now()
	token, e := s.StartCached(p.ID, "large", "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n < 1000001) SELECT n,'order-'||n AS label FROM seq")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Next(token); e != nil {
		t.Fatal(e)
	}
	build := time.Since(at)
	for _, i := range []int{0, 3999, 1999, 0} {
		start := time.Now()
		c, e := s.CachePage(token, i)
		if e != nil {
			t.Fatal(e)
		}
		if c.Pages != 4000 || c.Total != 1000000 || !c.Data.Truncated || c.Offset != 250*i || len(c.Data.Rows) != 250 || int(c.Data.Rows[249][0].(float64)) != (i+1)*250 {
			t.Fatal(c.Index, c.Total, c.Data.Truncated)
		}
		t.Logf("total=%d pages=%d page=%d records=%d bytes=%d build=%s read=%s", c.Total, c.Pages, i+1, len(c.Data.Rows), c.Bytes, build, time.Since(start))
	}
	s.Cancel(token)
}
