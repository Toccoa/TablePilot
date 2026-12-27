package database

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
)

// NativeManifest covers base tables only. Never invoke a user view or a foreign table.
func (s *Source) NativeManifest(ctx context.Context) (string, error) {
	tx, e := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if e != nil {
		return "", e
	}
	defer tx.Rollback()
	q := "SELECT table_schema,table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' LIMIT 5001"
	if s.Profile.Kind == Postgres {
		q = `SELECT n.nspname,c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname NOT LIKE 'pg\_%' AND n.nspname<>'information_schema' LIMIT 5001`
	}
	rows, e := tx.QueryContext(ctx, q)
	if e != nil {
		return "", e
	}
	var tables []Object
	for rows.Next() {
		var o Object
		if e = rows.Scan(&o.Schema, &o.Name); e != nil {
			rows.Close()
			return "", e
		}
		tables = append(tables, o)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		return "", e
	}
	if len(tables) > 5000 {
		return "", errors.New("超过 5000 张表，无法核验")
	}
	sort.Slice(tables, func(i, j int) bool {
		a, b := tables[i], tables[j]
		if a.Schema == b.Schema {
			return a.Name < b.Name
		}
		return a.Schema < b.Schema
	})
	h := sha256.New()
	enc := json.NewEncoder(h)
	for _, o := range tables {
		cols, e := s.columns(ctx, tx, o.Schema, o.Name)
		if e != nil {
			return "", e
		}
		name, e := s.scope(o.Schema, o.Name)
		if e != nil {
			return "", e
		}
		if s.Profile.Kind == Postgres {
			name = "ONLY " + name
		} else {
			o.Schema = ""
		}
		var count int64
		if e = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+name).Scan(&count); e != nil {
			return "", e
		}
		if e = enc.Encode([]any{o.Schema, o.Name, cols, count}); e != nil {
			return "", e
		}
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}
