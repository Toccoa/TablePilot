package database

import (
	"context"
	"errors"
	"sort"
	"strconv"
	"strings"
)

type Window struct {
	Limit int    `json:"limit"`
	After string `json:"after"`
}

// Use the same open lower bound on both sides. Offset pagination shifts
// after inserts/deletes, so only advance past a *shared* upper bound.
func (s *Source) readWindow(ctx context.Context, o Object, w Window) (*Editor, int, error) {
	if w.Limit == 0 && w.After == "" {
		e, err := s.Edit(ctx, o.Schema, o.Name)
		return e, -1, err
	}
	if w.Limit < 1 || w.Limit > 500 {
		return nil, 0, errors.New("分块大小应为 1–500")
	}
	table, err := s.scope(o.Schema, o.Name)
	if err != nil {
		return nil, 0, err
	}
	e := &Editor{source: s, schema: o.Schema, name: o.Name, table: table}
	e.identity, e.Columns, err = e.describe(ctx, s.db)
	if err != nil {
		return nil, 0, err
	}
	pk := -1
	for i, c := range e.Columns {
		if !c.Primary {
			continue
		}
		if pk != -1 {
			return nil, 0, errors.New("分块模式需要单列整数主键")
		}
		switch strings.ToLower(c.Type) {
		case "integer", "bigint", "smallint", "int", "mediumint", "tinyint", "int2", "int4", "int8":
		default:
			return nil, 0, errors.New("分块模式仅支持有符号整数主键")
		}
		pk = i
	}
	if pk < 0 {
		return nil, 0, errors.New("未找到主键")
	}
	key := s.driver.Quote(e.Columns[pk].Name)
	var args []any
	tail := ""
	if w.After != "" {
		n, err := strconv.ParseInt(w.After, 10, 64)
		if err != nil || strconv.FormatInt(n, 10) != w.After {
			return nil, 0, errors.New("无效的起始主键")
		}
		param := "?"
		if s.Profile.Kind == Postgres {
			param = "$1"
		}
		tail = " WHERE " + key + " > " + param
		args = append(args, n)
	}
	tail += " ORDER BY " + key + " ASC LIMIT " + strconv.Itoa(w.Limit+1)
	if err = e.loadRows(ctx, s.db, tail, args, w.Limit); err != nil {
		return nil, 0, err
	}
	return e, pk, nil
}
func alignWindows(l, r *Editor, pk int, w Window, d *Difference) error {
	keys := map[int64]bool{}
	for _, ed := range []*Editor{l, r} {
		var last int64
		for i, row := range ed.Rows {
			if ed.source.Profile.Kind == SQLite {
				if _, ok := ed.raw[i][pk].(int64); !ok {
					return errors.New("SQLite 主键含非整数值")
				}
			}
			k, err := strconv.ParseInt(*row[pk], 10, 64)
			if err != nil || strconv.FormatInt(k, 10) != *row[pk] || i > 0 && k <= last {
				return errors.New("无法按整数主键稳定排序")
			}
			keys[k] = true
			last = k
		}
	}
	sorted := make([]int64, 0, len(keys))
	for k := range keys {
		sorted = append(sorted, k)
	}
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	if len(sorted) == 0 {
		return nil
	}
	d.More = l.More || r.More || len(sorted) > w.Limit
	d.Count = min(len(sorted), w.Limit)
	upper := sorted[d.Count-1]
	d.First = strconv.FormatInt(sorted[0], 10)
	d.Last = strconv.FormatInt(upper, 10)
	for _, ed := range []*Editor{l, r} {
		for i, row := range ed.Rows {
			n, _ := strconv.ParseInt(*row[pk], 10, 64)
			if n > upper {
				ed.Rows = ed.Rows[:i]
				ed.raw = ed.raw[:i]
				break
			}
		}
		ed.More = d.More
	}
	return nil
}
