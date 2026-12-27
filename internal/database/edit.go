package database

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"
)

// EditColumn uses the database's column order. Only the server supplies names,
// keys and original values. The UI refers to snapshot rows/columns by index.
type EditColumn struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	Nullable  bool   `json:"nullable"`
	Primary   bool   `json:"primary"`
	Generated bool   `json:"generated"`
	Defaulted bool   `json:"defaulted"`
}
type Snapshot struct {
	Columns []EditColumn `json:"columns"`
	Rows    [][]*string  `json:"rows"`
	More    bool         `json:"more"`
	raw     [][]any
}
type Editor struct {
	rollbackOnly                  bool
	page                          Page
	source                        *Source
	schema, name, table, identity string
	Snapshot
	tx     *sql.Tx
	writer *sql.DB
	conn   *sql.Conn
}
type reader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func (s *Source) Edit(ctx context.Context, schema, name string) (*Editor, error) {
	return s.EditPage(ctx, schema, name, Page{Size: 500})
}
func (s *Source) EditPage(ctx context.Context, schema, name string, page Page) (*Editor, error) {
	if name == "" || schema == "" || strings.ContainsRune(schema+name, 0) {
		return nil, errors.New("无效的表名")
	}
	q := s.driver.Quote
	e := &Editor{page: page, source: s, schema: schema, name: name, table: q(schema) + "." + q(name)}
	var err error
	e.identity, e.Columns, err = e.describe(ctx, s.db)
	if err != nil {
		return nil, err
	}
	if err = e.load(ctx, s.db); err != nil {
		return nil, err
	}
	return e, nil
}

