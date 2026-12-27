package desktop

import (
	"context"
	"errors"
	"testing"
	"time"

	"tablepilot/internal/database"
)

func TestClosedActiveTransferCannotRestart(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	job, err := s.NewExport(p.ID)
	if err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- s.runTransfer(job.Token, false, func(ctx context.Context, _ *transferJob) error {
			close(started)
			<-ctx.Done()
			return ctx.Err()
		})
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("export did not start")
	}
	s.CloseTransfer(job.Token)
	if e := <-done; !errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
	if e := s.runTransfer(job.Token, false, func(context.Context, *transferJob) error {
		t.Error("closed export reached worker")
		return nil
	}); e == nil {
		t.Fatal("closed export was reusable")
	}
	fresh, e := s.NewExport(p.ID)
	if e != nil {
		t.Fatal(e)
	}
	if e = s.runTransfer(fresh.Token, false, func(context.Context, *transferJob) error { return nil }); e != nil {
		t.Fatal(e)
	}
}

func TestQueuedCopyHasNoResume(t *testing.T) {
	s, req, dest := copyFixture(t)
	release, err := s.workload.acquire(t.Context(), &s.workload.maintenance)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	draft, err := s.PreviewArchive(req)
	if err != nil {
		t.Fatal(err)
	}
	id, err := s.BeginCopy(draft.Token, req.Target, dest.Name, true)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.ControlCopy(id, false); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		tasks, err := s.Copies()
		if err != nil || len(tasks) != 1 {
			t.Fatal(tasks, err)
		}
		if tasks[0].State == "已取消" {
			if tasks[0].Rows != 0 {
				t.Fatal(tasks[0])
			}
			if _, e := s.ResumeCopy(id, req.Target, dest.Name); e == nil {
				t.Fatal("queued copy exposed nonexistent checkpoint")
			}
			target, e := s.source(req.To)
			if e != nil {
				t.Fatal(e)
			}
			r, e := target.Browse(t.Context(), req.Namespace, req.Target, database.Page{Size: 20})
			if e != nil || len(r.Rows) != 0 {
				t.Fatal(r, e)
			}
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("queued copy did not stop")
}
