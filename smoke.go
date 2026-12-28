//go:build smoke

package main

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"tablepilot/internal/backuptrace"
	"tablepilot/internal/database"
	"tablepilot/internal/desktop"
	"time"
)

// Only linked with the smoke tag. Keep the test window away from user data.
type Probe struct {
	app                         *application.App
	service                     *desktop.Service
	ready, start, done, cpuDone chan struct{}
	phaseRestore                chan struct{}
	phaseUnhidden               atomic.Int64
	lowDone, priorityCleared    chan struct{}
	mixedToken                  string
	mixedWorkDone               chan struct{}
	mixedOverlapDone            chan struct{}
	mixedWorkErr                error
	mixedLastQuery              [2]chan struct{}
	mixedRecorded               [2]atomic.Int32
	mixedCPUTriggers            []func() error
}

func (p *Probe) FixtureDB() (string, error) {
	f, e := os.CreateTemp("", "tablepilot-preview-*.sqlite")
	if e != nil {
		return "", e
	}
	path := f.Name()
	f.Close()
	db, e := sql.Open("sqlite", path)
	if e != nil {
		return "", e
	}
	defer db.Close()
	_, e = db.Exec("CREATE TABLE orders(id INTEGER PRIMARY KEY,product TEXT);")
	return path, e
}
func (p *Probe) Password() string {
	if os.Getenv("TABLEPILOT_ISOLATED_WRITE_TEST") != "1" {
		return ""
	}
	return os.Getenv("TABLEPILOT_QA_PASSWORD")
}
func (p *Probe) Stage() string { return os.Getenv("TABLEPILOT_SMOKE_STAGE") }
func (p *Probe) Pause(ms int) {
	if ms > 0 && ms <= 1000 {
		time.Sleep(time.Duration(ms) * time.Millisecond)
	}
}
func (p *Probe) Step(step string) { fmt.Println("Smoke step", step) }
func (p *Probe) Done(report string) {
	fmt.Println(report)
	if report != "Native smoke passed" {
		fmt.Println("Smoke failure timestamp", time.Now().UnixMilli())
		os.Exit(1)
	}
	go p.app.Quit()
}

var soakDeadline time.Time

func (p *Probe) Deadline() int64 { return soakDeadline.UnixMilli() }
func init() {
	configRoot = func() (string, error) { return os.MkdirTemp("", "tablepilot-smoke-") }
	if os.Getenv("TABLEPILOT_SMOKE_STAGE") != "blank" {
		openWorkspace = desktop.NewSmoke
	}
	setupTestWindow = func(a *application.App, service *desktop.Service) {
		p := &Probe{app: a, service: service, ready: make(chan struct{}), start: make(chan struct{}), done: make(chan struct{}), cpuDone: make(chan struct{}), lowDone: make(chan struct{}), priorityCleared: make(chan struct{}), phaseRestore: make(chan struct{}), mixedWorkDone: make(chan struct{})}
		p.mixedLastQuery = [2]chan struct{}{make(chan struct{}), make(chan struct{})}
		p.mixedOverlapDone = make(chan struct{})
		a.RegisterService(application.NewService(p))
		timeout := 100 * time.Second
		if os.Getenv("TABLEPILOT_SMOKE_STAGE") == "longevity" {
			secs, _ := strconv.Atoi(os.Getenv("TP_DESKTOP_SECONDS"))
			if secs < 10 || secs > 86400 {
				panic("invalid test duration")
			}
			soakDeadline = time.Now().Add(time.Duration(secs) * time.Second)
			timeout += time.Duration(secs) * time.Second
		}
		time.AfterFunc(timeout, func() { fmt.Println("Native smoke timed out"); os.Exit(1) })
		if p.Stage() == "mixed" {
			if err := p.prepareMixedCache(); err != nil {
				p.Done("Mixed preparation failed: " + err.Error())
			}
		}
	}
}

func (p *Probe) WindowCount() int { return len(p.app.Window.GetAll()) }

// Delay only the smoke reader. Wall time must advance even when WebKit
// suspends the secondary view and stops resolving bridge callbacks.
func (p *Probe) DelayDelivery(key string) {
	if p.Stage() != "delivery" || !strings.HasPrefix(key, "win-") {
		return
	}
	for _, w := range p.app.Window.GetAll() {
		if w.Name() == key {
			w.Minimise()
			time.Sleep(500 * time.Millisecond)
			fmt.Println("Background delivery minimized", w.IsMinimised(), time.Now().UnixMilli())
			time.Sleep(36500 * time.Millisecond)
			w.UnMinimise()
			fmt.Println("Wake delayed reader", time.Now().UnixMilli())
			w.Show()
			w.Focus()
			return
		}
	}
}

