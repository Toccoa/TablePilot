package desktop

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"tablepilot/internal/database"
	"testing"
	"time"
)

func TestNativeFlags(t *testing.T) {
	for _, kind := range []string{database.MySQL, database.Postgres} {
		p := database.Profile{Kind: kind, DB: "demo", TLS: true, Host: "localhost", Port: 5432, User: "local"}
		plan := nativePlan{src: &database.Source{Profile: p}, NativeReview: NativeReview{Program: "unused"}}
		dir := t.TempDir()
		cmd, e := plan.command(context.Background(), dir, "secret_43")
		if e != nil {
			t.Fatal(e)
		}
		if strings.Contains(strings.Join(append(cmd.Args, cmd.Env...), " "), "secret_43") {
			t.Fatal("exposed credential")
		}
		if fi, e := os.Stat(filepath.Join(dir, "credentials")); e != nil || fi.Mode().Perm() != 0600 {
			t.Fatal("permissions")
		}
		plan.src.Profile.Env = "生产"
		if plan.src.CheckNative(context.Background(), true) == nil {
			t.Fatal("production")
		}
	}
}
func TestNativeRoundTrip(t *testing.T) {
	if os.Getenv("TABLEPILOT_ISOLATED_WRITE_TEST") != "1" || os.Getenv("TP_MYSQL_CONTAINER") == "" {
		t.Skip("only in disposable containers")
	}
	for _, kind := range []string{database.MySQL, database.Postgres} {
		t.Run(kind, func(t *testing.T) {
			s, _ := sample(t, t.TempDir())
			id, port, inside := os.Getenv("TP_MYSQL_CONTAINER"), 58462, 3306
			if kind == database.Postgres {
				id, port, inside = os.Getenv("TP_PG_CONTAINER"), 58463, 5432
			}
			password := os.Getenv("TABLEPILOT_QA_PASSWORD")
			var archive string
			for _, restore := range []bool{false, true} {
				p := database.Profile{DB: "native_src", Kind: kind, Host: "127.0.0.1", User: "tablepilot", Port: port, Timeout: 10, Name: "test", Env: "测试"}
				if restore {
					p.DB = "native_dst"
				}
				c, e := s.Create(p, password)
				if e != nil {
					t.Fatal(e)
				}
				src, _ := s.source(c.Profile.ID)
				tool, ext := nativeTool(p, restore)
				if !restore {
					archive = filepath.Join(t.TempDir(), "test"+ext)
				}
				exe := filepath.Join(t.TempDir(), tool)
				command := fmt.Sprintf(`#!/bin/bash
set -eu
export DOCKER_HOST=%q
container=%q
args=()
for item in "$@"; do
case "$item" in
--port=*) args+=(--port=%d);;
--defaults-file=*) args+=(--defaults-file=/tmp/native-cred);;
*) args+=("$item");;
esac
done
sed 's/^127\.0\.0\.1:58463:/127.0.0.1:5432:/' credentials | docker exec -i "$container" sh -c 'umask 077; cat > /tmp/native-cred'
exec docker exec -i -e PGPASSFILE=/tmp/native-cred -e PGSSLMODE=disable "$container" %s "${args[@]}"
`, os.Getenv("TP_DOCKER_HOST"), id, inside, tool)
				if e = os.WriteFile(exe, []byte(command), 0700); e != nil {
					t.Fatal(e)
				}
				review, e := s.nativeReview(src, restore, exe, archive)
				if e != nil {
					t.Fatal(e)
				}
				hours := 0
				if !restore {
					src.Profile.Remember = true
					hours = 6
				}
				job, e := s.BeginNative(review.Token, p.DB, p.Name, password, hours)
				if e != nil {
					t.Fatal(tool, e)
				}
				waitFor := func(id string, scheduled bool) ToolState {
					for i := 0; i < 500; i++ {
						entries, e := s.NativeTasks()
						if e != nil {
							t.Fatal(e)
						}
						for _, r := range entries {
							if (r.ID == id || scheduled && strings.HasPrefix(r.Label, "定时备份")) && r.State != "运行中" && r.State != "排队中" {
								if r.State != "完成" || r.Bytes <= 0 {
									t.Fatal(r)
								}
								return r
							}
						}
						time.Sleep(25 * time.Millisecond)
					}
					t.Fatal("timeout")
					return ToolState{}
				}
				waitFor(job, false)
				if !restore {
					now := time.Now().Add(6 * time.Hour)
					s.dueBackups(now, func(vault, id string) (string, error) { return password, nil })
					r := waitFor("", true)
					if r.File == archive {
						t.Fatal("overwrote original")
					}
					if _, e = os.Stat(r.File); e != nil {
						t.Fatal(e)
					}
					if _, e = s.state.Exec("UPDATE profiles SET config=json_set(config,'$.remember',json('true')) WHERE id=?", c.Profile.ID); e != nil {
						t.Fatal(e)
					}
					if s.ConfigurePlan(c.Profile.ID, "wrong", true, 3) == nil {
						t.Fatal("proof")
					}
					helper, e := newService(filepath.Dir(s.statePath), true)
					if e != nil {
						t.Fatal(e)
					}
					defer Shutdown(helper)
					next := now.Add(6 * time.Hour)
					helper.dueBackups(next, func(string, string) (string, error) { t.Fatal("not enabled"); return "", nil })
					if e = s.ConfigurePlan(c.Profile.ID, p.Name, true, 3); e != nil {
						t.Fatal(e)
					}
					helper.dueBackups(next, func(string, string) (string, error) { return password, nil })
					helper.workers.Wait()
					s.dueBackups(next, func(string, string) (string, error) { t.Fatal("duplicate"); return "", nil })
					var n int
					if e = s.state.QueryRow("SELECT count(*) FROM automatic_files").Scan(&n); e != nil || n != 1 {
						tasks, _ := helper.NativeTasks()
						t.Fatal(e, n, tasks)
					}
					if e = s.ControlNative(c.Profile.ID, true); e != nil {
						t.Fatal(e)
					}
				}

				if s.ExecuteNative(review.Token, p.DB, p.Name, password) == nil {
					t.Fatal("replay")
				}
				if restore {
					if src.CheckNative(context.Background(), true) == nil {
						t.Fatal("nonempty")
					}
					schema := p.DB
					if kind == database.Postgres {
						schema = "public"
					}
					result, e := src.Edit(context.Background(), schema, "demo")
					if e != nil || len(result.Rows) != 1 || *result.Rows[0][1] != "harbor" {
						t.Fatal("bad data", e)
					}
					trial := p
					trial.DB = "tp_drill_verify"
					trial.Name = "隔离演练"
					dest, e := s.Create(trial, password)
					if e != nil {
						t.Fatal(e)
					}
					drill, e := s.source(dest.Profile.ID)
					if e != nil {
						t.Fatal(e)
					}
					token, e := s.nativeReview(drill, true, exe, archive)
					if e != nil {
						t.Fatal(e)
					}
					if _, e = s.BeginRehearsal(token.Token, trial.DB, trial.Name, password, ""); e == nil {
						t.Fatal("confirmation bypassed")
					}
					token, e = s.nativeReview(drill, true, exe, archive)
					if e != nil {
						t.Fatal(e)
					}
					task, e := s.BeginRehearsal(token.Token, trial.DB, trial.Name, password, "演练")
					if e != nil {
						t.Fatal(e)
					}
					if result := waitFor(task, false); !strings.Contains(result.Label, "演练") {
						t.Fatal(result)
					}
					if drill.CheckNative(context.Background(), true) == nil {
						t.Fatal("drill did not write")
					}
					if e = os.WriteFile(archive, []byte("changed"), 0600); e != nil {
						t.Fatal(e)
					}
					if _, e = s.nativeReview(src, true, exe, archive); e == nil {
						t.Fatal("changed file accepted")
					}
				}
			}
		})
	}
}
