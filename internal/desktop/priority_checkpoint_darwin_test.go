//go:build tailprobe && cgo

package desktop

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	"golang.org/x/sys/unix"
	"tablepilot/internal/database"
)

// Run only against the synthetic source and target. Stop immediately after a
// committed batch and persist exactly that confirmed checkpoint.
func TestPriorityCheckpoint(t *testing.T) {
	if os.Getenv("TP_PRIORITY_CHECKPOINT") != "1" {
		t.Skip("bounded priority recovery")
	}
	s, req, target := copyFixture(t)
	draft, err := s.PreviewArchive(req)
	if err != nil {
		t.Fatal(err)
	}
	src, err := s.source(req.From)
	if err != nil {
		t.Fatal(err)
	}
	dst, err := s.source(req.To)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 14*time.Second)
	defer cancel()
	stop := pressureStart(t, "cpu", nil)
	defer stop()
	if os.Getenv("TP_PRIORITY_DOUBLE") == "1" {
		stopSecond := pressureStart(t, "cpu", nil)
		defer stopSecond()
	}
	setTestBackground(t, true)
	defer setTestBackground(t, false)
	start := time.Now()
	spec := database.CopySpec{Schema: req.Schema, Table: req.Table, Namespace: req.Namespace, Target: req.Target, Expected: draft.Report}
	checkpoint := marker{View: CopyStatus{ID: "priority-resume", Name: target.Name, Table: req.Target, Blocks: true, Total: draft.Report.Rows}, Request: req, Expected: draft.Report}
	err = src.CopyBlocks(ctx, dst, spec, 0, func(committed int) error {
		checkpoint.View.Rows = committed
		if err := s.saveMark(checkpoint); err != nil {
			return err
		}
		cancel()
		return nil
	})
	if !errors.Is(err, context.Canceled) || checkpoint.View.Rows != 1000 {
		t.Fatal(checkpoint.View.Rows, err)
	}
	verifyPriorityCopy(t, target.DB, 1000)
	fmt.Printf("Priority copy cancelled rows=%d wallMS=%d\n", checkpoint.View.Rows, time.Since(start).Milliseconds())
	if os.Getenv("TP_PRIORITY_DOUBLE") != "1" {
		setTestBackground(t, false)
	} else if value, err := unix.Getpriority(unix.PRIO_DARWIN_PROCESS, os.Getpid()); err != nil || value != 1 {
		t.Fatalf("resume priority: %d, %v", value, err)
	} else {
		fmt.Printf("Priority copy resume policy=%d\n", value)
	}
	if _, err = s.ResumeCopy(checkpoint.View.ID, req.Target, target.Name); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		rows, e := s.Copies()
		if e != nil || len(rows) != 1 {
			t.Fatal(rows, e)
		}
		switch rows[0].State {
		case "完成":
			if rows[0].Rows != 3001 {
				t.Fatal(rows)
			}
			var markers int
			err = s.state.QueryRow("SELECT count(*) FROM checkpoints WHERE id=?", checkpoint.View.ID).Scan(&markers)
			if err != nil || markers != 0 {
				t.Fatal(markers, err)
			}
			verifyPriorityCopy(t, target.DB, 3001)
			fmt.Printf("Priority copy resumed rows=%d wallMS=%d\n", rows[0].Rows, time.Since(start).Milliseconds())
			return
		case "停止", "暂停", "已取消":
			t.Fatal(rows[0])
		}
		time.Sleep(8 * time.Millisecond)
	}
	t.Fatal("checkpoint resume did not finish")
}

func verifyPriorityCopy(t *testing.T, file string, expected int) {
	t.Helper()
	db, err := sql.Open("sqlite", database.SQLiteURI(file, true))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var total, matching int
	err = db.QueryRow(`SELECT count(*), count(CASE WHEN id BETWEEN 1 AND ? AND title = 'item-' || id THEN 1 END) FROM entries`, expected).Scan(&total, &matching)
	if err != nil || total != expected || matching != expected {
		t.Fatalf("expected %d persisted rows: got %d, %d matching, %v", expected, total, matching, err)
	}
}
