package database

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"modernc.org/sqlite"
	"reflect"
	"strings"
	"tablepilot/internal/backuptrace"
	"time"
	"unicode/utf8"
)

// Destination is a fresh private file allocated by the desktop service.
func (s *Source) BackupSQLite(ctx context.Context, path string, checkpoint func() error) error {
	if s.Profile.Kind != SQLite {
		return errors.New("请选择 SQLite 连接")
	}
	if e := s.copySQLite(ctx, path, checkpoint); e != nil {
		return e
	}
	if checkpoint != nil {
		yielded := backuptrace.Measure(ctx, "beforeCheck")
		e := checkpoint()
		yielded()
		if e != nil {
			return e
		}
	}
	// Map only the completed private copy, before publishing it. SQLite
	// uses ordinary pager reads outside the map or when mmap is unavailable.
	db, e := sql.Open("sqlite", sqliteURI(path, true, "mmap_size(67108864)"))
	if e != nil {
		return e
	}
	defer db.Close()
	var ok string
	verified := backuptrace.Measure(ctx, "integrityCheck")
	defer verified()
	if e = db.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&ok); e != nil || ok != "ok" {
		return errors.New("副本完整性校验未通过")
	}
	return nil
}

func (s *Source) copySQLite(ctx context.Context, path string, checkpoint func() error) error {
	connected := backuptrace.Measure(ctx, "sourceConn")
	conn, e := s.db.Conn(ctx)
	connected()
	if e != nil {
		return e
	}
	defer conn.Close()
	copyDone := backuptrace.Measure(ctx, "copy")
	defer copyDone()
	return conn.Raw(func(c any) error {
		opened := backuptrace.Measure(ctx, "destinationOpen")
		b, err := c.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		}).NewBackup(SQLiteURI(path, false))
		opened()
		if err != nil {
			return err
		}
		pages, fast := int32(128), 0
		for ctx.Err() == nil {
			// Each Step holds the source lock only for that call. Only the
			// private destination remains open for the backup across steps.
			if checkpoint != nil {
				yielded := backuptrace.Measure(ctx, "checkpoint")
				err := checkpoint()
				yielded()
				if err != nil {
					b.Finish()
					return err
				}
			}
			stepped := backuptrace.Measure(ctx, "step")
			started := time.Now()
			more, err := b.Step(pages)
			elapsed := time.Since(started)
			stepped()
			if err != nil {
				b.Finish()
				return err
			}
			if !more {
				finished := backuptrace.Measure(ctx, "finish")
				err := b.Finish()
				finished()
				return err
			}
			// Reduce the next source-lock and cancellation slice after a
			// slow step. Recover throughput only after several quick steps.
			if elapsed > 24*time.Millisecond {
				pages, fast = max(32, pages/2), 0
			} else if elapsed < 8*time.Millisecond {
				fast++
				if fast == 8 {
					pages, fast = min(256, pages*2), 0
				}
			} else {
				fast = 0
			}
		}
		b.Finish()
		return ctx.Err()
	})
}

type archiveTable struct {
	Name    string
	Columns []EditColumn
}
type ArchiveReport struct {
	Tables []string `json:"tables"`
	Rows   int      `json:"rows"`
	Target string   `json:"target"`
	Digest string   `json:"digest"`
	SQL    []string `json:"sql"`
}

func (s *Source) archiveEditor(ctx context.Context, d reader, schema, name string) (*Editor, error) {
	table, err := s.scope(schema, name)
	if err != nil {
		return nil, err
	}
	ed := &Editor{source: s, schema: schema, name: name, table: table}
	ed.identity, ed.Columns, err = ed.describe(ctx, d)
	if err != nil {
		return nil, fmt.Errorf("%s · %w", name, err)
	}
	for _, c := range ed.Columns {
		if c.Generated {
			return nil, fmt.Errorf("%s 含生成列，已停止", name)
		}
	}
	return ed, nil
}
func (e *Editor) walk(ctx context.Context, d reader, visit func([]*string) error) error {
	var pk []string
	for _, c := range e.Columns {
		if c.Primary {
			pk = append(pk, e.source.driver.Quote(c.Name))
		}
	}
	rows, err := d.QueryContext(ctx, e.projection()+" ORDER BY "+strings.Join(pk, ","))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		_, values, err := e.scan(rows)
		if err != nil {
			return err
		}
		if err = ctx.Err(); err != nil {
			return err
		}
		if err = visit(values); err != nil {
			return err
		}
	}
	return rows.Err()
}

