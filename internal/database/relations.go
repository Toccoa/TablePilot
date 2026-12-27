package database

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

type Attribute struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Detail    string `json:"detail"`
	Protected bool   `json:"protected"`
}

func (s *Source) Attributes(ctx context.Context, schema, name string) ([]Attribute, error) {
	return s.attributes(ctx, s.db, schema, name)
}
func (s *Source) attributes(ctx context.Context, d reader, schema, name string) ([]Attribute, error) {
	if _, e := s.scope(schema, name); e != nil {
		return nil, e
	}
	var queries []string
	switch s.Profile.Kind {
	case SQLite:
		queries = []string{
			`SELECT 'column',name,printf('#%d %s%s%s%s%s',cid+1,type,case when pk>0 then ' PK '||pk else '' end,case when "notnull" then ' NOT NULL' else '' end,case when dflt_value IS NULL then '' else ' DEFAULT '||dflt_value end,case when hidden>1 then ' GENERATED' else '' end),1 FROM pragma_table_xinfo(?2,?1) ORDER BY cid`,
			`SELECT 'index',i.name,coalesce(s.sql,case when i."unique" then 'UNIQUE ' else '' end||coalesce(x.name,'expression')),i.origin<>'c' FROM pragma_index_list(?2,?1) i join pragma_index_info(i.name,?1) x left join main.sqlite_schema s on s.type='index' and s.name=i.name ORDER BY i.name,x.seqno`,
			`SELECT 'foreign','FK #'||id,"from"||' → '||"table"||' ('||coalesce("to",'PK')||') ON DELETE '||on_delete||' ON UPDATE '||on_update,1 FROM pragma_foreign_key_list(?2,?1) ORDER BY id,seq`}
	case MySQL:
		queries = []string{
			`SELECT 'column',column_name,concat('#',ordinal_position,' ',column_type,if(is_nullable='NO',' NOT NULL',''),if(column_key='PRI',' PK',''),if(column_default IS NULL,'',concat(' DEFAULT ',quote(column_default))),' ',extra,' ',coalesce(generation_expression,''),' ',coalesce(collation_name,''),' ',column_comment),1 FROM information_schema.columns WHERE table_schema=? and table_name=? order by ordinal_position`,
			`SELECT 'index',index_name,concat(if(non_unique,'','UNIQUE '),index_type,' ',coalesce(column_name,expression,'?'),ifnull(concat('(',sub_part,')'),''),if(collation='D',' DESC',''),if(is_visible='NO',' INVISIBLE','')), index_name='PRIMARY' FROM information_schema.statistics WHERE table_schema=? AND table_name=? ORDER BY index_name,seq_in_index`,
			`SELECT 'foreign',k.constraint_name,concat(k.column_name,' → ',k.referenced_table_schema,'.',k.referenced_table_name,' (',k.referenced_column_name,') ON DELETE ',r.delete_rule,' ON UPDATE ',r.update_rule),0 FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints r ON r.constraint_schema=k.constraint_schema AND r.table_name=k.table_name AND r.constraint_name=k.constraint_name WHERE k.table_schema=? AND k.table_name=? ORDER BY k.constraint_name,k.ordinal_position`}
	case Postgres:
		queries = []string{
			`SELECT 'column',a.attname,concat('#',a.attnum,' ',pg_catalog.format_type(a.atttypid,a.atttypmod),case when a.attnotnull then ' NOT NULL' end,case when a.attidentity<>'' then ' IDENTITY '||a.attidentity::text end,case when a.attgenerated<>'' then ' GENERATED' end,case when d.oid is not null then ' DEFAULT '||pg_catalog.pg_get_expr(d.adbin,d.adrelid) end,' ',pg_catalog.col_description(c.oid,a.attnum)),true FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=c.oid and d.adnum=a.attnum WHERE n.nspname=$1 and c.relname=$2 and a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
			`SELECT 'index',idx.relname,pg_catalog.pg_get_indexdef(idx.oid),i.indisprimary OR EXISTS(SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid=idx.oid) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_class idx ON idx.oid=i.indexrelid WHERE n.nspname=$1 AND c.relname=$2 ORDER BY idx.relname`,
			`SELECT 'foreign',k.conname,pg_catalog.pg_get_constraintdef(k.oid),false FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2 AND k.contype='f' ORDER BY k.conname`}
	}
	out := []Attribute{}
	for _, query := range queries {
		rows, err := d.QueryContext(ctx, query, schema, name)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var a Attribute
			if err = rows.Scan(&a.Kind, &a.Name, &a.Detail, &a.Protected); err != nil {
				rows.Close()
				return nil, err
			}
			a.Detail = strings.TrimSpace(a.Detail)
			if n := len(out); n > 0 && out[n-1].Kind == a.Kind && out[n-1].Name == a.Name {
				if out[n-1].Detail != a.Detail {
					out[n-1].Detail += ", " + a.Detail
				}
			} else {
				out = append(out, a)
			}
		}
		rows.Close()
		if err = rows.Err(); err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, errors.New("表不存在或没有元数据权限")
	}
	return out, nil
}
func (s *Source) relationDDL(ctx context.Context, d reader, p *DesignPlan, table string) error {
	r := p.request
	q := s.driver.Quote
	if !designName(r.Name) {
		return errors.New("请检查索引或外键名称")
	}
	var cols []string
	seen := map[string]bool{}
	for _, v := range r.Keys {
		found := false
		for _, c := range p.columns {
			if c.Name == v {
				found = true
			}
		}
		if !found || seen[v] {
			return errors.New("引用字段不存在或重复")
		}
		seen[v] = true
		cols = append(cols, q(v))
	}
	switch r.Action {
	case "addIndex":
		if len(cols) == 0 || len(cols) > 16 {
			return errors.New("请选择 1–16 个索引字段")
		}
		unique := ""
		if r.Unique {
			unique = "UNIQUE "
		}
		if s.Profile.Kind == SQLite {
			table = q(r.Table)
		}
		p.SQL = "CREATE " + unique + "INDEX " + q(r.Name) + " ON " + table + " (" + strings.Join(cols, ", ") + ")"
	case "dropIndex", "dropForeign":
		k := "index"
		if r.Action == "dropForeign" {
			k = "foreign"
		}
		found := false
		for _, a := range p.attrs {
			if a.Kind == k && a.Name == r.Name && !a.Protected {
				found = true
			}
		}
		if !found {
			return errors.New("对象不存在或受约束保护")
		}
		p.Risk = true
		if k == "index" {
			p.SQL = "DROP INDEX " + q(r.Schema) + "." + q(r.Name)
			if s.Profile.Kind == MySQL {
				p.SQL = "DROP INDEX " + q(r.Name) + " ON " + table
			}
		} else {
			word := "CONSTRAINT"
			if s.Profile.Kind == MySQL {
				word = "FOREIGN KEY"
			}
			p.SQL = "ALTER TABLE " + table + " DROP " + word + " " + q(r.Name)
		}
	case "addForeign":
		ref, err := s.scope(r.Schema, r.Parent)
		if err != nil {
			return err
		}
		parent := Editor{source: s, schema: r.Schema, name: r.Parent}
		id, other, err := parent.structure(ctx, d, false)
		if err != nil {
			return err
		}
		p.parentID = id
		p.parent = other
		var key *EditColumn
		for i, c := range other {
			if c.Primary {
				if key != nil {
					return errors.New("引用目标需要单列主键")
				}
				key = &other[i]
			}
		}
		if key == nil || r.Reference != key.Name {
			return errors.New("请指定引用表的单列主键")
		}
		if r.Rule != "RESTRICT" && r.Rule != "CASCADE" && r.Rule != "SET NULL" {
			return errors.New("不支持的删除规则")
		}
		p.Risk = true
		if s.Profile.Kind == SQLite {
			if !designName(r.Column) || !validType(strings.ToUpper(key.Type)) {
				return errors.New("SQLite 仅支持新增普通类型的可空引用列")
			}
			for _, c := range p.columns {
				if strings.EqualFold(c.Name, r.Column) {
					return errors.New("SQLite 需要新字段名，不能改写现有列")
				}
			}
			p.SQL = "ALTER TABLE " + table + " ADD COLUMN " + q(r.Column) + " " + strings.ToUpper(key.Type) + " CONSTRAINT " + q(r.Name) + " REFERENCES " + q(r.Parent)
		} else {
			if len(cols) != 1 {
				return errors.New("请选择一个外键字段")
			}
			for _, c := range p.columns {
				if seen[c.Name] && (c.Generated || r.Rule == "SET NULL" && !c.Nullable) {
					return fmt.Errorf("请检查 %s 的生成列或可空约束", c.Name)
				}
			}
			p.SQL = "ALTER TABLE " + table + " ADD CONSTRAINT " + q(r.Name) + " FOREIGN KEY (" + cols[0] + ") REFERENCES " + ref
		}
		p.SQL += " (" + q(key.Name) + ") ON DELETE " + r.Rule
	default:
		return errors.New("不支持的操作")
	}
	return nil
}
