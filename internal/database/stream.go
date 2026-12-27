package database

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
)

type CSVOptions struct {
	Separator string `json:"separator"`
	Header    bool   `json:"header"`
	GBK       bool   `json:"gbk"`
	Nulls     bool   `json:"nulls"`
	Mapping   []int  `json:"mapping"`
}
type CSVSample struct {
	Names []string   `json:"names"`
	Rows  [][]string `json:"rows"`
}
type CSVPlan struct {
	SQL    string    `json:"sql"`
	Rows   int       `json:"rows"`
	Sample CSVSample `json:"sample"`
	digest [32]byte
	opts   CSVOptions
	editor *Editor
}

// Bound even malformed records with unclosed quotes. The csv reader may
// read ahead by one buffer, so also check InputOffset after each record.
type recordReader struct {
	r         io.Reader
	remaining int
}

func (r *recordReader) Read(p []byte) (int, error) {
	if r.remaining <= 0 {
		return 0, errors.New("单条 CSV 记录超过 4 MiB")
	}
	if len(p) > r.remaining {
		p = p[:r.remaining]
	}
	n, err := r.r.Read(p)
	r.remaining -= n
	return n, err
}
func scanCSV(ctx context.Context, input io.Reader, o CSVOptions, preview bool, progress func(int), row func(int, []string) error) (CSVSample, int, [32]byte, error) {
	var sample CSVSample
	var digest [32]byte
	if len(o.Separator) != 1 || !strings.Contains(",;|\t", o.Separator) {
		return sample, 0, digest, errors.New("请检查分隔符")
	}
	h := sha256.New()
	var data io.Reader = io.TeeReader(input, h)
	if o.GBK {
		data = simplifiedchinese.GB18030.NewDecoder().Reader(data)
	}
	buf := bufio.NewReader(data)
	if prefix, _ := buf.Peek(3); string(prefix) == "\uFEFF" {
		buf.Discard(3)
	}
	limit := &recordReader{r: buf}
	r := csv.NewReader(limit)
	r.Comma = rune(o.Separator[0])
	count, next, sampleBytes := 0, 1, 0
	for {
		if err := ctx.Err(); err != nil {
			return sample, count, digest, err
		}
		start := r.InputOffset()
		limit.remaining = (4 << 20) + 4096
		values, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return sample, count, digest, fmt.Errorf("请检查第 %d 行附近的引号或列数 · %w", next, err)
		}
		line, _ := r.FieldPos(0)
		if line != next {
			return sample, count, digest, fmt.Errorf("第 %d 行为空白，请清理后导入", next)
		}
		if len(values) > 256 || r.InputOffset()-start > 4<<20 {
			return sample, count, digest, fmt.Errorf("第 %d 行超过 256 列或 4 MiB", line)
		}
		next++
		for i, v := range values {
			next += strings.Count(v, "\n")
			if !utf8.ValidString(v) || strings.ContainsRune(v, 0) || o.GBK && strings.ContainsRune(v, utf8.RuneError) || len(v) > 65536 {
				return sample, count, digest, fmt.Errorf("第 %d 行第 %d 列编码错误、含 NUL 或超过 64 KiB", line, i+1)
			}
		}
		if sample.Names == nil {
			if o.Header {
				sample.Names = values
				continue
			}
			for i := range values {
				sample.Names = append(sample.Names, "第 "+strconv.Itoa(i+1)+" 列")
			}
		}
		if row != nil {
			if err = row(line, values); err != nil {
				return sample, count, digest, fmt.Errorf("文件第 %d 行 · %w", line, err)
			}
		}
		count++
		if len(sample.Rows) < 10 && sampleBytes < 256<<10 {
			sample.Rows = append(sample.Rows, values)
			sampleBytes += int(r.InputOffset() - start)
		}
		if preview && (len(sample.Rows) >= 10 || sampleBytes >= 256<<10) {
			break
		}
		if count%250 == 0 {
			progress(count)
		}
	}
	if count == 0 {
		return sample, 0, digest, errors.New("没有可导入的数据行")
	}
	copy(digest[:], h.Sum(nil))
	progress(count)
	return sample, count, digest, nil
}
func ReadSample(ctx context.Context, input io.Reader, o CSVOptions) (CSVSample, error) {
	sample, _, _, err := scanCSV(ctx, input, o, true, func(int) {}, nil)
	return sample, err
}
func (p *CSVPlan) values(row []string) (map[int]*string, error) {
	if len(row) != len(p.opts.Mapping) {
		return nil, errors.New("列数与映射不一致")
	}
	values := map[int]*string{}
	for i, col := range p.opts.Mapping {
		if col < 0 {
			continue
		}
		if p.opts.Nulls && row[i] == "\\N" {
			values[col] = nil
		} else {
			values[col] = &row[i]
		}
	}
	return values, nil
}
func (s *Source) ImportColumns(ctx context.Context, schema, name string) ([]EditColumn, error) {
	if _, err := s.scope(schema, name); err != nil {
		return nil, err
	}
	e := Editor{source: s, schema: schema, name: name}
	_, cols, err := e.describe(ctx, s.db)
	return cols, err
}
func (s *Source) PrepareCSV(ctx context.Context, schema, name string, input io.Reader, o CSVOptions, expected []EditColumn, progress func(int)) (CSVPlan, error) {
	var p CSVPlan
	table, err := s.scope(schema, name)
	if err != nil {
		return p, err
	}
	e := &Editor{source: s, schema: schema, name: name, table: table}
	e.identity, e.Columns, err = e.describe(ctx, s.db)
	if err != nil {
		return p, err
	}
	if !reflect.DeepEqual(e.Columns, expected) {
		return p, errors.New("表结构已变化，请重新选择文件")
	}
	seen := map[int]bool{}
	for _, j := range o.Mapping {
		if j == -1 {
			continue
		}
		if j < 0 || j >= len(e.Columns) || seen[j] || e.Columns[j].Generated {
			return p, errors.New("映射重复、未选择或包含生成列")
		}
		seen[j] = true
	}
	if len(seen) == 0 {
		return p, errors.New("请至少选择一个目标字段")
	}
	p.editor = e
	p.opts = o
	p.opts.Mapping = append([]int(nil), o.Mapping...)
	p.Sample, p.Rows, p.digest, err = scanCSV(ctx, input, o, false, progress, func(_ int, row []string) error {
		values, err := p.values(row)
		if err != nil {
			return err
		}
		if p.SQL == "" {
			plan, err := e.build(Change{Op: "insert", Values: values})
			if err != nil {
				return err
			}
			p.SQL = plan.SQL
			return nil
		}
		for j, v := range values {
			if err = validateValue(e.Columns[j], v); err != nil {
				return fmt.Errorf("%s · %w", e.Columns[j].Name, err)
			}
		}
		return nil
	})
	return p, err
}

