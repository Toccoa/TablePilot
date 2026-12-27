package desktop

import (
	"database/sql"
	"os"
	"runtime"
	"sort"
	"tablepilot/internal/database"
	"testing"
	"time"
)

// Only run on disposable fixtures created by scripts/test-databases.sh --million.
func TestMillionSync(t *testing.T) {
	if os.Getenv("TABLEPILOT_MILLION") != "1" {
		t.Skip("explicit million-row benchmark only")
	}
	withFixtures(t, func(t *testing.T, s *Service, p database.Profile, schema string) {
		t.Parallel()
		dense := p.Kind == database.SQLite
		if dense {
			db, e := sql.Open("sqlite", database.SQLiteURI(p.DB, false))
			if e != nil {
				t.Fatal(e)
			}
			_, e = db.Exec(`BEGIN;
 CREATE TABLE million_src(id INTEGER PRIMARY KEY,label TEXT NOT NULL);
 CREATE TABLE million_dst(id INTEGER PRIMARY KEY,label TEXT NOT NULL);
 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000000)
 INSERT INTO million_src SELECT i, 'row-'||i FROM n;
 INSERT INTO million_dst SELECT id,'old' FROM million_src WHERE id%2=0;
 INSERT INTO million_dst VALUES(1000001,'extra');COMMIT;`)
			db.Close()
			if e != nil {
				t.Fatal(e)
			}
		}
		pair := Pair{From: p.ID, To: p.ID, Left: database.Object{Schema: schema, Name: "million_src"}, Right: database.Object{Schema: schema, Name: "million_dst"}, Window: database.Window{Limit: 500}}
		var times []time.Duration
		var compare, preview, apply time.Duration
		var peak uint64
		counts := map[string]int{}
		sampleHeap := func() { var m runtime.MemStats; runtime.ReadMemStats(&m); peak = max(peak, m.HeapAlloc) }
		start := time.Now()
		for i := 1; i <= 2100; i++ {
			a := time.Now()
			diff, err := s.CompareRows(pair)
			took := time.Since(a)
			if err != nil {
				t.Fatal(i, err)
			}
			compare += took
			times = append(times, took)
			ids := make([]int, len(diff.Rows))
			for j, r := range diff.Rows {
				ids[j] = j
				counts[r.Change.Op]++
			}
			if len(ids) > 0 {
				a = time.Now()
				v, e := s.PreviewSync(pair, diff.Revision, ids)
				if e != nil {
					t.Fatal(i, e)
				}
				preview += time.Since(a)
				a = time.Now()
				if e = s.ApplySync(v.ID, "million_dst", "", true); e != nil {
					t.Fatal(i, e)
				}
				apply += time.Since(a)
			}
			if i%25 == 0 {
				sampleHeap()
			}
			if i%250 == 0 {
				t.Logf("%s chunks=%d last=%s elapsed=%s", p.Kind, i, diff.Last, time.Since(start).Round(time.Millisecond))
			}
			if !diff.More {
				break
			}
			pair.Window.After = diff.Last
		}
		writeTime := time.Since(start)
		ins, upd := 100, 900
		if dense {
			ins = 500000
			upd = 500000
		}
		if counts["insert"] != ins || counts["update"] != upd || counts["delete"] != 1 {
			t.Fatal(p.Kind, counts)
		}
		pair.Window.After = ""
		start = time.Now()
		equal := 0
		for i := 1; i <= 2100; i++ {
			d, e := s.CompareRows(pair)
			if e != nil || len(d.Rows) > 0 {
				t.Fatal("mismatch", i, e, len(d.Rows))
			}
			equal += d.Equal
			if !d.More {
				break
			}
			pair.Window.After = d.Last
		}
		verify := time.Since(start)
		if equal != 1000000 {
			t.Fatal(equal)
		}
		sort.Slice(times, func(i, j int) bool { return times[i] < times[j] })
		t.Logf("RESULT %s chunks=%d inserts=%d updates=%d deletes=1 compare=%.3fs p95=%.2fms preview=%.3fs apply=%.3fs total=%.3fs verify=%.3fs equal=%d heap_sample_process=%.1fMiB", p.Kind, len(times), ins, upd, compare.Seconds(), float64(times[len(times)*95/100])/1e6, preview.Seconds(), apply.Seconds(), writeTime.Seconds(), verify.Seconds(), equal, float64(peak)/(1<<20))
	})
}
