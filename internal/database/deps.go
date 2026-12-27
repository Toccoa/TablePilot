package database

import "context"

// Only references within this schema. Missing catalog privileges do not make
// a missing dependency proof of independence.
func (s *Source) viewUses(ctx context.Context, d reader, schema string, c *Catalog) {
	var query string
	switch s.Profile.Kind {
	case Postgres:
		query = `SELECT DISTINCT v.relname,t.relname FROM pg_catalog.pg_rewrite w
 JOIN pg_catalog.pg_class v ON v.oid=w.ev_class
 JOIN pg_catalog.pg_depend d ON d.objid=w.oid AND d.classid='pg_catalog.pg_rewrite'::regclass AND d.refclassid='pg_catalog.pg_class'::regclass
 JOIN pg_catalog.pg_class t ON t.oid=d.refobjid AND t.relnamespace=v.relnamespace AND t.oid<>v.oid
 JOIN pg_catalog.pg_namespace n ON n.oid=v.relnamespace
 WHERE v.relkind IN ('v','m') AND n.nspname=$1 AND has_table_privilege(v.oid,'SELECT') AND has_table_privilege(t.oid,'SELECT') LIMIT 5001`
	case MySQL:
		query = "SELECT view_name,table_name FROM information_schema.view_table_usage WHERE view_schema=? AND table_schema=view_schema LIMIT 5001"
	default:
		return
	}
	rows, err := d.QueryContext(ctx, query, schema)
	if err != nil {
		c.Partial = true
		return
	}
	defer rows.Close()
	for rows.Next() {
		var pair [2]string
		if len(c.Uses) >= 5000 || rows.Scan(&pair[0], &pair[1]) != nil {
			c.Partial = true
			return
		}
		c.Uses = append(c.Uses, pair)
	}
	if rows.Err() != nil {
		c.Partial = true
	}
}
