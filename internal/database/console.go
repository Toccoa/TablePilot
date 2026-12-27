package database

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strconv"
	"strings"
)

// The write console accepts a small grammar and compiles it to checked row
// operations. No user SQL fragments are sent to a writable connection.
type token struct{ kind, text string }
type parser struct {
	tokens []token
	kind   string
}

func lex(kind, text string) (*parser, error) {
	if len(text) > 1<<20 || strings.ContainsRune(text, 0) {
		return nil, errors.New("语句过长或包含 NUL")
	}
	p := &parser{kind: kind}
	for i := 0; i < len(text); {
		if len(p.tokens) > 50000 {
			return nil, errors.New("语句过长，请拆分执行")
		}
		c := text[i]
		switch {
		case strings.IndexByte(" \t\r\n", c) >= 0:
			i++
			continue
		case strings.HasPrefix(text[i:], "--") && (kind != MySQL || i+2 == len(text) || text[i+2] <= ' '), c == '#' && kind == MySQL:
			n := strings.IndexAny(text[i:], "\r\n")
			if n < 0 {
				i = len(text)
			} else {
				i += n
			}
			continue
		case strings.HasPrefix(text[i:], "/*"):
			n := strings.Index(text[i+2:], "*/")
			if n < 0 || strings.HasPrefix(text[i:], "/*!") || strings.HasPrefix(text[i:], "/*M!") || strings.Contains(text[i+2:i+2+n], "/*") {
				return nil, errors.New("不支持嵌套或可执行注释")
			}
			i += n + 4
			continue
		case c == '\'' || c == '"' || c == 96:
			if c == 96 && kind == Postgres || c == '"' && kind == MySQL {
				return nil, errors.New("请使用当前数据库的标识符引号，字符串使用单引号")
			}
			i++
			var b strings.Builder
			closed := false
			for i < len(text) {
				ch := text[i]
				i++
				if ch == c {
					if i == len(text) || text[i] != c {
						closed = true
						break
					}
					i++
				} else if ch == '\\' && kind != SQLite {
					return nil, errors.New("请用连续两个单引号转义引号，不支持反斜杠转义")
				}
				b.WriteByte(ch)
			}
			if !closed {
				return nil, errors.New("引号未闭合")
			}
			k := "name"
			if c == '\'' {
				k = "str"
			}
			p.tokens = append(p.tokens, token{k, b.String()})
		case c >= '0' && c <= '9' || c == '-' || c == '+':
			start := i
			i++
			for i < len(text) && strings.IndexByte("0123456789.eE+-", text[i]) >= 0 {
				i++
			}
			if !decimalValue.MatchString(text[start:i]) {
				return nil, errors.New("只支持数值字面量")
			}
			p.tokens = append(p.tokens, token{"num", text[start:i]})
		case ident(c):
			start := i
			for i < len(text) && ident(text[i]) {
				i++
			}
			p.tokens = append(p.tokens, token{"word", text[start:i]})
		case strings.IndexByte(".,();*=!<>", c) >= 0:
			start := i
			i++
			if i < len(text) && (c == '!' || c == '<' || c == '>') && (text[i] == '=' || c == '<' && text[i] == '>') {
				i++
			}
			p.tokens = append(p.tokens, token{"symbol", text[start:i]})
		default:
			return nil, errors.New("不支持此语法。请使用单表语句和字面量")
		}
	}
	if n := len(p.tokens); n > 0 && p.tokens[n-1] == (token{"symbol", ";"}) {
		p.tokens = p.tokens[:n-1]
	}
	for _, t := range p.tokens {
		if t.kind == "symbol" && t.text == ";" {
			return nil, errors.New("每次只允许一条语句，请选中要运行的 SQL")
		}
	}
	return p, nil
}
func (p *parser) peek() token {
	if len(p.tokens) == 0 {
		return token{}
	}
	return p.tokens[0]
}
func (p *parser) take(s string) bool {
	t := p.peek()
	if (t.kind == "word" || t.kind == "symbol") && strings.EqualFold(s, t.text) {
		p.tokens = p.tokens[1:]
		return true
	}
	return false
}
func (p *parser) name() (string, error) {
	t := p.peek()
	if t.kind != "name" && t.kind != "word" || t.text == "" {
		return "", errors.New("请检查表名或字段名")
	}
	p.tokens = p.tokens[1:]
	if p.kind == Postgres && t.kind == "word" {
		return strings.ToLower(t.text), nil
	}
	return t.text, nil
}
func (p *parser) value() (*string, error) {
	if p.take("NULL") {
		return nil, nil
	}
	t := p.peek()
	if t.kind == "str" || t.kind == "num" {
		p.tokens = p.tokens[1:]
		return &t.text, nil
	}
	if p.take("TRUE") || p.take("FALSE") {
		v := strings.ToLower(t.text)
		if p.kind != Postgres {
			if v == "true" {
				v = "1"
			} else {
				v = "0"
			}
		}
		return &v, nil
	}
	return nil, errors.New("请使用单引号字符串、数字、布尔值或 NULL，不支持函数及表达式")
}
func (p *parser) target(s *Source) (string, string, error) {
	name, err := p.name()
	if err != nil {
		return "", "", err
	}
	if p.take(".") {
		table, err := p.name()
		return name, table, err
	}
	schema := s.Profile.DB
	if p.kind == SQLite {
		schema = "main"
	} else if p.kind == Postgres {
		schema = "public"
	}
	return schema, name, nil
}
func (p *parser) column(cols []EditColumn) (int, error) {
	name, err := p.name()
	if err != nil {
		return -1, err
	}
	for i, c := range cols {
		if name == c.Name || p.kind != Postgres && strings.EqualFold(name, c.Name) {
			return i, nil
		}
	}
	return -1, fmt.Errorf("未找到字段 %s", name)
}
func (p *parser) where(s *Source, cols []EditColumn, mandatory bool) (string, []any, error) {
	if !p.take("WHERE") {
		if mandatory {
			return "", nil, errors.New("已阻止无 WHERE 的全表写入")
		}
		return "", nil, nil
	}
	tail := " WHERE "
	var args []any
	value := func() (string, error) {
		v, err := p.value()
		if err != nil {
			return "", err
		}
		if v == nil {
			return "", errors.New("请使用 IS NULL 或 IS NOT NULL")
		}
		args = append(args, *v)
		if len(args) > 500 {
			return "", errors.New("筛选参数超过 500 个")
		}
		return s.marker(len(args)), nil
	}
	for {
		i, err := p.column(cols)
		if err != nil {
			return "", nil, err
		}
		tail += s.driver.Quote(cols[i].Name)
		if p.take("IS") {
			tail += " IS "
			if p.take("NOT") {
				tail += "NOT "
			}
			if !p.take("NULL") {
				return "", nil, errors.New("IS 仅支持 NULL")
			}
			tail += "NULL"
		} else if p.take("IN") {
			if !p.take("(") {
				return "", nil, errors.New("IN 需要值列表")
			}
			var marks []string
			for {
				v, err := value()
				if err != nil {
					return "", nil, err
				}
				marks = append(marks, v)
				if !p.take(",") {
					break
				}
			}
			if !p.take(")") {
				return "", nil, errors.New("IN 缺少右括号")
			}
			tail += " IN (" + strings.Join(marks, ", ") + ")"
		} else {
			op := ""
			for _, kw := range []string{"=", "<>", "!=", ">", ">=", "<", "<=", "LIKE"} {
				if p.take(kw) {
					op = kw
					break
				}
			}
			if op == "" {
				return "", nil, errors.New("不支持的 WHERE 比较条件")
			}
			v, err := value()
			if err != nil {
				return "", nil, err
			}
			tail += " " + op + " " + v
		}
		if p.take("AND") {
			tail += " AND "
		} else if p.take("OR") {
			tail += " OR "
		} else {
			break
		}
	}
	return tail, args, nil
}

