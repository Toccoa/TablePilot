package desktop

import (
	"unicode"
	"unicode/utf8"
)

// Only the unambiguous, compact scalar subset created by the cache writer.
// Revert the entire row to encoding/json + encoding/csv on escaping, quoting,
// formula protection, a noncanonical number, or an unexpected value.
func simpleCSV(dst, data []byte, columns int) ([]byte, bool) {
	return appendSimpleCSV(dst[:0], data, columns)
}

// The caller discards the returned slice on fallback.
func appendSimpleCSV(dst, data []byte, columns int) ([]byte, bool) {
	if len(data) < 3 || len(data) > 64<<10 || data[0] != '[' || data[len(data)-1] != ']' {
		return dst, false
	}
	data = data[1 : len(data)-1]
	for i := 0; i < columns; i++ {
		if i > 0 {
			if len(data) < 2 || data[0] != ',' {
				return dst, false
			}
			dst = append(dst, ',')
			data = data[1:]
		}
		if len(data) == 0 {
			return dst, false
		}
		if data[0] == '"' {
			data = data[1:]
			end := 0
			for end < len(data) && data[end] != '"' {
				b := data[end]
				if b == '\\' || b == ',' || b < 32 {
					return dst, false
				}
				end++
			}
			if end == len(data) {
				return dst, false
			}
			field := data[:end]
			if end > 0 {
				if b := field[0]; b == '=' || b == '+' || b == '-' || b == '@' || b <= 32 {
					return dst, false
				}
				if field[0] >= 128 {
					r, _ := utf8.DecodeRune(field)
					if unicode.IsSpace(r) {
						return dst, false
					}
				}
			}
			dst = append(dst, field...)
			data = data[end+1:]
			continue
		}
		// Identify the scalar and its boundary in one pass. The next loop
		// iteration validates the comma, and the final return rejects suffixes.
		switch data[0] {
		case 'n', 'f', 't':
			if len(data) >= 4 && string(data[:4]) == "null" {
				dst = append(dst, "NULL"...)
				data = data[4:]
			} else if len(data) >= 4 && string(data[:4]) == "true" {
				dst = append(dst, "true"...)
				data = data[4:]
			} else if len(data) >= 5 && string(data[:5]) == "false" {
				dst = append(dst, "false"...)
				data = data[5:]
			} else {
				return dst, false
			}
		default:
			// Retain the existing compact decimal subset. Use the standard
			// conversion for exponents, long values and noncanonical spellings.
			first := 0
			if data[0] == '-' {
				first++
			}
			j := first
			dot := false
			for j < len(data) && data[j] != ',' {
				b := data[j]
				if b == '.' && !dot && j != first {
					dot = true
				} else if b < '0' || b > '9' {
					return dst, false
				}
				j++
			}
			if j == first || j-first > 15 || data[j-1] == '.' || (dot && data[j-1] == '0') || (j-first > 1 && data[first] == '0' && data[first+1] != '.') {
				return dst, false
			}
			dst = append(dst, data[:j]...)
			data = data[j:]
		}
	}
	return append(dst, '\n'), len(data) == 0
}
