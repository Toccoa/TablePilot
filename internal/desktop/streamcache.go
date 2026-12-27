package desktop

import (
	"bufio"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strconv"
	"strings"
	"tablepilot/internal/database"
)

func (s *Service) ExportCached(job, token, format string, expected int) (int, error) {
	n := -1
	err := s.runTransfer(job, false, func(ctx context.Context, j *transferJob) error {
		if format != "CSV" && format != "JSON" {
			return errors.New("请选择 CSV 或 JSON")
		}
		s.mu.Lock()
		c := s.caches[token]
		s.mu.Unlock()
		if c == nil || c.source != j.source.Profile.ID {
			return errors.New("缓存已失效")
		}
		c.mu.Lock()
		v := c.view
		c.mu.Unlock()
		extension := "." + strings.ToLower(format)
		path, e := chooseOutput(format, extension)
		if e != nil || path == "" {
			return e
		}
		if !strings.EqualFold(filepath.Ext(path), extension) {
			return errors.New("请选择 " + extension + " 新文件")
		}
		ctx, cancel := context.WithCancel(ctx)
		defer cancel()
		stop := context.AfterFunc(c.life, cancel)
		defer stop()
		if err := c.life.Err(); err != nil {
			return err
		}
		release, err := s.workload.acquire(ctx, &s.workload.bulk)
		if err != nil {
			return err
		}
		defer release()
		return publishFile(ctx, path, func(w io.Writer) error {
			timer := s.perf.begin(format+" 导出", j.source)
			n, e = c.streamWithCheckpoint(ctx, v, format, w, expected, j.count, nil, s.workload.checkpointFor(ctx, "export"))
			timer.finish(n, e)
			return e
		})
	})
	return n, err
}

// Keep only a small moving window of pages even when the view covers millions of rows.
func (c *resultFile) stream(ctx context.Context, v *orderedRows, format string, out io.Writer, expected int, progress func(int)) (int, error) {
	return c.streamMeasured(ctx, v, format, out, expected, progress, nil)
}

