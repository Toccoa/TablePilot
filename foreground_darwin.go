package main

import (
	"os"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"golang.org/x/sys/unix"
	"tablepilot/internal/desktop"
)

func prioritizeRestoredView(service *desktop.Service) {
	priority, err := unix.Getpriority(unix.PRIO_DARWIN_PROCESS, os.Getpid())
	if err == nil && priority == 1 {
		desktop.PreferForegroundAfterRestore(service)
	}
}

func watchApplicationRestore(app *application.App, service *desktop.Service) {
	for _, event := range []events.ApplicationEventType{events.Mac.ApplicationDidBecomeActive, events.Mac.ApplicationDidUnhide} {
		app.Event.OnApplicationEvent(event, func(*application.ApplicationEvent) {
			prioritizeRestoredView(service)
		})
	}
}

func watchWindowRestore(window *application.WebviewWindow, service *desktop.Service) {
	window.OnWindowEvent(events.Common.WindowUnMinimise, func(*application.WindowEvent) {
		prioritizeRestoredView(service)
	})
}
