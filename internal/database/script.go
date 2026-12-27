package database

import (
	"errors"
	"fmt"
	"strings"
)

type ScriptPart struct {
	SQL   string `json:"sql"`
	Line  int    `json:"line"`
	Write bool   `json:"write"`
}

// Split only at unquoted delimiters. Read-only scripts are validated in full
// before any query starts. A writable script still uses PrepareSQL per DML.
func SplitScript(kind, text string, manual bool) ([]ScriptPart, error) {
	if len(text) > 1<<20 || strings.IndexByte(text, 0) >= 0 {
		return nil, errors.New("脚本超过 1 MiB 或含 NUL")
	}
	var out []ScriptPart
	start, line, at := 0, 1, 1
	first := ""
	finish := func(end int) error {
		if first != "" {
			sql := strings.TrimSpace(text[start:end])
			write := first == "INSERT" || first == "UPDATE" || first == "DELETE"
			if write && manual {
				p, err := lex(kind, sql)
				if err != nil {
					return err
				}
				if first != "INSERT" {
					hasWhere := false
					for _, t := range p.tokens {
						if t.kind == "word" && strings.EqualFold(t.text, "WHERE") {
							hasWhere = true
							break
						}
					}
					if !hasWhere {
						return errors.New("UPDATE 和 DELETE 必须指定 WHERE 条件")
					}
				}
			} else if err := ValidateQuery(kind, sql); err != nil {
				return err
			} else if manual && first != "SELECT" {
				return errors.New("手动事务内仅支持单表 SELECT 和增删改")
			}
			if len(out) >= 30 {
				return errors.New("一次最多运行 30 条语句")
			}
			out = append(out, ScriptPart{sql, at, write})
		}
		start = end + 1
		first = ""
		return nil
	}
	for i := 0; i < len(text); {
		c := text[i]
		switch {
		case c == '\n':
			line++
			i++
		case c == ' ' || c == '\t' || c == '\r':
			i++
		case strings.HasPrefix(text[i:], "--") && (kind != MySQL || i+2 == len(text) || text[i+2] <= ' ') || c == '#' && kind == MySQL:
			j := strings.IndexAny(text[i:], "\n\r")
			if j < 0 {
				i = len(text)
			} else {
				i += j
			}
		case strings.HasPrefix(text[i:], "/*"):
			j := strings.Index(text[i+2:], "*/")
			if j < 0 || strings.Contains(text[i+2:i+2+j], "/*") || strings.HasPrefix(text[i:], "/*!") || strings.HasPrefix(text[i:], "/*M!") {
				return nil, fmt.Errorf("第 %d 行 · 注释未闭合或不受支持", line)
			}
			line += strings.Count(text[i:i+j+4], "\n")
			i += j + 4
		case c == ';':
			if err := finish(i); err != nil {
				return nil, fmt.Errorf("第 %d 行 · %w", at, err)
			}
			i++
		case first == "":
			at = line
			j := i
			for i < len(text) && ident(text[i]) {
				i++
			}
			if i == j {
				return nil, fmt.Errorf("第 %d 行 · 无法识别语句开头", at)
			}
			first = strings.ToUpper(text[j:i])
		case c == '\'' || c == '"' || c == 96:
			i++
			closed := false
			for i < len(text) {
				ch := text[i]
				i++
				if ch == '\n' {
					line++
				}
				if ch == '\\' && kind != SQLite {
					return nil, fmt.Errorf("第 %d 行 · 请使用双写引号转义", line)
				}
				if ch == c {
					if i < len(text) && text[i] == c {
						i++
						continue
					}
					closed = true
					break
				}
			}
			if !closed {
				return nil, fmt.Errorf("第 %d 行 · 引号未闭合", at)
			}
		default:
			i++
		}
	}
	if err := finish(len(text)); err != nil {
		return nil, fmt.Errorf("第 %d 行 · %w", at, err)
	}
	if len(out) == 0 {
		return nil, errors.New("没有可执行的语句")
	}
	return out, nil
}
