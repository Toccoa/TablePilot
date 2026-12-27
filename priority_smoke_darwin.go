//go:build smoke

package main

import (
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"golang.org/x/sys/unix"
	"tablepilot/internal/desktop"
)

func readProcessPriority() (int, error) {
	return unix.Getpriority(unix.PRIO_DARWIN_PROCESS, os.Getpid())
}

// The pressure helper is already running. These calls target only this smoke
// binary's PID, and are excluded from all production builds.
func (p *Probe) PriorityLower() (int64, error) {
	if !p.PriorityEnabled() {
		return 0, fmt.Errorf("priority test disabled")
	}
	if p.PhaseMode() != "" {
		// Complete Cocoa's hide transition before applying the background
		// policy. The policy remains in effect across unhide and all queries.
		return time.Now().UnixMilli(), nil
	}
	return p.setProbePriority()
}

func (p *Probe) setProbePriority() (int64, error) {
	policy, expected := unix.PRIO_DARWIN_BG, 1
	if p.PhaseMode() == "normal" {
		policy, expected = 0, 0
	}
	if err := unix.Setpriority(unix.PRIO_DARWIN_PROCESS, os.Getpid(), policy); err != nil {
		return 0, err
	}
	value, err := readProcessPriority()
	// Darwin accepts PRIO_DARWIN_BG in setpriority and reports the
	// resulting background flag as 1 in getpriority.
	if err != nil || value != expected {
		return 0, fmt.Errorf("background priority readback: %d %v", value, err)
	}
	stamp := time.Now().UnixMilli()
	fmt.Printf("Priority lowered %d value=%d\n", stamp, value)
	return stamp, nil
}

func (p *Probe) PriorityRestore(job string, began int64) (int64, error) {
	if !p.PriorityEnabled() {
		return 0, fmt.Errorf("priority test disabled")
	}
	deadline := time.Now().Add(4 * time.Second)
	for p.service.TransferProgress(job) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	rows := p.service.TransferProgress(job)
	if rows == 0 || rows >= 10000000 {
		return 0, fmt.Errorf("export was not active in background: %d rows", rows)
	}
	fmt.Printf("Priority export active rows=%d at=%d\n", rows, time.Now().UnixMilli())
	hidden, shown := make(chan time.Time, 1), make(chan time.Time, 1)
	record := func(ch chan time.Time) func(*application.ApplicationEvent) {
		return func(*application.ApplicationEvent) {
			select {
			case ch <- time.Now():
			default:
			}
		}
	}
	defer p.app.Event.OnApplicationEvent(events.Mac.ApplicationDidHide, record(hidden))()
	restore := func(event *application.ApplicationEvent) {
		record(shown)(event)
		if p.PhaseMode() != "" && p.phaseUnhidden.CompareAndSwap(0, time.Now().UnixMilli()) {
			close(p.phaseRestore)
		}
	}
	defer p.app.Event.OnApplicationEvent(events.Mac.ApplicationDidUnhide, restore)()
	var requested atomic.Bool
	if p.PhaseMode() != "" {
		defer p.app.Event.OnApplicationEvent(events.Mac.ApplicationDidBecomeActive, func(event *application.ApplicationEvent) {
			if requested.Load() {
				restore(event)
			}
		})()
	}
	application.InvokeSync(p.app.Hide)
	showRequested := false
	defer func() {
		if !showRequested {
			application.InvokeSync(p.app.Show)
		}
	}()
	select {
	case at := <-hidden:
		fmt.Println("Priority app hidden", at.UnixMilli())
	case <-time.After(2 * time.Second):
		return 0, fmt.Errorf("no hide notification")
	}
	if p.PhaseMode() != "" {
		if _, err := p.setProbePriority(); err != nil {
			return 0, err
		}
	}
	// Cancel before foreground resource restoration. The export must unwind
	// and remove its unpublished file before anyone can retry.
	rows = p.service.TransferProgress(job)
	if rows >= 10000000 {
		return 0, fmt.Errorf("export completed before cancel")
	}
	p.service.CloseTransfer(job)
	fmt.Printf("Priority cancel requested rows=%d at=%d\n", rows, time.Now().UnixMilli())
	time.Sleep(time.Until(time.UnixMilli(began).Add(3500 * time.Millisecond)))
	requested.Store(true)
	application.InvokeSync(func() {
		p.app.Show()
		if p.PhaseMode() != "" {
			for _, w := range p.app.Window.GetAll() {
				if !strings.HasPrefix(w.Name(), "win-") {
					w.Focus()
				}
			}
		}
	})
	showRequested = true
	select {
	case at := <-shown:
		fmt.Println("Priority app unhidden", at.UnixMilli())
	case <-time.After(2 * time.Second):
		return 0, fmt.Errorf("no unhide notification")
	}
	value, err := readProcessPriority()
	if err != nil {
		return 0, err
	}
	fmt.Printf("Priority after activation value=%d\n", value)
	expected := 1
	if p.PhaseMode() == "normal" {
		expected = 0
	}
	if value != expected {
		return 0, fmt.Errorf("expected background policy through activation")
	}
	if expected == 1 {
		deadline = time.Now().Add(500 * time.Millisecond)
		for !desktop.SmokeRecentForegroundRestore(p.service) && time.Now().Before(deadline) {
			time.Sleep(time.Millisecond)
		}
		if !desktop.SmokeRecentForegroundRestore(p.service) {
			return 0, fmt.Errorf("native restore did not enable foreground preference")
		}
	}
	for _, w := range p.app.Window.GetAll() {
		if !strings.HasPrefix(w.Name(), "win-") {
			w.Focus()
		}
	}
	stamp := time.Now().UnixMilli()
	fmt.Printf("Priority restored under background policy %d value=%d\n", stamp, value)
	return stamp, nil
}

func (p *Probe) PriorityChildLowComplete() { close(p.lowDone) }
func (p *Probe) PriorityAwaitClear() error { return awaitMixed(p.priorityCleared) }

func (p *Probe) PriorityClear() (int64, error) {
	if !p.PriorityEnabled() {
		return 0, fmt.Errorf("priority test disabled")
	}
	if err := awaitMixed(p.lowDone); err != nil {
		return 0, err
	}
	value, err := readProcessPriority()
	if err != nil || value != 1 {
		return 0, fmt.Errorf("background query policy readback: %d %v", value, err)
	}
	if err := unix.Setpriority(unix.PRIO_DARWIN_PROCESS, os.Getpid(), 0); err != nil {
		return 0, err
	}
	value, err = readProcessPriority()
	if err != nil || value != 0 {
		return 0, fmt.Errorf("ordinary priority readback: %d %v", value, err)
	}
	stamp := time.Now().UnixMilli()
	fmt.Printf("Priority cleared %d value=%d\n", stamp, value)
	close(p.priorityCleared)
	return stamp, nil
}

func (p *Probe) PriorityCheckDiscard() error {
	dir := os.Getenv("TP_MIXED_DIR")
	if !p.PriorityEnabled() || dir == "" {
		return fmt.Errorf("priority test disabled")
	}
	items, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range items {
		if entry.Name() == "export.csv" || strings.HasPrefix(entry.Name(), ".tablepilot-") {
			return fmt.Errorf("canceled export left %s", entry.Name())
		}
	}
	fmt.Println("Priority cancelled export absent", time.Now().UnixMilli())
	return nil
}
