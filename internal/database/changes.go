package database

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// A missing column on INSERT means DEFAULT. An explicit nil means SQL NULL.
type Change struct {
	Op     string          `json:"op"`
	Row    int             `json:"row"`
	Values map[int]*string `json:"values"`
}
type StatementPlan struct {
	SQL    string    `json:"sql"`
	Args   []any     `json:"args"`
	Change Change    `json:"change"`
	Before []*string `json:"before"`
	lookup string
	key    []any
}

var integerType = regexp.MustCompile(`^(tinyint|smallint|int|integer|mediumint|bigint|int2|int4|int8)(\b|$)`)
var integerValue = regexp.MustCompile(`^[+-]?[0-9]+$`)
var decimalValue = regexp.MustCompile(`^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`)
var charLimit = regexp.MustCompile(`^(?:varchar|character varying|char|character)\(([0-9]+)\)`)

func validateValue(c EditColumn, v *string) error {
	if v == nil {
		if !c.Nullable || c.Primary {
			return errors.New("不能设为 NULL")
		}
		return nil
	}
	text := *v
	if strings.ContainsRune(text, 0) || len(text) > maxCell {
		return errors.New("含 NUL 字符或超过 64 KiB")
	}
	typ := strings.ToLower(c.Type)
	if integerType.MatchString(typ) {
		if !integerValue.MatchString(text) {
			return errors.New("请输入整数")
		}
		var err error
		if strings.Contains(typ, "unsigned") {
			_, err = strconv.ParseUint(text, 10, 64)
		} else {
			_, err = strconv.ParseInt(text, 10, 64)
		}
		if err != nil {
			return errors.New("整数超出范围")
		}
	}
	if strings.HasPrefix(typ, "decimal") || strings.HasPrefix(typ, "numeric") || typ == "real" || strings.HasPrefix(typ, "float") || strings.HasPrefix(typ, "double") {
		if !decimalValue.MatchString(text) {
			return errors.New("请输入有效数字")
		}
	}
	if m := charLimit.FindStringSubmatch(typ); m != nil {
		n, _ := strconv.Atoi(m[1])
		if utf8.RuneCountInString(text) > n {
			return fmt.Errorf("最多 %d 个字符", n)
		}
	}
	if (typ == "json" || typ == "jsonb") && !json.Valid([]byte(text)) {
		return errors.New("JSON 格式无效")
	}
	return nil
}

