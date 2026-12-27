package database

import (
	"context"
	"errors"
	"strings"
)

func (s *Source) CheckNative(ctx context.Context, restore bool) error {
	p := s.Profile
	if p.DB == "" || p.User == "" || p.Host == "" || strings.HasPrefix(p.Host, "/") || strings.ContainsAny(p.Host, ",*") || strings.ContainsAny(p.User+p.DB, "*") || p.SSH != nil || p.Kind == SQLite || strings.HasPrefix(p.DB, "-") || strings.ContainsAny(p.DB, "=:/\\\r\n") || strings.ContainsAny(p.User+p.Host, "\r\n") || strings.HasPrefix(p.Host, "-") {
		return errors.New("原生工具仅支持直连及普通数据库名")
	}
	if !restore {
		return nil
	}
	if p.Env == "生产" {
		return errors.New("请使用独立的非生产空库恢复")
	}
	switch strings.ToLower(p.DB) {
	case "mysql", "information_schema", "performance_schema", "sys", "postgres", "template0", "template1":
		return errors.New("不能恢复到系统或默认数据库")
	}
	var n int
	q := "SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE())+(SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema=DATABASE())+(SELECT COUNT(*) FROM information_schema.events WHERE event_schema=DATABASE())"
	if p.Kind == Postgres {
		q = `SELECT count(*) FROM pg_catalog.pg_namespace n WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname<>'information_schema' AND (n.nspname<>'public' OR EXISTS (SELECT FROM pg_catalog.pg_class c WHERE c.relnamespace=n.oid) OR EXISTS (SELECT FROM pg_catalog.pg_proc r WHERE r.pronamespace=n.oid) OR EXISTS (SELECT FROM pg_catalog.pg_type t WHERE t.typnamespace=n.oid))`
	}
	if err := s.db.QueryRowContext(ctx, q).Scan(&n); err != nil || n != 0 {
		return errors.New("目标包含用户对象或权限无法确认，请准备新的空数据库")
	}
	return nil
}
