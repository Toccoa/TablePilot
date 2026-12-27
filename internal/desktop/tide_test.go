package desktop

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestRewriteRollback(t *testing.T) {
	s, _ := sample(t, t.TempDir())
	dir := t.TempDir()
	key, e := s.grantDir(dir)
	if e != nil {
		t.Fatal(e)
	}
	save := func(name, text string) {
		if e := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); e != nil {
			t.Fatal(e)
		}
	}
	check := func(name, text string) {
		if b, e := os.ReadFile(filepath.Join(dir, name)); e != nil || string(b) != text {
			t.Fatal(e, string(b))
		}
	}
	raw := "\ufeffSELECT one\r\nFROM x"
	save("a.sql", raw)
	save("b.sql", "SELECT one")
	batch := []RewriteFile{{File: "a.sql", Before: "SELECT one\nFROM x", Text: "SELECT two\nFROM x"}, {File: "b.sql", Before: "SELECT one", Text: "SELECT two"}}
	for _, bad := range []string{"../b.sql", ".b.sql", "b.txt"} {
		if _, e = s.replaceScripts(dir, key, "", "1", []RewriteFile{{File: bad, Text: "SELECT 2"}}); e == nil {
			t.Fatal(bad)
		}
	}
	if _, e = s.replaceScripts(t.TempDir(), key, "", "2", batch); e == nil {
		t.Fatal("directory")
	}
	save("b.sql", "changed")
	if _, e = s.replaceScripts(dir, key, "", "2", batch); e == nil {
		t.Fatal("stale")
	}
	check("a.sql", raw)
	save("b.sql", "SELECT one")
	id, e := s.replaceScripts(dir, key, "", "2", batch)
	if e != nil {
		t.Fatal(e)
	}
	if list, e := s.RewriteHistory(key); e != nil || len(list) != 1 || len(list[0].Names) != 2 || list[0].Names[0] != "a.sql" {
		t.Fatal(list, e)
	}
	check("a.sql", "\ufeffSELECT two\r\nFROM x")
	save("b.sql", "edited")
	if _, e = s.replaceScripts(dir, key, id, "2", nil); e == nil {
		t.Fatal("clobber")
	}
	check("a.sql", "\ufeffSELECT two\r\nFROM x")
	save("b.sql", "SELECT two")
	if _, e = s.replaceScripts(dir, key, id, "2", nil); e != nil {
		t.Fatal(e)
	}
	check("a.sql", raw)
	check("b.sql", "SELECT one")
	if list, e := s.RewriteHistory(key); e != nil || len(list) != 0 {
		t.Fatal(list, e)
	}
}

func TestArchivePolicy(t *testing.T) {
	s, _ := sample(t, t.TempDir())
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	if _, e := s.state.Exec("INSERT INTO schedules VALUES('sample','','','',24,0,'');INSERT INTO backup_policy VALUES('sample','g',0,3)"); e != nil {
		t.Fatal(e)
	}
	file := func(i int) string { return filepath.Join(dir, fmt.Sprint(i)+".dump") }
	for i := 0; i < 6; i++ {
		if e := os.WriteFile(file(i), []byte("test"), 0600); e != nil {
			t.Fatal(e)
		}
		if i == 0 {
			continue
		}
		digest, _ := fingerprint(file(i))
		if e := s.retain("sample", "g", file(i), digest); e != nil {
			t.Fatal(e)
		}
		if i == 1 {
			os.WriteFile(file(i), []byte("modified"), 0600)
		}
	}
	for _, i := range []int{0, 1, 3, 4, 5} {
		if _, e := os.Stat(file(i)); e != nil {
			t.Fatal(e)
		}
	}
	if _, e := os.Stat(file(2)); !os.IsNotExist(e) {
		t.Fatal("not archived")
	}
	if b, e := os.ReadFile(filepath.Join(dir, "TablePilot-Archive", "2.dump")); e != nil || string(b) != "test" {
		t.Fatal(e)
	}
	if e := s.ControlNative("sample", true); e != nil {
		t.Fatal(e)
	}
	var n int
	if e := s.state.QueryRow("SELECT count(*) FROM automatic_files").Scan(&n); e != nil || n != 0 {
		t.Fatal(e, n)
	}
}
