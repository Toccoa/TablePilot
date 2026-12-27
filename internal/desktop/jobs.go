package desktop

import (
	"context"
	"errors"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"tablepilot/internal/database"
)

type delivery struct {
	batch database.Batch
	err   error
}
type job struct {
	id, tab string
	results chan database.Batch
	ctx     context.Context
	cancel  context.CancelFunc
	stopped chan struct{}
	reading atomic.Bool
	phase   *queryPhase
	// Protected by Service.mu. A non-nil timer means the producer has
	// released its transaction and published a terminal delivery.
	expiry       *time.Timer
	final        delivery
	console      bool
	nextSequence int
	lastBatch    delivery
}

// Four streamed batches plus the terminal batch. Each batch is limited by
// the database reader to 250 rows (500 for the console) and 512 KiB of encoded row data.
const queryDeliverySlots = 4

var (
	errExecutionTimeout = errors.New("查询超时，未确认服务端状态")
	errDeliveryExpired  = errors.New("查询已结束，结果保留期已过，请重新执行")
	errStopped          = errors.New("任务已停止或过期")
)

// Retain only a bounded number of opaque IDs and fixed reasons, never data.
type jobExpiry struct {
	token  string
	reason error
}

// Caller owns Service.mu and removes each job exactly once.
func (s *Service) removeJob(token string, j *job) {
	delete(s.jobs, token)
	if j.expiry != nil {
		j.expiry.Stop()
	}
	j.cancel()
	close(j.stopped)
}

func (s *Service) expireJob(token string, j *job, reason error) {
	s.removeJob(token, j)
	s.dropCache(token)
	s.expired[s.expiredNext] = jobExpiry{token, reason}
	s.expiredNext = (s.expiredNext + 1) % len(s.expired)
}

func (s *Service) missingJob(token string) error {
	for _, item := range s.expired {
		if item.token == token && item.reason != nil {
			return item.reason
		}
	}
	return errStopped
}

func (s *Service) Statement(id, text string, cursor int) (string, error) {
	src, err := s.source(id)
	if err != nil {
		return "", err
	}
	return database.Statement(src.Profile.Kind, text, cursor)
}

func (s *Service) Start(id, tab, text string, explain bool) (string, error) {
	return s.start(id, tab, text, queryOptions{explain: explain})
}

func (s *Service) StartConsole(id, tab, text string, explain bool) (string, error) {
	return s.start(id, tab, text, queryOptions{explain: explain, console: true})
}

type queryOptions struct {
	explain, large, extended, console bool
}

