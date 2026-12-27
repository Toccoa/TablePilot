package desktop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"
)

func TestWorkloadAdmission(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var w workload
		ctx := context.Background()
		bulk, err := w.acquire(ctx, &w.bulk)
		if err != nil {
			t.Fatal(err)
		}
		maintenance, err := w.acquire(ctx, &w.maintenance)
		if err != nil {
			t.Fatal(err)
		}
		finishQuery := w.interactive()
		wait, cancel := context.WithCancel(ctx)
		queued := make(chan error, 1)
		go func() { _, e := w.acquire(wait, &w.bulk); queued <- e }()
		synctest.Wait()
		if w.bulk.waiting.Load() != 1 {
			t.Fatal("second bulk did not queue")
		}
		cancel()
		if e := <-queued; !errors.Is(e, context.Canceled) {
			t.Fatal(e)
		}
		finishQuery()
		bulk()
		maintenance()
		w.close()
		if _, e := w.acquire(ctx, &w.maintenance); !errors.Is(e, context.Canceled) {
			t.Fatal("closed scheduler accepted work", e)
		}
	})
}

func TestWorkloadHeadStart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var w workload
		ctx := context.Background()
		checkpoint := w.checkpoint(ctx)
		endQuery := w.interactive()
		start := time.Now()
		if err := checkpoint(); err != nil {
			t.Fatal(err)
		}
		if time.Since(start) != foregroundHeadStart {
			t.Fatal("long query starved exporter")
		}
		go func() { time.Sleep(foregroundHeadStart + time.Millisecond); endQuery() }()
		time.Sleep(foregroundHeadStart)
		start = time.Now()
		if err := checkpoint(); err != nil {
			t.Fatal(err)
		}
		if time.Since(start) != time.Millisecond {
			t.Fatal("export did not resume after query")
		}
	})
}

func TestQueuedRehearsalCancel(t *testing.T) {
	s, p := sample(t, t.TempDir())
	release, err := s.workload.acquire(t.Context(), &s.workload.maintenance)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	id, err := s.startDrill(p.DB)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := s.NativeTasks()
	if err != nil || len(rows) != 1 || rows[0].ID != id || rows[0].State != "排队中" {
		t.Fatal(rows, err)
	}
	if err = s.ControlNative(id, false); err != nil {
		t.Fatal(err)
	}
	s.workersWaitForTest(t, id)
	rows, err = s.NativeTasks()
	if err != nil || len(rows) != 1 || rows[0].State != "已取消" || rows[0].Bytes != 0 {
		t.Fatal(rows, err)
	}
}

func (s *Service) workersWaitForTest(t *testing.T, id string) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		active := s.tools[id].stop != nil
		s.mu.Unlock()
		if !active {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("canceled queued task did not exit")
}

func TestQueuedSortReleased(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	token, err := s.StartCached(p.ID, "cache", "SELECT id FROM orders")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Next(token); err != nil {
		t.Fatal(err)
	}
	release, err := s.workload.acquire(t.Context(), &s.workload.bulk)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	done := make(chan error, 1)
	go func() {
		_, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: 0})
		done <- e
	}()
	deadline := time.Now().Add(time.Second)
	for s.workload.bulk.waiting.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if s.workload.bulk.waiting.Load() != 1 {
		t.Fatal("sort did not queue")
	}
	s.Cancel(token)
	select {
	case e := <-done:
		if !errors.Is(e, context.Canceled) {
			t.Fatal(e)
		}
	case <-time.After(time.Second):
		t.Fatal("released cache still holds a position in the queue")
	}
}

func TestQueuedExportReleased(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	token, err := s.StartCached(p.ID, "cache-export", "SELECT id FROM orders")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Next(token); err != nil {
		t.Fatal(err)
	}
	job, err := s.NewExport(p.ID)
	if err != nil {
		t.Fatal(err)
	}
	page, err := s.CachePage(token, 0)
	if err != nil {
		t.Fatal(err)
	}
	release, err := s.workload.acquire(t.Context(), &s.workload.bulk)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	path := filepath.Join(t.TempDir(), "queued.csv")
	original := chooseOutput
	chooseOutput = func(string, string) (string, error) { return path, nil }
	defer func() { chooseOutput = original }()
	done := make(chan error, 1)
	go func() {
		_, e := s.ExportCached(job.Token, token, "CSV", page.Total)
		done <- e
	}()
	deadline := time.Now().Add(time.Second)
	for s.workload.bulk.waiting.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if s.workload.bulk.waiting.Load() != 1 {
		t.Fatal("export did not queue")
	}
	s.Cancel(token)
	select {
	case e := <-done:
		if !errors.Is(e, context.Canceled) {
			t.Fatal(e)
		}
	case <-time.After(time.Second):
		t.Fatal("released cache left export waiting")
	}
	if _, err = os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("queued export published output", err)
	}
}