// Re-open and hash the exact bytes consumed. Commit only if the completed
// stream matches the reviewed input and the target schema still matches.
func (p CSVPlan) Apply(ctx context.Context, input io.Reader, progress func(int)) (err error) {
	e := p.editor
	defer func() {
		if e.Active() {
			if failure := e.Finish(false); failure != nil {
				err = fmt.Errorf("回滚未确认，请复核数据库 · %v · %w", err, failure)
			}
		}
	}()
	if err = e.begin(ctx); err != nil {
		return err
	}
	stmt, err := e.tx.PrepareContext(ctx, p.SQL)
	if err != nil {
		return err
	}
	defer stmt.Close()
	_, n, digest, err := scanCSV(ctx, input, p.opts, false, progress, func(_ int, row []string) error {
		values, err := p.values(row)
		if err != nil {
			return err
		}
		args := make([]any, 0, len(values))
		for i, c := range e.Columns {
			v, ok := values[i]
			if !ok {
				continue
			}
			if err = validateValue(c, v); err != nil {
				return err
			}
			if v == nil {
				args = append(args, nil)
			} else {
				args = append(args, *v)
			}
		}
		res, err := stmt.ExecContext(ctx, args...)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil || affected != 1 {
			return errors.New("未准确插入一行")
		}
		return nil
	})
	if err != nil {
		return err
	}
	if digest != p.digest || n != p.Rows {
		return errors.New("文件内容已变化，取消导入")
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = e.Finish(true); err != nil {
		return fmt.Errorf("提交结果未知，请核实后再操作 · %w", err)
	}
	return nil
}

type ExportSpec struct {
	Schema string `json:"schema"`
	Table  string `json:"table"`
	Page   Page   `json:"page"`
	Query  string `json:"query"`
	Format string `json:"format"`
}

func SafeCSV(value string) string {
	trimmed := strings.TrimLeft(value, " \t\r\n")
	if strings.HasPrefix(value, "\t") || strings.HasPrefix(value, "\r") || strings.HasPrefix(value, "\n") || trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0])) {
		return "'" + value
	}
	return value
}
func (s *Source) Export(ctx context.Context, spec ExportSpec, out io.Writer, progress func(int)) (int, error) {
	query := spec.Query
	var args []any
	if query != "" {
		if err := ValidateQuery(s.Profile.Kind, query); err != nil {
			return 0, err
		}
	} else {
		table, err := s.scope(spec.Schema, spec.Table)
		if err != nil {
			return 0, err
		}
		meta, err := s.Columns(ctx, spec.Schema, spec.Table)
		if err != nil {
			return 0, err
		}
		cols := make([]EditColumn, len(meta))
		for i, c := range meta {
			cols[i] = EditColumn{Name: c.Name, Primary: c.Primary}
		}
		tail, a, err := s.filterClause(spec.Page, cols, false)
		if err != nil {
			return 0, err
		}
		query = "SELECT * FROM " + table + tail
		args = a
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: s.Profile.Kind != SQLite})
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return 0, err
	}
	types, err := rows.ColumnTypes()
	if err != nil {
		return 0, err
	}
	cw := csv.NewWriter(out)
	enc := json.NewEncoder(out)
	switch spec.Format {
	case "CSV":
		if _, err = io.WriteString(out, "\uFEFF"); err != nil {
			return 0, err
		}
		header := make([]string, len(cols))
		for i, k := range cols {
			header[i] = SafeCSV(k)
		}
		if err = cw.Write(header); err != nil {
			return 0, err
		}
	case "JSON":
		if _, err = io.WriteString(out, "["); err != nil {
			return 0, err
		}
		used := map[string]bool{}
		for i, k := range cols {
			for n := 2; used[cols[i]]; n++ {
				cols[i] = k + "_" + strconv.Itoa(n)
			}
			used[cols[i]] = true
		}
	default:
		return 0, errors.New("仅支持 CSV 和 JSON")
	}
	n := 0
	values := make([]any, len(cols))
	dest := make([]any, len(cols))
	for i := range values {
		dest[i] = &values[i]
	}
	for rows.Next() {
		if err = rows.Scan(dest...); err != nil {
			return n, err
		}
		record := make([]string, len(cols))
		object := make(map[string]any, len(cols))
		for i, v := range values {
			typ := strings.ToUpper(types[i].DatabaseTypeName())
			if b, ok := v.([]byte); ok {
				switch typ {
				case "BYTEA", "BLOB", "TINYBLOB", "LONGBLOB", "MEDIUMBLOB", "BINARY", "VARBINARY", "BIT":
					v = "0x" + hex.EncodeToString(b)
				default:
					v = string(b)
				}
			}
			if raw, ok := v.(string); ok {
				if !utf8.ValidString(raw) {
					return n, fmt.Errorf("第 %d 行包含无效 UTF-8", n+1)
				}
			} else {
				v, _ = cell(v, typ)
			}
			object[cols[i]] = v
			if v != nil {
				record[i] = fmt.Sprint(v)
				if _, ok := v.(string); ok {
					record[i] = SafeCSV(record[i])
				}
			}
		}
		if spec.Format == "CSV" {
			err = cw.Write(record)
		} else {
			if n > 0 {
				if _, err = io.WriteString(out, ","); err != nil {
					return n, err
				}
			}
			err = enc.Encode(object)
		}
		if err != nil {
			return n, err
		}
		n++
		if n%250 == 0 {
			progress(n)
		}
	}
	if err = rows.Err(); err != nil {
		return n, err
	}
	if spec.Format == "CSV" {
		cw.Flush()
		err = cw.Error()
	} else {
		_, err = io.WriteString(out, "]\n")
	}
	progress(n)
	return n, err
}
