package database

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

type Filter struct {
	Field string `json:"field"`
	Op    string `json:"op"`
	Value string `json:"value"`
}
type Page struct {
	Index   int      `json:"index"`
	Size    int      `json:"size"`
	Sort    string   `json:"sort"`
	Desc    bool     `json:"desc"`
	Any     bool     `json:"any"`
	Filters []Filter `json:"filters"`
}
type PageResult struct {
	Metadata []Column `json:"metadata"`
	Batch
	More bool   `json:"more"`
	SQL  string `json:"sql"`
}

func (s *Source) marker(i int) string {
	if s.Profile.Kind == Postgres {
		return "$" + strconv.Itoa(i)
	}
	return "?"
}
func (s *Source) scope(schema, name string) (string, error) {
	if name == "" || schema == "" || strings.ContainsRune(schema+name, 0) {
		return "", errors.New("无效的表名")
	}
	if s.Profile.Kind == SQLite && schema != "main" || s.Profile.Kind == MySQL && schema != s.Profile.DB {
		return "", errors.New("表不属于当前数据库")
	}
	return s.driver.Quote(schema) + "." + s.driver.Quote(name), nil
}
func (s *Source) pageClause(p Page, cols []EditColumn, display bool) (string, []any, error) {
	tail, args, err := s.filterClause(p, cols, display)
	if err != nil {
		return "", nil, err
	}
	return tail + fmt.Sprintf(" LIMIT %d OFFSET %d", p.Size+1, p.Index*p.Size), args, nil
}
func (s *Source) filterClause(p Page, cols []EditColumn, display bool) (string, []any, error) {
	if p.Index < 0 || p.Index > 100000000 || p.Size < 1 || p.Size > 500 || len(p.Filters) > 12 {
		return "", nil, errors.New("无效的分页或筛选范围")
	}
	known := map[string]bool{}
	var order, pred []string
	var args []any
	q := s.driver.Quote
	for _, c := range cols {
		known[c.Name] = true
	}
	if p.Sort != "" {
		if !known[p.Sort] {
			return "", nil, errors.New("排序列已失效")
		}
		dir := " ASC"
		if p.Desc {
			dir = " DESC"
		}
		order = append(order, q(p.Sort)+dir)
	}
	for _, c := range cols {
		if c.Primary && c.Name != p.Sort {
			order = append(order, q(c.Name))
		}
	}
	for _, f := range p.Filters {
		if !known[f.Field] || len(f.Value) > maxCell || strings.ContainsRune(f.Value, 0) {
			return "", nil, errors.New("筛选字段或值无效")
		}
		key := q(f.Field)
		mark := func() string {
			if display {
				return "'" + strings.ReplaceAll(f.Value, "'", "''") + "'"
			}
			return s.marker(len(args) + 1)
		}
		switch f.Op {
		case "IS NULL", "IS NOT NULL":
			pred = append(pred, key+" "+f.Op)
			continue
		case "=", "<>", "<", ">", "<=", ">=":
			pred = append(pred, key+" "+f.Op+" "+mark())
		case "contains", "prefix":
			v := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(f.Value)
			if f.Op == "contains" {
				v = "%" + v
			}
			f.Value = v + "%"
			if s.Profile.Kind == Postgres {
				key += "::text"
			}
			pred = append(pred, key+" LIKE "+mark()+" ESCAPE '!'")
		default:
			return "", nil, errors.New("不支持的条件操作符")
		}
		args = append(args, f.Value)
	}
	tail := ""
	if len(pred) > 0 {
		sep := " AND "
		if p.Any {
			sep = " OR "
		}
		tail = " WHERE " + strings.Join(pred, sep)
	}
	if len(order) > 0 {
		tail += " ORDER BY " + strings.Join(order, ", ")
	}
	return tail, args, nil
}
func (s *Source) Browse(ctx context.Context, schema, name string, p Page) (PageResult, error) {
	table, err := s.scope(schema, name)
	if err != nil {
		return PageResult{}, err
	}
	columns, err := s.Columns(ctx, schema, name)
	if err != nil {
		return PageResult{}, err
	}
	cols := make([]EditColumn, len(columns))
	for i, c := range columns {
		cols[i] = EditColumn{Name: c.Name, Primary: c.Primary}
	}
	tail, args, err := s.pageClause(p, cols, false)
	if err != nil {
		return PageResult{}, err
	}
	query := "SELECT * FROM " + table + tail
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: s.Profile.Kind != SQLite})
	if err != nil {
		return PageResult{}, err
	}
	defer tx.Rollback()
	result, err := collect(ctx, tx, query, args)
	if err != nil {
		return PageResult{}, err
	}
	if result.Truncated {
		return PageResult{}, errors.New("单页超过 16 MiB，请减小每页行数")
	}
	more := len(result.Rows) > p.Size
	if more {
		result.Rows = result.Rows[:p.Size]
	}
	// SQL copied to the read-only console must be runnable. Only render
	// literals for that view; executed queries always bind values.
	shown := "SELECT * FROM " + table
	if len(args) == 0 {
		shown += tail
	} else {
		// Rebuild through the same validated AST, with string quoting controlled here.
		if s.Profile.Kind != SQLite {
			for _, arg := range args {
				if strings.Contains(arg.(string), "\\") {
					shown = ""
					break
				}
			}
		}
		if shown != "" {
			display, _, _ := s.pageClause(p, cols, true)
			shown += display
		}
	}
	if shown != "" {
		shown = strings.TrimSuffix(shown, fmt.Sprintf(" LIMIT %d OFFSET %d", p.Size+1, p.Index*p.Size)) + fmt.Sprintf(" LIMIT %d OFFSET %d;", p.Size, p.Index*p.Size)
	}
	return PageResult{Batch: result, More: more, SQL: shown, Metadata: columns}, nil
}
func collect(ctx context.Context, db reader, query string, args []any) (Batch, error) {
	start := time.Now()
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return Batch{}, err
	}
	var out Batch
	err = readRows(rows, start, func(b Batch) error {
		if b.Cols != nil {
			out.Cols = b.Cols
			out.Types = b.Types
		}
		out.Rows = append(out.Rows, b.Rows...)
		out.MS = b.MS
		out.Clipped = b.Clipped
		out.Truncated = b.Truncated
		out.Done = b.Done
		return nil
	})
	if out.Rows == nil {
		out.Rows = [][]any{}
	}
	return out, err
}