func (s *Source) Console() *Editor { return &Editor{source: s} }
func (e *Editor) BeginConsole() error {
	if e.Active() {
		return errors.New("事务已开启")
	}
	ctx, cancel := e.timeout()
	defer cancel()
	e.table = ""
	err := e.begin(ctx)
	if err != nil && e.Active() {
		_ = e.Finish(false)
	}
	return err
}
func (e *Editor) current() reader {
	if e.Active() {
		return e.tx
	}
	return e.source.db
}
func (e *Editor) Target() string { return e.table }
func (e *Editor) PrepareSQL(text string) ([]StatementPlan, error) {
	s := e.source
	p, err := lex(s.Profile.Kind, text)
	if err != nil {
		return nil, err
	}
	var op string
	switch {
	case p.take("INSERT") && p.take("INTO"):
		op = "insert"
	case p.take("UPDATE"):
		op = "update"
	case p.take("DELETE") && p.take("FROM"):
		op = "delete"
	default:
		return nil, errors.New("写入仅支持单表 INSERT、UPDATE、DELETE。事务由工具栏管理")
	}
	schema, name, err := p.target(s)
	if err != nil {
		return nil, err
	}
	table, err := s.scope(schema, name)
	if err != nil {
		return nil, err
	}
	ctx, cancel := e.timeout()
	defer cancel()
	d := e.current()
	candidate := *e
	candidate.schema, candidate.name, candidate.table = schema, name, table
	candidate.Snapshot = Snapshot{}
	candidate.identity, candidate.Columns, err = candidate.describe(ctx, d)
	if err != nil {
		return nil, err
	}
	cols := candidate.Columns
	var changes []Change
	if op == "insert" {
		if !p.take("(") {
			return nil, errors.New("INSERT 必须指定字段列表")
		}
		var indexes []int
		seen := map[int]bool{}
		for {
			i, err := p.column(cols)
			if err != nil {
				return nil, err
			}
			if seen[i] {
				return nil, errors.New("字段重复")
			}
			seen[i] = true
			indexes = append(indexes, i)
			if !p.take(",") {
				break
			}
		}
		if !p.take(")") || !p.take("VALUES") {
			return nil, errors.New("请使用 INSERT INTO 表 (列) VALUES (值)")
		}
		for {
			if !p.take("(") {
				return nil, errors.New("缺少 VALUES 左括号")
			}
			ch := Change{Op: op, Row: len(changes), Values: map[int]*string{}}
			for j, i := range indexes {
				if j > 0 && !p.take(",") {
					return nil, errors.New("值的数量与列数不一致")
				}
				v, err := p.value()
				if err != nil {
					return nil, err
				}
				ch.Values[i] = v
			}
			if !p.take(")") {
				return nil, errors.New("请检查值的数量和右括号")
			}
			changes = append(changes, ch)
			if !p.take(",") {
				break
			}
		}
	} else {
		values := map[int]*string{}
		if op == "update" {
			if !p.take("SET") {
				return nil, errors.New("UPDATE 缺少 SET")
			}
			for {
				i, err := p.column(cols)
				if err != nil {
					return nil, err
				}
				if _, exists := values[i]; exists || !p.take("=") {
					return nil, errors.New("字段重复或缺少等号")
				}
				v, err := p.value()
				if err != nil {
					return nil, err
				}
				values[i] = v
				if !p.take(",") {
					break
				}
			}
		}
		tail, args, err := p.where(s, cols, true)
		if err != nil {
			return nil, err
		}
		if len(p.tokens) > 0 {
			return nil, errors.New("不支持此条件语法或额外子句")
		}
		if err = candidate.loadRows(ctx, d, tail+candidate.keyOrder()+" LIMIT 501", args, 500); err != nil {
			return nil, err
		}
		if candidate.More {
			return nil, errors.New("匹配超过 500 行，请缩小 WHERE 范围")
		}
		if len(candidate.Rows) == 0 {
			return nil, errors.New("条件未匹配任何行，未执行写入")
		}
		for i := range candidate.Rows {
			if op == "update" {
				same := true
				for j, v := range values {
					if cols[j].Primary || cols[j].Generated || !reflect.DeepEqual(v, candidate.Rows[i][j]) {
						same = false
						break
					}
				}
				if same {
					continue
				}
			}
			changes = append(changes, Change{Op: op, Row: i, Values: values})
		}
	}
	if len(p.tokens) > 0 {
		return nil, errors.New("不支持多余的 SQL 子句")
	}
	if len(changes) == 0 {
		return nil, errors.New("匹配行的值均未改变，未执行写入")
	}
	plans, err := candidate.Preview(changes)
	if err != nil {
		return nil, err
	}
	*e = candidate
	return plans, nil
}
func (e *Editor) keyOrder() string {
	var keys []string
	for _, c := range e.Columns {
		if c.Primary {
			keys = append(keys, e.source.driver.Quote(c.Name))
		}
	}
	return " ORDER BY " + strings.Join(keys, ", ")
}

