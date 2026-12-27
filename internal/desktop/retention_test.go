package desktop

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"runtime/pprof"
	"strconv"
	"testing"
)

// The live endurance worker samples heap before GC. Keep this intrusive check
// separate and opt in so that neither the worker nor its clock is changed.
func TestCacheRetention(t *testing.T) {
	if os.Getenv("TP_RETENTION") != "1" {
		t.Skip("opt-in")
	}
	s, p := sample(t, t.TempDir())
	if _, err := s.Connect(p.ID, "", true); err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	for _, key := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(key, tmp)
	}
	n, rounds := 100000, 240
	if os.Getenv("TP_RETENTION_CHURN") == "1" {
		n, rounds = 2048, 3000
	}
	query := "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<" + strconv.Itoa(n) + ") SELECT n,n*0.5 amount,'产品-'||(n%100) label,CASE WHEN n%3=0 THEN NULL ELSE n%2 END flag,'2026-12-24' stamp FROM seq"
	exercise := func(i int) {
		tok, err := s.StartExtended(p.ID, "retention", query)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Cancel(tok)
		if _, err = s.Next(tok); err != nil {
			t.Fatal(err)
		}
		// Replace the index to exercise retirement of the previous backing file.
		for _, desc := range []bool{false, true} {
			page, err := s.FilterCache(tok, CacheFilter{Column: -1, Sort: 1, Desc: desc})
			if err != nil || page.Total != n {
				t.Fatal(err, page.Total)
			}
		}
		s.mu.Lock()
		c := s.caches[tok]
		s.mu.Unlock()
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		format := "CSV"
		if i%2 == 0 {
			format = "JSON"
		}
		got, err := c.stream(ctx, c.view, format, io.Discard, n, func(count int) {
			if i%3 == 0 && count >= 1000 {
				cancel()
			}
		})
		if i%3 == 0 {
			if !errors.Is(err, context.Canceled) || got >= n {
				t.Fatal("cancel", err, got)
			}
		} else if err != nil || got != n {
			t.Fatal("stream", err, got)
		}
	}
	for i := 1; i <= rounds; i++ {
		exercise(i)
		s.mu.Lock()
		left := len(s.caches) + len(s.jobs)
		s.mu.Unlock()
		files, err := os.ReadDir(tmp)
		if err != nil || len(files) != 0 || left != 0 {
			t.Fatal("residue", i, files, left, err)
		}
		runtime.GC()
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		fmt.Printf("round=%d live_bytes=%d objects=%d goroutines=%d residue=%d\n", i, m.HeapAlloc, m.HeapObjects, runtime.NumGoroutine(), left)
		if dir := os.Getenv("TP_RETENTION_PROFILES"); dir != "" && (i == 20 || i%(rounds/2) == 0) {
			f, err := os.OpenFile(filepath.Join(dir, fmt.Sprintf("round-%d.pprof", i)), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if err != nil {
				t.Fatal(err)
			}
			err = pprof.WriteHeapProfile(f)
			closeErr := f.Close()
			if err != nil || closeErr != nil {
				t.Fatal(err, closeErr)
			}
		}
	}
	runtime.KeepAlive(s)
}
