package database

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGuard(t *testing.T) {
	for _, q := range []string{"select 1; -- ok", "select ';' as val", "/* foo */ SELECT count(*) FROM orders", "WITH x AS (SELECT 1) SELECT * FROM x", "SELECT row_number() OVER (ORDER BY id) FROM t", "SELECT * FROM \"strange;name\""} {
		if err := ValidateQuery(SQLite, q); err != nil {
			t.Errorf("%q: %v", q, err)
		}
	}
	for _, q := range []string{"", ";", "pragma user_version", "select 1;select 2", "delete from t", "SELECT 1 INTO OUTFILE 'foo'", "WITH x AS (DELETE FROM t) SELECT * FROM x", "select load_extension('x')", "select arbitrary_function()", "select nextval('foo')", "select /* unclosed", "SELECT '", "select 1 /*!50000 INTO OUTFILE 'x' */", "explain analyze delete from t", "SELECT 1 FOR UPDATE", "select pg_sleep(9)", "select @x:=1", "SELECT 1; -- x\n DROP TABLE t"} {
		for _, k := range []string{SQLite, Postgres, MySQL} {
			if ValidateQuery(k, q) == nil {
				t.Errorf("unexpected admission for %s %q", k, q)
			}
		}
	}
}
func TestDrivers(t *testing.T) {
	p := Profile{Name: "QA", Host: "127.0.0.1", Timeout: 10, User: "tablepilot"}
	for _, kind := range []string{SQLite, MySQL, Postgres} {
		t.Run(kind, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			p.Kind = kind
			password := os.Getenv("TABLEPILOT_QA_PASSWORD")
			switch kind {
			case SQLite:
				p.DB = filepath.Join(t.TempDir(), "表 #1 ? &.sqlite")
				db, err := sql.Open("sqlite", SQLiteURI(p.DB, false))
				if err != nil {
					t.Fatal(err)
				}
				_, err = db.Exec("CREATE TABLE orders (id bigint PRIMARY KEY, product varchar(80), amount numeric(20,2)); INSERT INTO orders VALUES (9007199254740993, '中文', 123.45); CREATE VIEW paid AS SELECT * FROM orders")
				if err != nil {
					t.Fatal(err)
				}
				db.Close()
			case MySQL:
				p.Port = 58462
				p.DB = "tablepilot"
			case Postgres:
				p.Port = 58463
				p.DB = "postgres"
			}
			if kind != SQLite && password == "" {
				t.Skip("isolated test servers not requested")
			}
			s, err := Open(ctx, p, password)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			t.Log(kind, s.Version)
			objects, err := s.Objects(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var order Object
			for _, o := range objects {
				if o.Name == "orders" && !o.View && (kind != Postgres || o.Schema == "public") {
					order = o
				}
			}
			if order.Name == "" {
				t.Fatal("missing orders table")
			}
			cols, err := s.Columns(ctx, order.Schema, order.Name)
			if err != nil || len(cols) != 3 || !cols[0].Primary {
				t.Fatalf("columns: %+v %v", cols, err)
			}
			var result Batch
			run := func(text string, plan bool) error {
				return s.Run(ctx, text, plan, func(b Batch) error { result = b; return nil })
			}
			if err = run(order.SQL, false); err != nil {
				t.Fatal(err)
			}
			if len(result.Rows) != 1 || result.Rows[0][0] != "9007199254740993" || result.Rows[0][1] != "中文" || fmt.Sprint(result.Rows[0][2]) != "123.45" {
				t.Fatalf("values: %#v", result)
			}
			if err = run("SELECT id AS x, NULL AS x FROM orders", false); err != nil || result.Cols[1] != "x" || result.Rows[0][1] != nil {
				t.Fatalf("columns: %v %v", err, result)
			}
			if err = run("SELECT * FROM orders WHERE 1=0", false); err != nil || len(result.Rows) != 0 || len(result.Cols) != 3 {
				t.Fatalf("empty %v %v", err, result)
			}
			if err = run(order.SQL, true); err != nil || len(result.Rows) == 0 {
				t.Fatalf("plan: %v", err)
			}
			// Exercise the database-side barrier independently of the query guard.
			tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: kind != SQLite})
			if err != nil {
				t.Fatal(err)
			}
			_, err = tx.ExecContext(ctx, "UPDATE orders SET product=product WHERE 1=0")
			tx.Rollback()
			if err == nil {
				t.Fatal("write was not blocked by database")
			}
			if kind != SQLite {
				_, e := Open(ctx, p, password+"-invalid")
				if e == nil {
					t.Fatal("invalid password accepted")
				}
			} else {
				count, batches := 0, 0
				err = s.Run(ctx, "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n < 12000) SELECT n FROM seq", false, func(b Batch) error { batches++; count += len(b.Rows); result = b; return nil })
				if err != nil || count != MaxRows || !result.Truncated || batches < 2 {
					t.Fatalf("limits %d %d %v", count, batches, err)
				}
			}
		})
	}
}

func TestCursorStatements(t *testing.T) {
	q := "SELECT '中文;内容'; -- 分号 ;\n SELECT 22; /* ; */ SELECT 33;"
	for _, tc := range []struct {
		cursor   int
		expected string
	}{{0, "中文"}, {strings.Index(q, "22"), "22"}, {len(q), "33"}} {
		text, err := Statement(SQLite, q, tc.cursor)
		if err != nil || !strings.Contains(text, tc.expected) || ValidateQuery(SQLite, text) != nil {
			t.Fatal(tc, text, err)
		}
	}
	if _, err := Statement(SQLite, "SELECT 1; DROP TABLE orders", 0); err == nil {
		t.Fatal("mixed writes accepted")
	}
}

func TestCellBoundary(t *testing.T) {
	for _, in := range []string{strings.Repeat("a", maxCell-3) + "中Z", strings.Repeat("a", maxCell-2) + "中Z"} {
		value, clipped := cell(in, "TEXT")
		if !clipped || strings.Contains(value.(string), "�") || !strings.HasSuffix(value.(string), "…") {
			t.Fatal("invalid boundary")
		}
		if len(in) == maxCell+1 && !strings.HasSuffix(value.(string), "中…") {
			t.Fatal("lost final full rune")
		}
	}
}
