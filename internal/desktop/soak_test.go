package desktop

import (
	"bufio"
	"context"
	"encoding/csv"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestCachedExport(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	token, e := s.StartExtended(p.ID, "copy", "SELECT 1 AS a, '=1+1' AS a UNION ALL SELECT 3, NULL UNION ALL SELECT 2, '中,文'")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Next(token); e != nil {
		t.Fatal(e)
	}
	c := s.caches[token]
	var b strings.Builder
	if _, e = c.stream(context.Background(), nil, "CSV", &b, 3, func(int) {}); e != nil {
		t.Fatal(e)
	}
	records, e := csv.NewReader(strings.NewReader(b.String())).ReadAll()
	if e != nil || records[1][1] != "'=1+1" || records[2][1] != "NULL" || records[3][1] != "中,文" {
		t.Fatal(records, e)
	}
	if _, e = s.FilterCache(token, CacheFilter{Column: -1, Sort: 0, Desc: true, Rules: []condition{{0, ">", "1"}}}); e != nil {
		t.Fatal(e)
	}
	b.Reset()
	if _, e = c.stream(context.Background(), c.view, "JSON", &b, 2, func(int) {}); e != nil || b.String() != `{"columns":["a","a"],"rows":[[3,null],[2,"中,文"]]}` {
		t.Fatal(e, b.String())
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, e = c.stream(ctx, c.view, "JSON", io.Discard, 2, func(int) {}); e == nil {
		t.Fatal("cancel")
	}
}
func TestSustained(t *testing.T) {
	seconds, _ := strconv.Atoi(os.Getenv("TP_SOAK_SECONDS"))
	if seconds < 1 {
		t.Skip("opt-in")
	}
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	s.live[p.ID].Profile.Timeout = 240
	dir := t.TempDir()
	started := time.Now()
	for cycle := 1; time.Since(started) < time.Duration(seconds)*time.Second; cycle++ {
		now := time.Now()
		token, e := s.StartExtended(p.ID, "long", "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<10000001) SELECT n,n*0.5 amount,'产品-'||(n%100) label,CASE WHEN n%3=0 THEN NULL ELSE n%2 END flag,'2026-12-24' stamp FROM seq")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = s.Next(token); e != nil {
			t.Fatal(e)
		}
		cached := time.Now()
		b, e := s.FilterCache(token, CacheFilter{Column: -1, Sort: 1, Desc: true})
		if e != nil || b.Total != 10000000 || !b.Data.Truncated || b.Data.Rows[0][0] != float64(10000000) {
			t.Fatal(e)
		}
		sorted := time.Now()
		c := s.caches[token]
		path := filepath.Join(dir, "ten.json")
		format := "JSON"
		if cycle%2 == 0 {
			format = "CSV"
			path = filepath.Join(dir, "ten.csv")
		}
		ctx := context.Background()
		e = publishFile(ctx, path, func(w io.Writer) error {
			_, e := c.stream(ctx, c.view, format, w, 10000000, func(int) {})
			return e
		})
		if e != nil {
			t.Fatal(e)
		}
		exported := time.Now()
		f, e := os.Open(path)
		if e != nil {
			t.Fatal(e)
		}
		info, _ := f.Stat()
		if format == "JSON" {
			r := json.NewDecoder(bufio.NewReaderSize(f, 128<<10))
			for i := 0; i < 5; i++ {
				if i == 2 {
					var cols []string
					if e = r.Decode(&cols); e != nil || len(cols) != 5 {
						t.Fatal(e)
					}
					continue
				}
				if _, e = r.Token(); e != nil {
					t.Fatal(e)
				}
			}
			var row []any
			count := 0
			for r.More() {
				row = row[:0]
				if e = r.Decode(&row); e != nil || row[0] != float64(10000000-count) {
					t.Fatal(e, count)
				}
				count++
			}
			if count != 10000000 {
				t.Fatal(count)
			}
			for _, want := range []json.Delim{']', '}'} {
				if got, e := r.Token(); e != nil || got != want {
					t.Fatal(e, got)
				}
			}
		} else {
			r := csv.NewReader(bufio.NewReaderSize(f, 128<<10))
			r.ReuseRecord = true
			if _, e = r.Read(); e != nil {
				t.Fatal(e)
			}
			for i := 10000000; i > 0; i-- {
				row, e := r.Read()
				if e != nil || row[0] != strconv.Itoa(i) {
					t.Fatal(e, i)
				}
			}
			if _, e = r.Read(); e != io.EOF {
				t.Fatal("extra rows")
			}
		}
		f.Close()
		if e = os.Remove(path); e != nil {
			t.Fatal(e)
		}
		old, raw := c.view.file.f.Name(), c.f.Name()
		s.Cancel(token)
		for _, p := range []string{old, raw} {
			if _, e = os.Stat(p); !os.IsNotExist(e) {
				t.Fatal("file retained")
			}
		}
		var mem runtime.MemStats
		runtime.ReadMemStats(&mem)
		t.Logf("cycle=%d format=%s bytes=%d cache=%.3f sort=%.3f export=%.3f verify=%.3f elapsed=%.1f heap=%d goroutines=%d", cycle, format, info.Size(), cached.Sub(now).Seconds(), sorted.Sub(cached).Seconds(), exported.Sub(sorted).Seconds(), time.Since(exported).Seconds(), time.Since(started).Seconds(), mem.HeapAlloc, runtime.NumGoroutine())
	}
}
