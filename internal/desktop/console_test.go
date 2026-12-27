package desktop

import (
	"os"
	"strings"
	"tablepilot/internal/database"
	"testing"
)

func TestConsoleAndPaging(t *testing.T) {
	for _, kind := range []string{database.SQLite, database.MySQL, database.Postgres} {
		t.Run(kind, func(t *testing.T) {
			s, p := sample(t, t.TempDir())
			schema := "main"
			if kind != database.SQLite {
				if os.Getenv("TABLEPILOT_ISOLATED_WRITE_TEST") != "1" {
					t.Skip("requires isolated fixtures")
				}
				schema = "tablepilot"
				p = database.Profile{Name: "qa", Kind: kind, Host: "127.0.0.1", Port: 58462, DB: schema, User: "tablepilot", Timeout: 8}
				if kind == database.Postgres {
					schema = "public"
					p.Port = 58463
					p.DB = "postgres"
				}
				c, err := s.Create(p, os.Getenv("TABLEPILOT_QA_PASSWORD"))
				if err != nil {
					t.Fatal(err)
				}
				p = c.Profile
			} else if _, err := s.Connect(p.ID, "", true); err != nil {
				t.Fatal(err)
			}
			insert := "INSERT INTO orders (id,product,amount) VALUES (41,'apple ; O''Neil',10),(42,'100% off',55)"
			if kind == database.SQLite {
				insert = "INSERT INTO orders (id,product,amount,customer_id,status,created_at) VALUES (41,'apple ; O''Neil',10,1,'待支付','2026-01-01'),(42,'100% off',55,1,'待支付','2026-01-02')"
			}
			open := func(manual bool) Console {
				t.Helper()
				c, err := s.OpenConsole(p.ID, "write", "", manual)
				if err != nil {
					t.Fatal(err)
				}
				return c
			}
			c := open(true)
			apply := func(text string, n int) {
				t.Helper()
				r, err := s.PreviewSQL(c.Token, text)
				if err != nil || len(r.Statements) != n {
					t.Fatal(text, err, len(r.Statements))
				}
				out, err := s.ApplyEdit(c.Token, r.ID, "", true)
				if err != nil || r.Manual && out.State != "active" || !r.Manual && out.State != "committed" {
					t.Fatal(out, err)
				}
				c.Revision = out.Revision
			}
			for _, bad := range []string{"DELETE FROM orders", "UPDATE orders SET product='oops'", "UPDATE orders SET product='bad' WHERE 1=1", "UPDATE orders SET id=8 WHERE id=41", "DELETE FROM orders WHERE id=42; COMMIT", "DELETE FROM orders WHERE id=42 /*! OR 1=1 */", "TRUNCATE orders", "COMMIT", "WITH x AS (DELETE FROM orders) SELECT * FROM x"} {
				if _, err := s.PreviewSQL(c.Token, bad); err == nil {
					t.Fatal("accepted", bad)
				}
			}
			apply(insert, 2)
			for _, query := range []string{"SELECT id FROM orders ORDER", "SELECT COUNT(id) FROM orders", "SELECT invalid_field FROM orders"} {
				if _, err := s.ReadSQL(c.Token, query); err == nil {
					t.Fatal("accepted malformed query", query)
				}
			}
			if kind == database.Postgres {
				if _, err := s.ReadSQL(c.Token, "SELECT * FROM orders WHERE id='invalid-int'"); err == nil {
					t.Fatal("expected a database type error")
				}
				if _, err := s.PreviewSQL(c.Token, "DELETE FROM orders WHERE id='invalid-int'"); err == nil {
					t.Fatal("expected invalid preview")
				}
			}
			apply("UPDATE orders SET product='中文' WHERE id IN (41,42) AND amount < 20", 1)
			b, err := s.ReadSQL(c.Token, "SELECT id, product FROM orders WHERE id=41")
			if err != nil || len(b.Rows) != 1 || b.Rows[0][1] != "中文" {
				t.Fatal(err, b)
			}
			apply("UPDATE orders SET product='中文' WHERE id IN (41,42)", 1)
			if _, err = s.ReadSQL(c.Token, "SELECT * FROM orders; DELETE FROM orders"); err == nil {
				t.Fatal("mixed script")
			}
			page := database.Page{Size: 1, Filters: []database.Filter{{Field: "id", Op: "<", Value: "50"}}}
			browse := func() database.PageResult {
				t.Helper()
				res, err := s.Browse(p.ID, schema, "orders", page)
				if err != nil {
					t.Fatal(err)
				}
				return res
			}
			if len(browse().Rows) != 0 {
				t.Fatal("dirty read")
			}
			if o, err := s.FinishEdit(c.Token, c.Revision, false, ""); err != nil || o.State != "rolledback" {
				t.Fatal(o, err)
			}
			if len(browse().Rows) != 0 {
				t.Fatal("rollback")
			}
			c = open(true)
			apply(insert, 2)
			if o, err := s.FinishEdit(c.Token, c.Revision, true, ""); err != nil || o.State != "committed" {
				t.Fatal(o, err)
			}
			if b := browse(); !b.More || len(b.Rows) != 1 {
				t.Fatal(b)
			}
			page.Index = 1
			b2 := browse()
			if b2.More || len(b2.Rows) != 1 {
				t.Fatal(b2)
			}
			page.Index = 0
			page.Sort = "id"
			page.Desc = true
			v, err := s.OpenPageEdit(p.ID, "page", schema, "orders", "", page)
			if err != nil || *v.Data.Rows[0][0] != "42" {
				t.Fatal(v, err)
			}
			page.Index = 1
			data, err := s.PageEdit(v.Token, page)
			if err != nil || *data.Rows[0][0] != "41" {
				t.Fatal(data, err)
			}
			s.CloseEdit(v.Token)
			page.Index = 0
			page.Filters = []database.Filter{{Field: "product", Op: "contains", Value: "%"}}
			if b := browse(); b.More || len(b.Rows) != 1 {
				t.Fatal(b)
			}
			page.Filters[0].Value = "O'Neil"
			if b := browse(); !strings.Contains(b.SQL, "O''Neil") || len(b.Rows) != 1 {
				t.Fatal(b)
			}
			page.Sort = "id; DROP TABLE orders"
			if _, err := s.Browse(p.ID, schema, "orders", page); err == nil {
				t.Fatal("bad sort field")
			}
			c = open(false)
			apply("DELETE FROM orders WHERE id=41 OR id=42", 2)
		})
	}
}