// Check the physical object and the actual primary key, including composite keys.
// Views, inheritance trees and nontransactional storage engines are excluded.
func (e *Editor) describe(ctx context.Context, d reader) (string, []EditColumn, error) {
	return e.structure(ctx, d, true)
}
func (e *Editor) structure(ctx context.Context, d reader, editable bool) (string, []EditColumn, error) {
	var ident, query string
	args := []any{e.schema, e.name}
	unsupported := errors.New("只允许编辑普通表。视图、分区继承表和非事务引擎保持只读")
	switch e.source.Profile.Kind {
	case SQLite:
		if e.schema != "main" || strings.HasPrefix(strings.ToLower(e.name), "sqlite_") {
			return "", nil, unsupported
		}
		if err := d.QueryRowContext(ctx, `SELECT s.sql || ':' || s.rootpage || ':' || (SELECT schema_version FROM pragma_schema_version)
    FROM main.sqlite_schema s JOIN pragma_table_list l ON l.name=s.name AND l.schema='main'
    WHERE s.name=? AND s.type='table' AND l.type='table'`, e.name).Scan(&ident); err != nil {
			return "", nil, unsupported
		}
		query = `SELECT name,type,NOT ("notnull" OR pk),pk>0,hidden<>0,
   dflt_value IS NOT NULL OR (pk>0 AND upper(type)='INTEGER' AND (SELECT count(*) FROM pragma_table_xinfo(?2,'main') WHERE pk>0)=1)
   FROM pragma_table_xinfo(?2,?1) ORDER BY cid`
	case MySQL:
		if e.schema != e.source.Profile.DB {
			return "", nil, unsupported
		}
		if err := d.QueryRowContext(ctx, `SELECT concat(engine,':',coalesce(create_time,'')) FROM information_schema.tables WHERE table_schema=? AND table_name=? AND table_type='BASE TABLE' AND engine='InnoDB'`, args...).Scan(&ident); err != nil {
			return "", nil, unsupported
		}
		query = `SELECT column_name,column_type,is_nullable='YES',column_key='PRI',
   extra LIKE '%VIRTUAL GENERATED%' OR extra LIKE '%STORED GENERATED%' OR extra LIKE '%INVISIBLE%',
   column_default IS NOT NULL OR extra LIKE '%auto_increment%' FROM information_schema.columns
   WHERE table_schema=? AND table_name=? ORDER BY ordinal_position`
	case Postgres:
		if strings.HasPrefix(e.schema, "pg_") || e.schema == "information_schema" {
			return "", nil, unsupported
		}
		if err := d.QueryRowContext(ctx, `SELECT c.oid::text FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind='r' AND NOT c.relispartition AND NOT c.relhassubclass AND NOT c.relhasrules`, args...).Scan(&ident); err != nil {
			return "", nil, unsupported
		}
		query = `SELECT a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),NOT a.attnotnull,
   EXISTS(SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p' AND a.attnum=ANY(k.conkey)),
   a.attgenerated<>'' OR a.attidentity='a',a.atthasdef OR a.attidentity<>''
   FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`
	default:
		return "", nil, unsupported
	}
	rows, err := d.QueryContext(ctx, query, args...)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()
	var cols []EditColumn
	pk := false
	for rows.Next() {
		var c EditColumn
		if err = rows.Scan(&c.Name, &c.Type, &c.Nullable, &c.Primary, &c.Generated, &c.Defaulted); err != nil {
			return "", nil, err
		}
		typ := strings.ToLower(c.Type)
		if editable && (strings.Contains(typ, "blob") || strings.Contains(typ, "binary") || typ == "bytea" || strings.HasPrefix(typ, "bit(") || strings.Contains(typ, "geometry")) {
			return "", nil, fmt.Errorf("字段 %s 包含暂不支持的二进制类型，此表只读", c.Name)
		}
		pk = pk || c.Primary
		cols = append(cols, c)
	}
	if err = rows.Err(); err != nil {
		return "", nil, err
	}
	if editable && !pk {
		return "", nil, errors.New("没有可靠主键，无法安全定位记录，此表只读")
	}
	if len(cols) > 512 {
		return "", nil, errors.New("字段过多，此表只读")
	}
	return ident, cols, nil
}
func (e *Editor) projection() string {
	fields := make([]string, len(e.Columns))
	// ORDER BY resolves projected names first in PostgreSQL. Keep every text
	// conversion under an unused alias, so sorting uses native column types.
	alias := ""
	if e.source.Profile.Kind == Postgres {
		names := make(map[string]bool, len(e.Columns))
		for _, c := range e.Columns {
			names[c.Name] = true
		}
		for n := 0; ; n++ {
			candidate := fmt.Sprintf("__tp_display_%d", n)
			if !names[candidate] {
				alias = e.source.driver.Quote(candidate)
				break
			}
		}
	}
	for i, c := range e.Columns {
		name := e.source.driver.Quote(c.Name)
		switch e.source.Profile.Kind {
		case Postgres:
			name += "::text AS " + alias
		case SQLite:
			name = "+" + name
		}
		fields[i] = name
	}
	return "SELECT " + strings.Join(fields, ", ") + " FROM " + e.table
}
func (e *Editor) scan(rows *sql.Rows) ([]any, []*string, error) {
	raw := make([]any, len(e.Columns))
	args := make([]any, len(raw))
	for i := range raw {
		args[i] = &raw[i]
	}
	if err := rows.Scan(args...); err != nil {
		return nil, nil, err
	}
	display := make([]*string, len(raw))
	for i, v := range raw {
		if v == nil {
			if e.Columns[i].Primary {
				return nil, nil, errors.New("主键含 NULL，无法安全定位记录")
			}
			continue
		}
		if b, ok := v.([]byte); ok {
			if e.source.Profile.Kind == SQLite {
				return nil, nil, errors.New("包含二进制单元格，无法安全比较原值")
			}
			v = string(b)
			raw[i] = v
		}
		str := fmt.Sprint(v)
		if !utf8.ValidString(str) || strings.ContainsRune(str, 0) || len(str) > maxCell {
			return nil, nil, fmt.Errorf("%s 含超长或不可比较的值，此表只读", e.Columns[i].Name)
		}
		display[i] = &str
	}
	return raw, display, nil
}
func (e *Editor) load(ctx context.Context, d reader) error {
	tail, args, err := e.source.pageClause(e.page, e.Columns, false)
	if err != nil {
		return err
	}
	return e.loadRows(ctx, d, tail, args, e.page.Size)
}
func (e *Editor) loadRows(ctx context.Context, d reader, tail string, args []any, limit int) error {
	rows, err := d.QueryContext(ctx, e.projection()+tail, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	snap := Snapshot{Columns: e.Columns, Rows: [][]*string{}}
	size := 0
	for rows.Next() {
		if len(snap.Rows) == limit {
			snap.More = true
			break
		}
		raw, display, err := e.scan(rows)
		if err != nil {
			return err
		}
		data, _ := json.Marshal(display)
		size += len(data)
		if size > maxResultBytes {
			return errors.New("编辑快照超过 16 MiB，此表只读")
		}
		snap.raw = append(snap.raw, raw)
		snap.Rows = append(snap.Rows, display)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	e.Snapshot = snap
	return nil
}

func (e *Editor) check(ctx context.Context, d reader) error {
	id, cols, err := e.describe(ctx, d)
	if err != nil {
		return err
	}
	if id != e.identity || !reflect.DeepEqual(cols, e.Columns) {
		return errors.New("表结构已变化。请退出编辑并重新加载")
	}
	return nil
}

// A write transaction never borrows the read-only SQLite pool. mode=rw
// cannot create a missing file. The transaction outlives any single RPC.
func (e *Editor) begin(ctx context.Context) error {
	db := e.source.db
	if e.source.Profile.Kind == SQLite {
		path := e.source.Profile.DB
		info, err := os.Stat(path)
		if err != nil || e.source.file == nil || !os.SameFile(info, e.source.file) {
			return errors.New("SQLite 文件已被移动或替换，请重新连接")
		}
		u, _ := url.Parse(SQLiteURI(path, false))
		q := u.Query()
		q.Set("mode", "rw")
		q.Add("_pragma", "foreign_keys(ON)")
		q.Set("_txlock", "immediate")
		u.RawQuery = q.Encode()
		db, err = sql.Open("sqlite", u.String())
		if err != nil {
			return err
		}
		e.writer = db
	}
	// Reserve with a finite deadline, keep the transaction until Finish.
	conn, err := db.Conn(ctx)
	if err != nil {
		e.release()
		return err
	}
	e.conn = conn
	e.tx, err = conn.BeginTx(context.Background(), nil)
	if err != nil {
		e.release()
		return err
	}
	switch e.source.Profile.Kind {
	case Postgres:
		_, err = e.tx.ExecContext(ctx, "SET TRANSACTION READ WRITE")
	case MySQL:
		var strict string
		if err = e.tx.QueryRowContext(ctx, "SELECT @@SESSION.sql_mode").Scan(&strict); err == nil && !strings.Contains(strict, "STRICT_") {
			err = errors.New("MySQL 未启用严格模式，无法保证写入精度")
		}
	}
	if err != nil {
		return err
	}
	if e.table == "" {
		return nil
	}
	return e.lockTable(ctx)
}
func (e *Editor) lockTable(ctx context.Context) error {
	// Hold a metadata lock through the final schema check and all DML.
	rows, err := e.tx.QueryContext(ctx, e.projection()+" WHERE 1=0")
	if err != nil {
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	return e.check(ctx, e.tx)
}
func (e *Editor) release() {
	if e.conn != nil {
		e.conn.Close()
		e.conn = nil
	}
	if e.writer != nil {
		e.writer.Close()
		e.writer = nil
	}
	e.tx = nil
}
func (e *Editor) Finish(commit bool) error {
	if e.tx == nil {
		return errors.New("当前没有活动事务")
	}
	defer e.release()
	var err error
	if commit {
		err = e.tx.Commit()
	} else {
		err = e.tx.Rollback()
	}
	if err != nil {
		// An uncertain transaction must not return its connection to the pool.
		_ = e.conn.Raw(func(any) error { return driver.ErrBadConn })
	}
	return err
}
func (e *Editor) Active() bool { return e.tx != nil }
func (e *Editor) timeout() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), time.Duration(e.source.Profile.Timeout)*time.Second)
}

