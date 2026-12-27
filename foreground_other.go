//go:build !darwin

package main

import (
	"github.com/wailsapp/wails/v3/pkg/application"
	"tablepilot/internal/desktop"
)

func watchApplicationRestore(*application.App, *desktop.Service)      {}
func watchWindowRestore(*application.WebviewWindow, *desktop.Service) {}
