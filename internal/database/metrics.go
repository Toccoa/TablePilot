package database

import (
	"context"
	"errors"
	"time"
)

type Metrics struct {
	At     int64              `json:"at"`
	Values map[string]float64 `json:"values"`
}

func (s *Source) Metrics(ctx context.Context) (Metrics, error) {
	stats := s.db.Stats()
	m := Metrics{Values: map[string]float64{"pool": float64(stats.OpenConnections), "busy": float64(stats.InUse), "wait": float64(stats.WaitCount)}}
	var q string
	switch s.Profile.Kind {
	case MySQL:
		q = "SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected','Threads_running','Questions','Slow_queries','Bytes_sent','Bytes_received','Innodb_row_lock_waits','Uptime')"
	case Postgres:
		q = `SELECT numbackends,xact_commit+xact_rollback,blks_read,blks_hit,deadlocks,temp_bytes,(SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND state='active'), coalesce(extract(epoch from stats_reset),0) FROM pg_catalog.pg_stat_database WHERE datname=current_database()`
	case SQLite:
		q = `SELECT page_count,page_size,freelist_count FROM pragma_page_count,pragma_page_size,pragma_freelist_count`
	default:
		return m, errors.New("不支持的数据库")
	}
	if s.Profile.Kind == MySQL {
		rows, e := s.db.QueryContext(ctx, q)
		if e != nil {
			return m, e
		}
		defer rows.Close()
		for rows.Next() {
			var k string
			var n float64
			if e := rows.Scan(&k, &n); e != nil {
				return m, e
			}
			m.Values[k] = n
		}
		if e := rows.Err(); e != nil {
			return m, e
		}
	} else {
		keys := []string{"clients", "transactions", "reads", "hits", "deadlocks", "temp", "active", "reset"}
		if s.Profile.Kind == SQLite {
			keys = []string{"pages", "pageSize", "free"}
		}
		nums := make([]float64, len(keys))
		dest := make([]any, len(keys))
		for i := range keys {
			dest[i] = &nums[i]
		}
		if e := s.db.QueryRowContext(ctx, q).Scan(dest...); e != nil {
			return m, e
		}
		for i, k := range keys {
			m.Values[k] = nums[i]
		}
	}
	m.At = time.Now().UnixMilli()
	return m, nil
}
