package desktop

import (
	"crypto/cipher"
	"errors"
	"io"
	"time"
)

// Per-export, never shared across files. A contiguous index or a sustained
// forward/reverse scan can use one ReadAt for multiple authenticated pages.
// Random access and wide pages continue to request just the page needed.
const exportWindow = 128 << 10

type exportReadStats struct {
	singlePage   bool // diagnostic baseline, never used by interactive exports
	calls, bytes int64
	total, worst time.Duration
}
type exportReader struct {
	buf        []byte
	base       int64
	prev, step int
	seen       bool
	stats      *exportReadStats
}

func (r *exportReader) fetch(f io.ReaderAt, dst []byte, at int64) error {
	var start time.Time
	if r.stats != nil {
		start = time.Now()
	}
	n, err := f.ReadAt(dst, at)
	if s := r.stats; s != nil {
		cost := time.Since(start)
		s.calls++
		s.bytes += int64(n)
		s.total += cost
		s.worst = max(s.worst, cost)
	}
	if err == nil && n != len(dst) {
		return io.ErrUnexpectedEOF
	}
	return err
}

func (r *exportReader) page(f io.ReaderAt, seal cipher.AEAD, pages []diskPage, index int, dst []byte) ([]byte, error) {
	if index < 0 || index >= len(pages) {
		return nil, errors.New("缓存页号越界")
	}
	p := pages[index]
	step := index - r.prev
	scan := r.seen && (step == 1 || step == -1) && r.step == step
	r.prev, r.step, r.seen = index, step, true
	if cap(dst) < p.size {
		dst = make([]byte, p.size)
	}
	if pos := p.at - r.base; pos >= 0 && pos+int64(p.size) <= int64(len(r.buf)) {
		return seal.Open(dst[:0], nil, r.buf[pos:pos+int64(p.size)], nil)
	}
	if !scan || p.size > exportWindow/2 || (r.stats != nil && r.stats.singlePage) {
		dst = dst[:p.size]
		if err := r.fetch(f, dst, p.at); err != nil {
			return nil, err
		}
		return seal.Open(dst[:0], nil, dst, nil)
	}
	start, end := p.at, p.at+int64(p.size)
	for next := index + step; next >= 0 && next < len(pages); next += step {
		q := pages[next]
		if end-start+int64(q.size) > exportWindow {
			break
		}
		if step == 1 && q.at == end {
			end += int64(q.size)
		} else if step == -1 && q.at+int64(q.size) == start {
			start = q.at
		} else {
			break
		}
	}
	if r.buf == nil {
		r.buf = make([]byte, 0, exportWindow)
	}
	r.base = start
	r.buf = r.buf[:end-start]
	if err := r.fetch(f, r.buf, start); err != nil {
		r.buf = r.buf[:0]
		return nil, err
	}
	pos := p.at - start
	return seal.Open(dst[:0], nil, r.buf[pos:pos+int64(p.size)], nil)
}
