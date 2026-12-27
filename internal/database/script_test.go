package database

import (
	"strings"
	"testing"
)

func TestSplitScript(t *testing.T) {
	for _, k := range []string{SQLite, MySQL, Postgres} {
		parts, e := SplitScript(k, "-- ;\n SELECT 'a;''c'; /* ; */\n SELECT 2; -- end;", false)
		if e != nil || len(parts) != 2 || parts[1].Line != 3 {
			t.Fatal(k, parts, e)
		}
		for _, s := range []string{"SELECT 1;DELETE FROM t", "SELECT 2; /*", "SELECT ';", "SELECT 1; /*! COMMIT */", "SELECT 2; COMMIT", strings.Repeat("SELECT 1;", 31)} {
			if _, e := SplitScript(k, s, false); e == nil {
				t.Fatal(k, s)
			}
		}
		if _, e = SplitScript(k, "SELECT 1; UPDATE t SET a='WHERE';", true); e == nil {
			t.Fatal("missing predicate")
		}
		parts, e = SplitScript(k, "UPDATE t SET a=';' WHERE id=1; SELECT id FROM t;", true)
		if e != nil || len(parts) != 2 || !parts[0].Write {
			t.Fatal(k, e, parts)
		}
	}
}
