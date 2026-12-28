package main

import (
	"errors"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"tablepilot/internal/desktop"
)

type WindowSeed struct {
	Connection desktop.Connection `json:"connection"`
	SQL        string             `json:"sql"`
}

// macOS keeps its window controls while the client area extends behind them.
var workspaceChrome = application.MacWindow{TitleBar: application.MacTitleBarHidden}

type queryView struct {
	seed    WindowSeed
	win     *application.WebviewWindow
	closing atomic.Bool
}
type QueryWindows struct {
	app     *application.App
	service *desktop.Service
	mu      sync.Mutex
	views   map[string]*queryView
	dirty   string
}

func (q *QueryWindows) Open(id, text, slot string) (string, error) {
	if len(text) > 1<<20 {
		return "", errors.New("独立窗口最多复制 1 MiB 脚本")
	}
	key := "win-" + uuid.NewString()
	if slot == "" {
		slot = key
	} else if _, err := uuid.Parse(strings.TrimPrefix(slot, "win-")); err != nil || !strings.HasPrefix(slot, "win-") {
		return "", errors.New("工作区窗口标识无效")
	}
	c, err := desktop.HoldWindow(q.service, id, key)
	if err != nil {
		return "", err
	}
	v := &queryView{seed: WindowSeed{Connection: c, SQL: text}}
	q.mu.Lock()
	q.views[key] = v
	q.mu.Unlock()
	w := q.app.Window.NewWithOptions(application.WebviewWindowOptions{Name: key, Title: "TablePilot  ·  " + c.Profile.Name + "  /  " + c.Profile.Env, Width: 1180, Height: 800, MinWidth: 940, MinHeight: 620, URL: "/?queryWindow=" + key + "&slot=" + slot, Mac: workspaceChrome})
	watchWindowRestore(w, q.service)
	w.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		ok := v.closing.Swap(false)
		if tab := desktop.CloseWindow(q.service, key, ok); tab != "" {
			e.Cancel()
			w.EmitEvent("edit-close-blocked", tab)
			return
		}
		if !ok {
			e.Cancel()
			w.EmitEvent("confirm-window-close", key)
			return
		}
		q.mu.Lock()
		delete(q.views, key)
		q.mu.Unlock()
	})
	q.mu.Lock()
	v.win = w
	q.mu.Unlock()
	return key, nil
}
func (q *QueryWindows) Seed(key string) (WindowSeed, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if v := q.views[key]; v != nil {
		seed := v.seed
		v.seed.SQL = ""
		return seed, nil
	}
	return WindowSeed{}, errors.New("查询窗口已失效")
}
func (q *QueryWindows) Finish(key string) error {
	q.mu.Lock()
	v := q.views[key]
	if v == nil || v.win == nil {
		q.mu.Unlock()
		return errors.New("未找到窗口")
	}
	w := v.win
	q.mu.Unlock()
	if desktop.CloseWindow(q.service, key, false) != "" {
		return errors.New("请先处理事务并退出写入模式")
	}
	v.closing.Store(true)
	w.Close()
	return nil
}
func (q *QueryWindows) FileGuard(tab string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.dirty = tab
}
func (q *QueryWindows) pendingFile() string {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.dirty
}
func (q *QueryWindows) pending() bool {
	q.mu.Lock()
	for _, v := range q.views {
		w := v.win
		q.mu.Unlock()
		if w != nil {
			go func() { w.Show(); w.Focus(); w.Close() }()
		}
		return true
	}
	q.mu.Unlock()
	return false
}