func (p *Probe) BackgroundApplication() (int64, error) {
	if p.Stage() != "delivery" || p.WindowCount() != 1 {
		return 0, fmt.Errorf("expected a single smoke-test window")
	}
	hidden, displayed := make(chan time.Time, 1), make(chan time.Time, 1)
	record := func(ch chan time.Time) func(*application.ApplicationEvent) {
		return func(*application.ApplicationEvent) {
			select {
			case ch <- time.Now():
			default:
			}
		}
	}
	defer p.app.Event.OnApplicationEvent(events.Mac.ApplicationDidHide, record(hidden))()
	defer p.app.Event.OnApplicationEvent(events.Mac.ApplicationDidUnhide, record(displayed))()
	application.InvokeSync(p.app.Hide)
	select {
	case stamp := <-hidden:
		fmt.Println("Application hidden", stamp.UnixMilli())
	case <-time.After(3 * time.Second):
		application.InvokeSync(p.app.Show)
		return 0, fmt.Errorf("missing macOS application hide notification")
	}
	time.Sleep(5 * time.Second)
	application.InvokeSync(p.app.Show)
	var restored time.Time
	select {
	case restored = <-displayed:
		fmt.Println("Application unhidden", restored.UnixMilli())
	case <-time.After(3 * time.Second):
		return 0, fmt.Errorf("missing macOS application unhide notification")
	}
	for _, w := range p.app.Window.GetAll() {
		w.Focus()
	}
	return restored.UnixMilli(), nil
}

