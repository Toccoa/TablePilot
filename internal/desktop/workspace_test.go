package desktop

import (
	"strings"
	"tablepilot/internal/database"
	"testing"
)

func TestWindowIsolation(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"win-a", "win-b"} {
		if _, err := HoldWindow(s, p.ID, k); err != nil {
			t.Fatal(err)
		}
	}
	c, e := s.OpenConsole(p.ID, "win-a:query-1", "", true)
	if e != nil {
		t.Fatal(e)
	}
	if CloseWindow(s, "win-b", true) != "" || CloseWindow(s, "win-a", true) != "win-a:query-1" {
		t.Fatal("window ownership")
	}
	if _, err := s.OpenConsole(p.ID, "win-b:query-1", "", true); err == nil {
		t.Fatal("released window reopened transaction")
	}
	if _, err := s.FinishEdit(c.Token, c.Revision, false, ""); err != nil {
		t.Fatal(err)
	}
	if s.Disconnect(p.ID) == nil || s.Remove(p.ID) == nil {
		t.Fatal("lost live pool")
	}
	if CloseWindow(s, "win-a", true) != "" {
		t.Fatal("still locked")
	}
	if err := s.Disconnect(p.ID); err != nil {
		t.Fatal(err)
	}
}
func TestObjectEditor(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		const name = "editor_view"
		d := database.Design{Action: "createView", Table: "orders", Name: name, Schema: schema, Keys: []string{"id", "product"}}
		v, err := s.PreviewDesign(p.ID, d)
		if err != nil {
			t.Fatal(err)
		}
		if err = s.ApplyDesign(v.Token, d.Table, ""); err != nil {
			t.Fatal(err)
		}
		read := func() string {
			t.Helper()
			o, e := s.Definition(p.ID, schema, "view", name, "")
			if e != nil || o.Reason != "" {
				t.Fatal(o, e)
			}
			return o.Text
		}
		r := database.Design{Schema: schema, Table: name, Action: "editView", Original: read()}
		for _, bad := range []string{"DELETE FROM orders", "SELECT id FROM orders;DELETE FROM orders", "SELECT 1;CREATE TABLE bad(x int)"} {
			r.Body = bad
			if _, e := s.PreviewDesign(p.ID, r); e == nil {
				t.Fatal("unsafe preview", bad)
			}
		}
		r.Body = "SELECT id, product FROM " + schema + ".orders WHERE id > 10"
		preview := func() DesignReview {
			t.Helper()
			v, e := s.PreviewDesign(p.ID, r)
			if e != nil {
				t.Fatal(e)
			}
			return v
		}
		if e := s.ApplyDesign(preview().Token, "wrong", ""); e == nil {
			t.Fatal("no name gate")
		}
		if p.Kind == database.SQLite {
			good := r.Body
			r.Body = "SELECT * FROM missing_table"
			if e := s.ApplyDesign(preview().Token, name, ""); e == nil || read() != r.Original {
				t.Fatal("must roll back invalid view")
			}
			r.Body = good
		}
		v = preview()
		if e := s.ApplyDesign(v.Token, name, ""); e != nil {
			t.Fatal(e)
		}
		if !strings.Contains(read(), "10") {
			t.Fatal("missing WHERE")
		}
		if _, e := s.PreviewDesign(p.ID, r); e == nil {
			t.Fatal("stale original allowed")
		}
		if s.ApplyDesign(v.Token, name, "") == nil {
			t.Fatal("replay")
		}
	})
}
