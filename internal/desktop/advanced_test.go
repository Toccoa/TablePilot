package desktop

import (
	"strings"
	"tablepilot/internal/database"
	"testing"
)

func TestAdvanced(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		design := func(d database.Design) {
			t.Helper()
			d.Schema = schema
			v, e := s.PreviewDesign(p.ID, d)
			if e != nil {
				t.Fatal(d.Action, e)
			}
			if e = s.ApplyDesign(v.Token, d.Table, ""); e != nil {
				t.Fatal(v.SQL, e)
			}
		}
		for _, name := range []string{"advanced_src", "advanced_dst"} {
			design(database.Design{Action: "create", Table: name, Fields: []database.FieldSpec{{Name: "id", Primary: true, Type: "INTEGER"}, {Name: "label", Type: "VARCHAR(80)", Nullable: true}, {Name: "pid", Type: "INTEGER", Nullable: true}}})
		}
		const dst = "advanced_dst"
		m, err := s.Metrics(p.ID)
		if err != nil || len(m.Values) < 6 {
			t.Fatal("metrics", err, m)
		}
		idx := database.Design{Table: dst, Action: "addIndex", Name: "adv_pair", Keys: []string{"pid", "label"}, Unique: true}
		design(idx)
		attrs, err := s.Attributes(p.ID, schema, dst)
		if err != nil || !strings.Contains(joinAttrs(attrs), "adv_pair") {
			t.Fatal(attrs, err)
		}
		idx.Action = "dropIndex"
		design(idx)
		write := func(sql string) {
			t.Helper()
			c, e := s.OpenConsole(p.ID, "a", "", false)
			if e != nil {
				t.Fatal(e)
			}
			r, e := s.PreviewSQL(c.Token, sql)
			if e != nil {
				t.Fatal(e)
			}
			out, e := s.ApplyEdit(c.Token, r.ID, "", true)
			if e != nil || out.State != "committed" {
				t.Fatal(e, out)
			}
		}
		write("INSERT INTO " + schema + ".advanced_src (id,label) VALUES (1,'one'),(2,NULL)")
		write("INSERT INTO " + schema + ".advanced_dst (id,label) VALUES (1,'old'),(3,'keep')")
		pair := Pair{From: p.ID, To: p.ID, Left: database.Object{Schema: schema, Name: "advanced_src"}, Right: database.Object{Schema: schema, Name: dst}}
		diff, e := s.CompareRows(pair)
		if e != nil || len(diff.Rows) != 3 {
			t.Fatal(diff, e)
		}
		r, e := s.PreviewSync(pair, diff.Revision, []int{0, 1, 2})
		if e != nil {
			t.Fatal(e)
		}
		if s.ApplySync(r.ID, dst, "", false) == nil {
			t.Fatal("delete gate")
		}
		r, e = s.PreviewSync(pair, diff.Revision, []int{0, 1})
		if e != nil {
			t.Fatal(e)
		}
		write("UPDATE " + schema + ".advanced_src SET label='changed' WHERE id=1")
		if s.ApplySync(r.ID, dst, "", false) == nil {
			t.Fatal("stale source")
		}
		diff, e = s.CompareRows(pair)
		if e != nil {
			t.Fatal(e)
		}
		r, e = s.PreviewSync(pair, diff.Revision, []int{0, 1, 2})
		if e != nil {
			t.Fatal(e)
		}
		if e = s.ApplySync(r.ID, dst, "", true); e != nil {
			t.Fatal(e)
		}
		if s.ApplySync(r.ID, dst, "", true) == nil {
			t.Fatal("replay")
		}
		diff, e = s.CompareRows(pair)
		if e != nil || diff.Equal != 2 || len(diff.Rows) != 0 {
			t.Fatal(diff, e)
		}
		// An index change invalidates a preview even when the rows haven't changed.
		write("UPDATE " + schema + ".advanced_src SET label='repeat' WHERE id=1")
		write("UPDATE " + schema + ".advanced_src SET label='repeat' WHERE id=2")
		pending := func() Review {
			t.Helper()
			d, err := s.CompareRows(pair)
			if err != nil || len(d.Rows) != 2 {
				t.Fatal(err, d)
			}
			preview, err := s.PreviewSync(pair, d.Revision, []int{0, 1})
			if err != nil {
				t.Fatal(err)
			}
			return preview
		}
		old := pending()
		design(database.Design{Table: dst, Action: "addIndex", Name: "adv_unique", Keys: []string{"label"}, Unique: true})
		if err := s.ApplySync(old.ID, dst, "", false); err == nil || !strings.Contains(err.Error(), "已变化") {
			t.Fatal("stale constraint set", err)
		}
		// The second update fails a unique constraint. The first must also roll back.
		batch := pending()
		if err := s.ApplySync(batch.ID, dst, "", false); err == nil || !strings.Contains(err.Error(), "第 2 行") {
			t.Fatal("expected second-row failure", err)
		}
		pending()
		fk := database.Design{Table: dst, Action: "addForeign", Name: "adv_fk", Column: "ref_id", Keys: []string{"pid"}, Parent: "advanced_src", Reference: "id", Rule: "RESTRICT"}
		design(fk)
		attrs, e = s.Attributes(p.ID, schema, dst)
		if e != nil || !strings.Contains(joinAttrs(attrs), "advanced_src") {
			t.Fatal(attrs, e)
		}
		cat, err := s.Catalog(p.ID, schema)
		if err != nil || len(cat.Links) == 0 || len(cat.Items) == 0 {
			t.Fatal("catalog", err, cat)
		}
		if p.Kind != database.SQLite {
			fk.Action = "dropForeign"
			design(fk)
		}
		design(database.Design{Action: "renameTable", Table: dst, Name: "advanced_renamed"})
		design(database.Design{Action: "createView", Table: "advanced_renamed", Name: "advanced_read", Keys: []string{"id", "label"}})
		cat, err = s.Catalog(p.ID, schema)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range cat.Items {
			if item.Kind == "view" && item.Name == "advanced_read" && strings.Contains(item.Detail, "label") {
				return
			}
		}
		t.Fatal("missing view")
	})
}
func joinAttrs(list []database.Attribute) string {
	var s string
	for _, a := range list {
		s += a.Name + " " + a.Detail
	}
	return s
}