func (p *Probe) mixedFixture() error {
	dir := os.Getenv("TP_MIXED_DIR")
	if p.Stage() != "mixed" || dir == "" {
		return fmt.Errorf("missing mixed test directory")
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, "rehearsal.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	_, err = db.Exec("CREATE TABLE payload (id INTEGER PRIMARY KEY, content BLOB NOT NULL); WITH RECURSIVE q(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM q WHERE n<50000) INSERT INTO payload SELECT n,zeroblob(4096) FROM q")
	return err
}
func (p *Probe) MixedState() []int { return desktop.SmokeWorkload(p.service) }

func (p *Probe) MixedCacheToken() string { return p.mixedToken }

func (p *Probe) prepareMixedCache() error {
	if err := p.mixedFixture(); err != nil {
		return err
	}
	if _, err := p.service.Connect("sample", "", false); err != nil {
		return err
	}
	const query = "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<10000001) SELECT n,n*0.5 AS amount,'产品-'||(n%100) AS label,CASE WHEN n%3=0 THEN NULL ELSE n%2 END AS flag,'2026-12-24' AS stamp FROM s"
	token, err := p.service.StartExtended("sample", "mixed-cache", query)
	if err != nil {
		return err
	}
	if _, err = p.service.Next(token); err != nil {
		return err
	}
	page, err := p.service.FilterCache(token, desktop.CacheFilter{Sort: 1, Desc: true, Column: -1, Second: -1})
	if err != nil {
		return err
	}
	if page.Total != 10000000 {
		return fmt.Errorf("unexpected cache size: %d", page.Total)
	}
	p.mixedToken = token
	return nil
}

func (p *Probe) MixedWindows() {
	if p.PhaseMode() != "" {
		application.InvokeSync(p.app.Show)
	}
	for _, w := range p.app.Window.GetAll() {
		x := 0
		if strings.HasPrefix(w.Name(), "win-") {
			x = 750
		}
		w.SetPosition(x, 50)
	}
}

func (p *Probe) MixedReady()               { close(p.ready) }
func (p *Probe) MixedStart() error         { return awaitMixed(p.start) }
func (p *Probe) MixedComplete()            { close(p.done) }
func (p *Probe) MixedAwaitChild() error    { return awaitMixed(p.ready) }
func (p *Probe) MixedAwaitComplete() error { return awaitMixed(p.done) }
func awaitMixed(ch <-chan struct{}) error {
	select {
	case <-ch:
		return nil
	case <-time.After(14 * time.Second):
		return fmt.Errorf("mixed test synchronization timed out")
	}
}
func (p *Probe) MixedLaunch(job, token string, total int) {
	for _, trigger := range p.mixedCPUTriggers {
		if err := trigger(); err != nil {
			p.Done("Mixed CPU trigger failed: " + err.Error())
			return
		}
	}
	backup := make(chan error, 1)
	go func() { backup <- p.mixedBackup() }()
	go func() {
		defer close(p.mixedWorkDone)
		rows, err := p.service.ExportCached(job, token, "CSV", total)
		backupErr := <-backup
		if err != nil {
			p.mixedWorkErr = err
		} else if rows != total {
			p.mixedWorkErr = fmt.Errorf("incorrect export: %d of %d rows", rows, total)
		} else {
			p.mixedWorkErr = backupErr
		}
	}()
	close(p.start)
	if p.PhaseMode() != "" {
		go p.finishMixedPhases()
	}
	go func() {
		ticker := time.NewTicker(time.Millisecond)
		defer ticker.Stop()
		stop := time.After(9 * time.Second)
		queriesDone := p.done
		if p.PhaseMode() != "" {
			queriesDone = p.mixedLastQuery[1]
		}
		var both, all, intensity int
		defer func() {
			fmt.Printf("Mixed overlap samples bulk+maintenance=%d withQuery=%d withTwoQueries=%d\n", both, all, intensity)
			close(p.mixedOverlapDone)
		}()
		for {
			select {
			case <-stop:
				return
			case <-queriesDone:
				return
			case <-ticker.C:
				v := p.MixedState()
				if v[1] > 0 && v[2] > 0 {
					both++
					if v[0] > 0 {
						all++
					}
					if v[0] > 1 {
						intensity++
					}
				}
			}
		}
	}()
}

func (p *Probe) finishMixedPhases() {
	timer := time.NewTimer(40 * time.Second)
	defer timer.Stop()
	for _, done := range []<-chan struct{}{p.mixedLastQuery[0], p.mixedLastQuery[1], p.mixedOverlapDone, p.mixedWorkDone, p.cpuDone} {
		select {
		case <-done:
		case <-timer.C:
			p.Done("Mixed phases did not complete")
			return
		}
	}
	if p.mixedWorkErr != nil {
		p.Done("Mixed work failed: " + p.mixedWorkErr.Error())
		return
	}
	waits, err := json.Marshal(desktop.SmokePhaseWaits())
	if err != nil {
		p.Done("Mixed phase waits failed: " + err.Error())
		return
	}
	p.Step("phase-yields " + string(waits))
	p.Step("mixed export and backup completed")
	// The interactive quit guard asks each secondary window for confirmation.
	// This synthetic run owns both windows and has verified their final results.
	desktop.Shutdown(p.service)
	fmt.Println("Native smoke passed")
	os.Exit(0)
}

func (p *Probe) MixedWorkCompleted() (bool, error) {
	select {
	case <-p.mixedWorkDone:
		return true, p.mixedWorkErr
	default:
		return false, nil
	}
}

func (p *Probe) MixedCPUCompleted() bool {
	if os.Getenv("TP_MIXED_CPU_TEST") == "" {
		return true
	}
	select {
	case <-p.cpuDone:
		return true
	default:
		return false
	}
}

func (p *Probe) MixedCPU() error {
	path := os.Getenv("TP_MIXED_CPU_TEST")
	if p.Stage() != "mixed" || path == "" {
		return nil
	}
	count := 1
	if p.PriorityEnabled() {
		count = 2
	}
	results := make([]<-chan error, 0, count)
	for i := 0; i < count; i++ {
		finished, trigger, err := startMixedCPU(path)
		if err != nil {
			return err
		}
		results = append(results, finished)
		if trigger != nil {
			p.mixedCPUTriggers = append(p.mixedCPUTriggers, trigger)
		}
	}
	go func() {
		for _, done := range results {
			if err := <-done; err != nil {
				fmt.Println("Mixed system pressure failed", err)
				return
			}
		}
		close(p.cpuDone)
	}()
	return nil
}

func startMixedCPU(path string) (<-chan error, func() error, error) {
	caseName := "focused"
	parentLimit, childLimit := 16*time.Second, "-test.timeout=15s"
	if os.Getenv("TP_MIXED_PHASES") != "" {
		caseName = "fixed"
		parentLimit, childLimit = 22*time.Second, "-test.timeout=21s"
	}
	gated := caseName == "fixed" && os.Getenv("TP_PRESSURE_ALIGN") == "1"
	if gated {
		parentLimit, childLimit = 45*time.Second, "-test.timeout=40s"
	}
	ctx, cancel := context.WithTimeout(context.Background(), parentLimit)
	cmd := exec.CommandContext(ctx, path, "-test.run=^TestTailStressor$", "-test.v", childLimit)
	cmd.Env = append(os.Environ(), "TP_STRESSOR=cpu", "TP_PRESSURE_CASE="+caseName)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, nil, err
	}
	if err = cmd.Start(); err != nil {
		cancel()
		return nil, nil, err
	}
	finished := make(chan error, 1)
	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		if scanner.Text() == "READY" {
			go func() {
				defer cancel()
				defer stdin.Close()
				for scanner.Scan() {
					if strings.HasPrefix(scanner.Text(), "load=") {
						fmt.Println("Mixed system pressure", scanner.Text())
					}
				}
				finished <- cmd.Wait()
			}()
			var trigger func() error
			if gated {
				trigger = func() error {
					_, err := stdin.Write([]byte("g"))
					return err
				}
			}
			return finished, trigger, nil
		}
	}
	cancel()
	_ = cmd.Wait()
	return nil, nil, fmt.Errorf("short CPU pressure did not start")
}
func (p *Probe) mixedBackup() error {
	dir := os.Getenv("TP_MIXED_DIR")
	if p.Stage() != "mixed" || dir == "" {
		return fmt.Errorf("missing mixed test directory")
	}
	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	ctx, spans := backuptrace.WithTrace(ctx)
	path := filepath.Join(dir, "backup.sqlite")
	if err := desktop.SmokeBackup(ctx, p.service, filepath.Join(dir, "rehearsal.sqlite"), path); err != nil {
		return err
	}
	db, err := sql.Open("sqlite", database.SQLiteURI(path, true))
	if err != nil {
		return err
	}
	defer db.Close()
	var count int
	var integrity string
	counted := backuptrace.Measure(ctx, "rowCount")
	err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM payload").Scan(&count)
	counted()
	if err != nil || count != 50000 {
		return fmt.Errorf("backup row verification: %d, %v", count, err)
	}
	checked := backuptrace.Measure(ctx, "quickCheck")
	err = db.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&integrity)
	checked()
	if err != nil || integrity != "ok" {
		return fmt.Errorf("backup integrity verification: %q, %v", integrity, err)
	}
	fmt.Printf("Mixed backup verified rows=%d wallMS=%d\n", count, time.Since(start).Milliseconds())
	if p.PhaseMode() != "" {
		timing, err := json.Marshal(spans)
		if err != nil {
			return err
		}
		fmt.Printf("Mixed backup phases %s\n", timing)
	}
	return nil
}

