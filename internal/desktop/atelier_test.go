package desktop

import (
	"os"
	"path/filepath"
	"strings"
	"tablepilot/internal/database"
	"testing"
)

func TestSQLFileRevision(t *testing.T) {
	var f fileStore
	path := filepath.Join(t.TempDir(), "数据.sql")
	os.WriteFile(path, []byte("\ufeffSELECT 1\r\n"), 0600)
	a, e := f.open(path)
	if e != nil || a.Text != "SELECT 1\n" {
		t.Fatal(a, e)
	}
	b, _ := f.open(path)
	if _, err := f.write("", path, "overwrite"); err == nil {
		t.Fatal("replaced existing")
	}
	c, e := f.write(a.Token, "", "SELECT 2\n")
	if e != nil {
		t.Fatal(e)
	}
	if _, err := f.write(b.Token, "", "SELECT 3"); err == nil {
		t.Fatal("missed conflict")
	}
	buf, _ := os.ReadFile(path)
	if string(buf) != "\ufeffSELECT 2\r\n" {
		t.Fatal(string(buf))
	}
	if err := os.Chmod(path, 0400); err != nil {
		t.Fatal(err)
	}
	if _, err := f.write(c.Token, "", "SELECT 4"); err == nil {
		t.Fatal("overwrote read-only script")
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(path, []byte("other"), 0600)
	if _, err := f.write(c.Token, "", "SELECT 4"); err == nil {
		t.Fatal("ignored external edit")
	}
	for _, s := range []string{"\x00", "\xff", strings.Repeat("x", scriptLimit+1)} {
		if _, e = f.write("", path+".sql", s); e == nil {
			t.Fatal("invalid file accepted")
		}
	}
	if _, e = f.write("", path+".txt", "abc"); e == nil {
		t.Fatal("wrong extension")
	}
	if _, e = f.write("", path+".sql", "SELECT 1"); e != nil {
		t.Fatal(e)
	}
}
func TestRoutinePublish(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		if p.Kind == database.SQLite {
			return
		}
		cat, e := s.Catalog(p.ID, schema)
		if e != nil {
			t.Fatal(e)
		}
		if len(cat.Uses) == 0 {
			t.Fatal("missing view dependency", cat.Partial)
		}
		count := 0
		for _, obj := range cat.Items {
			if !strings.HasPrefix(obj.Name, "trial_") || strings.Contains(obj.Name, "_v2") {
				continue
			}
			count++
			def, e := s.Definition(p.ID, schema, obj.Kind, obj.Name, "")
			if e != nil || def.Reason != "" {
				t.Fatal(obj.Name, e, def)
			}
			r := database.Design{Action: "routine", Schema: schema, Table: obj.Name, Column: obj.Kind, Original: def.Text}
			target := obj.Name
			if p.Kind == database.MySQL {
				target += "_v2"
				r.Name = target
			}
			for _, bad := range []string{"DROP TABLE orders", "SELECT 1; DELETE FROM orders", "SELECT $function$", "SELECT 1 /* unsafe */", "RETURN 2; DROP TABLE orders"} {
				r.Body = bad
				if _, e = s.PreviewDesign(p.ID, r); e == nil {
					t.Fatal("unsafe", bad)
				}
			}
			r.Body = "SELECT x + 42"
			if p.Kind == database.MySQL && obj.Kind == "function" {
				r.Body = "RETURN x + 42"
			}
			v, e := s.PreviewDesign(p.ID, r)
			if e != nil {
				t.Fatal(obj.Name, e)
			}
			if s.ApplyDesign(v.Token, "wrong", "") == nil {
				t.Fatal("missing name gate")
			}
			v, e = s.PreviewDesign(p.ID, r)
			if e != nil {
				t.Fatal(e)
			}
			if e = s.ApplyDesign(v.Token, target, ""); e != nil {
				t.Fatal(v.SQL, e)
			}
			if s.ApplyDesign(v.Token, target, "") == nil {
				t.Fatal("replayed")
			}
			after, e := s.Definition(p.ID, schema, obj.Kind, target, "")
			if e != nil || !strings.Contains(after.Text, "42") {
				t.Fatal(after, e)
			}
			if p.Kind == database.MySQL {
				old, _ := s.Definition(p.ID, schema, obj.Kind, obj.Name, "")
				if old.Text != def.Text {
					t.Fatal("modified original")
				}
			} else if _, e = s.PreviewDesign(p.ID, r); e == nil {
				t.Fatal("stale allowed")
			}
		}
		if count != 2 {
			t.Fatal(count)
		}
	})
}
