package database

import "context"

type FlowEdge struct {
	FromSchema string `json:"fromSchema"`
	From       string `json:"from"`
	Schema     string `json:"schema"`
	Name       string `json:"name"`
	Reason     string `json:"reason"`
}
type Flow struct {
	Edges   []FlowEdge `json:"edges"`
	Partial bool       `json:"partial"`
}

// Read only edges between user-visible relations. Orientation is input to consumer.
func (s *Source) Lineage(ctx context.Context) (Flow, error) {
	out := Flow{Edges: []FlowEdge{}}
	var views, keys string
	switch s.Profile.Kind {
	case Postgres:
		const visible = ` AND a.nspname NOT LIKE 'pg\_%' AND b.nspname NOT LIKE 'pg\_%'
 AND a.nspname<>'information_schema' AND b.nspname<>'information_schema'
 AND has_schema_privilege(a.oid,'USAGE') AND has_schema_privilege(b.oid,'USAGE')
 AND has_table_privilege(t.oid,'SELECT') AND has_table_privilege(v.oid,'SELECT') LIMIT 10001`
		views = `SELECT DISTINCT a.nspname,t.relname,b.nspname,v.relname
 FROM pg_catalog.pg_rewrite w JOIN pg_catalog.pg_class v ON v.oid=w.ev_class
 JOIN pg_catalog.pg_depend d ON d.objid=w.oid AND d.classid='pg_catalog.pg_rewrite'::regclass AND d.refclassid='pg_catalog.pg_class'::regclass
 JOIN pg_catalog.pg_class t ON t.oid=d.refobjid JOIN pg_catalog.pg_namespace a ON a.oid=t.relnamespace JOIN pg_catalog.pg_namespace b ON b.oid=v.relnamespace
 WHERE v.relkind IN ('v','m') AND t.relkind IN ('r','p','v','m','f') AND v.oid<>t.oid` + visible
		keys = `SELECT DISTINCT a.nspname,t.relname,b.nspname,v.relname FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class t ON t.oid=k.confrelid JOIN pg_catalog.pg_class v ON v.oid=k.conrelid JOIN pg_catalog.pg_namespace a ON a.oid=t.relnamespace JOIN pg_catalog.pg_namespace b ON b.oid=v.relnamespace WHERE k.contype='f'` + visible
	case MySQL:
		views = "SELECT DISTINCT table_schema,table_name,view_schema,view_name FROM information_schema.view_table_usage WHERE view_schema=DATABASE() AND table_schema=DATABASE() LIMIT 10001"
		keys = "SELECT DISTINCT referenced_table_schema,referenced_table_name,table_schema,table_name FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND referenced_table_schema=DATABASE() LIMIT 10001"
	case SQLite:
		keys = `SELECT DISTINCT 'main',f."table",'main',s.name FROM main.sqlite_schema s JOIN pragma_foreign_key_list(s.name,'main') f WHERE s.type='table' LIMIT 10001`
	}
	for i, q := range []string{views, keys} {
		if q == "" {
			continue
		}
		rows, e := s.db.QueryContext(ctx, q)
		if e != nil {
			if ctx.Err() != nil {
				return out, ctx.Err()
			}
			out.Partial = true
			continue
		}
		for rows.Next() {
			if len(out.Edges) >= 10000 {
				out.Partial = true
				break
			}
			edge := FlowEdge{Reason: []string{"视图目录", "外键"}[i]}
			if e = rows.Scan(&edge.FromSchema, &edge.From, &edge.Schema, &edge.Name); e != nil {
				rows.Close()
				return out, e
			}
			out.Edges = append(out.Edges, edge)
		}
		rows.Close()
		if e = rows.Err(); e != nil {
			return out, e
		}
	}
	return out, nil
}