func (e *Editor) ChangePage(page Page) (Snapshot, error) {
	ctx, cancel := e.timeout()
	defer cancel()
	d := e.current()
	if err := e.check(ctx, d); err != nil {
		return Snapshot{}, err
	}
	next := *e
	next.page = page
	if err := next.load(ctx, d); err != nil {
		return Snapshot{}, err
	}
	*e = next
	return e.Snapshot, nil
}

// A bad filter (for example, text compared to an integer in PostgreSQL)
// must not poison earlier manual writes. The desktop session serializes
// calls, so no other operation can use the savepoint while fn runs.
func GuardRead[T any](e *Editor, fn func() (T, error)) (T, error) {
	if !e.Active() {
		return fn()
	}
	var zero T
	exec := func(sql string) error {
		ctx, cancel := e.timeout()
		defer cancel()
		_, err := e.tx.ExecContext(ctx, sql)
		if err != nil {
			e.rollbackOnly = true
			return fmt.Errorf("无法确认事务状态，请回滚后复核 · %w", err)
		}
		return nil
	}
	if e.rollbackOnly {
		return zero, errors.New("当前事务异常，请回滚")
	}
	if err := exec("SAVEPOINT tablepilot_read"); err != nil {
		return zero, err
	}
	result, err := fn()
	if err != nil {
		if reset := exec("ROLLBACK TO SAVEPOINT tablepilot_read"); reset != nil {
			return zero, reset
		}
	}
	if release := exec("RELEASE SAVEPOINT tablepilot_read"); release != nil {
		return zero, release
	}
	return result, err
}
func (e *Editor) RollbackOnly() bool { return e.rollbackOnly }
