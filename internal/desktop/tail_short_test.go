package desktop

import (
	"bufio"
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"runtime"
	"testing"
	"time"
)

// Fixed work, one isolated ten-million-row fixture, never a timed soak.
func TestShortTail(t *testing.T) {
	if os.Getenv("TP_SHORT_TAIL") != "1" {
		t.Skip("opt-in fixed sample")
	}
	c := tailFixture(t)
	runTailPairs(t, c)
}
func tailFixture(t *testing.T) *resultFile {
	t.Helper()
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	const n = 10000000
	t0 := time.Now()
	tok, e := s.StartExtended(p.ID, "short", "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<10000001) SELECT n,n*0.5 amount,'产品-'||(n%100) label,CASE WHEN n%3=0 THEN NULL ELSE n%2 END flag,'2026-12-24' stamp FROM seq")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { s.Cancel(tok) })
	if _, e = s.Next(tok); e != nil {
		t.Fatal(e)
	}
	b, e := s.FilterCache(tok, CacheFilter{Column: -1, Sort: 1, Desc: true})
	if e != nil || b.Total != n || !b.Data.Truncated {
		t.Fatal("sort", b.Total, e)
	}
	c := s.caches[tok]
	fmt.Printf("setupMS=%d dataPages=%d indexPages=%d dataBytes=%d indexBytes=%d\n", time.Since(t0).Milliseconds(), len(c.pages), len(c.view.parts), c.size, c.view.file.size)
	return c
}
func runTailPairs(t *testing.T, c *resultFile) {
	const n = 10000000
	// Alternate pairs in ABBA order, with the same files, instrumentation and output sink.
	for i := 0; i < 24; i++ {
		format := "CSV"
		expected := "479cf346d6d99e6807ed824605bcf45c1fde399128a0908bf8557ba4e129530a"
		if i%2 == 1 {
			format = "JSON"
			expected = "2fed14a631a60630f8f251e9d63ae5cedeede8b44e11bca6ac7003b2ab18545f"
		}
		hash := sha256.New()
		out := bufio.NewWriterSize(hash, 128<<10)
		var a, z runtime.MemStats
		runtime.ReadMemStats(&a)
		m := beginTail()
		cpu, _, _ := usage()
		beg := time.Now()
		single := i/2%4 == 0 || i/2%4 == 3
		ioStats := exportReadStats{singlePage: single}
		rows, e := c.streamMeasured(context.Background(), c.view, format, out, n, func(int) {}, &ioStats)
		if e != nil || out.Flush() != nil || rows != n {
			t.Fatal(rows, e)
		}
		elapsed := time.Since(beg)
		used, _, _ := usage()
		details := m.finish() + ioStats.summary()
		runtime.ReadMemStats(&z)
		if fmt.Sprintf("%x", hash.Sum(nil)) != expected {
			t.Fatal("digest", format)
		}
		if ioStats.bytes != c.size+c.view.file.size || (single && ioStats.calls != 80000) || (!single && ioStats.calls > 6000) {
			t.Fatal("read amplification", ioStats)
		}
		fmt.Printf("sample=%d format=%s single=%t wallUS=%d cpuUS=%d alloc=%d %s\n", i+1, format, single, elapsed.Microseconds(), delta(used, cpu), z.TotalAlloc-a.TotalAlloc, details)
	}
}
