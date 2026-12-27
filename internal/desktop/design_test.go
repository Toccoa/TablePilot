package desktop

import (
	"os"
	"tablepilot/internal/database"
	"testing"
)

func withFixtures(t *testing.T, fn func(*testing.T, *Service, database.Profile, string)) {
	for _, kind := range []string{database.SQLite, database.MySQL, database.Postgres} {
		t.Run(kind, func(t *testing.T) {
			s, p := sample(t, t.TempDir())
			schema := "main"
			if kind == database.SQLite {
				if _, err := s.Connect(p.ID, "", true); err != nil {
					t.Fatal(err)
				}
			} else {
				if os.Getenv("TABLEPILOT_ISOLATED_WRITE_TEST") != "1" {
					t.Skip("isolated fixture only")
				}
				schema = "tablepilot"
				p = database.Profile{Name: "qa", Kind: kind, Host: "127.0.0.1", Port: 58462, User: "tablepilot", DB: schema, Timeout: 10}
				if kind == database.Postgres {
					schema = "public"
					p.DB = "postgres"
					p.Port = 58463
				}
				c, err := s.Create(p, os.Getenv("TABLEPILOT_QA_PASSWORD"))
				if err != nil {
					t.Fatal(err)
				}
				p = c.Profile
			}
			fn(t, s, p, schema)
		})
	}
}
func TestDesign(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		r := database.Design{Schema: schema, Table: "studio_test", Action: "create", Fields: []database.FieldSpec{{Name: "id", Type: "INTEGER", Primary: true}, {Name: "label", Type: "VARCHAR(60)", Default: ptr("O'Neil")}}}
		run := func() {
			t.Helper()
			v, e := s.PreviewDesign(p.ID, r)
			if e != nil {
				t.Fatal(e)
			}
			if v.Risk {
				if s.ApplyDesign(v.Token, "wrong", "") == nil {
					t.Fatal("missing confirmation")
				}
				v, e = s.PreviewDesign(p.ID, r)
				if e != nil {
					t.Fatal(e)
				}
			}
			if e = s.ApplyDesign(v.Token, r.Table, ""); e != nil {
				t.Fatal(v.SQL, e)
			}
			if s.ApplyDesign(v.Token, r.Table, "") == nil {
				t.Fatal("replayed review")
			}
		}
		run()
		r.Action = "add"
		r.Fields = []database.FieldSpec{{Name: "temp", Type: "INTEGER); DROP TABLE orders;--"}}
		if _, err := s.PreviewDesign(p.ID, r); err == nil {
			t.Fatal("accepted unsafe type")
		}
		r.Fields[0].Type = "INTEGER"
		r.Fields[0].Nullable = true
		run()
		r.Fields = nil
		r.Column = "temp"
		r.Action = "rename"
		r.Name = "notes"
		run()
		r.Column = "notes"
		if p.Kind == database.Postgres {
			r.Action = "type"
			r.Name = "BIGINT"
			run()
		}
		r.Action = "index"
		r.Column = "label"
		r.Name = "studio_label"
		run()
		r.Action = "drop"
		r.Column = "id"
		if _, err := s.PreviewDesign(p.ID, r); err == nil {
			t.Fatal("accepted primary key drop")
		}
		r.Column = "notes"
		run()
		cols, err := s.Columns(p.ID, schema, r.Table)
		if err != nil || len(cols) != 2 || !cols[0].Primary {
			t.Fatal(cols, err)
		}
	})
}
