package database

import "testing"

func TestDialectSafety(t *testing.T) {
	for _, kind := range []string{SQLite, Postgres, MySQL} {
		for _, q := range []string{"WITH RECURSIVE a(n) AS (SELECT 1), b(x) AS (SELECT n FROM a) SELECT x FROM b", "SELECT PERCENT_RANK() OVER (ORDER BY n) FROM t"} {
			if e := ValidateQuery(kind, q); e != nil {
				t.Fatal(e)
			}
		}
		for _, q := range []string{"WITH a(n) AS (SELECT 1), b(x) AS (SELECT unsafe(n) FROM a) SELECT x FROM b", "WITH a(n) AS (SELECT 1), b(x) AS (DELETE FROM orders) SELECT 1", "SELECT unknown(x) AS (SELECT 1)", "WITH a AS (SELECT 1) SELECT 1, unknown(n) AS (SELECT 1)", "SELECT sum(load_extension('x')) OVER ()"} {
			if ValidateQuery(kind, q) == nil {
				t.Fatal(q)
			}
		}
	}
	if ValidateQuery(SQLite, "SELECT jsonb_typeof(x) FROM t") == nil {
		t.Fatal("engine isolation")
	}
}
