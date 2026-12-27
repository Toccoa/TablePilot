package desktop

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDelimited(t *testing.T) {
	s := &Service{}
	text := "\ufeffid,name\r\n1,\"a,\"\"b\r\nc\"\r\n2,中文\r\n"
	rows, err := s.ParseDelimited(text, ",", true)
	if err != nil || len(rows) != 3 || rows[0].Cells[0] != "id" || rows[1].Cells[1] != "a,\"b\nc" || rows[2].Line != 4 {
		t.Fatal(rows, err)
	}
	path := filepath.Join(t.TempDir(), "订单.csv")
	if err = os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := readImport(path)
	if err != nil || f.Name != "订单.csv" || f.Base64 != base64.StdEncoding.EncodeToString([]byte(text)) {
		t.Fatal(err, f)
	}
	for _, bad := range []string{"a,b\nc", "a,\"b", "x\n\ny", "a\n\n", "\x00", "", strings.Repeat("a\n", 501), strings.Repeat("a", 65537)} {
		if _, err = s.ParseDelimited(bad, ",", false); err == nil {
			t.Fatal("accepted invalid input", len(bad))
		}
	}
	rows, err = s.ParseDelimited("a\t\t\\N\n", "\t", false)
	if err != nil || len(rows[0].Cells) != 3 || rows[0].Cells[1] != "" {
		t.Fatal(err, rows)
	}
}
