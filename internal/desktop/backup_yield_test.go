package desktop

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"tablepilot/internal/database"
)

func TestSQLiteBackupCheckpointCancel(t *testing.T) {
	s, p := sample(t, t.TempDir())
	db, err := sql.Open("sqlite", database.SQLiteURI(p.DB, false))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec("CREATE TABLE fixture (id INTEGER PRIMARY KEY, data BLOB); WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n<600) INSERT INTO fixture SELECT n, randomblob(4096) FROM r")
	if closeErr := db.Close(); closeErr != nil || err != nil {
		t.Fatal(err, closeErr)
	}
	if _, err = s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	src, err := s.source(p.ID)
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "fixture.sqlite")
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	paused := make(chan struct{})
	ended := make(chan error, 1)
	go func() {
		calls := 0
		ended <- sqliteCopyContext(ctx, src, path, func() error {
			calls++
			if calls == 2 {
				close(paused)
				<-ctx.Done()
				return ctx.Err()
			}
			return ctx.Err()
		})
	}()
	select {
	case <-paused:
	case <-ctx.Done():
		t.Fatal("backup did not reach a step boundary")
	}
	res, err := s.Browse(p.ID, "main", "fixture", database.Page{Size: 20})
	if err != nil || len(res.Rows) != 20 {
		t.Fatal("foreground read failed during the backup wait", err)
	}
	cancel()
	if err := <-ended; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	items, err := os.ReadDir(dir)
	if err != nil || len(items) != 0 {
		t.Fatal("canceled backup left output", items, err)
	}
	if err := s.backupSQLite(src, "测试备份", path); err != nil {
		t.Fatal(err)
	}
	result, err := sql.Open("sqlite", database.SQLiteURI(path, true))
	if err != nil {
		t.Fatal(err)
	}
	defer result.Close()
	var rows int
	if err := result.QueryRow("SELECT count(*) FROM fixture").Scan(&rows); err != nil || rows != 600 {
		t.Fatal(rows, err)
	}
}
