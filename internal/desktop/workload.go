package desktop

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"
)

const (
	foregroundHeadStart = 16 * time.Millisecond
	restoreQuietPeriod  = 100 * time.Millisecond
	restoreBiasPeriod   = 2 * time.Second
	firstQueryGrace     = 8 * time.Second
	deliveryInterval    = 250 * time.Millisecond
)

type workLane struct {
	slot    chan struct{}
	waiting atomic.Int32
}

// Keep one bulk transfer and one maintenance operation eligible at once.
// Ordinary queries use their existing per-connection limit independently.
type workload struct {
	once              sync.Once
	bulk, maintenance workLane
	closed            chan struct{}
	foreground        atomic.Int32
	mu                sync.Mutex
	idle              chan struct{}
	quietUntil        time.Time
	favorUntil        time.Time
	firstQueryUntil   time.Time
	nextDelivery      time.Time
}

func (w *workload) init() {
	w.once.Do(func() {
		w.bulk.slot = make(chan struct{}, 1)
		w.maintenance.slot = make(chan struct{}, 1)
		w.closed = make(chan struct{})
	})
}

func (w *workload) close() {
	w.init()
	close(w.closed)
}

func (w *workload) interactive() func() {
	w.mu.Lock()
	now := time.Now()
	if now.Before(w.firstQueryUntil) {
		// A throttled WebView may resume several seconds before it can send
		// the first SQL request. Start the query's budget at actual dispatch.
		w.favorUntil = now.Add(restoreBiasPeriod)
		w.firstQueryUntil = time.Time{}
	}
	if w.foreground.Add(1) == 1 {
		w.idle = make(chan struct{})
	}
	w.mu.Unlock()
	return func() {
		w.mu.Lock()
		if w.foreground.Add(-1) == 0 {
			close(w.idle)
		}
		w.mu.Unlock()
	}
}

func (w *workload) yield(ctx context.Context, label string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	w.mu.Lock()
	now := time.Now()
	quiet := w.quietUntil.Sub(now)
	favored := now.Before(w.favorUntil)
	active := w.foreground.Load() > 0
	idle := w.idle
	w.mu.Unlock()
	delay := foregroundHeadStart
	if quiet > 0 {
		// Keep this window open even if dispatch of the first query is
		// still pending in the revived WebView.
		delay = quiet
		idle = nil
	} else if !active {
		return nil
	} else if favored {
		delay *= 2
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	waitStart := queryPhaseNow()
	defer func() { recordPhaseYield(label, waitStart) }()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-w.closed:
		return context.Canceled
	case <-idle:
	case <-timer.C:
	}
	return ctx.Err()
}

// Coalesce activation, unhide and deminiaturize notifications. Repeated
// window switching cannot indefinitely postpone background progress.
func (w *workload) preferForegroundAfterRestore() {
	w.init()
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	if now.Before(w.favorUntil) || now.Before(w.firstQueryUntil) {
		return
	}
	w.quietUntil = now.Add(restoreQuietPeriod)
	w.favorUntil = now.Add(restoreBiasPeriod)
	w.firstQueryUntil = now.Add(firstQueryGrace)
}

// A completed query no longer counts as interactive while Wails is handing
// off its result. Keep one short checkpoint window for that handoff, at
// most once per interval and only inside the existing restore budget.
func (w *workload) preferResultDelivery() {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	if !now.Before(w.favorUntil) || now.Before(w.nextDelivery) || now.Before(w.quietUntil) {
		return
	}
	w.quietUntil = now.Add(foregroundHeadStart)
	if w.quietUntil.After(w.favorUntil) {
		w.quietUntil = w.favorUntil
	}
	w.nextDelivery = now.Add(deliveryInterval)
}

// Called by the native window layer after a restore under macOS background
// scheduling. The operation only changes this service's admission policy.
func PreferForegroundAfterRestore(s *Service) {
	s.workload.preferForegroundAfterRestore()
}

func (w *workload) acquire(ctx context.Context, lane *workLane) (func(), error) {
	w.init()
	if lane.waiting.Add(1) > 12 {
		lane.waiting.Add(-1)
		return nil, errors.New("后台队列已满，请稍后重试")
	}
	defer lane.waiting.Add(-1)
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-w.closed:
		return nil, context.Canceled
	case lane.slot <- struct{}{}:
	}
	release := func() { <-lane.slot }
	if err := w.yield(ctx, "admission"); err != nil {
		release()
		return nil, err
	}
	select {
	case <-w.closed:
		release()
		return nil, context.Canceled
	default:
		return release, nil
	}
}

// Callers choose safe boundaries with no shared cache lock or source write
// transaction. Each slice has a work interval even under sustained queries.
// Rate limiting preserves progress even while some queries stay active.
func (w *workload) checkpoint(ctx context.Context) func() error {
	return w.checkpointFor(ctx, "")
}

func (w *workload) checkpointFor(ctx context.Context, label string) func() error {
	w.init()
	var next time.Time
	return func() error {
		select {
		case <-w.closed:
			return context.Canceled
		default:
		}
		if now := time.Now(); !now.Before(next) {
			err := w.yield(ctx, label)
			next = time.Now().Add(foregroundHeadStart)
			return err
		}
		return ctx.Err()
	}
}

// State changes are published under the service lock before the actual
// operation starts. A canceled wait never enters the database or native tool.
func (s *Service) runMaintenance(ctx context.Context, markRunning func(), run func() error) error {
	release, err := s.workload.acquire(ctx, &s.workload.maintenance)
	if err != nil {
		return err
	}
	defer release()
	s.mu.Lock()
	if err := ctx.Err(); err != nil {
		s.mu.Unlock()
		return err
	}
	markRunning()
	s.mu.Unlock()
	return run()
}
