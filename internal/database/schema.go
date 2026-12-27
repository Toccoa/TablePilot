package database

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

type Shape struct {
	Parents []string    `json:"parents,omitempty"`
	Partial bool        `json:"partial,omitempty"`
	Name    string      `json:"name"`
	View    bool        `json:"view"`
	Columns []Column    `json:"columns"`
	Attrs   []Attribute `json:"attrs"`
	Body    string      `json:"body"`
}

// Reads metadata only. An incomplete catalog is never saved as a version.
func (s *Source) Snapshot(ctx context.Context, schema string) ([]Shape, error) {
	if _, err := s.scope(schema, "version"); err != nil {
		return nil, err
	}
	if s.Profile.Kind == Postgres && (strings.HasPrefix(schema, "pg_") || schema == "information_schema") {
		return nil, errors.New("请选择用户 Schema")
	}
	opts := &sql.TxOptions{}
	if s.Profile.Kind != SQLite {
		opts.ReadOnly = true
		opts.Isolation = sql.LevelRepeatableRead
	}
	tx, err := s.db.BeginTx(ctx, opts)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	list, err := s.objects(ctx, tx)
	if err != nil {
		return nil, err
	}
	if len(list) > 5000 {
		return nil, errors.New("目录超出 5000 项，无法保证快照完整")
	}
	catalog, err := s.catalog(ctx, tx, schema, true)
	if err != nil {
		return nil, err
	}
	parents := map[string][]string{}
	for _, l := range catalog.Links {
		parents[l.Table] = append(parents[l.Table], l.Parent)
	}
	for _, l := range catalog.Uses {
		parents[l[0]] = append(parents[l[0]], l[1])
	}
	out := []Shape{}
	size := 0
	for _, o := range list {
		if o.Schema != schema {
			continue
		}
		t := Shape{Parents: parents[o.Name], Partial: catalog.Partial, Name: o.Name, View: o.View, Attrs: []Attribute{}}
		if t.Columns, err = s.columns(ctx, tx, schema, o.Name); err != nil {
			return nil, err
		}
		if o.View {
			v, e := s.view(ctx, tx, schema, o.Name)
			if e != nil {
				return nil, e
			}
			t.Body = v.Text
		} else {
			if t.Attrs, err = s.attributes(ctx, tx, schema, o.Name); err != nil {
				return nil, err
			}
		}
		raw, _ := json.Marshal(t)
		size += len(raw) + 1
		if size > 8<<20 {
			return nil, errors.New("本次可见结构超过 8 MiB，已中止保存")
		}
		out = append(out, t)
	}
	if len(out) == 0 {
		return nil, errors.New("没有可见的表或视图，已停止采集")
	}
	return out, nil
}
