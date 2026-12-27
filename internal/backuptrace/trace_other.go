//go:build !smoke

package backuptrace

import "context"

func Measure(context.Context, string) func() { return func() {} }
