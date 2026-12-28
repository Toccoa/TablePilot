package desktop

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"tablepilot/internal/database"
)

func TestConsolePollCancellationPreservesResult(t *testing.T) {
	s := delayedWindow(t)
	jobCtx, cancel := context.WithCancel(t.Context())
	j := &job{ctx: jobCtx, cancel: cancel, console: true, stopped: make(chan struct{}), results: make(chan database.Batch, 1)}
	s.mu.Lock()
	s.jobs["pending-pull"] = j
	s.mu.Unlock()
	defer s.Cancel("pending-pull")
	pollCtx, stopPoll := context.WithCancel(t.Context())
	stopPoll()
	pending, err := s.PullConsole(pollCtx, "pending-pull", 0)
	if err != nil || pending.Batch != nil || jobCtx.Err() != nil {
		t.Fatal("canceling a pull changed the SQL job", pending, err, jobCtx.Err())
	}
	j.results <- database.Batch{Rows: [][]any{{int64(42)}}}
	ready, err := s.PullConsole(t.Context(), "pending-pull", 0)
	if err != nil || ready.Batch == nil || len(ready.Batch.Rows) != 1 || ready.Batch.Rows[0][0] != int64(42) {
		t.Fatal("next pull lost the unconsumed batch", ready, err)
	}
}

func TestConsoleReplayKeepsBatchOrder(t *testing.T) {
	s := delayedWindow(t)
	tab := "win-b:replay"
	query := strings.Replace(twoBatchQuery, "n<400", "n<650", 1)
	token, err := s.StartConsole("sample", tab, query, false)
	if err != nil {
		t.Fatal(err)
	}
	waitForDelivery(t, s, token)
	for sequence, rows := range []int{500, 150} {
		if _, err := s.PullConsole(t.Context(), token, sequence+1); err == nil {
			t.Fatal("accepted a skipped sequence")
		}
		batch, err := s.PullConsole(t.Context(), token, sequence)
		if err != nil || batch.Batch == nil || len(batch.Batch.Rows) != rows || batch.Batch.Done != (sequence == 1) {
			t.Fatalf("sequence %d: %+v %v", sequence, batch, err)
		}
		for i, row := range batch.Batch.Rows {
			if row[0] != int64(sequence*500+i+1) {
				t.Fatal("row loss or duplication", row[0])
			}
		}
		retry, err := s.PullConsole(t.Context(), token, sequence)
		if err != nil || !reflect.DeepEqual(retry, batch) {
			t.Fatal("retry consumed another batch", err)
		}
	}
	if _, err = s.PullConsole(t.Context(), token, 0); err == nil {
		t.Fatal("acknowledged data still available")
	}
	next, err := s.StartConsole("sample", tab, "SELECT 42", false)
	if err != nil {
		t.Fatal("new query cannot reclaim terminal delivery", err)
	}
	if _, err = s.PullConsole(t.Context(), token, 1); err != errStopped {
		t.Fatal("old token still readable", err)
	}
	CloseWindow(s, "win-b", true)
	if _, err = s.PullConsole(t.Context(), next, 0); err != errStopped {
		t.Fatal("closed window retained terminal data", err)
	}
}

func TestDeliveryConsoleBatches(t *testing.T) {
	s := delayedWindow(t)
	for _, c := range []struct {
		name    string
		sizes   []int
		payload string
	}{
		{"narrow result", []int{400}, "'text'"},
		{"row limit", []int{500, 150}, "'text'"},
		{"wide result", []int{43, 37}, "printf('%012000d', n)"},
	} {
		t.Run(c.name, func(t *testing.T) {
			total := 0
			for _, n := range c.sizes {
				total += n
			}
			query := fmt.Sprintf("WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<%d) SELECT n,%s AS payload FROM s", total, c.payload)
			token, err := s.StartConsole("sample", "win-b:console", query, false)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Cancel(token)
			seen := 0
			for index, expected := range c.sizes {
				batch, err := s.Next(token)
				if err != nil || len(batch.Rows) != expected || batch.Done != (index == len(c.sizes)-1) {
					t.Fatalf("batch %d: %d rows, done=%t, %v", index+1, len(batch.Rows), batch.Done, err)
				}
				encoded := 0
				for _, row := range batch.Rows {
					seen++
					if row[0] != int64(seen) {
						t.Fatalf("row %d out of order: %v", seen, row[0])
					}
					data, err := json.Marshal(row)
					if err != nil {
						t.Fatal(err)
					}
					encoded += len(data)
				}
				if encoded > 512<<10 {
					t.Fatalf("batch exceeds encoded byte budget: %d", encoded)
				}
			}
			if _, err := s.Next(token); err != errStopped {
				t.Fatal("terminal response was not consumed", err)
			}
		})
	}
}

