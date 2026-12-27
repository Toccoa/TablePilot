//go:build smoke

package backuptrace

import (
	"context"
	"time"
)

type key struct{}

type Span struct {
	Calls int
	US    int64
	MaxUS int64
}

func WithTrace(ctx context.Context) (context.Context, map[string]Span) {
	spans := make(map[string]Span)
	return context.WithValue(ctx, key{}, spans), spans
}

// The backup and all of its timed calls run in one goroutine.
func Measure(ctx context.Context, name string) func() {
	spans, ok := ctx.Value(key{}).(map[string]Span)
	if !ok {
		return func() {}
	}
	begin := time.Now()
	return func() {
		elapsed := time.Since(begin).Microseconds()
		span := spans[name]
		span.Calls++
		span.US += elapsed
		span.MaxUS = max(span.MaxUS, elapsed)
		spans[name] = span
	}
}