// Inside a read-write transaction, compile reads too. This keeps untrusted
// functions, writable CTEs and transaction-control commands off the connection.
func (e *Editor) ReadConsole(ctx context.Context, text string) (Batch, error) {
	s := e.source
	p, err := lex(s.Profile.Kind, text)
	if err != nil {
		return Batch{}, err
	}
	if !p.take("SELECT") || !e.Active() {
		return Batch{}, errors.New("事务内仅支持单表 SELECT")
	}
	var fields []string
	explicit := false
	if p.take("*") {
		fields = []string{"*"}
	} else if len(p.tokens) > 1 && p.tokens[1] == (token{"symbol", "("}) && p.take("COUNT") {
		if !p.take("(") || !p.take("*") || !p.take(")") {
			return Batch{}, errors.New("事务内聚合仅支持 COUNT(*)")
		}
		fields = []string{"COUNT(*)"}
	} else {
		for {
			explicit = true
			v, err := p.name()
			if err != nil {
				return Batch{}, err
			}
			fields = append(fields, v)
			if !p.take(",") {
				break
			}
		}
	}
	if !p.take("FROM") {
		return Batch{}, errors.New("事务内请使用 SELECT 列 FROM 表")
	}
	schema, name, err := p.target(s)
	if err != nil {
		return Batch{}, err
	}
	table, err := s.scope(schema, name)
	if err != nil {
		return Batch{}, err
	}
	candidate := *e
	candidate.schema, candidate.name, candidate.table = schema, name, table
	_, cols, err := candidate.describe(ctx, e.tx)
	if err != nil {
		return Batch{}, err
	}
	if explicit {
		for i, name := range fields {
			found := false
			for _, c := range cols {
				if name == c.Name || s.Profile.Kind != Postgres && strings.EqualFold(name, c.Name) {
					fields[i] = s.driver.Quote(c.Name)
					found = true
					break
				}
			}
			if !found {
				return Batch{}, fmt.Errorf("未找到字段 %s", name)
			}
		}
	}
	where, args, err := p.where(s, cols, false)
	if err != nil {
		return Batch{}, err
	}
	if p.take("ORDER") {
		if !p.take("BY") {
			return Batch{}, errors.New("ORDER 缺少 BY")
		}
		i, err := p.column(cols)
		if err != nil {
			return Batch{}, err
		}
		where += " ORDER BY " + s.driver.Quote(cols[i].Name)
		if p.take("DESC") {
			where += " DESC"
		} else {
			p.take("ASC")
		}
	}
	if p.take("LIMIT") {
		n, err := strconv.Atoi(p.peek().text)
		if p.peek().kind != "num" || n < 0 || err != nil {
			return Batch{}, errors.New("无效 LIMIT")
		}
		p.tokens = p.tokens[1:]
		where += " LIMIT " + strconv.Itoa(n)
	}
	if len(p.tokens) != 0 {
		return Batch{}, errors.New("事务内支持单表查询、比较条件、单列排序和 LIMIT")
	}
	return collect(ctx, e.tx, "SELECT "+strings.Join(fields, ", ")+" FROM "+table+where, args)
}
