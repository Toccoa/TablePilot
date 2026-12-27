package database

import (
	"context"
	"errors"
	"strings"
)

type CatalogItem struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Owner  string `json:"owner"`
	Detail string `json:"detail"`
}
type Link struct {
	Table  string `json:"table"`
	Column string `json:"column"`
	Parent string `json:"parent"`
	Key    string `json:"key"`
}
type Catalog struct {
	Uses    [][2]string   `json:"uses"`
	Items   []CatalogItem `json:"items"`
	Links   []Link        `json:"links"`
	Partial bool          `json:"partial"`
}

// Metadata only. Definitions are rendered as plain text, never evaluated.
func (s *Source) Catalog(ctx context.Context, schema string) (Catalog, error) {
	return s.catalog(ctx, s.db, schema, false)
}
func (s *Source) catalog(ctx context.Context, d reader, schema string, dependenciesOnly bool) (Catalog, error) {
	c := Catalog{Items: []CatalogItem{}, Links: []Link{}}
	if _, err := s.scope(schema, "catalog"); err != nil {
		return c, err
	}
	var objects, links string
	switch s.Profile.Kind {
	case SQLite:
		objects = `SELECT type,name,tbl_name,substr(coalesce(sql,''),1,4097) FROM main.sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND type IN ('trigger','index','view') AND ?='main' ORDER BY type,name LIMIT 2001`
		links = `SELECT s.name,f."from",f."table",coalesce(f."to",p.name,'') FROM main.sqlite_schema s JOIN pragma_foreign_key_list(s.name,'main') f LEFT JOIN pragma_table_info(f."table",'main') p ON f."to" IS NULL AND p.pk=f.seq+1 WHERE s.type='table' AND ?='main' LIMIT 5001`
	case MySQL:
		objects = `SELECT kind,n,t,LEFT(coalesce(body,''),4097) FROM (
 SELECT 'trigger' kind,trigger_name n,event_object_table t,concat(action_timing,' ',event_manipulation,' ',action_statement) body FROM information_schema.triggers WHERE trigger_schema=DATABASE()
 UNION ALL SELECT lower(routine_type),routine_name,'',routine_definition FROM information_schema.routines WHERE routine_schema=DATABASE()
 UNION ALL SELECT 'view',table_name,table_name,view_definition FROM information_schema.views WHERE table_schema=DATABASE()
 UNION ALL SELECT 'index',index_name,table_name,group_concat(coalesce(column_name,expression) order by seq_in_index separator ', ') FROM information_schema.statistics WHERE table_schema=DATABASE() GROUP BY table_name,index_name
 ) o WHERE DATABASE()=? ORDER BY kind,n,t LIMIT 2001`
		links = `SELECT table_name,column_name,referenced_table_name,referenced_column_name FROM information_schema.key_column_usage WHERE table_schema=? AND referenced_table_schema=DATABASE() AND referenced_table_name IS NOT NULL LIMIT 5001`
	case Postgres:
		if strings.HasPrefix(schema, "pg_") || schema == "information_schema" {
			return c, errors.New("请选择用户 Schema")
		}
		objects = `WITH rel AS (SELECT c.oid,c.relname,c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m','S') AND has_table_privilege(c.oid,'SELECT'))
 SELECT kind,n,t,left(body,4097) FROM (
 SELECT 'trigger' kind,g.tgname::text n,r.relname::text t,pg_catalog.pg_get_triggerdef(g.oid) body FROM rel r JOIN pg_catalog.pg_trigger g ON g.tgrelid=r.oid AND NOT g.tgisinternal
 UNION ALL SELECT 'index',i.relname,r.relname,pg_catalog.pg_get_indexdef(i.oid) FROM rel r JOIN pg_catalog.pg_index x ON x.indrelid=r.oid JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid
 UNION ALL SELECT 'view',relname,relname,pg_catalog.pg_get_viewdef(oid) FROM rel WHERE relkind IN ('v','m')
 UNION ALL SELECT 'sequence',relname,'','' FROM rel WHERE relkind='S'
 UNION ALL SELECT CASE WHEN p.prokind='p' THEN 'procedure' ELSE 'function' END,p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')','',pg_catalog.pg_get_functiondef(p.oid) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prokind IN ('p','f') AND has_function_privilege(p.oid,'EXECUTE')
 ) o ORDER BY kind,n,t LIMIT 2001`
		links = `SELECT t.relname,a.attname,r.relname,b.attname FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class t ON k.conrelid=t.oid JOIN pg_catalog.pg_class r ON k.confrelid=r.oid JOIN pg_catalog.pg_namespace n ON t.relnamespace=n.oid AND r.relnamespace=n.oid CROSS JOIN LATERAL generate_subscripts(k.conkey,1) j JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.conkey[j] JOIN pg_catalog.pg_attribute b ON b.attrelid=r.oid AND b.attnum=k.confkey[j] WHERE k.contype='f' AND n.nspname=$1 AND has_table_privilege(t.oid,'SELECT') AND has_table_privilege(r.oid,'SELECT') LIMIT 5001`
	default:
		return c, errors.New("不支持的引擎")
	}
	for i, q := range []string{objects, links} {
		if dependenciesOnly && i == 0 {
			continue
		}
		rows, e := d.QueryContext(ctx, q, schema)
		if e != nil {
			return c, e
		}
		size := 0
		for rows.Next() {
			if i == 0 {
				var v CatalogItem
				if e = rows.Scan(&v.Kind, &v.Name, &v.Owner, &v.Detail); e != nil {
					rows.Close()
					return c, e
				}
				size += len(v.Detail) + len(v.Name) + len(v.Owner)
				if len(c.Items) >= 2000 || size > 2<<20 {
					c.Partial = true
					break
				}
				if r := []rune(v.Detail); len(r) > 4096 {
					v.Detail = string(r[:4096]) + "…（已截断）"
				}
				c.Items = append(c.Items, v)
			} else {
				var v Link
				if e = rows.Scan(&v.Table, &v.Column, &v.Parent, &v.Key); e != nil {
					rows.Close()
					return c, e
				}
				if len(c.Links) >= 5000 {
					c.Partial = true
					break
				}
				c.Links = append(c.Links, v)
			}
		}
		rows.Close()
		if e = rows.Err(); e != nil {
			return c, e
		}
	}
	s.viewUses(ctx, d, schema, &c)
	return c, nil
}