func (c *resultFile) streamMeasured(ctx context.Context, v *orderedRows, format string, out io.Writer, expected int, progress func(int), stats *exportReadStats) (int, error) {
	return c.streamWithCheckpoint(ctx, v, format, out, expected, progress, stats, ctx.Err)
}
func (c *resultFile) streamWithCheckpoint(ctx context.Context, v *orderedRows, format string, out io.Writer, expected int, progress func(int), stats *exportReadStats, checkpoint func() error) (int, error) {
	dataReader, indexReader := exportReader{stats: stats}, exportReader{stats: stats}
	c.mu.Lock()
	if c.f == nil || !c.header.Done || c.indexing || v != c.view {
		c.mu.Unlock()
		return 0, errors.New("请等待缓存与排序完成")
	}
	// Completed files and page descriptors are immutable. Copy the handles
	// while locked, then let unrelated readers and cancellation proceed even
	// if this exporter is descheduled inside ReadAt or authentication.
	file, seal, descriptors := c.f, c.seal, c.pages
	cols := append([]string(nil), c.header.Cols...)
	count, pages := c.count, len(c.pages)
	if v != nil {
		pages = len(v.starts)
		count = len(v.refs)
		if v.file != nil {
			count = v.total
		}
	}
	c.mu.Unlock()
	valid := func() error {
		if e := ctx.Err(); e != nil {
			return e
		}
		c.mu.Lock()
		ok := c.f == file && c.view == v
		c.mu.Unlock()
		if !ok {
			return errors.New("缓存已释放或排序变化，已停止导出")
		}
		return nil
	}
	if expected != count {
		return 0, errors.New("缓存行数已变化，请重新核对")
	}
	var buffer *bufio.Writer
	var csvOut *csv.Writer
	// Accumulate complete compact rows. Commit before switching to the
	// standard CSV writer so a rejected row cannot leak partial bytes.
	var compact []byte
	commit := func() error {
		if len(compact) == 0 {
			return nil
		}
		_, err := buffer.Write(compact)
		compact = compact[:0]
		return err
	}
	isJSON := format == "JSON"
	if isJSON {
		header, e := json.Marshal(cols)
		if e != nil {
			return 0, e
		}
		if _, e = io.WriteString(out, `{"columns":`+string(header)+`,"rows":[`); e != nil {
			return 0, e
		}
	} else {
		buffer = bufio.NewWriterSize(out, 64<<10)
		if v != nil {
			compact = make([]byte, 0, 64<<10)
		}
		csvOut = csv.NewWriter(buffer)
		if _, e := io.WriteString(buffer, "\uFEFF"); e != nil {
			return 0, e
		}
		for i, k := range cols {
			cols[i] = database.SafeCSV(k)
		}
		if e := csvOut.Write(cols); e != nil {
			return 0, e
		}
	}
	n := 0
	fields := make([]string, len(cols))
	var row []any
	writeCSV := func() error {
		if len(row) != len(cols) {
			return errors.New("缓存行不完整")
		}
		for i, a := range row {
			switch x := a.(type) {
			case nil:
				fields[i] = "NULL"
			case float64:
				fields[i] = strconv.FormatFloat(x, 'f', -1, 64)
			case string:
				fields[i] = database.SafeCSV(x)
			default:
				fields[i] = fmt.Sprint(x)
			}
		}
		return csvOut.Write(fields)
	}
	// A bounded direct-mapped page cache improves locality for index-order exports.
	var hot [128]struct {
		id   int
		data []byte
	}
	var previous int = -1
	var last []byte
	readPage := func(index int) ([]byte, error) {
		if index == previous && last != nil {
			return last, nil
		}
		if index < 0 || index >= len(descriptors) {
			return nil, errors.New("缓存页号越界")
		}
		slot := &hot[index%len(hot)]
		data := slot.data
		if data == nil || slot.id != index {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			raw, e := dataReader.page(file, seal, descriptors, index, slot.data)
			if e != nil {
				return nil, e
			}
			data = raw
			slot.data = nil
			if len(raw) <= 65536 {
				slot.id = index
				slot.data = raw
			}
		}
		previous = index
		last = data
		return data, nil
	}
	var scratch []byte
	var indexBuf []rowRef
	for page := 0; page < pages; page++ {
		if err := checkpoint(); err != nil {
			return n, err
		}
		if e := valid(); e != nil {
			return n, e
		}
		var raw []byte
		var refs []rowRef
		var e error
		if v == nil {
			raw, e = dataReader.page(file, seal, descriptors, page, scratch)
			scratch = raw
		} else if v.file != nil {
			raw, e = indexReader.page(v.file.f, v.file.seal, v.parts, page, scratch)
			scratch = raw
			refs = indexBuf[:0]
		} else {
			end := count
			if page+1 < pages {
				end = v.starts[page+1]
			}
			refs = v.refs[v.starts[page]:end]
		}
		if e != nil {
			return n, e
		}
		if v == nil {
			d := json.NewDecoder(bytes.NewReader(raw))
			d.UseNumber()
			if _, e = d.Token(); e != nil {
				return n, e
			}
			for d.More() {
				before := d.InputOffset()
				if raw[before] == ',' {
					before++
				}
				row = row[:0]
				if e = d.Decode(&row); e != nil {
					return n, e
				}
				if isJSON {
					if n > 0 {
						if _, e = io.WriteString(out, ","); e != nil {
							return n, e
						}
					}
					if _, e = out.Write(raw[before:d.InputOffset()]); e != nil {
						return n, e
					}
				} else if e = writeCSV(); e != nil {
					return n, e
				}
				n++
			}
		} else {
			if len(raw)%12 != 0 {
				return n, errors.New("索引损坏")
			}
			for len(raw) > 0 {
				refs = append(refs, loadRef(raw))
				raw = raw[12:]
			}
			if v.file != nil {
				indexBuf = refs
			}
			for _, r := range refs {
				b, e := readPage(int(r.page))
				if e != nil {
					return n, e
				}
				if r.start < 0 || r.end <= r.start || int(r.end) > len(b) {
					return n, errors.New("缓存索引越界")
				}
				data := b[r.start:r.end]
				if isJSON {
					if n > 0 {
						if _, e = io.WriteString(out, ","); e != nil {
							return n, e
						}
					}
					if _, e = out.Write(data); e != nil {
						return n, e
					}
				} else {
					if len(compact)+len(data) > 64<<10 {
						if e = commit(); e != nil {
							return n, e
						}
					}
					encoded, ok := appendSimpleCSV(compact, data, len(cols))
					if ok {
						compact = encoded
						n++
						continue
					}
					if e = commit(); e != nil {
						return n, e
					}
					row = row[:0]
					if e = json.Unmarshal(data, &row); e != nil {
						return n, e
					}
					if e = writeCSV(); e != nil {
						return n, e
					}
				}
				n++
			}
		}
		progress(n)
	}
	if err := valid(); err != nil {
		return n, err
	}
	if e := commit(); e != nil {
		return n, e
	}
	if n != expected {
		return n, errors.New("导出行数未通过核对")
	}
	if isJSON {
		if _, e := io.WriteString(out, "]}"); e != nil {
			return n, e
		}
	} else {
		csvOut.Flush()
		if e := csvOut.Error(); e != nil {
			return n, e
		}
	}
	return n, valid()
}
