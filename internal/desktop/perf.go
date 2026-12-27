package desktop

import (
	"runtime"
	"runtime/metrics"
	"sort"
	"sync"
	"tablepilot/internal/database"
	"time"
)

// Keep only fixed operation names and numeric counters, never statements,
// database names, parameters, raw errors, paths or stack arguments.
type Counters struct {
	diskRead, diskWrite int64
	At                  int64
	CPUus               int64
	ReadOps             int64
	WriteOps            int64
	GC                  int64
	Heap                uint64
	Routines            int
	Open, Busy, Idle    int
	Waits, WaitMS       int64
}
type PerfEntry struct {
	IOBytes                                           bool
	Sequence                                          uint64
	Kind                                              string
	Started, Duration, CPU, GC, Reads, Writes, WaitMS int64
	Rows                                              int
	State                                             string
}
type PerfView struct {
	Now             Counters
	Running, Recent []PerfEntry
}
type meter struct {
	mu      sync.Mutex
	seq     uint64
	active  map[uint64]*span
	history [64]PerfEntry
	next    int
}
type span struct {
	meter  *meter
	key    uint64
	name   string
	start  time.Time
	before Counters
	source *database.Source
}

func counters(s *database.Source) Counters {
	samples := [2]metrics.Sample{{Name: "/gc/cycles/total:gc-cycles"}, {Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(samples[:])
	cpu, read, write := usage()
	c := Counters{At: time.Now().UnixMilli(), CPUus: cpu, ReadOps: read, WriteOps: write, GC: int64(samples[0].Value.Uint64()), Heap: samples[1].Value.Uint64(), Routines: runtime.NumGoroutine()}
	if runtime.GOOS == "darwin" {
		c.diskRead, c.diskWrite, _, _, _ = nativeTail()
	}
	if s != nil {
		c.add(s)
	}
	return c
}
func (c *Counters) add(s *database.Source) {
	p := s.PoolStats()
	c.Open += p.OpenConnections
	c.Busy += p.InUse
	c.Idle += p.Idle
	c.Waits += p.WaitCount
	c.WaitMS += p.WaitDuration.Milliseconds()
}
func (m *meter) begin(name string, src *database.Source) *span {
	t := &span{meter: m, name: name, start: time.Now(), before: counters(src), source: src}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.seq++
	t.key = m.seq
	if m.active == nil {
		m.active = make(map[uint64]*span)
	}
	m.active[t.key] = t
	return t
}
func delta(after, before int64) int64 {
	if before < 0 || after < before {
		return -1
	}
	return after - before
}
func (t *span) entry() PerfEntry {
	now := counters(t.source)
	b := t.before
	cpu := delta(now.CPUus, b.CPUus)
	if cpu >= 0 {
		cpu /= 1000
	}
	reads, writes := delta(now.ReadOps, b.ReadOps), delta(now.WriteOps, b.WriteOps)
	useBytes := runtime.GOOS == "darwin"
	if useBytes {
		reads, writes = delta(now.diskRead, b.diskRead), delta(now.diskWrite, b.diskWrite)
	}
	return PerfEntry{IOBytes: useBytes, Sequence: t.key, Kind: t.name, Started: b.At, Duration: time.Since(t.start).Milliseconds(), CPU: cpu, Reads: reads, Writes: writes, GC: now.GC - b.GC, WaitMS: now.WaitMS - b.WaitMS, State: "运行中"}
}
func (t *span) finish(n int, err error) {
	v := t.entry()
	v.Rows = n
	v.State = "完成"
	if err != nil {
		v.State = "中止"
	}
	m := t.meter
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.active, t.key)
	if v.Duration >= 500 || err != nil {
		m.history[m.next%len(m.history)] = v
		m.next++
	}
}
func (s *Service) Performance() PerfView {
	v := PerfView{Now: counters(nil), Running: []PerfEntry{}, Recent: []PerfEntry{}}
	s.mu.Lock()
	for _, src := range s.live {
		v.Now.add(src)
	}
	s.mu.Unlock()
	m := &s.perf
	m.mu.Lock()
	for _, t := range m.active {
		v.Running = append(v.Running, t.entry())
	}
	for i := 1; i <= len(m.history) && i <= m.next; i++ {
		v.Recent = append(v.Recent, m.history[(m.next-i)%len(m.history)])
	}
	m.mu.Unlock()
	sort.Slice(v.Running, func(i, j int) bool { return v.Running[i].Sequence < v.Running[j].Sequence })
	return v
}
