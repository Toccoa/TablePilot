package desktop

import (
	"fmt"
	"time"
)

type tailSnapshot struct{ read, write, runnable, page, pcore int64 }

func tailSample() tailSnapshot {
	r, w, q, p, c := nativeTail()
	return tailSnapshot{r, w, q, p, c}
}

type tailProbe struct {
	start  tailSnapshot
	stop   chan struct{}
	result chan time.Duration
}

func beginTail() *tailProbe {
	m := &tailProbe{start: tailSample(), stop: make(chan struct{}), result: make(chan time.Duration, 1)}
	last := time.Now()
	go func() {
		tick := time.NewTicker(25 * time.Millisecond)
		defer tick.Stop()
		var gap time.Duration
		for {
			var done bool
			select {
			case <-tick.C:
			case <-m.stop:
				done = true
			}
			now := time.Now()
			gap = max(gap, now.Sub(last))
			last = now
			if done {
				m.result <- gap
				return
			}
		}
	}()
	return m
}
func (m *tailProbe) finish() string {
	end := tailSample()
	close(m.stop)
	gap := <-m.result
	b := m.start
	return fmt.Sprintf("heartUS=%d diskRead=%d diskWrite=%d runnableUS=%d pageWaitUS=%d pCoreUS=%d", gap.Microseconds(), delta(end.read, b.read), delta(end.write, b.write), delta(end.runnable, b.runnable), delta(end.page, b.page), delta(end.pcore, b.pcore))
}
func (s exportReadStats) summary() string {
	return fmt.Sprintf(" readCalls=%d logicalRead=%d readUS=%d maxReadUS=%d", s.calls, s.bytes, s.total.Microseconds(), s.worst.Microseconds())
}