func TestDeliveryDrivers(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, _ string) {
		s.live[p.ID].Profile.Timeout = 1
		if _, err := HoldWindow(s, p.ID, "win-b"); err != nil {
			t.Fatal(err)
		}
		defer CloseWindow(s, "win-b", true)
		tok, err := s.Start(p.ID, "win-b:query", "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<400) SELECT n,'TPB718X' AS stamp FROM s ORDER BY n", false)
		if err != nil {
			t.Fatal(err)
		}
		waitForDelivery(t, s, tok)
		if v := s.Performance(); v.Now.Busy != 0 {
			t.Fatal(v.Now)
		}
		main, err := s.Start(p.ID, "primary", "SELECT 1", false)
		if err != nil {
			t.Fatal(err)
		}
		if b, e := s.Next(main); e != nil || !b.Done || len(b.Rows) != 1 {
			t.Fatal("primary", e)
		}
		time.Sleep(1100 * time.Millisecond)
		for i, want := range []int{250, 150} {
			b, e := s.Next(tok)
			if e != nil || len(b.Rows) != want || b.Done != (i == 1) {
				t.Fatal("child", i, len(b.Rows), e)
			}
			for _, row := range b.Rows {
				if row[1] != "TPB718X" {
					t.Fatal("window mismatch", row)
				}
			}
		}
	})
}

const twoBatchQuery = "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<400) SELECT n,'TPB718X' stamp,'产品-'||(n%23) product,n*0.5 amount FROM s"

func delayedWindow(t *testing.T) *Service {
	t.Helper()
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", false); err != nil {
		t.Fatal(err)
	}
	s.live[p.ID].Profile.Timeout = 1
	if _, err := HoldWindow(s, p.ID, "win-b"); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestDelayedWindowDelivery(t *testing.T) {
	s := delayedWindow(t)
	tok, err := s.Start("sample", "win-b:tab", twoBatchQuery, false)
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Next(tok)
	if err != nil || b.Done || len(b.Rows) != 250 {
		t.Fatal(len(b.Rows), err)
	}
	deadline := time.Now().Add(time.Second)
	for {
		v := s.Performance()
		if len(v.Running) == 0 && v.Now.Busy == 0 {
			t.Logf("worker finished, busy=%d", v.Now.Busy)
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("worker still busy")
		}
		time.Sleep(time.Millisecond)
	}
	other, err := s.Start("sample", "a", "SELECT 42", false)
	if err != nil {
		t.Fatal(err)
	}
	if a, e := s.Next(other); e != nil || !a.Done || len(a.Rows) != 1 {
		t.Fatal(a, e)
	}
	time.Sleep(6250 * time.Millisecond)
	b, err = s.Next(tok)
	if err != nil || !b.Done || len(b.Rows) != 150 || b.Rows[149][1] != "TPB718X" {
		t.Fatal("late second batch", len(b.Rows), err)
	}
}

