package database

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

var basicName = regexp.MustCompile("^[A-Za-z_][A-Za-z0-9_]{0,62}$")
var simpleType = regexp.MustCompile("(?i)^(tinyint|smallint|int|bigint|double|float|decimal|char|varchar|text|date|datetime|timestamp|time)([(][0-9]+(,[0-9]+)?[)])?( unsigned)?$")
var selectStart = regexp.MustCompile("(?i)^select[[:space:]]+")
var returnStart = regexp.MustCompile("(?i)^return[[:space:]]+")

type routineMeta struct {
	body, header, id string
	eligible         bool
}

// Metadata, not the draft, controls the language, signature and privilege mode.
func (s *Source) routine(ctx context.Context, d reader, schema, kind, name string) (routineMeta, error) {
	var m routineMeta
	if kind != "function" && kind != "procedure" {
		return m, errors.New("不支持的例程类型")
	}
	switch s.Profile.Kind {
	case Postgres:
		var ddl string
		err := d.QueryRowContext(ctx, `SELECT p.oid::text, pg_catalog.pg_get_functiondef(p.oid),p.prosrc,
 l.lanname='sql' AND NOT p.prosecdef AND NOT p.proleakproof AND p.proconfig IS NULL AND p.prosqlbody IS NULL AND pg_catalog.pg_get_userbyid(p.proowner)=current_user
 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON p.pronamespace=n.oid
 JOIN pg_catalog.pg_language l ON p.prolang=l.oid WHERE n.nspname=$1 AND p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')'=$2
 AND p.prokind IN ('f','p') AND (p.prokind='p')=($3='procedure') AND has_function_privilege(p.oid,'EXECUTE')`, schema, name, kind).Scan(&m.id, &ddl, &m.body, &m.eligible)
		if err != nil {
			return m, err
		}
		delimiter := "$" + kind + "$"
		suffix := "AS " + delimiter + m.body + delimiter
		original := strings.TrimSuffix(ddl, "\n")
		m.eligible = m.eligible && strings.HasSuffix(original, "\n"+suffix) && basicName.MatchString(schema) && basicName.MatchString(strings.Split(name, "(")[0])
		if m.eligible {
			m.header = strings.TrimSuffix(original, suffix)
		} else {
			m.body = ddl
		}
	case MySQL:
		var returns, stable, access string
		err := d.QueryRowContext(ctx, "SELECT routine_definition,coalesce(dtd_identifier,''),is_deterministic,sql_data_access,security_type='INVOKER' AND definer=CURRENT_USER() FROM information_schema.routines WHERE routine_schema=? AND routine_type=? AND routine_name=?", schema, strings.ToUpper(kind), name).Scan(&m.body, &returns, &stable, &access, &m.eligible)
		if err != nil {
			return m, err
		}
		if !m.eligible || !basicName.MatchString(name) || kind == "function" && !simpleType.MatchString(returns) {
			m.eligible = false
			return m, nil
		}
		rows, err := d.QueryContext(ctx, "SELECT parameter_mode,parameter_name,dtd_identifier FROM information_schema.parameters WHERE specific_schema=? AND routine_type=? AND specific_name=? AND ordinal_position>0 ORDER BY ordinal_position", schema, strings.ToUpper(kind), name)
		if err != nil {
			return m, err
		}
		defer rows.Close()
		var params []string
		for rows.Next() {
			var mode, n, t string
			if err = rows.Scan(&mode, &n, &t); err != nil {
				return m, err
			}
			if mode != "IN" || !basicName.MatchString(n) || !simpleType.MatchString(t) {
				m.eligible = false
				return m, nil
			}
			params = append(params, s.driver.Quote(n)+" "+t)
		}
		if err = rows.Err(); err != nil {
			return m, err
		}
		m.header = "(" + strings.Join(params, ", ") + ")"
		if kind == "function" {
			m.header += " RETURNS " + returns
		}
		if stable == "YES" {
			m.header += " DETERMINISTIC"
		}
		m.header += " READS SQL DATA SQL SECURITY INVOKER\n"
	default:
		return m, errors.New("不支持此例程")
	}
	return m, nil
}

func (s *Source) planRoutine(ctx context.Context, d reader, r Design) (DesignPlan, error) {
	var empty DesignPlan
	if !designName(r.Schema) || strings.HasPrefix(r.Schema, "pg_") || r.Schema == "information_schema" || strings.HasPrefix(r.Schema, "mysql.") || len(r.Table) > 2048 {
		return empty, errors.New("请选择用户 Schema 下的例程")
	}
	m, err := s.routine(ctx, d, r.Schema, r.Column, r.Table)
	if err != nil || !m.eligible || m.body != r.Original || len(m.body) > 1<<20 {
		return empty, errors.New("原定义、签名或权限有变化，无法发布")
	}
	body := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(r.Body), ";"))
	if body == "" || strings.ContainsAny(body, ";$\\") || strings.Contains(body, "--") || strings.Contains(body, "/*") || strings.Contains(body, "#") {
		return empty, errors.New("仅接受无注释的单条受支持表达式或 SELECT")
	}
	check := body
	if s.Profile.Kind == MySQL && r.Column == "function" {
		if !returnStart.MatchString(body) {
			return empty, errors.New("函数体应为单条 RETURN 表达式")
		}
		check = returnStart.ReplaceAllString(body, "SELECT ")
	} else if !selectStart.MatchString(body) {
		return empty, errors.New("例程体应为单条 SELECT")
	}
	if err = ValidateQuery(s.Profile.Kind, check); err != nil {
		return empty, err
	}
	plan := DesignPlan{request: r, identity: m.id, Risk: true}
	if s.Profile.Kind == Postgres {
		plan.SQL = m.header + "AS $" + r.Column + "$" + body + "$" + r.Column + "$"
	} else {
		if !basicName.MatchString(r.Name) || strings.EqualFold(r.Name, r.Table) {
			return empty, errors.New("请指定不同的新版例程名，仅使用字母、数字与下划线")
		}
		target, err := s.scope(r.Schema, r.Name)
		if err != nil {
			return empty, err
		}
		plan.SQL = "CREATE " + strings.ToUpper(r.Column) + " " + target + m.header + body
	}
	return plan, nil
}
