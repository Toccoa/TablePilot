package main

import (
	"embed"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"log"
	"log/slog"
	"os"
	"path/filepath"
	"tablepilot/internal/desktop"
)

//go:embed all:frontend/dist
var assets embed.FS

var configRoot = os.UserConfigDir
var openWorkspace = desktop.New
var setupTestWindow func(*application.App, *desktop.Service)

func main() {
	base, err := configRoot()
	if err != nil {
		log.Fatal(err)
	}
	if len(os.Args) == 2 && os.Args[1] == "--backup-tick" {
		if err = desktop.RunBackupTick(filepath.Join(base, "TablePilot")); err != nil {
			log.Fatal(err)
		}
		return
	}
	service, err := openWorkspace(filepath.Join(base, "TablePilot"))
	if err != nil {
		log.Fatal(err)
	}
	var window *application.WebviewWindow
	queries := &QueryWindows{service: service, views: map[string]*queryView{}}
	canClose := func() bool {
		if queries.pending() {
			return false
		}
		tab := desktop.EditingTab(service)
		if tab != "" && window != nil {
			window.EmitEvent("edit-close-blocked", tab)
		}
		if tab == "" && window != nil {
			if file := queries.pendingFile(); file != "" {
				window.EmitEvent("file-close-blocked", file)
				return false
			}
		}
		return tab == ""
	}
	app := application.New(application.Options{
		Name:        "TablePilot",
		Description: "TablePilot 数据库工作台",
		LogLevel:    slog.LevelError,
		Services:    []application.Service{application.NewService(service)},
		Assets:      application.AssetOptions{Handler: application.BundledAssetFileServer(assets), DisableLogging: true},
		Mac:         application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true},
		ShouldQuit:  canClose,
		OnShutdown:  func() { desktop.Shutdown(service) },
	})
	queries.app = app
	watchApplicationRestore(app, service)
	app.RegisterService(application.NewService(queries))
	if setupTestWindow != nil {
		setupTestWindow(app, service)
	}
	window = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title: "TablePilot", Width: 1400, Height: 900, MinWidth: 1024, MinHeight: 680, URL: "/", Mac: workspaceChrome,
	})
	watchWindowRestore(window, service)
	window.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if !canClose() {
			e.Cancel()
		}
	})
	if err = app.Run(); err != nil {
		log.Fatal(err)
	}
}
