// Package database owns SQL dialects, driver connections and bounded result streams.
// It has no dependency on the desktop shell.
package database

import (
	"context"
	"crypto/tls"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

const (
	MySQL    = "MySQL"
	Postgres = "PostgreSQL"
	SQLite   = "SQLite"
)

type Profile struct {
	SSH             *JumpHost `json:"ssh,omitempty"`
	AllowProduction bool      `json:"allowProduction"`
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	Kind            string    `json:"kind"`
	Host            string    `json:"host"`
	Port            int       `json:"port"`
	User            string    `json:"user"`
	DB              string    `json:"db"`
	Env             string    `json:"env"`
	TLS             bool      `json:"tls"`
	Remember        bool      `json:"remember"`
	Timeout         int       `json:"timeout"`
}

type Driver interface {
	Open(Profile, string) (*sql.DB, error)
	VersionSQL() string
	TablesSQL() string
	ColumnsSQL() string
	Quote(string) string
}
type dialect struct {
	open                            func(Profile, string) (*sql.DB, error)
	version, tables, columns, quote string
}

func (d dialect) Open(p Profile, password string) (*sql.DB, error) { return d.open(p, password) }
func (d dialect) VersionSQL() string                               { return d.version }
func (d dialect) TablesSQL() string                                { return d.tables }
func (d dialect) ColumnsSQL() string                               { return d.columns }
func (d dialect) Quote(name string) string {
	return d.quote + strings.ReplaceAll(name, d.quote, d.quote+d.quote) + d.quote
}

var drivers = map[string]Driver{
	MySQL: dialect{openMySQL, "SELECT VERSION()",
		"SELECT table_schema,table_name,table_type FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name LIMIT 5001",
		"SELECT column_name,column_type,is_nullable,column_key='PRI',column_comment FROM information_schema.columns WHERE table_schema=? AND table_name=? ORDER BY ordinal_position", "`"},
	Postgres: dialect{openPostgres, "SHOW server_version",
		`SELECT n.nspname,c.relname,CASE WHEN c.relkind IN ('v','m') THEN 'VIEW' ELSE 'TABLE' END
   FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT LIKE 'pg\_%' AND n.nspname<>'information_schema'
   AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(c.oid,'SELECT')
   ORDER BY n.nspname,c.relname LIMIT 5001`,
		`SELECT a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),NOT a.attnotnull,
   EXISTS (SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid=c.oid AND i.indisprimary AND a.attnum=ANY(i.indkey)),coalesce(col_description(c.oid,a.attnum),'')
   FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON a.attrelid=c.oid JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
   WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`, "\""},
	SQLite: dialect{openSQLite, "SELECT sqlite_version()",
		"SELECT 'main',name,upper(type) FROM main.sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 5001",
		`SELECT name,type,NOT ("notnull" OR pk),pk>0,'' FROM pragma_table_xinfo(?,?) WHERE hidden<>1 ORDER BY cid`, "\""},
}

func (p Profile) Validate() error {
	if drivers[p.Kind] == nil {
		return errors.New("不支持的数据库类型")
	}
	if strings.TrimSpace(p.Name) == "" || len(p.Name) > 160 {
		return errors.New("请填写连接名称（最多 160 字节）")
	}
	if p.Timeout < 1 || p.Timeout > 600 {
		return errors.New("查询超时须为 1–600 秒")
	}
	if p.DB == "" || strings.ContainsRune(p.DB, 0) {
		return errors.New("请指定数据库或文件")
	}
	if p.SSH != nil {
		if p.Kind == SQLite {
			return errors.New("SQLite 不支持 SSH 隧道")
		}
		if err := p.SSH.validate(); err != nil {
			return err
		}
	}
	if p.Kind == SQLite {
		if !filepath.IsAbs(p.DB) {
			return errors.New("请选择 SQLite 文件的绝对路径")
		}
		info, e := os.Stat(p.DB)
		if e != nil || !info.Mode().IsRegular() {
			return errors.New("SQLite 文件不存在或不是普通文件")
		}
		return nil
	}
	if p.Host == "" || strings.ContainsAny(p.Host, "/\\\x00 ,") || p.Port < 1 || p.Port > 65535 || strings.TrimSpace(p.User) == "" {
		return errors.New("请检查主机、端口和用户名")
	}
	return nil
}
func openMySQL(p Profile, password string) (*sql.DB, error) {
	c := mysql.NewConfig()
	c.User = p.User
	c.Passwd = password
	c.Net = "tcp"
	c.Addr = net.JoinHostPort(p.Host, strconv.Itoa(p.Port))
	c.DBName = p.DB
	c.Timeout = 8 * time.Second
	if p.SSH != nil {
		c.DialFunc = p.tunnel
	}
	c.MultiStatements = false
	c.AllowAllFiles = false
	if p.TLS {
		c.TLS = &tls.Config{ServerName: p.Host, MinVersion: tls.VersionTLS12}
	}
	connector, e := mysql.NewConnector(c)
	if e != nil {
		return nil, e
	}
	return sql.OpenDB(connector), nil
}
func openPostgres(p Profile, password string) (*sql.DB, error) {
	// Build from a fixed template, never interpolate user input into a DSN.
	c, e := pgx.ParseConfig("host=127.0.0.1 port=5432 user=tablepilot dbname=postgres sslmode=disable connect_timeout=8")
	if e != nil {
		return nil, e
	}
	c.Host = p.Host
	c.Port = uint16(p.Port)
	c.User = p.User
	c.Password = password
	c.Database = p.DB
	c.Fallbacks = nil
	if p.SSH != nil {
		c.DialFunc = p.tunnel
		c.LookupFunc = func(_ context.Context, _ string) ([]string, error) { return []string{"127.0.0.1"}, nil }
	}
	c.RuntimeParams = map[string]string{"application_name": "TablePilot", "default_transaction_read_only": "on"}
	c.DefaultQueryExecMode = pgx.QueryExecModeDescribeExec
	if p.TLS {
		c.TLSConfig = &tls.Config{ServerName: p.Host, MinVersion: tls.VersionTLS12}
	}
	return stdlib.OpenDB(*c), nil
}
func SQLiteURI(path string, readOnly bool) string {
	return sqliteURI(path, readOnly)
}

func sqliteURI(path string, readOnly bool, pragmas ...string) string {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	u := url.URL{Scheme: "file", Path: path}
	q := url.Values{"_pragma": {"busy_timeout(3000)", "trusted_schema(OFF)"}}
	if readOnly {
		q.Set("mode", "ro")
		q.Add("_pragma", "query_only(ON)")
	}
	for _, pragma := range pragmas {
		q.Add("_pragma", pragma)
	}
	u.RawQuery = q.Encode()
	return u.String()
}
func openSQLite(p Profile, _ string) (*sql.DB, error) {
	return sql.Open("sqlite", SQLiteURI(p.DB, true))
}

type Source struct {
	file    os.FileInfo
	Profile Profile
	db      *sql.DB
	driver  Driver
	Version string
}

func Open(ctx context.Context, p Profile, password string) (*Source, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	d := drivers[p.Kind]
	db, err := d.Open(p, password)
	if err != nil {
		return nil, errors.New("创建驱动失败，请检查连接参数")
	}
	db.SetMaxOpenConns(8)
	db.SetMaxIdleConns(2)
	db.SetConnMaxIdleTime(2 * time.Minute)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	src := &Source{Profile: p, db: db, driver: d}
	if p.Kind == SQLite {
		src.file, _ = os.Stat(p.DB)
	}
	if err = db.PingContext(ctx); err == nil {
		err = db.QueryRowContext(ctx, d.VersionSQL()).Scan(&src.Version)
	}
	if err == nil && p.Kind == SQLite {
		var n int
		err = db.QueryRowContext(ctx, "SELECT count(*) FROM main.sqlite_schema").Scan(&n)
	}
	if err != nil {
		db.Close()
		return nil, connectionError(err)
	}
	return src, nil
}
func connectionError(err error) error {
	for _, e := range []error{errAgent, errHostKey, errTunnel} {
		if errors.Is(err, e) {
			return e
		}
	}
	msg := strings.ToLower(err.Error())
	switch {
	case errors.Is(err, context.DeadlineExceeded) || strings.Contains(msg, "timeout"):
		return errors.New("连接超时，请检查网络及服务器地址")
	case strings.Contains(msg, "certificate") || strings.Contains(msg, "tls"):
		return errors.New("TLS 握手或证书验证失败，请核对证书和主机名")
	case strings.Contains(msg, "access denied") || strings.Contains(msg, "authentication") || strings.Contains(msg, "password") || strings.Contains(msg, "pg_hba"):
		return errors.New("认证失败，请检查账号、密码或访问权限")
	case strings.Contains(msg, "unknown database") || strings.Contains(msg, "3d000"):
		return errors.New("指定的数据库不存在")
	case strings.Contains(msg, "no such host"):
		return errors.New("无法解析主机地址")
	case strings.Contains(msg, "refused"):
		return errors.New("服务器拒绝连接，请检查端口和服务状态")
	case strings.Contains(msg, "file") || strings.Contains(msg, "disk"):
		return errors.New("无法打开 SQLite 文件，请检查文件格式和访问权限")
	}
	return errors.New("连接失败，请检查服务、权限和连接参数")
}
func (s *Source) Close() error { return s.db.Close() }

type Object struct {
	Schema string `json:"schema"`
	Name   string `json:"name"`
	View   bool   `json:"view"`
	SQL    string `json:"sql"`
}
type Column struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Nullable bool   `json:"nullable"`
	Primary  bool   `json:"primary"`
	Comment  string `json:"comment"`
}

