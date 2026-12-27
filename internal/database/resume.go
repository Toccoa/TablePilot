package database

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
)

type bodyWriter struct {
	w interface{ Write([]byte) (int, error) }
}

func (b bodyWriter) Write(p []byte) (int, error) {
	if len(p) > 0 && p[0] == '#' {
		return len(p), nil
	}
	return b.w.Write(p)
}

type CopySpec struct {
	Schema, Table, Namespace, Target string
	Expected                         ArchiveReport
}

func (s *Source) CopyBlocks(ctx context.Context, dst *Source, q CopySpec, committed int, save func(int) error) error {
	if s.Profile.Kind == SQLite && dst.Profile.Kind == SQLite && s.file != nil && dst.file != nil && os.SameFile(s.file, dst.file) {
		return errors.New("同一 SQLite 文件请使用单事务迁移")
	}
	opts := &sql.TxOptions{}
	if s.Profile.Kind != SQLite {
		opts.ReadOnly = true
		opts.Isolation = sql.LevelRepeatableRead
	}
	tx, e := s.db.BeginTx(ctx, opts)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	// Check and copy within one consistent read snapshot.
	hash := sha256.New()
	if e = s.archiveTx(ctx, tx, q.Schema, q.Table, bodyWriter{hash}); e != nil {
		return e
	}
	if fmt.Sprintf("%x", hash.Sum(nil)) != q.Expected.Digest {
		return errors.New("来源数据或结构已改变，请重新核对")
	}
	src, e := s.archiveEditor(ctx, tx, q.Schema, q.Table)
	if e != nil {
		return e
	}
	dstEd, e := dst.archiveEditor(ctx, dst.db, q.Namespace, q.Target)
	if e != nil {
		return e
	}
	if len(src.Columns) != len(dstEd.Columns) {
		return errors.New("目标字段数量变化")
	}
	var keys []int
	textType := regexp.MustCompile(`^(text|character varying|varchar|char|character)(\([0-9]+\))?$`)
	for i, c := range src.Columns {
		if !c.Primary {
			continue
		}
		for _, column := range []EditColumn{c, dstEd.Columns[i]} {
			typ := strings.ToLower(column.Type)
			if !column.Primary || (!integerType.MatchString(typ) && !textType.MatchString(typ)) {
				return errors.New("续传要求整数或普通文本主键")
			}
		}
		keys = append(keys, i)
	}
	if len(keys) == 0 {
		return errors.New("续传要求主键")
	}
	h := sha256.New()
	json.NewEncoder(h).Encode([]any{dstEd.identity, dstEd.Columns})
	if fmt.Sprintf("%x", h.Sum(nil)) != q.Expected.Target {
		return errors.New("目标结构已变更")
	}
	changed := errors.New("已提交前缀与断点不符，请核实目标，禁止覆盖")
	if e = dstEd.checkPolicies(ctx, dst.db); e != nil {
		return e
	}
	verified := sha256.New()
	count := 0
	if e = dstEd.walk(ctx, dst.db, func(row []*string) error {
		count++
		if count > committed {
			return changed
		}
		return json.NewEncoder(verified).Encode(row)
	}); e != nil {
		return e
	}
	if count != committed {
		return changed
	}
	seen := 0
	digest := sha256.New()
	var block [][]*string
	size := 0
	flush := func() error {
		if len(block) == 0 {
			return nil
		}
		if e := dstEd.copyBatch(ctx, keys, block, committed == 0); e != nil {
			return e
		}
		committed += len(block)
		block = nil
		size = 0
		return save(committed)
	}
	e = src.walk(ctx, tx, func(row []*string) error {
		seen++
		for _, k := range keys {
			if row[k] == nil {
				return errors.New("主键存在空值")
			}
		}
		if err := json.NewEncoder(digest).Encode(row); err != nil {
			return err
		}
		if seen <= committed {
			if seen == committed && !bytes.Equal(digest.Sum(nil), verified.Sum(nil)) {
				return changed
			}
			return nil
		}
		block = append(block, row)
		for _, v := range row {
			if v != nil {
				size += len(*v)
			}
		}
		if len(block) >= 1000 || size >= 4<<20 {
			return flush()
		}
		return nil
	})
	if e != nil {
		return e
	}
	if seen != q.Expected.Rows || seen < committed {
		return changed
	}
	if e = flush(); e != nil {
		return e
	}
	final := sha256.New()
	if e = dstEd.walk(ctx, dst.db, func(row []*string) error { return json.NewEncoder(final).Encode(row) }); e != nil {
		return e
	}
	if !bytes.Equal(final.Sum(nil), digest.Sum(nil)) {
		return changed
	}
	return nil
}
func (ed *Editor) copyBatch(ctx context.Context, keys []int, rows [][]*string, first bool) (err error) {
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
	kind := ed.source.Profile.Kind
	if kind == Postgres {
		if _, err = ed.tx.ExecContext(ctx, "LOCK TABLE "+ed.table+" IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return
		}
	}
	if err = ed.checkPolicies(ctx, ed.tx); err != nil {
		return
	}
	if first {
		if err = ed.checkEmpty(ctx, ed.tx); err != nil {
			return
		}
	}
	want := sha256.New()
	var stmt *sql.Stmt
	for _, row := range rows {
		values := map[int]*string{}
		for j, v := range row {
			values[j] = v
		}
		plan, e := ed.build(Change{Op: "insert", Values: values})
		if e != nil {
			return e
		}
		if stmt == nil {
			stmt, e = ed.tx.PrepareContext(ctx, plan.SQL)
			if e != nil {
				return e
			}
			defer stmt.Close()
		}
		res, e := stmt.ExecContext(ctx, plan.Args...)
		if e != nil {
			return e
		}
		if n, e := res.RowsAffected(); e != nil || n != 1 {
			return errors.New("未准确写入一行")
		}
		json.NewEncoder(want).Encode(row)
	}
	var names, lower, upper []string
	var bounds []any
	for i, key := range keys {
		names = append(names, ed.source.driver.Quote(ed.Columns[key].Name))
		lo, hi := "?", "?"
		if kind == Postgres {
			lo = fmt.Sprintf("$%d", i+1)
			hi = fmt.Sprintf("$%d", len(keys)+i+1)
		}
		lower = append(lower, lo)
		upper = append(upper, hi)
		bounds = append(bounds, *rows[0][key])
	}
	for _, key := range keys {
		bounds = append(bounds, *rows[len(rows)-1][key])
	}
	tuple := func(parts []string) string { return "(" + strings.Join(parts, ",") + ")" }
	query := ed.projection() + " WHERE " + tuple(names) + " >= " + tuple(lower) + " AND " + tuple(names) + " <= " + tuple(upper) + " ORDER BY " + strings.Join(names, ",")
	check, e := ed.tx.QueryContext(ctx, query, bounds...)
	if e != nil {
		return e
	}
	defer check.Close()
	got := sha256.New()
	for check.Next() {
		_, row, e := ed.scan(check)
		if e != nil {
			return e
		}
		json.NewEncoder(got).Encode(row)
	}
	if e = check.Err(); e != nil {
		return e
	}
	if !bytes.Equal(want.Sum(nil), got.Sum(nil)) {
		return errors.New("批次回读不一致")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err = ed.Finish(true); err != nil {
		return errors.New("提交状态未知，请检查目标库")
	}
	return nil
}
