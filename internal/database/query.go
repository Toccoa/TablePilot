package database

import (
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5/pgconn"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	MaxRows          = 10000
	maxResultBytes   = 16 << 20
	maxBlock         = 512 << 10
	maxCell          = 64 << 10
	defaultBatchRows = 250
	consoleBatchRows = 500
)

type Batch struct {
	Packed      []byte   `json:"-"`
	PackedCount int      `json:"-"`
	Cols        []string `json:"cols,omitempty"`
	Types       []string `json:"types,omitempty"`
	Rows        [][]any  `json:"rows"`
	Done        bool     `json:"done"`
	Truncated   bool     `json:"truncated"`
	Clipped     int      `json:"clipped"`
	MS          int64    `json:"ms"`
}

func cell(v any, t string) (any, bool) {
	var str string
	switch x := v.(type) {
	case nil, bool:
		return x, false
	case int64:
		if x >= -9007199254740991 && x <= 9007199254740991 {
			return x, false
		}
		return strconv.FormatInt(x, 10), false
	case uint64:
		if x <= 9007199254740991 {
			return x, false
		}
		return strconv.FormatUint(x, 10), false
	case float64:
		if !math.IsInf(x, 0) && !math.IsNaN(x) {
			return x, false
		}
		return fmt.Sprint(x), false
	case time.Time:
		switch strings.ToUpper(t) {
		case "DATE":
			return x.Format("2006-01-02"), false
		case "TIMESTAMP", "DATETIME":
			return x.Format("2006-01-02 15:04:05.999999999"), false
		}
		return x.Format(time.RFC3339Nano), false
	case []byte:
		switch strings.ToUpper(t) {
		case "BYTEA", "BLOB", "TINYBLOB", "LONGBLOB", "MEDIUMBLOB", "BINARY", "VARBINARY", "BIT":
			if len(x) > maxCell/2 {
				return "0x" + hex.EncodeToString(x[:maxCell/2]) + "…", true
			}
			return "0x" + hex.EncodeToString(x), false
		}
		str = string(x)
		switch strings.ToUpper(t) {
		case "INT", "INTEGER", "BIGINT", "UNSIGNED BIGINT", "UNSIGNED INT", "TINYINT", "SMALLINT", "MEDIUMINT":
			if n, e := strconv.ParseInt(str, 10, 64); e == nil {
				return cell(n, t)
			}
		}
	case string:
		str = x
	default:
		str = fmt.Sprint(x)
	}
	if len(str) > maxCell {
		end := maxCell
		for end > 0 && !utf8.RuneStart(str[end]) {
			end--
		}
		return strings.ToValidUTF8(str[:end], "�") + "…", true
	}
	return str, false
}

// Run leases one physical connection for the complete read-only transaction.
// Yield is called synchronously so the consumer can throttle upstream reads.
func (s *Source) Run(ctx context.Context, text string, explain bool, yield func(Batch) error) error {
	return s.run(ctx, text, explain, MaxRows, maxResultBytes, defaultBatchRows, yield)
}

// RunConsole reduces bridge round trips for narrow rows. Wide results split
// at the same encoded byte limit as the other readers.
func (s *Source) RunConsole(ctx context.Context, text string, explain bool, yield func(Batch) error) error {
	return s.run(ctx, text, explain, MaxRows, maxResultBytes, consoleBatchRows, yield)
}
func (s *Source) RunExtended(ctx context.Context, text string, yield func(Batch) error) error {
	return s.run(ctx, text, false, 10000000, 1024<<20, defaultBatchRows, yield)
}
func (s *Source) RunLarge(ctx context.Context, text string, yield func(Batch) error) error {
	return s.run(ctx, text, false, 1000000, 128<<20, defaultBatchRows, yield)
}
func (s *Source) run(ctx context.Context, text string, explain bool, maxRows, maxBytes, batchRows int, yield func(Batch) error) error {
	if err := ValidateQuery(s.Profile.Kind, text); err != nil {
		return err
	}
	if explain {
		if s.Profile.Kind == SQLite {
			text = "EXPLAIN QUERY PLAN " + text
		} else if s.Profile.Kind == MySQL {
			text = "EXPLAIN FORMAT=JSON " + text
		} else {
			text = "EXPLAIN " + text
		}
	}
	start := time.Now()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: s.Profile.Kind != SQLite})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, text)
	if err != nil {
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Position > 0 {
			pos := pg.Position
			if explain {
				pos -= int32(len("EXPLAIN "))
			}
			if pos > 0 {
				return fmt.Errorf("%w · POSITION %d", err, pos)
			}
		}
		return err
	}
	return readBounded(rows, start, maxRows, maxBytes, batchRows, yield)
}
func readRows(rows *sql.Rows, start time.Time, yield func(Batch) error) error {
	return readBounded(rows, start, MaxRows, maxResultBytes, defaultBatchRows, yield)
}
func readBounded(rows *sql.Rows, start time.Time, maxRows, maxBytes, batchRows int, yield func(Batch) error) error {
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return err
	}
	types, err := rows.ColumnTypes()
	if err != nil {
		return err
	}
	if len(cols) > 512 {
		return errors.New("结果列数超过 512，请减少字段")
	}
	names := make([]string, len(cols))
	values := make([]any, len(cols))
	args := make([]any, len(cols))
	for i, c := range types {
		names[i] = c.DatabaseTypeName()
		args[i] = &values[i]
	}
	batch := Batch{Cols: cols, Types: names, Rows: [][]any{}}
	total, bytes, chunk, clipped := 0, 0, 0, 0
	packed := maxRows > 1000000
	var reuse []any
	if packed {
		reuse = make([]any, len(cols))
		batch.Packed = []byte{'['}
	}
	for rows.Next() {
		if total == maxRows {
			batch.Truncated = true
			break
		}
		if err = rows.Scan(args...); err != nil {
			return err
		}
		row := reuse
		if row == nil {
			row = make([]any, len(values))
		}
		for j, v := range values {
			var cut bool
			row[j], cut = cell(v, names[j])
			if cut {
				clipped++
			}
		}
		data, e := json.Marshal(row)
		if e != nil {
			return e
		}
		if len(data) > maxBlock {
			return errors.New("单行结果超过 512 KiB，请减少字段或截取长文本")
		}
		if bytes+len(data) > maxBytes {
			batch.Truncated = true
			break
		}
		if len(batch.Rows)+batch.PackedCount >= batchRows || chunk+len(data) > maxBlock {
			if packed {
				batch.Packed = append(batch.Packed, ']')
			}
			if err = yield(batch); err != nil {
				return err
			}
			if packed {
				batch = Batch{Packed: []byte{'['}}
			} else {
				batch = Batch{Rows: [][]any{}}
			}
			chunk = 0
		}
		if packed {
			if batch.PackedCount > 0 {
				batch.Packed = append(batch.Packed, ',')
			}
			batch.Packed = append(batch.Packed, data...)
			batch.PackedCount++
		} else {
			batch.Rows = append(batch.Rows, row)
		}
		chunk += len(data)
		bytes += len(data)
		total++
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	if packed {
		batch.Packed = append(batch.Packed, ']')
	}
	batch.Done = true
	batch.MS = time.Since(start).Milliseconds()
	batch.Clipped = clipped
	return yield(batch)
}
