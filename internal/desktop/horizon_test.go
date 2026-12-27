package desktop

import (
	"os"
	"path/filepath"
	"strings"
	"tablepilot/internal/database"
	"testing"
	"time"
)

func TestDrillAndReopen(t *testing.T) {
	dir := t.TempDir()
	s, p := sample(t, dir)
	if _, e := s.startDrill(filepath.Join(dir, "missing")); e == nil {
		t.Fatal("missing")
	}
	id, e := s.startDrill(p.DB)
	if e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 200; i++ {
		list, e := s.NativeTasks()
		if e != nil {
			t.Fatal(e)
		}
		if len(list) > 0 && list[0].State != "运行中" && list[0].State != "排队中" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if e = s.rememberTask("incomplete", "copy", CopyStatus{ID: "incomplete", Label: "draft", State: "运行中"}, true); e != nil {
		t.Fatal(e)
	}
	other, e := newService(dir, true)
	if e != nil {
		t.Fatal(e)
	}
	defer Shutdown(other)
	entries, e := other.NativeTasks()
	if e != nil || len(entries) != 1 || entries[0].ID != id || !strings.Contains(entries[0].Detail, "外键检查通过") {
		t.Fatal(entries, e)
	}
	copies, e := other.Copies()
	if e != nil || len(copies) != 1 || copies[0].State != "待核实" {
		t.Fatal(copies, e)
	}
	if _, e = other.ResumeCopy("incomplete", "", ""); e == nil {
		t.Fatal("unsafe resume")
	}
	if e = other.ControlNative(id, false); e != nil {
		t.Fatal(e)
	}
	if entries, e = other.NativeTasks(); e != nil || len(entries) != 0 {
		t.Fatal(entries, e)
	}
	if e = os.WriteFile(p.DB+"-wal", []byte("new"), 0600); e != nil {
		t.Fatal(e)
	}
	info, _ := os.Stat(p.DB)
	if _, e = other.checkCopy(t.Context(), p, info); e == nil {
		t.Fatal("live file")
	}
}
func TestDatabaseFlowAndDialects(t *testing.T) {
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		flow, e := s.Lineage(p.ID)
		if e != nil || flow.Partial {
			t.Fatal(e, flow)
		}
		if p.Kind != database.SQLite {
			cross := false
			found := false
			for _, x := range flow.Edges {
				if x.Schema == "tp_flow" && x.Name == "orders" && x.FromSchema == "public" && x.From == "paid" {
					cross = true
				}
				if x.Name == "paid" && x.From == "orders" && x.Schema == schema && x.FromSchema == schema {
					found = true
				}
			}
			if !found || (p.Kind == database.Postgres && !cross) {
				t.Fatal(flow)
			}
		}
		examples := map[string]string{database.SQLite: "SELECT sum(n) FILTER (WHERE n>0) OVER () AS total FROM (SELECT 1 AS n)", database.MySQL: "SELECT JSON_CONTAINS(JSON_ARRAY(1,2), '1')", database.Postgres: "SELECT jsonb_typeof(jsonb_build_array(1,2))"}
		for _, q := range []string{"WITH a(n) AS (SELECT 1), b(x) AS (SELECT n FROM a) SELECT x FROM b", examples[p.Kind]} {
			k, e := s.Start(p.ID, "dialect", q, false)
			if e != nil {
				t.Fatal(q, e)
			}
			b, e := s.Next(k)
			if e != nil || len(b.Rows) != 1 {
				t.Fatal(b, e)
			}
		}
	})
}

func BenchmarkPageReuse(b *testing.B) {
	c, e := newResultFile("test", "test")
	if e != nil {
		b.Fatal(e)
	}
	defer os.Remove(c.f.Name())
	defer c.f.Close()
	var batch database.Batch
	for j := 0; j < 250; j++ {
		batch.Rows = append(batch.Rows, []any{j, 123.45, "订单测试", nil, "2026-12-24"})
	}
	if e = c.append(batch); e != nil {
		b.Fatal(e)
	}
	for _, mode := range []string{"fresh", "reuse"} {
		b.Run(mode, func(b *testing.B) {
			b.ReportAllocs()
			var buf []byte
			for b.Loop() {
				if mode == "fresh" {
					buf = nil
				}
				buf, e = c.decryptInto(0, buf)
				if e != nil || len(buf) == 0 {
					b.Fatal(e)
				}
			}
		})
	}
}
