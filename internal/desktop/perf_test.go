package desktop

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"strconv"
	"strings"
	"tablepilot/internal/database"
	"testing"
	"time"
)

func TestPerfBound(t *testing.T) {
	s := &Service{}
	first := s.perf.begin("查询", nil)
	if len(s.Performance().Running) != 1 {
		t.Fatal("missing active")
	}
	first.start = first.start.Add(-time.Second)
	first.finish(20, nil)
	v := s.Performance()
	if len(v.Running) > 0 || len(v.Recent) != 1 || v.Recent[0].Rows != 20 {
		t.Fatal(v)
	}
	for i := 0; i < 100; i++ {
		s.perf.begin("查询", nil).finish(i, errors.New("private user SQL"))
	}
	v = s.Performance()
	data, _ := json.Marshal(v)
	if len(v.Recent) != 64 || v.Recent[0].Rows != 99 || strings.Contains(string(data), "private") {
		t.Fatal("log bounds/privacy")
	}
}
func standardCSV(data []byte, row *[]any, fields []string, w *csv.Writer) error {
	*row = (*row)[:0]
	if err := json.Unmarshal(data, row); err != nil {
		return err
	}
	for i, v := range *row {
		switch x := v.(type) {
		case nil:
			fields[i] = "NULL"
		case float64:
			fields[i] = strconv.FormatFloat(x, 'f', -1, 64)
		case string:
			fields[i] = database.SafeCSV(x)
		default:
			fields[i] = fmt.Sprint(v)
		}
	}
	return w.Write(fields)
}
func TestSimpleCSV(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	var scratch []byte
	for i := 0; i < 15000; i++ {
		x := rng.Float64() * 1e8
		v := []any{i, i%2 == 0, nil, "中文🍏", x, []any{true, "text", i, 1e-15, "a,b", "=HYPERLINK", "-2", " +1", "\n", "\"", "a\\b", "\u3000abc", "@a", "\t", "", 1e20}[i%16]}
		data, _ := json.Marshal(v)
		var ok bool
		scratch, ok = simpleCSV(scratch, data, len(v))
		if !ok {
			continue
		}
		var reference bytes.Buffer
		var row []any
		w := csv.NewWriter(&reference)
		if err := standardCSV(data, &row, make([]string, len(v)), w); err != nil {
			t.Fatal(err)
		}
		w.Flush()
		if !bytes.Equal(reference.Bytes(), scratch) {
			t.Fatalf("%q != %q", scratch, reference.Bytes())
		}
	}
}
func TestMixedSortedCSV(t *testing.T) {
	s, p := sample(t, t.TempDir())
	if _, e := s.Connect(p.ID, "", true); e != nil {
		t.Fatal(e)
	}
	token, e := s.StartExtended(p.ID, "csv", "SELECT 1 n, '产品' label UNION ALL SELECT 2,'=1+2' UNION ALL SELECT 3,'a,b' UNION ALL SELECT 4,'a' UNION ALL SELECT 5,NULL")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Cancel(token)
	if _, e = s.Next(token); e != nil {
		t.Fatal(e)
	}
	if _, e = s.FilterCache(token, CacheFilter{Column: -1, Sort: 0}); e != nil {
		t.Fatal(e)
	}
	c := s.caches[token]
	var out bytes.Buffer
	if _, e = c.stream(context.Background(), c.view, "CSV", &out, 5, func(int) {}); e != nil {
		t.Fatal(e)
	}
	if out.String() != "\uFEFFn,label\n1,产品\n2,'=1+2\n3,\"a,b\"\n4,a\n5,NULL\n" {
		t.Fatalf("bad csv %q", out.String())
	}
}
func BenchmarkSortedCSV(b *testing.B) {
	data := []byte("[1234567,617283.5,\"产品-12\",1,\"2026-12-24\"]")
	b.Run("generic", func(b *testing.B) {
		var out bytes.Buffer
		w := csv.NewWriter(&out)
		var row []any
		fields := make([]string, 5)
		b.ReportAllocs()
		for b.Loop() {
			out.Reset()
			if e := standardCSV(data, &row, fields, w); e != nil {
				b.Fatal(e)
			}
			w.Flush()
		}
	})
	b.Run("compact", func(b *testing.B) {
		var buf []byte
		var ok bool
		b.ReportAllocs()
		for b.Loop() {
			buf, ok = simpleCSV(buf, data, 5)
			if !ok {
				b.Fatal("fallback")
			}
		}
	})
}