// A data-only archive. No SQL or DDL is taken from an archive on restore.
func (s *Source) Archive(ctx context.Context, schema, one string, out io.Writer) error {
	opts := &sql.TxOptions{}
	if s.Profile.Kind != SQLite {
		opts.ReadOnly = true
		opts.Isolation = sql.LevelRepeatableRead
	}
	tx, err := s.db.BeginTx(ctx, opts)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return s.archiveTx(ctx, tx, schema, one, out)
}
func (s *Source) archiveTx(ctx context.Context, tx *sql.Tx, schema, one string, out io.Writer) error {
	var err error
	names := []string{one}
	if one == "" {
		list, err := s.objects(ctx, tx)
		if err != nil {
			return err
		}
		if len(list) > 5000 {
			return errors.New("目录不完整，已停止")
		}
		names = nil
		for _, o := range list {
			if o.Schema == schema && !o.View {
				names = append(names, o.Name)
			}
		}
	}
	if len(names) == 0 || len(names) > 256 {
		return errors.New("请选择含 1 至 256 张可见表的 Schema")
	}
	if one == "" {
		cat, err := s.catalog(ctx, tx, schema, true)
		if err != nil {
			return err
		}
		if cat.Partial {
			return errors.New("外键依赖不完整，已停止")
		}
		pending := map[string]bool{}
		parents := map[string][]string{}
		for _, n := range names {
			pending[n] = true
		}
		for _, l := range cat.Links {
			parents[l.Table] = append(parents[l.Table], l.Parent)
		}
		var sorted []string
		for len(pending) > 0 {
			before := len(pending)
			for _, n := range names {
				if !pending[n] {
					continue
				}
				ready := true
				for _, k := range parents[n] {
					if pending[k] {
						ready = false
						break
					}
				}
				if ready {
					delete(pending, n)
					sorted = append(sorted, n)
				}
			}
			if len(pending) == before {
				return errors.New("存在循环外键，请使用原生整库备份")
			}
		}
		names = sorted
	}
	h := sha256.New()
	writer := io.MultiWriter(out, h)
	emit := func(v any) error {
		b, e := json.Marshal(v)
		if e != nil {
			return e
		}
		if len(b) >= 4<<20 {
			return errors.New("单条记录超过 4 MiB")
		}
		_, e = writer.Write(append(b, '\n'))
		return e
	}
	if err = emit("TablePilot-Data-1"); err != nil {
		return err
	}
	for _, name := range names {
		ed, e := s.archiveEditor(ctx, tx, schema, name)
		if e != nil {
			return e
		}
		if e = emit(archiveTable{name, ed.Columns}); e != nil {
			return e
		}
		if e = ed.walk(ctx, tx, func(row []*string) error { return emit(row) }); e != nil {
			return e
		}
		if e = emit(nil); e != nil {
			return e
		}
	}
	_, err = fmt.Fprintf(out, "#%x\n", h.Sum(nil))
	return err
}
func (e *Editor) checkEmpty(ctx context.Context, d reader) error {
	if err := e.checkPolicies(ctx, d); err != nil {
		return err
	}
	var n int
	if err := d.QueryRowContext(ctx, "SELECT 1 FROM "+e.table+" LIMIT 1").Scan(&n); err != sql.ErrNoRows {
		return errors.New("目标表必须为空且可读")
	}
	return nil
}
func (e *Editor) checkPolicies(ctx context.Context, d reader) error {
	var n int
	var q string
	switch e.source.Profile.Kind {
	case SQLite:
		q = "SELECT count(*) FROM main.sqlite_schema WHERE type='trigger' AND tbl_name=?"
	case MySQL:
		q = "SELECT count(*) FROM information_schema.triggers WHERE event_object_schema=database() AND event_object_table=?"
	case Postgres:
		q = "SELECT count(*) FROM pg_catalog.pg_class c WHERE c.oid=to_regclass($1) AND (c.relrowsecurity OR EXISTS (SELECT FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal))"
	}
	arg := e.name
	if e.source.Profile.Kind == Postgres {
		arg = e.table
	}
	if err := d.QueryRowContext(ctx, q, arg).Scan(&n); err != nil || n != 0 {
		return errors.New("无法排除目标触发器或行级策略，已停止")
	}

	return nil
}
func (s *Source) Receive(ctx context.Context, schema, rename string, input io.Reader, expected *ArchiveReport) (report ArchiveReport, err error) {
	return s.ReceiveProgress(ctx, schema, rename, input, expected, nil)
}
func (s *Source) ReceiveProgress(ctx context.Context, schema, rename string, input io.Reader, expected *ArchiveReport, progress func(int)) (report ArchiveReport, err error) {
	scan := bufio.NewScanner(input)
	scan.Buffer(make([]byte, 65536), 4<<20)
	h := sha256.New()
	invalid := errors.New("备份不完整、格式无效或数据已变化")
	var d reader = s.db
	var tx *sql.Tx
	var owner *Editor
	if expected != nil {
		ed := s.Console()
		owner = ed
		defer func() {
			if ed.Active() {
				if e := ed.Finish(false); e != nil {
					err = errors.New("回滚未确认，请复核目标库")
				}
			}
		}()
		if err = ed.begin(ctx); err != nil {
			return
		}
		tx = ed.tx
		d = tx
	}
	hashLine := func() { h.Write(scan.Bytes()); h.Write([]byte{'\n'}) }
	if !scan.Scan() || scan.Text() != `"TablePilot-Data-1"` {
		return report, invalid
	}
	hashLine()
	target := sha256.New()
	seen := map[string]bool{}
	for scan.Scan() {
		if ctx.Err() != nil {
			return report, ctx.Err()
		}
		if len(scan.Bytes()) > 0 && scan.Bytes()[0] == '#' {
			report.Target = fmt.Sprintf("%x", target.Sum(nil))
			report.Digest = fmt.Sprintf("%x", h.Sum(nil))
			if scan.Text() != "#"+report.Digest || len(seen) == 0 || scan.Scan() || scan.Err() != nil {
				return report, invalid
			}
			if expected == nil {
				return report, nil
			}
			if !reflect.DeepEqual(*expected, report) {
				return report, invalid
			}
			if err = ctx.Err(); err != nil {
				return
			}
			if err = owner.Finish(true); err != nil {
				return report, fmt.Errorf("提交结果未知，需核对数据库 · %w", err)
			}
			return report, nil
		}
		hashLine()
		var a archiveTable
		if json.Unmarshal(scan.Bytes(), &a) != nil || a.Name == "" || len(seen) >= 256 {
			return report, invalid
		}
		if rename != "" {
			a.Name = rename
		}
		if seen[a.Name] {
			return report, invalid
		}
		seen[a.Name] = true
		if expected != nil && (len(seen) > len(expected.Tables) || expected.Tables[len(seen)-1] != a.Name) {
			return report, invalid
		}
		ed, e := s.archiveEditor(ctx, d, schema, a.Name)
		if e != nil {
			return report, e
		}
		if tx != nil {
			if s.Profile.Kind == Postgres {
				if _, e = tx.ExecContext(ctx, "LOCK TABLE "+ed.table+" IN SHARE ROW EXCLUSIVE MODE"); e != nil {
					return report, e
				}
			}
			ed.tx = tx
			if e = ed.lockTable(ctx); e != nil {
				return report, e
			}
		}
		json.NewEncoder(target).Encode([]any{ed.identity, ed.Columns})
		if len(a.Columns) != len(ed.Columns) {
			return report, errors.New("字段数量不一致")
		}
		for i, c := range ed.Columns {
			old := a.Columns[i]
			typ := func(s string) string {
				x := strings.ToLower(s)
				if x == "int" {
					return "integer"
				}
				return strings.Replace(x, "character varying", "varchar", 1)
			}
			if c.Name != old.Name || typ(c.Type) != typ(old.Type) || c.Primary != old.Primary || c.Generated || s.Profile.Kind == Postgres && c.Primary && c.Defaulted {
				return report, fmt.Errorf("%s 字段或主键不匹配，序列主键须单独处理", a.Name)
			}
		}
		if e = ed.checkEmpty(ctx, d); e != nil {
			return report, e
		}
		report.Tables = append(report.Tables, a.Name)
		var stmt *sql.Stmt
		digest := sha256.New()
		finished := false
		for scan.Scan() {
			hashLine()
			if err = ctx.Err(); err != nil {
				return
			}
			if scan.Text() == "null" {
				finished = true
				break
			}
			var row []*string
			if !utf8.Valid(scan.Bytes()) || json.Unmarshal(scan.Bytes(), &row) != nil || len(row) != len(ed.Columns) {
				return report, invalid
			}
			values := map[int]*string{}
			for j, v := range row {
				values[j] = v
			}
			plan, e := ed.build(Change{Op: "insert", Values: values})
			if e != nil {
				return report, e
			}
			if len(report.SQL) < len(report.Tables) {
				report.SQL = append(report.SQL, plan.SQL)
			}
			if tx != nil {
				if stmt == nil {
					stmt, e = tx.PrepareContext(ctx, plan.SQL)
					if e != nil {
						return report, e
					}
				}
				res, e := stmt.ExecContext(ctx, plan.Args...)
				if e != nil {
					return report, e
				}
				if n, e := res.RowsAffected(); e != nil || n != 1 {
					return report, invalid
				}
				json.NewEncoder(digest).Encode(row)
			}
			report.Rows++
			if progress != nil {
				progress(report.Rows)
			}
			if expected != nil && report.Rows > expected.Rows {
				return report, invalid
			}
		}
		if !finished {
			return report, invalid
		}
		if len(report.SQL) < len(report.Tables) {
			report.SQL = append(report.SQL, "-- 空表")
		}
		if stmt != nil {
			stmt.Close()
		}
		if tx != nil {
			actual := sha256.New()
			if e = ed.walk(ctx, tx, func(row []*string) error { return json.NewEncoder(actual).Encode(row) }); e != nil {
				return report, e
			}
			if !reflect.DeepEqual(actual.Sum(nil), digest.Sum(nil)) {
				return report, errors.New("目标回读与来源不一致，已停止提交")
			}
		}
	}
	return report, invalid
}
