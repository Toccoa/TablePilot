package desktop

import (
	_ "embed"
	"os"
	"path/filepath"
	"testing"
)

//go:embed sample.sql
var sampleSQL string

func newFixtureService(dir string) (*Service, error) {
	s, err := New(dir)
	if err != nil {
		return nil, err
	}
	if err = seedFixture(s, dir, sampleSQL); err != nil {
		Shutdown(s)
		return nil, err
	}
	return s, nil
}

func TestCatalogStartsEmptyAndPreservesExistingConnections(t *testing.T) {
	dir := t.TempDir()
	check := func(want int) {
		t.Helper()
		s, err := New(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer Shutdown(s)
		profiles, err := s.Profiles()
		if err != nil || len(profiles) != want {
			t.Fatalf("profiles = %v, %v; want %d", profiles, err, want)
		}
		if want == 1 {
			p := profiles[0]
			if p.ID != "sample" || p.DB != filepath.Join(dir, "orders.sqlite") {
				t.Fatalf("existing connection changed: %+v", p)
			}
			if _, err := s.Objects(p.ID); err == nil {
				t.Fatal("existing connection was automatically opened")
			}
		}
	}
	check(0)
	check(0)
	file := filepath.Join(dir, "orders.sqlite")
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("unexpected first-launch fixture file: %v", err)
	}
	s, err := newFixtureService(dir)
	if err != nil {
		t.Fatal(err)
	}
	Shutdown(s)
	check(1)
	if _, err = os.Stat(file); err != nil {
		t.Fatalf("existing database was removed: %v", err)
	}
}
