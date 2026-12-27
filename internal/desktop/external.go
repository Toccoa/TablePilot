package desktop

import (
	"bytes"
	"container/heap"
	"crypto/cipher"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"slices"
	"strings"
)

// Each run is a sequence of authenticated blocks. Only the leading block of
// each run is retained while merging. The final view stores row offsets only.
type runFile struct {
	f    *os.File
	seal cipher.AEAD
	size int64
}

func newRunFile(a cipher.AEAD) (*runFile, error) {
	f, e := os.CreateTemp("", "tp-sort-*")
	if e != nil {
		return nil, e
	}
	return &runFile{f, a, 0}, nil
}
func (f *runFile) close() {
	if f != nil {
		f.f.Close()
		os.Remove(f.f.Name())
	}
}
func (f *runFile) write(data []byte) (diskPage, error) {
	buf := f.seal.Seal(nil, nil, data, nil)
	part := diskPage{at: f.size, size: len(buf)}
	if f.size+int64(len(buf)) > 2<<30 {
		return diskPage{}, errors.New("排序临时空间超过 2 GiB，请缩小范围")
	}
	n, e := f.f.Write(buf)
	f.size += int64(n)
	return part, e
}
func (f *runFile) read(p diskPage) ([]byte, error) { return f.readInto(p, nil) }
func (f *runFile) readInto(p diskPage, buf []byte) ([]byte, error) {
	if cap(buf) < p.size {
		buf = make([]byte, p.size)
	} else {
		buf = buf[:p.size]
	}
	if _, e := f.f.ReadAt(buf, p.at); e != nil {
		return nil, e
	}
	return f.seal.Open(buf[:0], nil, buf, nil)
}

type runRow struct {
	ref  rowRef
	a, b sortEntry
}

func (q CacheFilter) compare(a, b runRow) int {
	d := cmpKey(a.a, b.a)
	if q.Desc {
		d = -d
	}
	if d == 0 && q.Secondary {
		d = cmpKey(a.b, b.b)
		if q.Reverse {
			d = -d
		}
	}
	if d == 0 {
		d = int(a.ref.page - b.ref.page)
		if d == 0 {
			d = int(a.ref.start - b.ref.start)
		}
	}
	return d
}

var little = binary.LittleEndian

func appendRef(b []byte, r rowRef) []byte {
	for _, v := range []int32{r.page, r.start, r.end} {
		b = little.AppendUint32(b, uint32(v))
	}
	return b
}
func loadRef(b []byte) rowRef {
	return rowRef{int32(little.Uint32(b)), int32(little.Uint32(b[4:])), int32(little.Uint32(b[8:]))}
}
func (f *runFile) run(q CacheFilter, rows []runRow) (*runCursor, error) {
	slices.SortFunc(rows, q.compare)
	cursor := &runCursor{file: f, secondary: q.Secondary}
	buf := make([]byte, 0, 32<<10)
	for i, r := range rows {
		buf = appendRef(buf, r.ref)
		for j, k := range []sortEntry{r.a, r.b} {
			if j == 1 && !q.Secondary {
				break
			}
			buf = append(buf, k.kind)
			switch k.kind {
			case 1:
				buf = little.AppendUint64(buf, math.Float64bits(k.number))
			case 2:
				buf = little.AppendUint32(buf, uint32(len(k.text)))
				buf = append(buf, k.text...)
			}
		}
		if len(buf) >= 24<<10 || i == len(rows)-1 {
			part, e := f.write(buf)
			if e != nil {
				return nil, e
			}
			cursor.parts = append(cursor.parts, part)
			buf = buf[:0]
		}
	}
	return cursor, nil
}

type runCursor struct {
	file      *runFile
	secondary bool
	parts     []diskPage
	buf       []byte
	current   runRow
}

func (r *runCursor) next() error {
	if len(r.buf) == 0 {
		if len(r.parts) == 0 {
			return io.EOF
		}
		b, e := r.file.read(r.parts[0])
		if e != nil {
			return e
		}
		r.buf = b
		r.parts = r.parts[1:]
	}
	b := r.buf
	if len(b) < 12 {
		return io.ErrUnexpectedEOF
	}
	r.current = runRow{ref: loadRef(b)}
	b = b[12:]
	for i, k := range []*sortEntry{&r.current.a, &r.current.b} {
		if i == 1 && !r.secondary {
			break
		}
		if len(b) < 1 {
			return io.ErrUnexpectedEOF
		}
		k.kind = b[0]
		b = b[1:]
		switch k.kind {
		case 0:
		case 1:
			if len(b) < 8 {
				return io.ErrUnexpectedEOF
			}
			k.number = math.Float64frombits(little.Uint64(b))
			b = b[8:]
		case 2:
			if len(b) < 4 {
				return io.ErrUnexpectedEOF
			}
			n := little.Uint32(b)
			b = b[4:]
			if int(n) > len(b) {
				return io.ErrUnexpectedEOF
			}
			k.text = string(b[:n])
			b = b[n:]
		default:
			return errors.New("排序键损坏")
		}
	}
	r.buf = b
	return nil
}

