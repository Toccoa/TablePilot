package desktop

import (
	"bufio"
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Keep constant CPU pressure while bounding SSD writes. Rebuild disk runs hourly.
func TestEndurance(t *testing.T) {
	seconds, _ := strconv.Atoi(os.Getenv("TP_ENDURANCE_SECONDS"))
	if seconds < 1 {
		t.Skip("opt-in")
	}
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	s.live[p.ID].Profile.Timeout = 240
	start := time.Now()
	const n = 10000000
	var token string
	var since time.Time
	digest := map[string]string{}
	for cycle := 1; time.Since(start) < time.Duration(seconds)*time.Second; cycle++ {
		var cacheMS, sortMS int64
		if time.Since(since) >= time.Hour {
			if token != "" {
				s.Cancel(token)
			}
			since = time.Now()
			var e error
			token, e = s.StartExtended(p.ID, "endurance", "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<10000001) SELECT n,n*0.5 amount,'产品-'||(n%100) label,CASE WHEN n%3=0 THEN NULL ELSE n%2 END flag,'2026-12-24' stamp FROM seq")
			if e != nil {
				t.Fatal(e)
			}
			if _, e = s.Next(token); e != nil {
				t.Fatal(e)
			}
			cacheMS = time.Since(since).Milliseconds()
			sortStart := time.Now()
			b, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: 1, Desc: true})
			sortMS = time.Since(sortStart).Milliseconds()
			if e != nil || b.Total != n || !b.Data.Truncated || b.Data.Rows[0][0] != float64(n) {
				t.Fatal("sort", e)
			}
		}
		b, e := s.CachePage(token, 0)
		if e != nil {
			t.Fatal(e)
		}
		j := (cycle * 7919) % b.Pages
		b, e = s.CachePage(token, j)
		if e != nil || b.Data.Rows[0][0] != float64(n-b.Offset) {
			t.Fatal("seek", e)
		}
		format := "CSV"
		if cycle%2 == 0 {
			format = "JSON"
		}
		hash := sha256.New()
		out := bufio.NewWriterSize(hash, 128<<10)
		c := s.caches[token]
		var pre runtime.MemStats
		runtime.ReadMemStats(&pre)
		watch := beginTail()
		beg := counters(s.live[p.ID])
		exportStart := time.Now()
		threshold := 3 * time.Second
		if format == "JSON" {
			threshold = time.Second
		}
		slow := make(chan string, 1)
		timer := time.AfterFunc(threshold, func() { slow <- exportFrame() })
		var ioStats exportReadStats
		rows, e := c.streamMeasured(context.Background(), c.view, format, out, n, func(int) {}, &ioStats)
		frame := "-"
		if !timer.Stop() {
			frame = <-slow
		}
		if e != nil || out.Flush() != nil || rows != n {
			t.Fatal(e, rows)
		}
		sum := fmt.Sprintf("%x", hash.Sum(nil))
		if want := digest[format]; want != "" && sum != want {
			t.Fatal("unstable export", format, sum)
		}
		digest[format] = sum
		duration := time.Since(exportStart)
		after := counters(s.live[p.ID])
		details := watch.finish() + ioStats.summary()
		var mem runtime.MemStats
		runtime.ReadMemStats(&mem)
		fmt.Printf("trace=%d wall=%d format=%s cacheMS=%d sortMS=%d exportUS=%d cpuUS=%d reads=%d writes=%d alloc=%d gc=%d pauseUS=%d waitMS=%d open=%d busy=%d frame=%s %s\n", cycle, beg.At, format, cacheMS, sortMS, duration.Microseconds(), delta(after.CPUus, beg.CPUus), delta(after.ReadOps, beg.ReadOps), delta(after.WriteOps, beg.WriteOps), mem.TotalAlloc-pre.TotalAlloc, mem.NumGC-pre.NumGC, (mem.PauseTotalNs-pre.PauseTotalNs)/1000, after.WaitMS-beg.WaitMS, after.Open, after.Busy, frame, details)
		fmt.Printf("cycle=%d elapsed=%.3f format=%s rows=%d heap=%d goroutines=%d digest=%s\n", cycle, time.Since(start).Seconds(), format, rows, mem.HeapAlloc, runtime.NumGoroutine(), sum)
	}
	c := s.caches[token]
	files := []string{c.f.Name(), c.view.file.f.Name()}
	s.Cancel(token)
	for _, name := range files {
		if _, e := os.Stat(name); !os.IsNotExist(e) {
			t.Fatal("cleanup")
		}
	}
}

// Slow-path snapshots contain function names only. No parameters or file paths.
func exportFrame() string {
	profile := make([]runtime.StackRecord, 128)
	n, ok := runtime.GoroutineProfile(profile)
	if !ok {
		return "overflow"
	}
	for _, record := range profile[:n] {
		frames := runtime.CallersFrames(record.Stack())
		var names []string
		for {
			f, more := frames.Next()
			names = append(names, f.Function)
			if strings.Contains(f.Function, ".(*resultFile).stream") {
				return strings.Join(names, ">")
			}
			if !more {
				break
			}
		}
	}
	return "unavailable"
}