func (e *Editor) Preview(changes []Change) ([]StatementPlan, error) {
	if len(changes) == 0 || len(changes) > 500 {
		return nil, errors.New("每次请提交 1–500 行")
	}
	size := 1
	for _, ch := range changes {
		data, _ := json.Marshal(ch)
		size += len(data) + 1
		if size > 4<<20 {
			return nil, errors.New("变更超过 4 MiB，请拆分批次")
		}
	}
	ctx, cancel := e.timeout()
	defer cancel()
	var d reader = e.source.db
	if e.Active() {
		d = e.tx
	}
	if err := e.check(ctx, d); err != nil {
		return nil, err
	}
	seen := map[int]bool{}
	ordered := append([]Change{}, changes...)
	// Follow the reviewed snapshot order. Apply new rows last.
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Op == "insert" {
			return false
		}
		return ordered[j].Op == "insert" || ordered[i].Row < ordered[j].Row
	})
	out := make([]StatementPlan, 0, len(changes))
	for _, ch := range ordered {
		if ch.Op != "insert" {
			if ch.Row < 0 || ch.Row >= len(e.Rows) || seen[ch.Row] {
				return nil, errors.New("原始行不存在或重复")
			}
			seen[ch.Row] = true
		}
		plan, err := e.build(ch)
		if err != nil {
			return nil, fmt.Errorf("第 %d 行 · %w", ch.Row+1, err)
		}
		out = append(out, plan)
	}
	return out, nil
}
func (e *Editor) build(ch Change) (StatementPlan, error) {
	p := StatementPlan{Change: ch, Args: []any{}}
	if ch.Op != "update" && ch.Op != "insert" && ch.Op != "delete" {
		return p, errors.New("不支持的编辑操作")
	}
	if ch.Op == "delete" && len(ch.Values) > 0 {
		return p, errors.New("删除不能同时修改字段")
	}
	if ch.Op != "insert" {
		p.Before = e.Rows[ch.Row]
	}
	for k := range ch.Values {
		if k < 0 || k >= len(e.Columns) {
			return p, errors.New("列不存在")
		}
	}
	kind := e.source.Profile.Kind
	placeholder := func(n int) string {
		if kind == Postgres {
			return "$" + strconv.Itoa(n)
		}
		return "?"
	}
	var names, params, assign, where, find []string
	for i, c := range e.Columns {
		name := e.source.driver.Quote(c.Name)
		v, specified := ch.Values[i]
		if !specified {
			if ch.Op == "insert" && !c.Generated && !c.Defaulted && !c.Nullable {
				return p, fmt.Errorf("%s 必须填写", c.Name)
			}
			continue
		}
		if c.Generated || c.Primary && ch.Op != "insert" {
			return p, fmt.Errorf("%s 是受保护的字段", c.Name)
		}
		if err := validateValue(c, v); err != nil {
			return p, fmt.Errorf("%s · %w", c.Name, err)
		}
		if ch.Op == "update" && reflect.DeepEqual(v, p.Before[i]) {
			continue
		}
		var param any
		if v != nil {
			param = *v
		}
		p.Args = append(p.Args, param)
		mark := placeholder(len(p.Args))
		names = append(names, name)
		params = append(params, mark)
		assign = append(assign, name+" = "+mark)
	}
	if ch.Op != "insert" {
		for i, c := range e.Columns {
			if !c.Primary {
				continue
			}
			key := e.raw[ch.Row][i]
			if key == nil {
				return p, errors.New("主键不完整")
			}
			p.key = append(p.key, key)
			p.Args = append(p.Args, *p.Before[i])
			// Bind the actual native key on SQLite, including integers outside JS's range.
			name := e.source.driver.Quote(c.Name)
			where = append(where, name+" = "+placeholder(len(p.Args)))
			find = append(find, name+" = "+placeholder(len(p.key)))
		}
		if len(where) == 0 {
			return p, errors.New("缺少主键")
		}
		p.lookup = e.projection() + " WHERE " + strings.Join(find, " AND ")
		if kind != SQLite {
			p.lookup += " FOR UPDATE"
		}
	}
	join := func(list []string) string { return strings.Join(list, ", ") }
	guard := ""
	if kind == SQLite {
		guard = " OR ABORT"
	}
	switch ch.Op {
	case "insert":
		p.SQL = "INSERT" + guard + " INTO " + e.table
		if len(names) > 0 {
			p.SQL += " (" + join(names) + ") VALUES (" + join(params) + ")"
		} else if kind == MySQL {
			p.SQL += " () VALUES ()"
		} else {
			p.SQL += " DEFAULT VALUES"
		}
	case "update":
		if len(assign) == 0 {
			return p, errors.New("没有实际修改")
		}
		p.SQL = "UPDATE" + guard + " " + e.table + " SET " + join(assign) + " WHERE " + strings.Join(where, " AND ")
	case "delete":
		p.SQL = "DELETE FROM " + e.table + " WHERE " + strings.Join(where, " AND ")
	}
	return p, nil
}
func (e *Editor) verifyRow(ctx context.Context, p StatementPlan) error {
	rows, err := e.tx.QueryContext(ctx, p.lookup, p.key...)
	if err != nil {
		return err
	}
	defer rows.Close()
	if !rows.Next() {
		if rows.Err() != nil {
			return rows.Err()
		}
		return errors.New("并发冲突，记录已删除或主键已改变")
	}
	raw, values, err := e.scan(rows)
	if err != nil {
		return err
	}
	if rows.Next() {
		return errors.New("主键定位了多行，已阻止执行")
	}
	if rows.Err() != nil {
		return rows.Err()
	}
	for i, v := range raw {
		if !reflect.DeepEqual(v, e.raw[p.Change.Row][i]) {
			display := func(s *string) string {
				if s == nil {
					return "NULL"
				}
				return fmt.Sprintf("%.120q", *s)
			}
			return fmt.Errorf("并发冲突 · %s 原值 %s，库内现值 %s。请重新加载并核对草稿", e.Columns[i].Name, display(p.Before[i]), display(values[i]))
		}
	}
	return nil
}

// Execute never commits. Read and compare under row locks (SQLite takes an
// immediate write transaction), so collation cannot hide a concurrent change.
func (e *Editor) Execute(plans []StatementPlan, refresh bool) error {
	if e.rollbackOnly {
		return errors.New("当前事务异常，请回滚")
	}
	ctx, cancel := e.timeout()
	defer cancel()
	if !e.Active() {
		if err := e.begin(ctx); err != nil {
			return err
		}
	} else if err := e.lockTable(ctx); err != nil {
		return err
	}
	for _, p := range plans {
		if err := e.executeRow(ctx, p); err != nil {
			return fmt.Errorf("第 %d 行 · %w", p.Change.Row+1, err)
		}
	}
	if refresh {
		return e.load(ctx, e.tx)
	}
	return nil
}
func (e *Editor) executeRow(ctx context.Context, p StatementPlan) error {
	args := append([]any(nil), p.Args...)
	if p.lookup != "" {
		if err := e.verifyRow(ctx, p); err != nil {
			return err
		}
		copy(args[len(args)-len(p.key):], p.key)
	}
	r, err := e.tx.ExecContext(ctx, p.SQL, args...)
	if err != nil {
		return err
	}
	n, err := r.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return fmt.Errorf("预期影响 1 行，实际 %d 行", n)
	}
	return nil
}