func TestRestoredForegroundBudget(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var w workload
		w.preferForegroundAfterRestore()
		start := time.Now()
		go func() {
			time.Sleep(restoreQuietPeriod / 2)
			w.preferForegroundAfterRestore()
		}()
		checkpoint := w.checkpoint(t.Context())
		if err := checkpoint(); err != nil || time.Since(start) != restoreQuietPeriod {
			t.Fatal("quiet period must be bounded and coalesced", err, time.Since(start))
		}

		finishQuery := w.interactive()
		defer finishQuery()
		// A backup or export continues across the interval before it yields again.
		start = time.Now()
		if err := checkpoint(); err != nil || time.Since(start) != 0 {
			t.Fatal("consecutive checkpoint consumed the work interval", err)
		}
		time.Sleep(foregroundHeadStart)
		start = time.Now()
		if err := checkpoint(); err != nil || time.Since(start) != 2*foregroundHeadStart {
			t.Fatal("extended handoff exceeded its budget", err, time.Since(start))
		}
		time.Sleep(restoreBiasPeriod)
		ctx, cancel := context.WithCancel(t.Context())
		w.preferForegroundAfterRestore()
		go func() {
			time.Sleep(time.Millisecond)
			cancel()
		}()
		start = time.Now()
		if err := w.checkpoint(ctx)(); !errors.Is(err, context.Canceled) || time.Since(start) != time.Millisecond {
			t.Fatal("cancel waited through the quiet period", err)
		}
	})
}

func TestRestoredForegroundWaitsForDelayedDispatch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var w workload
		w.preferForegroundAfterRestore()
		checkpoint := w.checkpoint(t.Context())
		time.Sleep(3 * time.Second)
		start := time.Now()
		if err := checkpoint(); err != nil || time.Since(start) != 0 {
			t.Fatal("waiting for WebView delayed an idle backup", err)
		}
		time.Sleep(foregroundHeadStart)
		done := w.interactive()
		start = time.Now()
		if err := checkpoint(); err != nil || time.Since(start) != 2*foregroundHeadStart {
			t.Fatal("first delayed query lost its foreground budget", err)
		}
		done()
		time.Sleep(restoreBiasPeriod + time.Millisecond)
		start = time.Now()
		done = w.interactive()
		defer done()
		if err := checkpoint(); err != nil || time.Since(start) != foregroundHeadStart {
			t.Fatal("a second query unexpectedly renewed the restore budget", err)
		}
	})
}

func TestRestoredDeliveryDoesNotExtendBudget(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var w workload
		w.preferForegroundAfterRestore()
		time.Sleep(restoreQuietPeriod)
		finished := w.interactive()
		finished()
		originalBudget := w.favorUntil
		w.preferResultDelivery()
		start := time.Now()
		if err := w.checkpoint(t.Context())(); err != nil || time.Since(start) != foregroundHeadStart {
			t.Fatal("terminal result did not get a checkpoint handoff", err, time.Since(start))
		}
		w.preferResultDelivery()
		start = time.Now()
		if err := w.checkpoint(t.Context())(); err != nil || time.Since(start) != 0 {
			t.Fatal("consecutive results delayed the next background slice", err, time.Since(start))
		}
		time.Sleep(time.Until(originalBudget) - time.Millisecond)
		w.preferResultDelivery()
		start = time.Now()
		if err := w.checkpoint(t.Context())(); err != nil || time.Since(start) != time.Millisecond {
			t.Fatal("result handoff exceeded the restore budget", err, time.Since(start))
		}
		w.preferResultDelivery()
		start = time.Now()
		if err := w.checkpoint(t.Context())(); err != nil || time.Since(start) != 0 {
			t.Fatal("expired restore budget was renewed", err, time.Since(start))
		}
	})
}
