package database

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

func words(s string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(s) {
		m[w] = true
	}
	return m
}

var blocked = words(`INSERT UPDATE DELETE MERGE REPLACE_INTO CREATE DROP ALTER TRUNCATE LOCK UNLOCK INTO SET COPY EXEC EXECUTE CALL DO LOAD ATTACH DETACH PRAGMA VACUUM REINDEX ANALYZE ANALYSE BEGIN COMMIT ROLLBACK SAVEPOINT GRANT REVOKE RETURNING TRANSACTION PROCEDURE HANDLER PREPARE DEALLOCATE LISTEN NOTIFY DISCARD RESET REFRESH REPAIR FLUSH INSTALL UNINSTALL`)

// Parenthesised expressions allowed in the supported query subset.
// The primary boundary is the server's read-only transaction and account grants.
var allowed = words(`SELECT AS AND OR NOT IN EXISTS WHERE FROM ON USING JOIN UNION ALL ANY SOME OVER BY WHEN CASE THEN ELSE HAVING VALUES DISTINCT FILTER MATERIALIZED PARTITION GROUP ORDER LIMIT OFFSET WITH RECURSIVE LATERAL
 COUNT AVG SUM MIN MAX GROUP_CONCAT STRING_AGG ARRAY_AGG JSON_AGG JSONB_AGG JSON_ARRAYAGG BOOL_OR BOOL_AND STDDEV VARIANCE
 COALESCE IF IFNULL NULLIF GREATEST LEAST ABS ROUND TRUNC TRUNCATE_NUMBER FLOOR CEIL CEILING MOD SQRT POWER POW EXP LOG LOG10 LN SIGN RAND RANDOM
 UPPER LOWER REPLACE LENGTH CHAR_LENGTH OCTET_LENGTH CONCAT CONCAT_WS LEFT RIGHT SUBSTR SUBSTRING TRIM LTRIM RTRIM POSITION INSTR REVERSE FORMAT PRINTF HEX UNHEX TYPEOF QUOTE
 CAST CONVERT DECIMAL NUMERIC CHAR VARCHAR DATE TIME DATETIME TIMESTAMP DATE_FORMAT STRFTIME JULIANDAY UNIXEPOCH DATE_TRUNC DATE_PART EXTRACT TO_CHAR TO_DATE TO_TIMESTAMP
 NOW CURRENT_TIMESTAMP CURRENT_DATE CURRENT_TIME CURRENT_SCHEMA CURRENT_DATABASE CURRENT_USER SESSION_USER DATABASE VERSION SQLITE_VERSION CONNECTION_ID PG_BACKEND_PID
 YEAR MONTH DAY HOUR MINUTE SECOND DATEDIFF TIMESTAMPDIFF DATE_ADD DATE_SUB
 CUME_DIST PERCENT_RANK NTH_VALUE ROW_NUMBER RANK DENSE_RANK LAG LEAD NTILE FIRST_VALUE LAST_VALUE
 JSON JSON_EXTRACT JSON_OBJECT JSON_ARRAY JSON_TYPE JSON_VALID JSON_LENGTH JSON_UNQUOTE JSON_ARRAY_LENGTH JSONB_BUILD_OBJECT JSON_BUILD_OBJECT`)

var cteList = regexp.MustCompile(`(?i)^\(\s*[\pL_][\pL\pN_]*(?:\s*,\s*[\pL_][\pL\pN_]*)*\s*\)\s+AS\s*(?:(?:NOT\s+)?MATERIALIZED\s*)?\(\s*(?:SELECT|VALUES|WITH)\b`)
var dialectFunctions = map[string]map[string]bool{
	Postgres: words("JSONB_AGG JSONB_ARRAY_LENGTH JSONB_OBJECT_AGG JSONB_BUILD_ARRAY JSONB_EXTRACT_PATH_TEXT JSONB_TYPEOF JSON_BUILD_ARRAY JSON_OBJECT_AGG PERCENTILE_CONT PERCENTILE_DISC GENERATE_SERIES UNNEST ARRAY_LENGTH STRING_TO_ARRAY"),
	MySQL:    words("JSON_OBJECTAGG JSON_CONTAINS JSON_KEYS JSON_TABLE JSON_VALUE JSON_OVERLAPS COLUMNS GROUPING TIMESTAMPADD WEEKDAY QUARTER"),
	SQLite:   words("JSON_EACH JSON_TREE JSON_GROUP_ARRAY JSON_GROUP_OBJECT JSON_QUOTE JSON_PATCH TOTAL UNICODE INSTR STRFTIME"),
}

func ident(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c >= 128
}

// ValidateQuery deliberately rejects ambiguous quoting, executable comments and
// unknown functions. It does not rewrite or concatenate the user's statements.
func ValidateQuery(kind, text string) error {
	_, err := Statement(kind, text, -1)
	return err
}

