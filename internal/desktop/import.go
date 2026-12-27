package desktop

import (
	"encoding/base64"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const inputLimit = 4 << 20

type ImportFile struct {
	Name   string `json:"name"`
	Base64 string `json:"base64"`
}

// Only the native file chooser can supply the path. Decode after choosing the
// encoding so that the preview and the staged values use the same bytes.
func (s *Service) PickCSV() (ImportFile, error) {
	path, err := application.Get().Dialog.OpenFile().SetTitle("导入 CSV").CanChooseFiles(true).AddFilter("CSV / TSV", "*.csv;*.tsv").PromptForSingleSelection()
	if err != nil || path == "" {
		return ImportFile{}, err
	}
	return readImport(path)
}
func readImport(path string) (ImportFile, error) {
	info, err := os.Stat(path)
	if err != nil {
		return ImportFile{}, err
	}
	if !info.Mode().IsRegular() || info.Size() > inputLimit {
		return ImportFile{}, errors.New("请选择 4 MiB 以内的普通文件")
	}
	f, err := os.Open(path)
	if err != nil {
		return ImportFile{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, inputLimit+1))
	if err != nil {
		return ImportFile{}, err
	}
	if len(data) > inputLimit {
		return ImportFile{}, errors.New("文件超过 4 MiB，请拆分后导入")
	}
	return ImportFile{filepath.Base(path), base64.StdEncoding.EncodeToString(data)}, nil
}

type Record struct {
	Line  int      `json:"line"`
	Cells []string `json:"cells"`
}

func (s *Service) ParseDelimited(text, sep string, header bool) ([]Record, error) {
	if len(sep) != 1 || !strings.Contains(",\t;|", sep) {
		return nil, errors.New("不支持的分隔符")
	}
	if len(text) > inputLimit || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return nil, errors.New("内容超过 4 MiB 或含无效字符，请检查编码并拆分文件")
	}
	text = strings.TrimPrefix(text, "\uFEFF")
	r := csv.NewReader(strings.NewReader(text))
	r.Comma = rune(sep[0])
	r.FieldsPerRecord = -1
	var rows []Record
	limit := 500
	if header {
		limit++
	}
	next := 1
	for {
		fields, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("请检查引号及分隔符 · %w", err)
		}
		line, _ := r.FieldPos(0)
		if line != next {
			return nil, fmt.Errorf("第 %d 行为空白，可能导致错位，请移除或用双引号表示空串", next)
		}
		next = line + 1
		if len(fields) > 256 {
			return nil, fmt.Errorf("第 %d 行超过 256 列", line)
		}
		if len(rows) > 0 && len(fields) != len(rows[0].Cells) {
			return nil, fmt.Errorf("第 %d 行有 %d 列，期望 %d 列", line, len(fields), len(rows[0].Cells))
		}
		if len(rows) >= limit {
			return nil, errors.New("每批最多 500 行数据，请拆分后导入")
		}
		for i, v := range fields {
			next += strings.Count(v, "\n")
			if len(v) > 64<<10 {
				return nil, fmt.Errorf("第 %d 行第 %d 列超过 64 KiB", line, i+1)
			}
		}
		rows = append(rows, Record{line, fields})
	}
	if strings.Count(text, "\n") >= next {
		return nil, fmt.Errorf("第 %d 行为空白，请移除", next)
	}
	if len(rows) == 0 || header && len(rows) == 1 {
		return nil, errors.New("没有可导入的数据行")
	}
	return rows, nil
}
