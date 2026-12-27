package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tablepilot/internal/database"
)

func TestStreamTransfer(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		const table = "stream_fixture"
		r := database.Design{Schema: schema, Table: table, Action: "create", Fields: []database.FieldSpec{{Name: "id", Type: "INTEGER", Primary: true}, {Name: "name", Type: "TEXT", Nullable: true}}}
		v, e := s.PreviewDesign(p.ID, r)
		if e != nil {
			t.Fatal(e)
		}
		if e = s.ApplyDesign(v.Token, table, ""); e != nil {
			t.Fatal(e)
		}
		src, _ := s.source(p.ID)
		ctx := context.Background()
		path := filepath.Join(t.TempDir(), "input.csv")
		o := database.CSVOptions{Header: true, Separator: ",", Mapping: []int{1, 0}, Nulls: true}
		prepare := func(text string) (Transfer, CSVReview) {
			t.Helper()
			if err := os.WriteFile(path, []byte(text), 0600); err != nil {
				t.Fatal(err)
			}
			job, err := s.openStream(p.ID, schema, table, path)
			if err != nil {
				t.Fatal(err)
			}
			sample, err := s.SampleStream(job.Token, o)
			if err != nil || sample.Names[0] != "name" {
				t.Fatal(err)
			}
			review, err := s.ReviewStream(job.Token, o)
			if err != nil {
				t.Fatal(err)
			}
			return job, review
		}
		large := p.Kind == database.SQLite
		n := 600
		width := 16
		if large {
			n = 11000
			width = 410
		}
		var data strings.Builder
		data.WriteString("\uFEFFname,id\r\n=SUM(1),1\r\n\\N,2\r\n")
		for i := 3; i <= n; i++ {
			fmt.Fprintf(&data, "\"%s,%d\",%d\n", strings.Repeat("x", width), i, i)
		}
		j, review := prepare(data.String())
		if review.Rows != n || len(review.Sample.Rows) != 10 || s.TransferProgress(j.Token) != int64(n) {
			t.Fatal("bad preflight")
		}
		if s.ApplyStream(j.Token, review.ID, "wrong", "") == nil {
			t.Fatal("no confirmation")
		}
		if err := s.ApplyStream(j.Token, review.ID, table, ""); err != nil {
			t.Fatal(err)
		}
		if s.ApplyStream(j.Token, review.ID, table, "") == nil {
			t.Fatal("replayed")
		}
		s.CloseTransfer(j.Token)
		j, review = prepare("name,id\nnew,0\nduplicate,1\n")
		if e = s.ApplyStream(j.Token, review.ID, table, ""); e == nil || !strings.Contains(e.Error(), "第 3 行") {
			t.Fatal(e)
		}
		spec := database.ExportSpec{Table: table, Schema: schema, Page: database.Page{Index: 1, Size: 10, Sort: "id"}, Format: "CSV"}
		var out bytes.Buffer
		count, err := src.Export(ctx, spec, &out, func(int) {})
		if err != nil || count != n || !strings.Contains(out.String(), "'=SUM(1)") || strings.Contains(out.String(), "new") {
			t.Fatal(count, err)
		}
		spec.Page.Filters = []database.Filter{{Field: "id", Op: "<=", Value: "2"}}
		spec.Format = "JSON"
		out.Reset()
		count, err = src.Export(ctx, spec, &out, func(int) {})
		if err != nil || count != 2 || !json.Valid(out.Bytes()) || !strings.Contains(out.String(), "null") {
			t.Fatal(count, err, out.String())
		}
		spec.Query = "DELETE FROM stream_fixture"
		if _, err = src.Export(ctx, spec, &out, func(int) {}); err == nil {
			t.Fatal("unsafe query")
		}
		spec.Query = "SELECT id FROM stream_fixture"
		out.Reset()
		if count, err = src.Export(ctx, spec, &out, func(int) {}); err != nil || count != n {
			t.Fatal(count, err)
		}
		plan, err := src.PrepareCSV(ctx, schema, table, strings.NewReader("name,id\nnew,0\n"), o, j.Columns, func(int) {})
		if err != nil {
			t.Fatal(err)
		}
		if err = plan.Apply(ctx, strings.NewReader("name,id\nNEW,0\n"), func(int) {}); err == nil {
			t.Fatal("changed input")
		}
		ctx2, cancel := context.WithCancel(ctx)
		if err = plan.Apply(ctx2, strings.NewReader("name,id\nnew,0\n"), func(int) { cancel() }); err == nil {
			t.Fatal("cancelled import committed")
		}
		if count, err = src.Export(ctx, spec, io.Discard, func(int) {}); err != nil || count != n {
			t.Fatal(count, err)
		}
	})
}
func TestPublishFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "export.csv")
	ctx, cancel := context.WithCancel(context.Background())
	write := func(w io.Writer) error { _, err := io.WriteString(w, "complete"); return err }
	cancel()
	if publishFile(ctx, path, func(io.Writer) error {
		t.Error("canceled export reached its writer")
		return nil
	}) == nil {
		t.Fatal("cancelled")
	}
	if err := publishFile(context.Background(), path, write); err != nil {
		t.Fatal(err)
	}
	if publishFile(context.Background(), path, write) == nil {
		t.Fatal("overwritten")
	}
}