func (s *Service) start(id, tab, text string, opts queryOptions) (string, error) {
	enter := queryPhaseNow()
	s.mu.Lock()
	defer s.mu.Unlock()
	src := s.live[id]
	if src == nil || s.closed {
		return "", errors.New("连接已断开")
	}
	if tab == "" || !s.validTab(id, tab) {
		return "", errors.New("缺少标签标识")
	}
	count := 0
	for token, j := range s.jobs {
		if j.tab == tab {
			if j.id == id && j.nextSequence > 0 && (j.lastBatch.batch.Done || j.lastBatch.err != nil) {
				// Starting another query acknowledges the previous tab's
				// terminal batch if its separate acknowledgement was lost.
				s.removeJob(token, j)
				continue
			}
			return "", errors.New("该标签已有查询在运行")
		}
		if j.id == id {
			count++
		}
	}
	if count >= 6 {
		return "", errors.New("该连接已有 6 个查询运行中")
	}
	token := uuid.NewString()
	var cache *resultFile
	if opts.large {
		if len(s.caches) >= 3 {
			return "", errors.New("最多同时保留 3 份缓存，请先释放旧结果")
		}
		var err error
		cache, err = newResultFile(id, tab)
		if err != nil {
			return "", err
		}
		if s.caches == nil {
			s.caches = map[string]*resultFile{}
		}
		cache.extended = opts.extended
		if opts.extended {
			cache.pages = make([]diskPage, 0, 40000)
		}
		s.caches[token] = cache
	}
	timeout := time.Duration(src.Profile.Timeout) * time.Second
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	j := &job{id: id, tab: tab, ctx: ctx, cancel: cancel, results: make(chan database.Batch, queryDeliverySlots), stopped: make(chan struct{}), phase: newQueryPhase(enter, opts.large), console: opts.console}
	s.jobs[token] = j
	stopDeadline := context.AfterFunc(ctx, func() {
		if ctx.Err() != context.DeadlineExceeded {
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.jobs[token] == j && j.expiry == nil {
			s.expireJob(token, j, errExecutionTimeout)
		}
	})
	// Do not use the short-lived Wails call context as a query lifetime.
	go func() {
		j.phase.worker()
		rows := 0
		var final database.Batch
		send := func(b database.Batch) error {
			rows += len(b.Rows) + b.PackedCount
			if b.Done {
				final = b
				return nil
			}
			select {
			case j.results <- b:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		var err error
		kind := "查询"
		if opts.large {
			kind = "查询与缓存"
		} else if opts.explain {
			kind = "执行计划"
		}
		timer := s.perf.begin(kind, src)
		defer func() { timer.finish(rows, err) }()
		if opts.large {
			release, admission := s.workload.acquire(ctx, &s.workload.bulk)
			if admission != nil {
				err = admission
			} else {
				defer release()
				push := func(b database.Batch) error { rows += len(b.Rows) + b.PackedCount; return cache.append(b) }
				if opts.extended {
					err = src.RunExtended(ctx, text, push)
				} else {
					err = src.RunLarge(ctx, text, push)
				}
				final.Done = true
			}
		} else {
			run := src.Run
			if opts.console {
				run = src.RunConsole
			}
			finish := s.workload.interactive()
			j.phase.sqlStart()
			err = run(ctx, text, opts.explain, send)
			j.phase.sqlDone()
			finish()
		}

		// Run has closed rows and released the transaction. Stop the SQL
		// deadline before waiting for the registry lock to publish the outcome.
		stopDeadline()
		cancel()
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.jobs[token] != j {
			if err == nil {
				err = ctx.Err()
			}
			return
		}
		if ctx.Err() == context.DeadlineExceeded {
			err = ctx.Err()
			s.expireJob(token, j, errExecutionTimeout)
			return
		}
		if err != nil {
			s.dropCache(token)
			final = database.Batch{}
		} else if cache != nil {
			cache.mu.Lock()
			cache.expiry = time.AfterFunc(20*time.Minute, func() { s.Cancel(token) })
			cache.mu.Unlock()
		}
		j.final = delivery{batch: final, err: err}
		j.expiry = time.AfterFunc(max(5*time.Minute, timeout+5*time.Second), func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.jobs[token] == j {
				s.expireJob(token, j, errDeliveryExpired)
			}
		})
		j.phase.ready()
		close(j.results)
	}()
	return token, nil
}

func (s *Service) Next(token string) (database.Batch, error) {
	batch, err := s.next(context.Background(), token, -1)
	if err != nil {
		return database.Batch{}, err
	}
	return *batch, nil
}

type ConsolePull struct {
	Batch *database.Batch `json:"batch"`
}

// PullConsole can replay the last batch until the reader advances the sequence.
// A polling deadline never cancels SQL, and delivered batches remain replayable.
func (s *Service) PullConsole(ctx context.Context, token string, sequence int) (ConsolePull, error) {
	if sequence < 0 {
		return ConsolePull{}, errors.New("无效的查询结果批次")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	batch, err := s.next(ctx, token, sequence)
	return ConsolePull{Batch: batch}, err
}

func (s *Service) next(ctx context.Context, token string, sequence int) (*database.Batch, error) {
	pull := beginPullPhase()
	s.mu.Lock()
	j := s.jobs[token]
	if j == nil {
		err := s.missingJob(token)
		s.mu.Unlock()
		return nil, err
	}
	if sequence >= 0 {
		if j.console && j.nextSequence > 0 && sequence == j.nextSequence-1 {
			last := j.lastBatch
			s.mu.Unlock()
			return &last.batch, last.err
		}
		if !j.console || sequence != j.nextSequence || j.lastBatch.batch.Done || j.lastBatch.err != nil {
			s.mu.Unlock()
			return nil, errors.New("无效的查询结果批次")
		}
	} else if j.nextSequence > 0 {
		s.mu.Unlock()
		return nil, errors.New("此查询按批次序号读取")
	}
	if !j.reading.CompareAndSwap(false, true) {
		s.mu.Unlock()
		if sequence >= 0 {
			return nil, nil
		}
		return nil, errors.New("正在读取此结果")
	}
	s.mu.Unlock()
	defer j.reading.Store(false)
	var b database.Batch
	var streaming bool
	pull.waiting()
	select {
	case b, streaming = <-j.results:
	case <-j.stopped:
	case <-ctx.Done():
		return nil, nil
	}
	pull.unblocked()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.jobs[token] != j {
		return nil, s.missingJob(token)
	}
	if j.expiry == nil && j.ctx.Err() == context.DeadlineExceeded {
		s.expireJob(token, j, errExecutionTimeout)
		return nil, errExecutionTimeout
	}
	if streaming {
		if sequence >= 0 {
			j.lastBatch = delivery{batch: b}
			j.nextSequence++
		}
		j.phase.pulled(pull, 1)
		return &b, nil
	}
	final := j.final
	if sequence >= 0 {
		j.lastBatch = final
		j.nextSequence++
	} else {
		s.removeJob(token, j)
	}
	if j.final.err == nil && len(j.final.batch.Rows) != 0 {
		s.workload.preferResultDelivery()
	}
	j.phase.pulled(pull, 1)
	j.phase.delivered(token)
	return &final.batch, final.err
}

func (s *Service) Cancel(token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if j := s.jobs[token]; j != nil {
		s.removeJob(token, j)
	}
	s.dropCache(token)
}

func (s *Service) Script(id, text string, manual bool) ([]database.ScriptPart, error) {
	src, err := s.source(id)
	if err != nil {
		return nil, err
	}
	return database.SplitScript(src.Profile.Kind, text, manual)
}