func (p *Probe) PriorityEnabled() bool {
	return p.Stage() == "mixed" && os.Getenv("TP_MIXED_PRIORITY") == "1"
}

func (p *Probe) PriorityLightQuery() bool {
	return p.PhaseMode() != "" || p.PriorityEnabled() && os.Getenv("TP_MIXED_LIGHT_QUERY") == "1"
}

func (p *Probe) PhaseMode() string {
	if p.Stage() != "mixed" {
		return ""
	}
	return os.Getenv("TP_MIXED_PHASES")
}

func (p *Probe) DropThirdReply() bool { return os.Getenv("TP_DROP_THIRD") == "1" }
func (p *Probe) PhaseViewReady() (int64, error) {
	if err := awaitMixed(p.phaseRestore); err != nil {
		return 0, err
	}
	return p.phaseUnhidden.Load(), nil
}
func (p *Probe) MixedQueryResult(raw, result string) error {
	var timing map[string]any
	if err := json.Unmarshal([]byte(raw), &timing); err != nil {
		return err
	}
	token, _ := timing["token"].(string)
	phase, ok := desktop.SmokeQueryPhase(token)
	if !ok {
		return fmt.Errorf("missing query timing")
	}
	delete(timing, "token")
	timing["server"] = phase
	data, err := json.Marshal(timing)
	if err != nil {
		return err
	}
	p.Step("query-phase " + string(data))
	p.Step(result)
	index := 0
	if timing["side"] == "B" {
		index = 1
	}
	if p.mixedRecorded[index].Add(1) == 4 {
		close(p.mixedLastQuery[index])
	}
	return nil
}