func (s *Source) Objects(ctx context.Context) ([]Object, error) {
	return s.objects(ctx, s.db)
}
func (s *Source) objects(ctx context.Context, d reader) ([]Object, error) {
	rows, err := d.QueryContext(ctx, s.driver.TablesSQL())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Object{}
	for rows.Next() {
		var o Object
		var kind string
		if err = rows.Scan(&o.Schema, &o.Name, &kind); err != nil {
			return nil, err
		}
		o.View = kind == "VIEW"
		o.SQL = fmt.Sprintf("SELECT * FROM %s.%s LIMIT 500;", s.driver.Quote(o.Schema), s.driver.Quote(o.Name))
		list = append(list, o)
	}
	return list, rows.Err()
}
func (s *Source) Columns(ctx context.Context, schema, name string) ([]Column, error) {
	return s.columns(ctx, s.db, schema, name)
}
func (s *Source) columns(ctx context.Context, d reader, schema, name string) ([]Column, error) {
	args := []any{schema, name}
	if s.Profile.Kind == SQLite {
		args = []any{name, schema}
	}
	rows, err := d.QueryContext(ctx, s.driver.ColumnsSQL(), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Column{}
	for rows.Next() {
		var c Column
		if s.Profile.Kind == MySQL {
			var nullable string
			err = rows.Scan(&c.Name, &c.Type, &nullable, &c.Primary, &c.Comment)
			c.Nullable = nullable == "YES"
		} else {
			err = rows.Scan(&c.Name, &c.Type, &c.Nullable, &c.Primary, &c.Comment)
		}
		if err != nil {
			return nil, err
		}
		list = append(list, c)
	}
	return list, rows.Err()
}

func (s *Source) PoolStats() sql.DBStats { return s.db.Stats() }
