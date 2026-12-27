package desktop

import (
	"database/sql"
	"os"
	"strings"
	"tablepilot/internal/database"
	"testing"
	"time"
)

func ptr(s string) *string { return &s }

type fields = map[int]*string

func TestEditing(t *testing.T) {
	for _, kind := range []string{database.SQLite, database.MySQL, database.Postgres} {
		t.Run(kind, func(t *testing.T) {
			s, p := sample(t, t.TempDir())
			pass := os.Getenv("TABLEPILOT_QA_PASSWORD")
			schema := "main"
			if kind != database.SQLite {
				if pass == "" || os.Getenv("TABLEPILOT_ISOLATED_WRITE_TEST") != "1" {
					t.Skip("requires isolated fixtures")
				}
				p = database.Profile{Name: "qa", Kind: kind, Host: "127.0.0.1", User: "tablepilot", Timeout: 8, DB: "tablepilot", Port: 58462}
				schema = "tablepilot"
				if kind == database.Postgres {
					schema = "public"
					p.Port = 58463
					p.DB = "postgres"
				}
				c, err := s.Create(p, pass)
				if err != nil {
					t.Fatal(err)
				}
				p = c.Profile
			} else if _, err := s.Connect(p.ID, "", true); err != nil {
				t.Fatal(err)
			}
			open := func(tab string) EditView {
				t.Helper()
				v, err := s.OpenEdit(p.ID, tab, schema, "orders", "")
				if err != nil {
					t.Fatal(err)
				}
				return v
			}
			a, b := open("A"), open("B")
			product := 1
			if kind == database.SQLite {
				product = 2
			}
			before := *a.Data.Rows[0][product]
			change := func(text string) database.Change {
				return database.Change{Op: "update", Row: 0, Values: fields{product: ptr(text)}}
			}
			stage := func(v EditView, manual bool, changes ...database.Change) Outcome {
				t.Helper()
				r, err := s.PreviewEdit(v.Token, changes, manual)
				if err != nil {
					t.Fatal(err)
				}
				out, err := s.ApplyEdit(v.Token, r.ID, "", true)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = s.ApplyEdit(v.Token, r.ID, "", true); err == nil {
					t.Fatal("preview replayed")
				}
				return out
			}
			if _, err := s.PreviewEdit(a.Token, []database.Change{{Op: "update", Row: 0, Values: fields{0: ptr("9")}}}, false); err == nil {
				t.Fatal("primary key edited")
			}
			value := "O'Reilly 中文; --"
			r, err := s.PreviewEdit(a.Token, []database.Change{change(value)}, true)
			if err != nil || strings.Contains(r.Statements[0].SQL, value) {
				t.Fatal("binding", r, err)
			}
			if _, err = s.ApplyEdit(b.Token, r.ID, "", true); err == nil {
				t.Fatal("cross-tab preview accepted")
			}
			out, err := s.ApplyEdit(a.Token, r.ID, "", true)
			if err != nil || out.State != "active" || *out.Data.Rows[0][product] != value {
				t.Fatal(out, err)
			}
			if s.Disconnect(p.ID) == nil || s.CloseEdit(a.Token) == nil {
				t.Fatal("uncommitted changes discarded")
			}
			if _, err := s.FinishEdit(b.Token, out.Revision, true, ""); err == nil {
				t.Fatal("cross-tab commit")
			}
			check := open("check")
			if *check.Data.Rows[0][product] != before {
				t.Fatal("uncommitted value visible")
			}
			s.CloseEdit(check.Token)
			if o, err := s.FinishEdit(a.Token, out.Revision, false, ""); err != nil || o.State != "rolledback" {
				t.Fatal(o, err)
			}
			a = open("A")
			if *a.Data.Rows[0][product] != before {
				t.Fatal("rollback failed")
			}
			out = stage(a, true, change(value))
			if out.State != "active" {
				t.Fatal(out)
			}
			if o, err := s.FinishEdit(a.Token, out.Revision, true, ""); err != nil || o.State != "committed" {
				t.Fatal(o, err)
			}
			if out = stage(b, false, change("overwrite")); out.State != "failed" || !strings.Contains(out.Message, "冲突") {
				t.Fatal("missed conflict", out)
			}
			s.CloseEdit(b.Token)
			a = open("A")
			if *a.Data.Rows[0][product] != value {
				t.Fatal("missing commit")
			}
			insert := database.Change{Op: "insert", Row: len(a.Data.Rows), Values: fields{0: ptr("12"), 1: ptr("test"), 2: nil}}
			if kind == database.SQLite {
				insert.Values = fields{0: ptr("12"), 1: ptr("1"), 2: ptr("test"), 3: ptr("9"), 4: ptr("已支付"), 5: ptr("2026-01-01")}
			}
			dup := database.Change{Op: "insert", Row: len(a.Data.Rows), Values: fields{}}
			for k, v := range insert.Values {
				dup.Values[k] = v
			}
			dup.Values[0] = a.Data.Rows[0][0]
			if out = stage(a, false, change("bad"), dup); out.State != "failed" {
				t.Fatal("constraint ignored", out)
			}
			if out = stage(a, false, change(before), insert); out.State != "committed" {
				t.Fatal("atomic rollback or insert", out)
			}
			a = open("A")
			if *a.Data.Rows[0][0] != "12" {
				t.Fatal("insert missing")
			}
			if out = stage(a, false, database.Change{Op: "delete", Row: 0}); out.State != "committed" {
				t.Fatal("delete", out)
			}
			if *open("final").Data.Rows[0][product] != before {
				t.Fatal("wrong row deleted")
			}
		})
	}
}
func TestProductionAndKeys(t *testing.T) {
	s, p := sample(t, t.TempDir())
	db, err := sql.Open("sqlite", database.SQLiteURI(p.DB, false))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE pairs(a INT,b INT,v TEXT COLLATE NOCASE,z TEXT GENERATED ALWAYS AS (upper(v)),PRIMARY KEY(a,b));
 INSERT INTO pairs VALUES(1,1,'abc'),(1,2,'def');CREATE TABLE no_key(x TEXT);CREATE VIEW pairs_v AS SELECT * FROM pairs;`)
	if err != nil {
		t.Fatal(err)
	}
	p.Env = "生产"
	c, err := s.Create(p, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.OpenEdit(c.Profile.ID, "a", "main", "pairs", p.Name); err == nil {
		t.Fatal("production opt-in missing")
	}
	p.AllowProduction = true
	c, err = s.Create(p, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pairs_v", "no_key", "pairs;DROP", "sqlite_schema"} {
		if _, err = s.OpenEdit(c.Profile.ID, "a", "main", name, p.Name); err == nil {
			t.Fatal(name)
		}
	}
	if _, err = s.OpenEdit(c.Profile.ID, "a", "main", "pairs", ""); err == nil {
		t.Fatal("production not locked")
	}
	a, err := s.OpenEdit(c.Profile.ID, "a", "main", "pairs", p.Name)
	if err != nil {
		t.Fatal(err)
	}
	changes := []database.Change{{Op: "update", Row: 1, Values: fields{3: ptr("bad")}}}
	if _, err = s.PreviewEdit(a.Token, changes, false); err == nil {
		t.Fatal("generated field accepted")
	}
	changes[0].Values = fields{2: nil}
	review, err := s.PreviewEdit(a.Token, changes, false)
	if err != nil || len(review.Statements[0].Args) != 3 {
		t.Fatal(review, err)
	}
	if _, err = s.ApplyEdit(a.Token, review.ID, "", true); err == nil {
		t.Fatal("missing confirmation")
	}
	if _, err = db.Exec("UPDATE pairs SET v='DEF' WHERE b=2"); err != nil {
		t.Fatal(err)
	}
	if o, err := s.ApplyEdit(a.Token, review.ID, p.Name, true); err != nil || o.State != "failed" {
		t.Fatal(o, err)
	}
	s.edits[a.Token].expires = time.Now().Add(-time.Minute)
	if _, err = s.PreviewEdit(a.Token, changes, true); err == nil {
		t.Fatal("expired unlock")
	}
}

func TestManualBatchesAndShutdown(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	open := func() EditView {
		t.Helper()
		v, err := s.OpenEdit(p.ID, "A", "main", "categories", "")
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	v := open()
	review := func(row int, name string) Review {
		t.Helper()
		r, err := s.PreviewEdit(v.Token, []database.Change{{Op: "update", Row: row, Values: fields{1: ptr(name)}}}, true)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	del, err := s.PreviewEdit(v.Token, []database.Change{{Op: "delete", Row: 0}}, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.ApplyEdit(v.Token, del.ID, "", false); err == nil {
		t.Fatal("delete without confirmation")
	}
	s.DismissPreview(v.Token, del.ID)
	if _, err = s.ApplyEdit(v.Token, del.ID, "", true); err == nil {
		t.Fatal("dismissed confirmation used")
	}
	expired := review(0, "expired")
	s.edits[v.Token].previewUntil = time.Now().Add(-time.Second)
	if _, err = s.ApplyEdit(v.Token, expired.ID, "", false); err == nil {
		t.Fatal("expired preview accepted")
	}
	apply := func(row int, name string) Outcome {
		t.Helper()
		plan := review(row, name)
		out, err := s.ApplyEdit(v.Token, plan.ID, "", false)
		if err != nil || out.State != "active" {
			t.Fatal(out, err)
		}
		return out
	}
	first := apply(0, "first")
	second := apply(1, "second")
	if *second.Data.Rows[0][1] != "first" || *second.Data.Rows[1][1] != "second" {
		t.Fatal("lost previous batch")
	}
	if _, err = s.FinishEdit(v.Token, first.Revision, true, ""); err == nil {
		t.Fatal("old commit token accepted")
	}
	if out, err := s.FinishEdit(v.Token, second.Revision, false, ""); err != nil || out.State != "rolledback" {
		t.Fatal(out, err)
	}
	v = open()
	if *v.Data.Rows[0][1] == "first" || *v.Data.Rows[1][1] == "second" {
		t.Fatal("partial rollback")
	}
	apply(0, "uncommitted")
	if EditingTab(s) != "A" {
		t.Fatal("missing exit guard")
	}
	Shutdown(s)
	db, err := sql.Open("sqlite", database.SQLiteURI(p.DB, true))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var name string
	if err = db.QueryRow("SELECT name FROM categories WHERE id=1").Scan(&name); err != nil || name == "uncommitted" {
		t.Fatal(name, err)
	}
}

func TestTableDriftAndCommitFailure(t *testing.T) {
	s, p := sample(t, t.TempDir())
	db, err := sql.Open("sqlite", database.SQLiteURI(p.DB, false))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE dependent(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED)`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	v, err := s.OpenEdit(p.ID, "A", "main", "dependent", "")
	if err != nil {
		t.Fatal(err)
	}
	add := []database.Change{{Op: "insert", Values: fields{1: ptr("99999")}}}
	plan, err := s.PreviewEdit(v.Token, add, true)
	if err != nil {
		t.Fatal(err)
	}
	active, err := s.ApplyEdit(v.Token, plan.ID, "", false)
	if err != nil || active.State != "active" {
		t.Fatal(active, err)
	}
	result, err := s.FinishEdit(v.Token, active.Revision, true, "")
	if err != nil || result.State != "unknown" {
		t.Fatal("failed commit reported success", result, err)
	}
	if _, err = s.FinishEdit(v.Token, active.Revision, true, ""); err == nil {
		t.Fatal("ambiguous commit retried")
	}
	v, err = s.OpenEdit(p.ID, "B", "main", "dependent", "")
	if err != nil || len(v.Data.Rows) != 0 {
		t.Fatal(v, err)
	}
	plan, err = s.PreviewEdit(v.Token, add, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("ALTER TABLE dependent ADD COLUMN extra TEXT"); err != nil {
		t.Fatal(err)
	}
	result, err = s.ApplyEdit(v.Token, plan.ID, "", false)
	if err != nil || result.State != "failed" || !strings.Contains(result.Message, "表结构") {
		t.Fatal(result, err)
	}
}