// Synchronize on publication, not on elapsed wall time.
func waitForDelivery(t *testing.T, s *Service, token string) *job {
	t.Helper()
	end := time.Now().Add(2 * time.Second)
	for time.Now().Before(end) {
		s.mu.Lock()
		j := s.jobs[token]
		ready := j != nil && j.expiry != nil
		s.mu.Unlock()
		if ready {
			return j
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("producer did not publish a terminal delivery")
	return nil
}

func TestDeliveryCleanup(t *testing.T) {
	for _, action := range []string{"cancel", "window", "expiry", "ack", "shutdown"} {
		t.Run(action, func(t *testing.T) {
			s := delayedWindow(t)
			tok, err := s.StartCached("sample", "win-b:test", twoBatchQuery)
			if err != nil {
				t.Fatal(err)
			}
			j := waitForDelivery(t, s, tok)
			<-j.ctx.Done()
			if v := s.Performance(); v.Now.Busy != 0 {
				t.Fatal(v.Now)
			}
			want := errStopped
			switch action {
			case "cancel":
				s.Cancel(tok)
			case "window":
				CloseWindow(s, "win-b", true)
			case "shutdown":
				Shutdown(s)
			case "expiry":
				want = errDeliveryExpired
				j.expiry.Reset(time.Millisecond)
			case "ack":
				b, e := s.Next(tok)
				if e != nil || !b.Done {
					t.Fatal(b, e)
				}
				if p, e := s.CachePage(tok, 1); e != nil || p.Total != 400 {
					t.Fatal(p.Total, e)
				}
				s.Cancel(tok)
			}
			select {
			case <-j.stopped:
			case <-time.After(time.Second):
				t.Fatal("job not removed")
			}
			if _, e := s.Next(tok); e != want {
				t.Fatal("unexpected token state", e)
			}
			if _, e := s.CachePage(tok, 0); e == nil {
				t.Fatal("orphaned cache")
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			if len(s.jobs)+len(s.caches) != 0 {
				t.Fatal("unreleased resources")
			}
		})
	}
}

func TestDeliveryExecutionDeadline(t *testing.T) {
	s := delayedWindow(t)
	slow, e := s.Start("sample", "win-b:long", "SELECT COUNT(*) FROM orders a CROSS JOIN orders b CROSS JOIN orders c CROSS JOIN orders d CROSS JOIN orders e", false)
	if e != nil {
		t.Fatal(e)
	}
	blocked, e := s.Start("sample", "main", "SELECT a.id FROM orders a CROSS JOIN orders b LIMIT 2000", false)
	if e != nil {
		t.Fatal(e)
	}
	small, e := s.Start("sample", "win-b:small", twoBatchQuery, false)
	if e != nil {
		t.Fatal(e)
	}
	bad, e := s.Start("sample", "bad", "SELECT * FROM missing_delivery_table", false)
	if e != nil {
		t.Fatal(e)
	}
	waitForDelivery(t, s, small)
	waitForDelivery(t, s, bad)
	if _, e := s.Next(slow); e != errExecutionTimeout {
		t.Fatal("active SQL", e)
	}
	time.Sleep(100 * time.Millisecond)
	if b, e := s.Next(blocked); e != errExecutionTimeout || len(b.Rows) != 0 {
		t.Fatal("blocked producer", len(b.Rows), e)
	}
	if _, e := s.Next(bad); e == nil || !strings.Contains(e.Error(), "missing_delivery_table") {
		t.Fatal("lost SQL error", e)
	}
	for i, want := range []int{250, 150} {
		if b, e := s.Next(small); e != nil || len(b.Rows) != want || b.Done != (i == 1) {
			t.Fatal("delayed first read", len(b.Rows), e)
		}
	}
	if v := s.Performance(); v.Now.Busy != 0 {
		t.Fatal(v.Now)
	}
}

func TestDeliveryCloseRace(t *testing.T) {
	s := delayedWindow(t)
	for i := 0; i < 32; i++ {
		tok, e := s.Start("sample", "win-b:race", twoBatchQuery, false)
		if e != nil {
			t.Fatal(e)
		}
		waitForDelivery(t, s, tok)
		done := make(chan struct{})
		go func() { defer close(done); s.Cancel(tok) }()
		if b, e := s.Next(tok); e == nil && (len(b.Rows) != 250 || b.Done) {
			t.Fatal("corrupt delivery")
		}
		<-done
		if _, e := s.Next(tok); e == nil {
			t.Fatal("result escaped cancellation")
		}
	}
}

// Reproduce the archived WebKit suspension interval on a virtual clock.
// This uses the real SQLite worker, not a multi-minute desktop workload.
func TestDeliverySuspendedView(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		s, err := newFixtureService(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer Shutdown(s)
		if _, err = s.Connect("sample", "", false); err != nil {
			t.Fatal(err)
		}
		if _, err = HoldWindow(s, "sample", "win-b"); err != nil {
			t.Fatal(err)
		}
		tok, err := s.Start("sample", "win-b:718", strings.Replace(twoBatchQuery, "n<400", "n<900", 1), false)
		if err != nil {
			t.Fatal(err)
		}
		stale, err := s.Start("sample", "other", "SELECT 1", false)
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		time.Sleep(196282 * time.Millisecond)
		if v := s.Performance(); v.Now.Busy != 0 || len(v.Running) != 0 {
			t.Fatal("connection held while view suspended", v.Now)
		}
		total := 0
		for i := 0; i < 4; i++ {
			b, e := s.Next(tok)
			if e != nil || b.Done != (i == 3) {
				t.Fatal(i, e)
			}
			for _, r := range b.Rows {
				total++
				if r[0] != int64(total) || r[1] != "TPB718X" {
					t.Fatal("row order or label", r)
				}
			}
		}
		if total != 900 {
			t.Fatal(total)
		}
		time.Sleep(104 * time.Second)
		synctest.Wait()
		if _, e := s.Next(stale); e != errDeliveryExpired {
			t.Fatal("abandoned result retained", e)
		}
		if _, e := s.Next(tok); e != errStopped {
			t.Fatal("acknowledged result expired twice", e)
		}
	})
}
