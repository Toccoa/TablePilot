package database

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

type Definition struct {
	Text   string `json:"text"`
	Reason string `json:"reason"`
}

var simpleView = regexp.MustCompile("(?is)^CREATE\\s+VIEW\\s+(?:\"(?:\"\"|[^\"])+\"|\x60(?:\x60\x60|[^\x60])+\x60|\\[[^\\]]+\\]|[[:alnum:]_]+)\\s+AS\\s+(.+)$")

// Only ordinary views with compatible security and ownership options can be
// replaced. A source draft for other kinds never reaches a writable session.
func (s *Source) Definition(ctx context.Context, schema, kind, name, owner string) (Definition, error) {
	if _, err := s.scope(schema, name); err != nil {
		return Definition{}, err
	}
	if kind == "view" {
		return s.view(ctx, s.db, schema, name)
	}
	if kind == "function" || kind == "procedure" {
		m, err := s.routine(ctx, s.db, schema, kind, name)
		if err == nil && m.eligible && len(m.body) <= 1<<20 {
			return Definition{Text: m.body}, nil
		}
	}
	var query string
	args := []any{schema, name}
	switch s.Profile.Kind {
	case SQLite:
		if kind == "trigger" || kind == "index" {
			query = "SELECT sql FROM main.sqlite_schema WHERE ?1='main' AND name=?2 AND type=?3"
			args = append(args, kind)
		}
	case Postgres:
		switch kind {
		case "function", "procedure":
			query = `SELECT pg_catalog.pg_get_functiondef(p.oid) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')'=$2 AND p.prokind IN ('p','f') AND has_function_privilege(p.oid,'EXECUTE')`
		case "trigger":
			query = `SELECT pg_catalog.pg_get_triggerdef(g.oid) FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_class c ON c.oid=g.tgrelid JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname=$1 AND g.tgname=$2 AND c.relname=$3 AND NOT g.tgisinternal AND has_table_privilege(c.oid,'SELECT')`
			args = append(args, owner)
		case "index":
			query = `SELECT pg_catalog.pg_get_indexdef(i.indexrelid) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2 AND has_table_privilege(i.indrelid,'SELECT')`
		}
	case MySQL:
		switch kind {
		case "trigger":
			query = `SELECT action_statement FROM information_schema.triggers WHERE trigger_schema=? AND trigger_name=?`
		case "function", "procedure":
			query = `SELECT routine_definition FROM information_schema.routines WHERE routine_schema=? AND routine_name=? AND routine_type=?`
			args = append(args, strings.ToUpper(kind))
		}
	}
	if query == "" {
		return Definition{}, errors.New("此对象不提供 SQL 定义")
	}
	var text string
	if err := s.db.QueryRowContext(ctx, query, args...).Scan(&text); err != nil || text == "" {
		return Definition{}, errors.New("无法读取定义，请检查对象或权限")
	}
	if len(text) > 1<<20 {
		return Definition{}, errors.New("定义超过 1 MiB")
	}
	reason := "仅编辑本地草稿，可复制或导出 SQL，在受控环境审查后执行。"
	if s.Profile.Kind == MySQL {
		reason = "仅包含对象体，非完整 DDL。可编辑、复制或导出草稿。"
	}
	return Definition{Text: text, Reason: reason}, nil
}

func (s *Source) view(ctx context.Context, d reader, schema, name string) (Definition, error) {
	var def Definition
	var ok bool
	var err error
	switch s.Profile.Kind {
	case SQLite:
		var ddl string
		err = d.QueryRowContext(ctx, `SELECT sql,NOT EXISTS(SELECT 1 FROM main.sqlite_schema WHERE type='trigger' AND tbl_name=? COLLATE NOCASE) FROM main.sqlite_schema WHERE type='view' AND name=?`, name, name).Scan(&ddl, &ok)
		if m := simpleView.FindStringSubmatch(ddl); m != nil {
			def.Text = m[1]
		} else {
			def.Text = ddl
			ok = false
		}
	case Postgres:
		err = d.QueryRowContext(ctx, `SELECT pg_catalog.pg_get_viewdef(c.oid),c.relkind='v' AND coalesce(c.reloptions,ARRAY[]::text[])=ARRAY['security_invoker=true']::text[] AND c.relowner=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('v','m') AND has_table_privilege(c.oid,'SELECT')`, schema, name).Scan(&def.Text, &ok)
	case MySQL:
		err = d.QueryRowContext(ctx, `SELECT view_definition,security_type='INVOKER' AND check_option='NONE' AND definer=CURRENT_USER() FROM information_schema.views WHERE table_schema=? AND table_name=?`, schema, name).Scan(&def.Text, &ok)
		if err == nil && ok {
			// ALTER without an explicit algorithm would discard a MERGE or TEMPTABLE hint.
			table, scopeErr := s.scope(schema, name)
			if scopeErr != nil {
				return Definition{}, scopeErr
			}
			var view, ddl, charset, collation string
			err = d.QueryRowContext(ctx, "SHOW CREATE VIEW "+table).Scan(&view, &ddl, &charset, &collation)
			ok = err == nil && strings.HasPrefix(ddl, "CREATE ALGORITHM=UNDEFINED ")
		}
	}
	if err != nil || def.Text == "" {
		return Definition{}, errors.New("视图不存在或无权读取定义")
	}
	if len(def.Text) > 1<<20 {
		return Definition{}, errors.New("视图定义超过 1 MiB")
	}
	if !ok {
		def.Reason = "仅编辑草稿。该视图的权限、触发器或特殊定义无法安全保留。"
	}
	return def, nil
}
func (s *Source) editView(ctx context.Context, d reader, r Design, table string) (DesignPlan, error) {
	var empty DesignPlan
	old, e := s.view(ctx, d, r.Schema, r.Table)
	if e != nil {
		return empty, e
	}
	if old.Reason != "" {
		return empty, errors.New(old.Reason)
	}
	if old.Text != r.Original {
		return empty, errors.New("视图定义已变化，请重新打开")
	}
	body := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(r.Body), ";"))
	if !strings.HasPrefix(strings.ToUpper(body), "SELECT ") && !strings.HasPrefix(strings.ToUpper(body), "SELECT\n") && !strings.HasPrefix(strings.ToUpper(body), "SELECT\t") {
		return empty, errors.New("请填写单条 SELECT 查询")
	}
	if e = ValidateQuery(s.Profile.Kind, body); e != nil {
		return empty, e
	}
	plan := DesignPlan{request: r, Risk: true, identity: old.Text}
	switch s.Profile.Kind {
	case SQLite:
		plan.before = "DROP VIEW " + table
		plan.SQL = "CREATE VIEW " + table + " AS " + body
	case Postgres:
		plan.SQL = "CREATE OR REPLACE VIEW " + table + " WITH (security_invoker=true) AS " + body
	case MySQL:
		plan.SQL = "ALTER SQL SECURITY INVOKER VIEW " + table + " AS " + body
	}
	return plan, nil
}
