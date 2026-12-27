package desktop

import (
	"bytes"
	"context"
	"errors"
	"io"
	"tablepilot/internal/database"
	"testing"
)

func TestExportReadWindows(t *testing.T) {
	c, e := newResultFile("sample", "reader")
	if e != nil {
		t.Fatal(e)
	}
	defer func() { s := Service{caches: map[string]*resultFile{"r": c}}; s.dropCache("r") }()
	var file []byte
	var pages []diskPage
	var expected [][]byte
	for i := 0; i < 150; i++ {
		size := 3000 + i%37
		if i == 89 {
			size = 150 << 10
		}
		b := bytes.Repeat([]byte{byte(i)}, size)
		block := c.seal.Seal(nil, nil, b, nil)
		pages = append(pages, diskPage{at: int64(len(file)), size: len(block)})
		expected = append(expected, b)
		file = append(file, block...)
	}
	for _, step := range []int{1, -1, 37} {
		st := exportReadStats{}
		r := exportReader{stats: &st}
		var dst []byte
		for i := 0; i < len(pages); i++ {
			j := (i*step + len(pages)) % len(pages)
			dst, e = r.page(bytes.NewReader(file), c.seal, pages, j, dst)
			if e != nil || !bytes.Equal(dst, expected[j]) {
				t.Fatal(i, j, step, e)
			}
		}
		if step == 37 && (st.calls != 150 || st.bytes != int64(len(file))) {
			t.Fatal("random read amplification", st)
		}
		if step != 37 && st.calls > 15 {
			t.Fatal("no coalescing", st)
		}
	}
	// Bad authentication on a prefetched page must be reported on delivery.
	file[pages[7].at+100] ^= 1
	r := exportReader{}
	for i := 0; i < 8; i++ {
		_, err := r.page(bytes.NewReader(file), c.seal, pages, i, nil)
		if (i == 7) != (err != nil) {
			t.Fatal("authentication", i, err)
		}
	}
	r = exportReader{}
	if _, e = r.page(bytes.NewReader(file[:10]), c.seal, pages, 0, nil); e == nil {
		t.Fatal("short read")
	}
	if _, e = r.page(bytes.NewReader(file), c.seal, pages, -1, nil); e == nil {
		t.Fatal("invalid index")
	}
}

func TestExportReadCancelAndReplace(t *testing.T) {
	for _, action := range []string{"cancel", "change", "release"} {
		t.Run(action, func(t *testing.T) {
			c, e := newResultFile("sample", "reader")
			if e != nil {
				t.Fatal(e)
			}
			s := Service{caches: map[string]*resultFile{"r": c}}
			defer s.dropCache("r")
			for i := 0; i < 12; i++ {
				if e = c.append(database.Batch{Cols: []string{"id"}, Rows: [][]any{{i}}, Done: i == 11}); e != nil {
					t.Fatal(e)
				}
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			n, e := c.stream(ctx, nil, "JSON", io.Discard, 12, func(n int) {
				if n != 4 {
					return
				}
				switch action {
				case "cancel":
					cancel()
				case "change":
					c.view = &orderedRows{}
				case "release":
					s.dropCache("r")
				}
			})
			if n != 4 || e == nil || action == "cancel" && !errors.Is(e, context.Canceled) {
				t.Fatal("should stop at page boundary", n, e)
			}
		})
	}
}