type runHeap struct {
	q     CacheFilter
	items []*runCursor
}

func (h runHeap) Len() int           { return len(h.items) }
func (h runHeap) Less(i, j int) bool { return h.q.compare(h.items[i].current, h.items[j].current) < 0 }
func (h runHeap) Swap(i, j int)      { h.items[i], h.items[j] = h.items[j], h.items[i] }
func (h *runHeap) Push(x any)        { h.items = append(h.items, x.(*runCursor)) }
func (h *runHeap) Pop() any {
	n := len(h.items) - 1
	x := h.items[n]
	h.items[n] = nil
	h.items = h.items[:n]
	return x
}

func (c *resultFile) external(q CacheFilter, pages int) (view *orderedRows, err error) {
	c.mu.Lock()
	a := c.seal
	c.mu.Unlock()
	if a == nil {
		return nil, errors.New("缓存已释放")
	}
	runs, e := newRunFile(a)
	if e != nil {
		return nil, e
	}
	defer runs.close()
	output, e := newRunFile(a)
	if e != nil {
		return nil, e
	}
	defer func() {
		if err != nil {
			output.close()
		}
	}()
	v := &orderedRows{file: output}
	page := make([]byte, 0, 3000)
	size := 0
	flush := func() error {
		p, e := output.write(page)
		if e != nil {
			return e
		}
		v.starts = append(v.starts, v.total-len(page)/12)
		v.parts = append(v.parts, p)
		page = page[:0]
		size = 0
		return nil
	}
	add := func(ref rowRef) error {
		n := int(ref.end - ref.start)
		if len(page) >= 3000 || size+n > 512<<10 {
			if e := flush(); e != nil {
				return e
			}
		}
		page = appendRef(page, ref)
		size += n
		v.total++
		return nil
	}
	h := &runHeap{q: q}
	var batch []runRow
	if q.Sort >= 0 {
		batch = make([]runRow, 0, 65536)
	}
	budget := 4 << 20
	spill := func() error {
		cur, e := runs.run(q, batch)
		if e != nil {
			return e
		}
		h.items = append(h.items, cur)
		clear(batch)
		batch = batch[:0]
		budget = 4 << 20
		return nil
	}
	var row []any
	needle := strings.ToLower(q.Find)
	for i := 0; i < pages; i++ {
		c.mu.Lock()
		raw, e := c.decrypt(i)
		c.mu.Unlock()
		if e != nil {
			return nil, e
		}
		d := json.NewDecoder(bytes.NewReader(raw))
		d.UseNumber()
		if _, e = d.Token(); e != nil {
			return nil, e
		}
		for d.More() {
			start := d.InputOffset()
			if raw[start] == ',' {
				start++
			}
			row = row[:0]
			if e = d.Decode(&row); e != nil {
				return nil, e
			}
			if !q.matches(row, needle) {
				continue
			}
			ref := rowRef{int32(i), int32(start), int32(d.InputOffset())}
			if q.Sort < 0 {
				if e = add(ref); e != nil {
					return nil, e
				}
				continue
			}
			x := runRow{ref: ref, a: sortKey(row[q.Sort], &budget)}
			if q.Secondary {
				x.b = sortKey(row[q.Second], &budget)
			}
			batch = append(batch, x)
			if len(batch) == cap(batch) || budget <= 0 {
				if e = spill(); e != nil {
					return nil, e
				}
			}
		}
	}
	if len(batch) > 0 {
		if e = spill(); e != nil {
			return nil, e
		}
	}
	for _, cur := range h.items {
		if e = cur.next(); e != nil {
			return nil, e
		}
	}
	heap.Init(h)
	for h.Len() > 0 {
		if v.total%8192 == 0 {
			c.mu.Lock()
			ok := c.f != nil
			c.mu.Unlock()
			if !ok {
				return nil, errors.New("缓存已释放")
			}
		}
		cur := h.items[0]
		if e = add(cur.current.ref); e != nil {
			return nil, e
		}
		if e = cur.next(); e == io.EOF {
			heap.Pop(h)
		} else if e != nil {
			return nil, e
		} else {
			heap.Fix(h, 0)
		}
	}
	if len(page) > 0 || v.total == 0 {
		if e = flush(); e != nil {
			return nil, e
		}
	}
	return v, nil
}
