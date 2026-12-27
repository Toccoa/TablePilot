package desktop

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

type rowRef struct{ page, start, end int32 }
type orderedRows struct {
	file   *runFile
	parts  []diskPage
	total  int
	refs   []rowRef
	starts []int
}
type sortEntry struct {
	kind   uint8
	number float64
	text   string
}
type condition struct {
	Column int    `json:"column"`
	Op     string `json:"op"`
	Value  string `json:"value"`
}
type CacheFilter struct {
	Rules     []condition `json:"rules"`
	Any       bool        `json:"any"`
	Second    int         `json:"second"`
	Reverse   bool        `json:"reverse"`
	Secondary bool        `json:"secondary"`
	Column    int         `json:"column"`
	Find      string      `json:"find"`
	Sort      int         `json:"sort"`
	Desc      bool        `json:"desc"`
}
type CacheProgress struct {
	Count int   `json:"count"`
	Pages int   `json:"pages"`
	Bytes int64 `json:"bytes"`
}

func (s *Service) CacheProgress(token string) (CacheProgress, error) {
	s.mu.Lock()
	c := s.caches[token]
	s.mu.Unlock()
	if c != nil {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.f != nil {
			return CacheProgress{c.count, len(c.pages), c.size}, nil
		}
	}
	return CacheProgress{}, errors.New("无可用缓存")
}
func (c *resultFile) selected(index int) (CachePage, error) {
	v := c.view
	if index >= len(v.starts) {
		return CachePage{}, errors.New("无效页码")
	}
	from := v.starts[index]
	total := len(v.refs)
	var refs []rowRef
	if v.file != nil {
		raw, e := v.file.read(v.parts[index])
		if e != nil {
			return CachePage{}, e
		}
		total = v.total
		for len(raw) >= 12 {
			refs = append(refs, loadRef(raw))
			raw = raw[12:]
		}
	} else {
		to := total
		if index+1 < len(v.starts) {
			to = v.starts[index+1]
		}
		refs = v.refs[from:to]
	}
	b := c.header
	b.Rows = make([][]any, len(refs))
	// Group row reads by their original encrypted page.
	groups := map[int32][]int{}
	for i, r := range refs {
		groups[r.page] = append(groups[r.page], i)
	}
	for page, ids := range groups {
		raw, e := c.decrypt(int(page))
		if e != nil {
			return CachePage{}, e
		}
		for _, i := range ids {
			r := refs[i]
			if int(r.end) > len(raw) || json.Unmarshal(raw[r.start:r.end], &b.Rows[i]) != nil {
				return CachePage{}, errors.New("缓存索引失效")
			}
		}
	}
	return CachePage{c.count, b, total, index, len(v.starts), from, c.size}, nil
}
func (s *Service) FilterCache(token string, q CacheFilter) (result CachePage, failure error) {
	s.mu.Lock()
	c := s.caches[token]
	s.mu.Unlock()
	if c == nil {
		return CachePage{}, errors.New("缓存已失效")
	}
	release, err := s.workload.acquire(c.life, &s.workload.bulk)
	if err != nil {
		return CachePage{}, err
	}
	defer release()
	timer := s.perf.begin("缓存排序与筛选", nil)
	defer func() { timer.finish(result.Total, failure) }()
	c.mu.Lock()
	n := len(c.header.Cols)
	for _, r := range q.Rules {
		if r.Column < 0 || r.Column >= n || len(r.Value) > 4096 || !slices.Contains([]string{"包含", "=", "≠", "<", ">", "≤", "≥", "为空", "非空"}, r.Op) {
			c.mu.Unlock()
			return CachePage{}, errors.New("无效条件")
		}
	}
	if len(q.Rules) > 8 || q.Secondary && (q.Second < 0 || q.Second >= n || q.Sort < 0) || c.f == nil || !c.header.Done || c.indexing || q.Column < -1 || q.Column >= n || q.Sort < -1 || q.Sort >= n || len(q.Find) > 4096 {
		c.mu.Unlock()
		return CachePage{}, errors.New("请等待缓存完成并检查筛选条件")
	}
	c.indexing = true
	pages, count := len(c.pages), c.count
	c.mu.Unlock()
	defer func() { c.mu.Lock(); c.indexing = false; c.mu.Unlock() }()
	var view *orderedRows
	if q.Sort >= 0 || q.Find != "" || len(q.Rules) > 0 {
		var err error
		if c.extended {
			view, err = c.external(q, pages)
		} else {
			view, err = c.buildOrder(q, pages, count)
			if errors.Is(err, errSpill) {
				view, err = c.external(q, pages)
			}
		}
		if err != nil {
			return CachePage{}, err
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.f == nil {
		if view != nil {
			view.file.close()
		}
		return CachePage{}, errors.New("缓存已释放")
	}
	old := c.view
	c.view = view
	page, err := c.read(0)
	if err != nil {
		c.view = old
		if view != nil {
			view.file.close()
		}
	} else if old != nil {
		old.file.close()
	}
	return page, err
}

// Keep only compact locations and bounded, transient sort keys in memory.
// No filtered values or secondary indexes are written to plaintext files.
func (c *resultFile) buildOrder(q CacheFilter, pages, count int) (*orderedRows, error) {
	needle := strings.ToLower(q.Find)
	const block = 4096
	var refs []rowRef
	if q.Sort < 0 && q.Find == "" && len(q.Rules) == 0 {
		refs = make([]rowRef, 0, count)
	}
	var positions [][]rowRef
	var keys, second [][]sortEntry
	nkeys := 0
	var row []any
	budget := 32 << 20
	for p := 0; p < pages; p++ {
		c.mu.Lock()
		raw, err := c.decrypt(p)
		c.mu.Unlock()
		if err != nil {
			return nil, err
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		if _, err = dec.Token(); err != nil {
			return nil, err
		}
		for dec.More() {
			start := dec.InputOffset()
			if raw[start] == ',' {
				start++
			}
			row = row[:0]
			if err = dec.Decode(&row); err != nil {
				return nil, err
			}
			if !q.matches(row, needle) {
				continue
			}
			if nkeys >= 1000000 || len(refs) >= 1000000 {
				return nil, errors.New("匹配超过 100 万行，请收紧全局条件或在 SQL 中排序")
			}
			ref := rowRef{int32(p), int32(start), int32(dec.InputOffset())}
			if q.Sort < 0 {
				refs = append(refs, ref)
				continue
			}
			if nkeys%block == 0 {
				positions = append(positions, make([]rowRef, block))
				keys = append(keys, make([]sortEntry, block))
				if q.Secondary {
					second = append(second, make([]sortEntry, block))
				}
			}
			bucket, slot := nkeys/block, nkeys%block
			positions[bucket][slot] = ref
			keys[bucket][slot] = sortKey(row[q.Sort], &budget)
			if q.Secondary {
				second[bucket][slot] = sortKey(row[q.Second], &budget)
			}
			nkeys++
			if budget < 0 {
				return nil, errSpill
			}

		}
	}
	if q.Sort >= 0 {
		indices := make([]int32, nkeys)
		refs = make([]rowRef, 0, nkeys)
		for i := range indices {
			indices[i] = int32(i)
		}
		slices.SortFunc(indices, func(i, j int32) int {
			d := cmpKey(keys[i/block][i%block], keys[j/block][j%block])
			if q.Desc {
				d = -d
			}
			if d == 0 && q.Secondary {
				d = cmpKey(second[i/block][i%block], second[j/block][j%block])
				if q.Reverse {
					d = -d
				}
			}
			if d == 0 {
				return int(i - j)
			}
			return d
		})
		for _, i := range indices {
			refs = append(refs, positions[i/block][i%block])
		}
	}
	view := &orderedRows{refs: refs, starts: []int{0}}
	size := 0
	for i, r := range refs {
		n := int(r.end - r.start)
		if i > view.starts[len(view.starts)-1] && (i-view.starts[len(view.starts)-1] >= 250 || size+n > 512<<10) {
			view.starts = append(view.starts, i)
			size = 0
		}
		size += n
	}
	return view, nil
}
func sortKey(v any, budget *int) (k sortEntry) {
	switch x := v.(type) {
	case nil:
	case json.Number:
		k.kind = 1
		k.number, _ = x.Float64()
	default:
		k.kind = 2
		k.text = fmt.Sprint(x)
		*budget -= len(k.text)
	}
	return
}
func cmpKey(a, b sortEntry) int {
	if a.kind != b.kind {
		return int(a.kind) - int(b.kind)
	}
	if a.number < b.number {
		return -1
	}
	if a.number > b.number {
		return 1
	}
	return strings.Compare(a.text, b.text)
}

var errSpill = errors.New("改用磁盘排序")

func (q CacheFilter) matches(row []any, needle string) bool {
	if needle != "" {
		for i, v := range row {
			if q.Column >= 0 && i != q.Column {
				continue
			}
			x := "NULL"
			if v != nil {
				x = fmt.Sprint(v)
			}
			if strings.Contains(strings.ToLower(x), needle) {
				return q.accept(row)
			}
		}
		return false
	}
	return q.accept(row)
}
func (q CacheFilter) accept(row []any) bool {
	for _, r := range q.Rules {
		v := row[r.Column]
		ok := false
		if r.Op == "为空" {
			ok = v == nil
		} else if r.Op == "非空" {
			ok = v != nil
		} else if v != nil {
			x := fmt.Sprint(v)
			d := strings.Compare(x, r.Value)
			if f, num := v.(json.Number); num && r.Op != "包含" {
				a, _ := f.Float64()
				b, e := strconv.ParseFloat(r.Value, 64)
				if e != nil || b != b {
					if !q.Any {
						return false
					}
					continue
				}
				d = 0
				if a < b {
					d = -1
				} else if a > b {
					d = 1
				}
			}
			switch r.Op {
			case "包含":
				ok = strings.Contains(strings.ToLower(x), strings.ToLower(r.Value))
			case "=":
				ok = d == 0
			case "≠":
				ok = d != 0
			case ">":
				ok = d > 0
			case "<":
				ok = d < 0
			case "≥":
				ok = d >= 0
			case "≤":
				ok = d <= 0
			}
		}
		if ok == q.Any {
			return ok
		}
	}
	return len(q.Rules) == 0 || !q.Any
}
