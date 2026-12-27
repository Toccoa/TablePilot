package database

import "testing"

func TestRecursiveColumnGuard(t *testing.T) {
	for _, kind := range []string{SQLite, MySQL, Postgres} {
		if e := ValidateQuery(kind, "WITH RECURSIVE totals(n,amt) AS (SELECT 1,0 UNION ALL SELECT n+1,amt+1 FROM totals WHERE n<3) SELECT n FROM totals"); e != nil {
			t.Fatal(e)
		}
		for _, invalid := range []string{"WITH RECURSIVE x(n) AS (SELECT forbidden(1)) SELECT n FROM x", "WITH x(n) AS (SELECT 1) SELECT forbidden(n) FROM x", "WITH x(n) AS (DELETE FROM t) SELECT n FROM x", "SELECT forbidden(n) FROM x"} {
			if ValidateQuery(kind, invalid) == nil {
				t.Fatal("unsafe query accepted")
			}
		}
	}
}
