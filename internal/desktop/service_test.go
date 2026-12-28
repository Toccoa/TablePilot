package desktop

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tablepilot/internal/database"
)

func sample(t *testing.T, dir string) (*Service, database.Profile) {
	t.Helper()
	s, err := newFixtureService(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { Shutdown(s) })
	list, err := s.Profiles()
	if err != nil || len(list) == 0 || list[0].ID != "sample" {
		t.Fatalf("initial profiles: %v %v", list, err)
	}
	return s, list[0]
}

func TestProfileLifecycle(t *testing.T) {
	dir := t.TempDir()
	s, p := sample(t, dir)
	invalid := p
	invalid.DB = s.statePath
	if _, err := s.Test(invalid, ""); err == nil {
		t.Fatal("internal catalog exposed")
	}
	invalid.DB = filepath.Join(dir, "missing.db")
	if _, err := s.Create(invalid, ""); err == nil {
		t.Fatal("missing file opened")
	}
	if _, err := os.Stat(invalid.DB); !os.IsNotExist(err) {
		t.Fatal("missing file created")
	}
	p.Name = "第二个连接"
	const secret = "session-password-for-tests-only"
	if _, err := s.Test(p, secret); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.Profiles(); len(list) != 1 {
		t.Fatal("test should not save")
	}
	c, err := s.Create(p, secret)
	if err != nil || c.Profile.ID == p.ID || c.Version == "" {
		t.Fatal(c, err)
	}
	id := c.Profile.ID
	Shutdown(s)
	raw, err := os.ReadFile(s.statePath)
	if err != nil || bytes.Contains(raw, []byte(secret)) {
		t.Fatal("local profile storage", err)
	}
	s, _ = sample(t, dir)
	if list, err := s.Profiles(); err != nil || len(list) != 2 || list[1].Name != p.Name {
		t.Fatal(list, err)
	}
	if _, err := s.Objects(id); err == nil {
		t.Fatal("unexpected automatic connection")
	}
	if _, err := s.Connect(id, "", true); err != nil {
		t.Fatal(err)
	}
	if cols, err := s.Columns(id, "main", "orders"); err != nil || len(cols) != 6 {
		t.Fatal(cols, err)
	}
	if err := s.Remove(id); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Connect(id, "", true); err == nil {
		t.Fatal("removed profile still active")
	}
	if err := s.Remove("sample"); err != nil {
		t.Fatal(err)
	}
	Shutdown(s)
	if _, err := os.Stat(p.DB); err != nil {
		t.Fatal("removing profile removed target", err)
	}
	reopened, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer Shutdown(reopened)
	if list, err := reopened.Profiles(); err != nil || len(list) != 0 {
		t.Fatal("profiles reappeared", list, err)
	}
}

func TestQueryDelivery(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", false); err != nil {
		t.Fatal(err)
	}
	token, err := s.Start(p.ID, "a", "SELECT a.id FROM orders a CROSS JOIN orders b LIMIT 751", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Start(p.ID, "a", "SELECT 1", false); err == nil {
		t.Fatal("concurrent reuse of tab")
	}
	rows, batches := 0, 0
	for {
		result, err := s.Next(token)
		if err != nil {
			t.Fatal(err)
		}
		rows += len(result.Rows)
		batches++
		if result.Done {
			break
		}
	}
	if rows != 751 || batches != 4 {
		t.Fatalf("rows=%d batches=%d", rows, batches)
	}
	if _, err := s.Next(token); err == nil {
		t.Fatal("finished token reused")
	}
	token, err = s.Start(p.ID, "a", "DELETE FROM orders", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Next(token); err == nil || !strings.Contains(err.Error(), "只读") {
		t.Fatal("expected guard error", err)
	}
	token, err = s.Start(p.ID, "a", "SELECT COUNT(*) FROM orders", true)
	if err != nil {
		t.Fatal(err)
	}
	if result, err := s.Next(token); err != nil || !result.Done || len(result.Rows) == 0 {
		t.Fatal(result, err)
	}
}

func TestCancelAndDisconnect(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", false); err != nil {
		t.Fatal(err)
	}
	const long = "SELECT COUNT(*) FROM orders a CROSS JOIN orders b CROSS JOIN orders c CROSS JOIN orders d CROSS JOIN orders e"
	token, err := s.Start(p.ID, "busy", long, false)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := s.Next(token); done <- err }()
	other, err := s.Start(p.ID, "other", "SELECT 42", false)
	if err != nil {
		t.Fatal(err)
	}
	if b, err := s.Next(other); err != nil || !b.Done || len(b.Rows) != 1 || b.Rows[0][0] != int64(42) {
		t.Fatal(b, err)
	}
	s.Cancel(token)
	select {
	case e := <-done:
		if e == nil {
			t.Fatal("cancel reported success")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("cancellation stalled")
	}
	token, err = s.Start(p.ID, "busy", long, false)
	if err != nil {
		t.Fatal(err)
	}
	s.Disconnect(p.ID)
	if _, err := s.Next(token); err == nil {
		t.Fatal("result after disconnect")
	}
	if _, err := s.Start(p.ID, "other", "SELECT 42", false); err == nil {
		t.Fatal("query after disconnect")
	}
	if _, err := s.Connect(p.ID, "", false); err != nil {
		t.Fatal(err)
	}
}

func TestRemoteProfile(t *testing.T) {
	password := os.Getenv("TABLEPILOT_QA_PASSWORD")
	if password == "" {
		t.Skip("isolated test servers not requested")
	}
	dir := t.TempDir()
	s, _ := sample(t, dir)
	for _, p := range []database.Profile{
		{Name: "MySQL", Kind: database.MySQL, Host: "127.0.0.1", Port: 58462, DB: "tablepilot", User: "tablepilot", Timeout: 8},
		{Name: "PG", Kind: database.Postgres, Host: "127.0.0.1", Port: 58463, DB: "postgres", User: "tablepilot", Timeout: 8},
	} {
		p.TLS = true
		if _, err := s.Test(p, password); err == nil {
			t.Fatal("test fixture should not have a trusted TLS endpoint")
		}
		p.TLS = false
		c, err := s.Create(p, password)
		if err != nil {
			t.Fatal(err)
		}
		s.Disconnect(c.Profile.ID)
		if _, err := s.Connect(c.Profile.ID, password+"-invalid", false); err == nil || strings.Contains(err.Error(), password) {
			t.Fatal("authentication or redaction failure")
		}
		if _, err = s.Connect(c.Profile.ID, password, false); err != nil {
			t.Fatal(err)
		}
		token, err := s.Start(c.Profile.ID, p.Name, "SELECT product FROM orders", false)
		if err != nil {
			t.Fatal(err)
		}
		b, err := s.Next(token)
		if err != nil || len(b.Rows) != 1 || b.Rows[0][0] != "中文" {
			t.Fatal(err)
		}
	}
	Shutdown(s)
	raw, err := os.ReadFile(s.statePath)
	if err != nil || bytes.Contains(raw, []byte(password)) {
		t.Fatal("credential in catalog or read failure")
	}
}
