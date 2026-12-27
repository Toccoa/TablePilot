package desktop

import (
	"bytes"
	"context"
	"crypto/cipher"
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"tablepilot/internal/database"
)

// Hold one export between the read and authentication. Independent page reads
// and cache release must not inherit the exporter's scheduling delay.
type stalledOpen struct {
	cipher.AEAD
	first            atomic.Bool
	entered, release chan struct{}
}

func (g *stalledOpen) Open(dst, nonce, src, extra []byte) ([]byte, error) {
	if g.first.CompareAndSwap(false, true) {
		close(g.entered)
		<-g.release
	}
	return g.AEAD.Open(dst, nonce, src, extra)
}

func TestExportIsolation(t *testing.T) {
	for _, sorted := range []bool{false, true} {
		t.Run(fmt.Sprint("sorted=", sorted), func(t *testing.T) {
			c, e := newResultFile("sample", "A")
			if e != nil {
				t.Fatal(e)
			}
			s := Service{caches: map[string]*resultFile{"x": c}}
			defer s.Cancel("x")
			if e = c.append(database.Batch{Cols: []string{"n"}, Rows: [][]any{{1}, {2}}, Done: true}); e != nil {
				t.Fatal(e)
			}
			if sorted {
				if _, e = s.FilterCache("x", CacheFilter{Sort: 0, Column: -1, Desc: true}); e != nil {
					t.Fatal(e)
				}
			}
			gate := &stalledOpen{AEAD: c.seal, entered: make(chan struct{}), release: make(chan struct{})}
			c.seal = gate
			done := make(chan error, 1)
			go func() {
				_, err := c.stream(context.Background(), c.view, "CSV", io.Discard, 2, func(int) {})
				done <- err
			}()
			select {
			case <-gate.entered:
			case <-time.After(time.Second):
				close(gate.release)
				t.Fatal("reader did not enter")
			}
			second := make(chan error, 1)
			start := time.Now()
			go func() {
				p, e := s.CachePage("x", 0)
				if e == nil && p.Total != 2 {
					e = fmt.Errorf("rows %d", p.Total)
				}
				s.Cancel("x")
				second <- e
			}()
			select {
			case e = <-second:
				t.Logf("page read and release while exporter stalled: %v", time.Since(start))
				close(gate.release)
				if e != nil {
					t.Fatal(e)
				}
			case <-time.After(350 * time.Millisecond):
				close(gate.release)
				<-second
				t.Fatal("second reader blocked by stalled export")
			}
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("published an invalidated export")
				}
			case <-time.After(time.Second):
				t.Fatal("export did not exit")
			}
		})
	}
}

func TestBufferedFallback(t *testing.T) {
	c, e := newResultFile("sample", "A")
	if e != nil {
		t.Fatal(e)
	}
	s := Service{caches: map[string]*resultFile{"x": c}}
	defer s.Cancel("x")
	const count = 4500
	var expected, got bytes.Buffer
	expected.WriteString("\uFEFF")
	w := csv.NewWriter(&expected)
	if e = w.Write([]string{"n", "message", "amount"}); e != nil {
		t.Fatal(e)
	}
	var page [][]any
	for i := 1; i <= count; i++ {
		text := "文字-" + strings.Repeat("x", i%70)
		switch i % 443 {
		case 0:
			text = "=a1"
		case 1:
			text = "a,b"
		case 2:
			text = "a\nb"
		case 3:
			text = "+\"quote"
		case 4:
			text = "\u3000全角"
		case 5:
			text = " @formula"
		}
		page = append(page, []any{i, text, nil})
		if e = w.Write([]string{strconv.Itoa(i), database.SafeCSV(text), "NULL"}); e != nil {
			t.Fatal(e)
		}
		if i%250 == 0 {
			if e = c.append(database.Batch{Cols: []string{"n", "message", "amount"}, Rows: page, Done: i == count}); e != nil {
				t.Fatal(e)
			}
			page = nil
		}
	}
	w.Flush()
	if _, e = s.FilterCache("x", CacheFilter{Sort: 0, Column: -1}); e != nil {
		t.Fatal(e)
	}
	if n, err := c.stream(context.Background(), c.view, "CSV", &got, count, func(int) {}); err != nil || n != count || !bytes.Equal(got.Bytes(), expected.Bytes()) {
		t.Fatal("mixed fallback changed CSV", n, err, got.Len(), expected.Len())
	}
}

// Invalidate the view during the final writer call, after the last page check.
type releaseWriter struct {
	release func()
	json    bool
}

func (w releaseWriter) Write(data []byte) (int, error) {
	if !w.json || string(data) == "]}" {
		w.release()
	}
	return len(data), nil
}
func TestExportFinalFlush(t *testing.T) {
	for _, format := range []string{"CSV", "JSON"} {
		t.Run(format, func(t *testing.T) {
			c, e := newResultFile("sample", "flush")
			if e != nil {
				t.Fatal(e)
			}
			s := Service{caches: map[string]*resultFile{"r": c}}
			defer s.Cancel("r")
			if e = c.append(database.Batch{Cols: []string{"q"}, Rows: [][]any{{42}}, Done: true}); e != nil {
				t.Fatal(e)
			}
			writer := releaseWriter{json: format == "JSON", release: func() { s.Cancel("r") }}
			if _, err := c.stream(context.Background(), nil, format, writer, 1, func(int) {}); err == nil {
				t.Fatal("invalidated export succeeded")
			}
		})
	}
}
