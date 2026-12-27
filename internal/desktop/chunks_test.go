package desktop

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"tablepilot/internal/database"
	"testing"
)

func TestSparseChunkSync(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		const start = int64(9007199254740993)
		makeTable := func(name string, dst bool) database.Object {
			t.Helper()
			req := database.Design{Schema: schema, Table: name, Action: "create", Fields: []database.FieldSpec{{Name: "id", Primary: true, Type: "BIGINT"}, {Name: "label", Type: "TEXT", Nullable: true}}}
			v, err := s.PreviewDesign(p.ID, req)
			if err != nil {
				t.Fatal(err)
			}
			if err = s.ApplyDesign(v.Token, name, ""); err != nil {
				t.Fatal(err)
			}
			var data strings.Builder
			data.WriteString("id,label\n")
			for i := 0; i < 750; i++ {
				if dst && i%3 == 0 || !dst && i%5 == 0 {
					continue
				}
				id := start + int64(i)
				if i < 120 {
					id = int64(i) - 15
				}
				fmt.Fprintf(&data, "%d,%s\n", id, name)
			}
			file := filepath.Join(t.TempDir(), "input.csv")
			if err = os.WriteFile(file, []byte(data.String()), 0600); err != nil {
				t.Fatal(err)
			}
			job, err := s.openStream(p.ID, schema, name, file)
			if err != nil {
				t.Fatal(err)
			}
			defer s.CloseTransfer(job.Token)
			opts := database.CSVOptions{Header: true, Separator: ",", Mapping: []int{0, 1}}
			if _, err = s.SampleStream(job.Token, opts); err != nil {
				t.Fatal(err)
			}
			preview, err := s.ReviewStream(job.Token, opts)
			if err != nil {
				t.Fatal(err)
			}
			if err = s.ApplyStream(job.Token, preview.ID, name, ""); err != nil {
				t.Fatal(err)
			}
			return database.Object{Name: name, Schema: schema}
		}
		pair := Pair{From: p.ID, To: p.ID, Left: makeTable("chunk_a", false), Right: makeTable("chunk_b", true)}
		if _, e := s.CompareRows(pair); e == nil {
			t.Fatal("whole-table cap")
		}
		pair.Window = database.Window{Limit: 137}
		counts := map[string]int{}
		for i := 0; i < 10; i++ {
			d, e := s.CompareRows(pair)
			if e != nil || d.Count == 0 || d.Count > 137 {
				t.Fatal(i, e, d.Count)
			}
			ids := []int{}
			for j, r := range d.Rows {
				ids = append(ids, j)
				counts[r.Change.Op]++
			}
			v, e := s.PreviewSync(pair, d.Revision, ids)
			if e != nil {
				t.Fatal(i, e)
			}
			if e = s.ApplySync(v.ID, pair.Right.Name, "", true); e != nil {
				t.Fatal(i, e)
			}
			if !d.More {
				break
			}
			pair.Window.After = d.Last
		}
		if counts["insert"] != 200 || counts["update"] != 400 || counts["delete"] != 100 {
			t.Fatal(counts)
		}
		pair.Window.After = ""
		n := 0
		for i := 0; i < 10; i++ {
			d, e := s.CompareRows(pair)
			if e != nil || len(d.Rows) != 0 {
				t.Fatal(i, e, len(d.Rows))
			}
			n += d.Equal
			if !d.More {
				break
			}
			pair.Window.After = d.Last
		}
		if n != 600 {
			t.Fatal(n)
		}
		pair.Window.After = "not an integer"
		if _, e := s.CompareRows(pair); e == nil {
			t.Fatal("invalid cursor")
		}
	})
}
