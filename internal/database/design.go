package database

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"strconv"
	"strings"
)

type FieldSpec struct {
	Name     string  `json:"name"`
	Type     string  `json:"type"`
	Primary  bool    `json:"primary"`
	Nullable bool    `json:"nullable"`
	Default  *string `json:"default"`
}
type Design struct {
	Original  string      `json:"original"`
	Body      string      `json:"body"`
	Keys      []string    `json:"keys"`
	Unique    bool        `json:"unique"`
	Parent    string      `json:"parent"`
	Reference string      `json:"reference"`
	Rule      string      `json:"rule"`
	Schema    string      `json:"schema"`
	Table     string      `json:"table"`
	Action    string      `json:"action"`
	Column    string      `json:"column"`
	Name      string      `json:"name"`
	Fields    []FieldSpec `json:"fields"`
}
type DesignPlan struct {
	before   string
	attrs    []Attribute
	parentID string
	parent   []EditColumn
	SQL      string `json:"sql"`
	Risk     bool   `json:"risk"`
	request  Design
	identity string
	columns  []EditColumn
}

var sqlType = regexp.MustCompile(`^(?:INT|INTEGER|BIGINT|TEXT|REAL|BOOLEAN|DATE|TIMESTAMP|VARCHAR\([1-9][0-9]{0,3}\)|DECIMAL\(([1-9]|[12][0-9]|3[0-8]),([0-9]|[12][0-9]|30)\))$`)