// Statement validates every statement, then selects only the one at a UTF-8
// byte offset. A negative offset requires exactly one statement (a selection).
func Statement(kind, text string, cursor int) (string, error) {
	check := func(first string) bool {
		return first == "SELECT" || first == "WITH" || first == "EXPLAIN" || kind != SQLite && first == "SHOW" || kind == MySQL && (first == "DESC" || first == "DESCRIBE")
	}
	invalid := errors.New("只读查询版支持 SELECT、WITH 或 EXPLAIN 查询")
	start, end := 0, 0
	chosen := ""
	if len(text) > 1<<20 || strings.IndexByte(text, 0) >= 0 {
		return "", errors.New("查询过长或含无效字符")
	}
	var first, prev, phase string
	depth := 0
	finished := false
	for i := 0; i < len(text); {
		c := text[i]
		if strings.IndexByte(" \n\t\r", c) >= 0 {
			i++
			continue
		}
		if strings.HasPrefix(text[i:], "--") && (kind != MySQL || i+2 == len(text) || text[i+2] <= ' ') || kind == MySQL && c == '#' {
			end := strings.IndexAny(text[i:], "\r\n")
			if end < 0 {
				break
			}
			i += end
			continue
		}
		if strings.HasPrefix(text[i:], "/*") {
			n := strings.Index(text[i+2:], "*/")
			if n < 0 || strings.HasPrefix(text[i:], "/*!") || strings.HasPrefix(text[i:], "/*M!") || strings.Contains(text[i+2:i+2+n], "/*") {
				return "", errors.New("暂不支持嵌套、可执行或未闭合的注释")
			}
			i += n + 4
			continue
		}
		if finished {
			if cursor < 0 {
				return "", errors.New("一次只能执行一条查询，请选中要运行的 SQL")
			}
			if !check(first) {
				return "", invalid
			}
			if chosen == "" && cursor <= end && cursor < i {
				chosen = text[start:end]
			}
			phase = ""
			depth = 0
			first, prev, finished, start = "", "", false, end
		}
		if c == ';' {
			finished = true
			end = i + 1
			i++
			continue
		}
		if ident(c) {
			start := i
			for i < len(text) && ident(text[i]) {
				i++
			}
			prev = strings.ToUpper(text[start:i])
			if depth == 0 {
				switch {
				case first == "" && prev == "WITH":
					phase = "start"
				case phase == "start" && prev == "RECURSIVE":
					phase = "next"
				case phase == "start" || phase == "next":
					phase = "name"
				case (phase == "name" || phase == "columns") && prev == "AS":
					phase = "as"
				case phase == "as" && prev == "NOT":
					phase = "not"
				case (phase == "as" || phase == "not") && prev == "MATERIALIZED":
					phase = "hint"
				default:
					phase = ""
				}
			}
			if first == "" {
				first = prev
			}
			if blocked[prev] {
				return "", fmt.Errorf("只读模式不允许 %s", prev)
			}
			continue
		}
		if first == "" {
			return "", errors.New("查询需以 SELECT 或 WITH 开头")
		}
		if c == '\'' || c == '"' || c == '`' {
			if c == '`' && kind == Postgres {
				return "", errors.New("请用双引号引用 PostgreSQL 标识符")
			}
			i++
			closed := false
			for i < len(text) {
				if text[i] == '\\' && kind != SQLite {
					return "", errors.New("只读模式下请使用成对引号转义")
				}
				if text[i] == c {
					i++
					if i < len(text) && text[i] == c {
						i++
						continue
					}
					closed = true
					break
				}
				i++
			}
			if !closed {
				return "", errors.New("引号未闭合")
			}
			if depth == 0 {
				phase = ""
			}
			prev = "QUOTED"
			continue
		}
		if c == '(' && prev != "" && !allowed[prev] && !dialectFunctions[kind][prev] && !(depth == 0 && phase == "name" && cteList.MatchString(text[i:])) {
			return "", errors.New("此函数或表达式尚未开放，请使用受支持的只读查询")
		}
		if strings.ContainsRune("@$\\", rune(c)) || strings.HasPrefix(text[i:], ":=") {
			return "", errors.New("暂不支持变量、美元引号或转义命令")
		}
		switch c {
		case '(':
			if depth == 0 {
				if phase == "name" {
					phase = "columns"
				} else if phase == "as" || phase == "hint" {
					phase = "body"
				} else {
					phase = ""
				}
			}
			depth++
		case ')':
			depth--
			if depth < 0 {
				return "", errors.New("右括号未配对")
			}
			if depth == 0 && phase == "body" {
				phase = "after"
			}
		default:
			if depth == 0 {
				if c == ',' && phase == "after" {
					phase = "next"
				} else {
					phase = ""
				}
			}
		}
		prev = ""
		i++
	}
	if !check(first) {
		return "", invalid
	}
	if chosen == "" {
		chosen = text[start:]
	}
	return strings.TrimSpace(chosen), nil
}