func validType(t string) bool {
	m := sqlType.FindStringSubmatch(t)
	if m == nil {
		return false
	}
	p, _ := strconv.Atoi(m[1])
	scale, _ := strconv.Atoi(m[2])
	return scale <= p
}
func designName(s string) bool {
	return s != "" && len(s) <= 63 && strings.TrimSpace(s) == s && !strings.ContainsAny(s, "\x00\r\n\t\\")
}
func (s *Source) PlanDesign(ctx context.Context, r Design) (DesignPlan, error) {
	return s.planDesign(ctx, s.db, r)
}
func (s *Source) planDesign(ctx context.Context, d reader, r Design) (DesignPlan, error) {
	var empty DesignPlan
	table, err := s.scope(r.Schema, r.Table)
	if err != nil {
		return empty, err
	}
	if r.Action == "routine" {
		return s.planRoutine(ctx, d, r)
	}
	if !designName(r.Table) || s.Profile.Kind == SQLite && strings.HasPrefix(strings.ToLower(r.Table), "sqlite_") || s.Profile.Kind == Postgres && (strings.HasPrefix(r.Schema, "pg_") || r.Schema == "information_schema" || !designName(r.Schema)) {
		return empty, errors.New("请检查表名和 Schema，名称最多 63 字节，禁止系统对象")
	}
	q := s.driver.Quote
	if r.Action == "editView" {
		return s.editView(ctx, d, r, table)
	}
	plan := DesignPlan{request: r}
	var target *EditColumn
	if r.Action != "create" {
		e := Editor{source: s, name: r.Table, schema: r.Schema}
		plan.identity, plan.columns, err = e.structure(ctx, d, false)
		if err != nil {
			return empty, err
		}
		plan.attrs, err = s.attributes(ctx, d, r.Schema, r.Table)
		if err != nil {
			return empty, err
		}
		switch r.Action {
		case "createView":
			if !designName(r.Name) || strings.EqualFold(r.Name, r.Table) || strings.HasPrefix(strings.ToLower(r.Name), "sqlite_") || len(r.Keys) == 0 || len(r.Keys) > 512 {
				return empty, errors.New("请指定视图名并选择字段")
			}
			available := map[string]bool{}
			for _, c := range plan.columns {
				available[c.Name] = true
			}
			fields := []string{}
			for _, key := range r.Keys {
				if !available[key] {
					return empty, errors.New("字段不存在或重复")
				}
				delete(available, key)
				fields = append(fields, q(key))
			}
			view := q(r.Schema) + "." + q(r.Name)
			prefix := "CREATE VIEW " + view
			switch s.Profile.Kind {
			case MySQL:
				prefix = "CREATE SQL SECURITY INVOKER VIEW " + view
			case Postgres:
				prefix += " WITH (security_invoker=true)"
			case SQLite:
				table = q(r.Table)
			}
			plan.SQL = prefix + " AS SELECT " + strings.Join(fields, ", ") + " FROM " + table
			plan.Risk = true
			return plan, nil
		case "renameTable":
			if !designName(r.Name) || strings.EqualFold(r.Name, r.Table) || strings.HasPrefix(strings.ToLower(r.Name), "sqlite_") {
				return empty, errors.New("请填写有效的新表名")
			}
			plan.SQL = "ALTER TABLE " + table + " RENAME TO " + q(r.Name)
			plan.Risk = true
			return plan, nil
		case "addIndex", "addForeign", "dropIndex", "dropForeign":
			if err := s.relationDDL(ctx, d, &plan, table); err != nil {
				return empty, err
			}
			return plan, nil
		}
		for i, c := range plan.columns {
			if c.Name == r.Column {
				target = &plan.columns[i]
			}
		}
		if r.Action != "add" && target == nil {
			return empty, errors.New("目标字段不存在，请刷新结构")
		}
		if target != nil && r.Action != "index" && (target.Primary || target.Generated) {
			return empty, errors.New("主键和生成列受保护")
		}
	}
	seen := map[string]bool{}
	for _, c := range plan.columns {
		seen[strings.ToLower(c.Name)] = true
	}
	var defs, keys []string
	for _, f := range r.Fields {
		if !designName(f.Name) || seen[strings.ToLower(f.Name)] || !validType(f.Type) {
			return empty, errors.New("请检查字段名、重复列或类型参数")
		}
		seen[strings.ToLower(f.Name)] = true
		def := q(f.Name) + " " + f.Type
		if f.Primary {
			if r.Action != "create" {
				return empty, errors.New("仅新建表时允许指定主键")
			}
			keys = append(keys, q(f.Name))
		}
		if !f.Nullable || f.Primary {
			def += " NOT NULL"
		}
		if f.Default != nil {
			v := *f.Default
			if len(v) > 1024 || strings.ContainsAny(v, "\x00\\") {
				return empty, errors.New("默认值只接受不含反斜杠的短字面量")
			}
			if err := validateValue(EditColumn{Type: f.Type}, f.Default); err != nil {
				return empty, fmt.Errorf("%s 默认值 · %w", f.Name, err)
			}
			def += " DEFAULT '" + strings.ReplaceAll(v, "'", "''") + "'"
		}
		defs = append(defs, def)
	}
	alter := "ALTER TABLE " + table + " "
	switch r.Action {
	case "create":
		if len(defs) == 0 || len(defs) > 128 {
			return empty, errors.New("请设置 1–128 个字段")
		}
		if len(keys) > 0 {
			defs = append(defs, "PRIMARY KEY ("+strings.Join(keys, ", ")+")")
		}
		plan.SQL = "CREATE TABLE " + table + " (\n  " + strings.Join(defs, ",\n  ") + "\n)"
		if s.Profile.Kind == MySQL {
			plan.SQL += " ENGINE=InnoDB"
		}
	case "add":
		if len(defs) != 1 {
			return empty, errors.New("每次添加一个字段")
		}
		if !r.Fields[0].Nullable && r.Fields[0].Default == nil {
			return empty, errors.New("新增非空字段必须提供默认值")
		}
		plan.SQL = alter + "ADD COLUMN " + defs[0]
	case "rename":
		if !designName(r.Name) || seen[strings.ToLower(r.Name)] {
			return empty, errors.New("请填写没有重复的新列名")
		}
		plan.SQL = alter + "RENAME COLUMN " + q(r.Column) + " TO " + q(r.Name)
		plan.Risk = true
	case "drop":
		if len(plan.columns) <= 1 {
			return empty, errors.New("不能删除最后一列")
		}
		plan.SQL = alter + "DROP COLUMN " + q(r.Column)
		plan.Risk = true
	case "type":
		if s.Profile.Kind != Postgres || !validType(r.Name) {
			return empty, errors.New("此类型变更暂不支持")
		}
		plan.SQL = alter + "ALTER COLUMN " + q(r.Column) + " TYPE " + r.Name
		plan.Risk = true
	case "index":
		if !designName(r.Name) {
			return empty, errors.New("请填写索引名")
		}
		if s.Profile.Kind == SQLite {
			table = q(r.Table)
		}
		plan.SQL = "CREATE INDEX " + q(r.Name) + " ON " + table + " (" + q(r.Column) + ")"
	default:
		return empty, errors.New("不支持此结构操作")
	}
	return plan, nil
}
func (s *Source) ExecuteDesign(ctx context.Context, plan DesignPlan) error {
	var d reader = s.db
	e := s.Console()
	if s.Profile.Kind != MySQL {
		if err := e.BeginConsole(); err != nil {
			return err
		}
		defer func() {
			if e.Active() {
				_ = e.Finish(false)
			}
		}()
		d = e.tx
		if s.Profile.Kind == Postgres && plan.request.Action != "create" && plan.request.Action != "routine" {
			table, err := s.scope(plan.request.Schema, plan.request.Table)
			if err != nil {
				return err
			}
			if _, err = e.tx.ExecContext(ctx, "LOCK TABLE "+table+" IN ACCESS EXCLUSIVE MODE"); err != nil {
				return err
			}
		}
	}
	latest, err := s.planDesign(ctx, d, plan.request)
	if err != nil {
		return err
	}
	if !reflect.DeepEqual(latest, plan) {
		return errors.New("表结构已变化，已取消执行，请刷新后重试")
	}
	if s.Profile.Kind == MySQL {
		// DDL implicitly commits. Execute one statement outside user transactions.
		_, err = s.db.ExecContext(ctx, plan.SQL)
		if err != nil {
			return fmt.Errorf("请先复核实际表结构，勿直接重试 · %w", err)
		}
		return nil
	}
	if plan.before != "" {
		if _, err = e.tx.ExecContext(ctx, plan.before); err != nil {
			return err
		}
	}
	if _, err = e.tx.ExecContext(ctx, plan.SQL); err != nil {
		return err
	}
	if plan.before != "" {
		table, _ := s.scope(plan.request.Schema, plan.request.Table)
		rows, checkErr := e.tx.QueryContext(ctx, "SELECT * FROM "+table+" LIMIT 0")
		if checkErr != nil {
			return checkErr
		}
		if err = rows.Close(); err != nil {
			return err
		}
	}
	if plan.request.Action == "routine" {
		r := plan.request
		actual, e2 := s.routine(ctx, d, r.Schema, r.Column, r.Table)
		if e2 != nil || actual.id != plan.identity || !actual.eligible || actual.body != strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(r.Body), ";")) {
			return errors.New("发布后签名或定义核验失败，已取消提交")
		}
	}
	if err = e.Finish(true); err != nil {
		return fmt.Errorf("提交结果未知，请刷新核实 · %w", err)
	}
	return nil
}

func (p DesignPlan) PreviewSQL() string {
	if p.before != "" {
		return p.before + ";\n" + p.SQL
	}
	return p.SQL
}
