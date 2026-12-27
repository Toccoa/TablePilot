package desktop

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/zalando/go-keyring"
	"io"
	"os"
	"path/filepath"
	"sort"
	"sync/atomic"
	"time"
)

const scheduleDDL = "CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, program TEXT, fingerprint TEXT, file TEXT, hours INTEGER, due INTEGER, last TEXT);CREATE TRIGGER IF NOT EXISTS remove_schedule AFTER DELETE ON profiles BEGIN DELETE FROM schedules WHERE id=OLD.id; END;"

type ToolState struct {
	SourceID   string `json:"sourceId"`
	Background bool   `json:"background"`
	Keep       int    `json:"keep"`
	ID         string `json:"id"`
	Label      string `json:"label"`
	State      string `json:"state"`
	File       string `json:"file"`
	Detail     string `json:"detail"`
	Bytes      int64  `json:"bytes"`
	At         int64  `json:"at"`
	Restore    bool   `json:"restore"`
	Hours      int    `json:"hours"`
}
type toolJob struct {
	view   ToolState
	source string
	stop   context.CancelFunc
	ctx    context.Context
	bytes  atomic.Int64
}

func (j *toolJob) Write(b []byte) (int, error) {
	if e := j.ctx.Err(); e != nil {
		return 0, e
	}
	j.bytes.Add(int64(len(b)))
	return len(b), nil
}
func fingerprint(file string) (string, error) {
	f, e := os.Open(file)
	if e != nil {
		return "", e
	}
	defer f.Close()
	h := sha256.New()
	if _, e = io.Copy(h, f); e != nil {
		return "", e
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func (s *Service) BeginNative(token, proof, connection, password string, hours int) (string, error) {
	t, e := s.takeNative(token, proof, connection, password)
	if e != nil {
		return "", e
	}
	if hours != 0 && (t.restore || !t.src.Profile.Remember || (hours != 6 && hours != 24 && hours != 168)) {
		return "", errors.New("定时备份要求系统已保存凭据，禁止定时恢复")
	}
	return s.launchNative(t, password, hours, false)
}
func (s *Service) launchNative(t nativePlan, password string, hours int, scheduled bool) (string, error) {
	p := t.src.Profile
	op := "备份"
	if t.restore {
		op = "恢复"
		if t.drill {
			op = "恢复演练"
		}
	} else if scheduled {
		op = "定时备份"
	}
	var hash string
	if hours > 0 {
		var e error
		hash, e = fingerprint(t.Program)
		if e != nil {
			return "", e
		}
		parent := filepath.Dir(t.File)
		if _, e := filepath.EvalSymlinks(parent); e != nil {
			return "", errors.New("定时备份目录不可用")
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.live[p.ID] != t.src {
		return "", errors.New("连接已变化")
	}
	if s.tools == nil {
		s.tools = map[string]*toolJob{}
	}
	for _, j := range s.tools {
		if j.source == p.ID && j.stop != nil {
			return "", errors.New("此连接已有原生任务")
		}
	}
	if hours > 0 {
		var n int
		if e := s.state.QueryRow("SELECT COUNT(*) FROM schedules WHERE id=?", p.ID).Scan(&n); e != nil || n > 0 {
			return "", errors.New("当前连接已有计划，请先检查或移除")
		}
	}
	if len(s.tools) >= 60 {
		var oldest *toolJob
		for _, j := range s.tools {
			if j.stop == nil && (oldest == nil || j.view.At < oldest.view.At) {
				oldest = j
			}
		}
		if oldest != nil {
			delete(s.tools, oldest.view.ID)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	job := &toolJob{ctx: ctx, stop: cancel, source: p.ID, view: ToolState{ID: t.Token, SourceID: p.ID, Label: op + " · " + p.Name + " / " + p.DB, State: "排队中", Detail: "等待维护任务空闲", At: time.Now().UnixMilli(), File: t.File, Restore: t.restore}}
	if e := s.rememberTask(t.Token, "native", job.view, true); e != nil {
		cancel()
		return "", e
	}
	s.tools[t.Token] = job
	s.workers.Add(1)
	go func() {
		defer s.workers.Done()
		defer cancel()
		started := false
		e := s.runMaintenance(ctx, func() {
			started = true
			job.view.State = "运行中"
			job.view.Detail = ""
		}, func() error { return s.runNative(ctx, t, password, job) })
		state, detail := "完成", "文件已登记"
		if t.restore {
			detail = "已校验归档、普通表字段和行数"
		}
		if e != nil {
			state = "未完成"
			detail = e.Error()
			if ctx.Err() != nil {
				state = "已取消"
				detail = "进程已结束，请核对备份文件"
				if !started {
					detail = "排队时取消，任务尚未开始"
				}
			}
			if t.restore && started {
				detail += " · 可能已有写入，切勿直接重试"
			}
		} else if hours > 0 {
			dir, er := filepath.EvalSymlinks(filepath.Dir(t.File))
			if er == nil && ctx.Err() == nil {
				_, er = s.state.Exec("INSERT INTO schedules VALUES(?,?,?,?,?,?,?)", p.ID, t.Program, hash, filepath.Join(dir, filepath.Base(t.File)), hours, time.Now().Add(time.Duration(hours)*time.Hour).UnixMilli(), "首次备份完成")
			} else {
				er = errors.New("无法保存计划")
			}
			if er != nil {
				detail += " · 定时计划未保存"
			} else {
				detail += " · 定时计划已启用"
			}
		}
		if scheduled {
			_, _ = s.state.Exec("UPDATE schedules SET last=? WHERE id=?", state+" · "+detail, p.ID)
		}
		s.mu.Lock()
		job.view.State = state
		job.view.Detail = detail
		job.stop = nil
		job.view.Bytes = job.bytes.Load()
		if e := s.rememberTask(t.Token, "native", job.view, false); e != nil {
			job.view.Detail += " · 终态保存失败"
		}
		s.mu.Unlock()
	}()
	return t.Token, nil
}
func (s *Service) NativeTasks() ([]ToolState, error) {
	s.mu.Lock()
	states := []ToolState{}
	for _, j := range s.tools {
		v := j.view
		v.Bytes = j.bytes.Load()
		states = append(states, v)
	}
	s.mu.Unlock()
	rows, e := s.state.Query("SELECT s.id,p.config ->> '$.name',s.file,s.hours,s.due,s.last,coalesce(b.background,0),coalesce(b.keep,0) FROM schedules s JOIN profiles p ON s.id=p.id LEFT JOIN backup_policy b ON b.id=s.id")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	for rows.Next() {
		var v ToolState
		if e = rows.Scan(&v.ID, &v.Label, &v.File, &v.Hours, &v.At, &v.Detail, &v.Background, &v.Keep); e != nil {
			return nil, e
		}
		v.State = "定时"
		states = append(states, v)
	}
	if e = rows.Err(); e != nil {
		return nil, e
	}
	rows.Close()
	known := map[string]bool{}
	for _, v := range states {
		known[v.ID] = true
	}
	if e = s.archivedTasks("native", known, func(raw string, running bool) {
		var v ToolState
		if json.Unmarshal([]byte(raw), &v) == nil {
			if running {
				v.State = "待核实"
				v.Detail = uncertain
			}
			states = append(states, v)
		}
	}); e != nil {
		return nil, e
	}
	sort.Slice(states, func(i, j int) bool { return states[i].At > states[j].At })
	return states, rows.Err()
}
func (s *Service) ControlNative(id string, plan bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if plan {
		_, e := s.state.Exec("DELETE FROM schedules WHERE id=?", id)
		return e
	}
	if j := s.tools[id]; j != nil {
		if j.stop != nil {
			j.stop()
			j.view.State = "停止中"
			j.view.Detail = "正在请求停止，请等待进程退出"
			return nil
		} else {
			delete(s.tools, id)
		}
	}
	return s.dropTask(id, "native")
}
func (s *Service) startScheduler() {
	ctx, stop := context.WithCancel(context.Background())
	s.stopTools = stop
	s.workers.Add(1)
	go func() {
		defer s.workers.Done()
		tick := time.NewTicker(30 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-tick.C:
				s.dueBackups(now, keyring.Get)
			}
		}
	}()
}
func (s *Service) dueBackups(now time.Time, backupSecret func(string, string) (string, error)) {
	type plan struct {
		id, program, hash, file, generation string
		background                          bool
		hours                               int
		due                                 int64
	}
	rows, e := s.state.Query("SELECT s.id,program,fingerprint,file,hours,due,coalesce(b.background,0),coalesce(b.generation,'') FROM schedules s LEFT JOIN backup_policy b ON s.id=b.id WHERE due<=?", now.UnixMilli())
	if e != nil {
		return
	}
	var list []plan
	for rows.Next() {
		var p plan
		if rows.Scan(&p.id, &p.program, &p.hash, &p.file, &p.hours, &p.due, &p.background, &p.generation) == nil {
			list = append(list, p)
		}
	}
	rows.Close()
	for _, p := range list {
		if p.hours != 6 && p.hours != 24 && p.hours != 168 {
			continue
		}
		if s.headless && !p.background {
			continue
		}
		if !s.headless && p.background {
			if _, e := s.source(p.id); e != nil {
				continue
			}
		}
		period := time.Duration(p.hours) * time.Hour
		next := time.UnixMilli(p.due)
		next = next.Add((now.Sub(next)/period + 1) * period)
		result, e := s.state.Exec("UPDATE schedules SET due=?,last='待核实' WHERE id=? AND due=? AND (?=0 OR EXISTS(SELECT 1 FROM backup_policy WHERE id=? AND background=1 AND generation=?))", next.UnixMilli(), p.id, p.due, s.headless, p.id, p.generation)
		if e != nil {
			continue
		}
		if n, _ := result.RowsAffected(); n != 1 {
			continue
		}
		fail := func(detail string) { _, _ = s.state.Exec("UPDATE schedules SET last=? WHERE id=?", detail, p.id) }
		if now.Sub(time.UnixMilli(p.due)) > 2*time.Minute {
			fail("错过计划，已跳过")
			continue
		}

		if dir, e := filepath.EvalSymlinks(filepath.Dir(p.file)); e != nil || dir != filepath.Dir(p.file) {
			fail("目标目录已变化")
			continue
		}
		info, e := os.Stat(p.program)
		if e != nil || !info.Mode().IsRegular() {
			fail("请检查工具路径")
			continue
		}
		hash, e := fingerprint(p.program)
		if e != nil || hash != p.hash {
			fail("程序已改变，请重新创建计划")
			continue
		}
		if s.headless {
			profile, err := s.profile(p.id)
			if err != nil || !profile.Remember || profile.SSH != nil {
				fail("请核对后台凭据与连接")
				continue
			}
		}
		if !s.headless {
			if src, err := s.source(p.id); err != nil || !src.Profile.Remember {
				fail("连接已断开或未保存凭据，已跳过")
				continue
			}
		}
		password, e := backupSecret(vaultName, p.id)
		if e != nil {
			fail("无法读取系统凭据")
			continue
		}
		if s.headless {
			if _, err := s.Connect(p.id, password, false); err != nil {
				fail("后台连接失败，请核对系统凭据")
				continue
			}
		}
		src, e := s.source(p.id)
		if e != nil || !src.Profile.Remember {
			fail("连接已断开或未保存凭据，已跳过")
			continue
		}
		var n int
		if s.state.QueryRow("SELECT count(*) FROM schedules WHERE id=? AND due=? AND (?=0 OR EXISTS(SELECT 1 FROM backup_policy WHERE id=? AND generation=? AND background=1))", p.id, next.UnixMilli(), s.headless, p.id, p.generation).Scan(&n) != nil || n != 1 {
			continue
		}
		_, ext := nativeTool(src.Profile, false)
		path := p.file[:len(p.file)-len(filepath.Ext(p.file))] + "-" + now.Format("20060102-150405") + "-" + uuid.NewString()[:8] + ext
		t := nativePlan{NativeReview: NativeReview{Token: uuid.NewString(), Program: p.program, File: path}, src: src, programID: info, planID: p.generation}
		if _, e = s.launchNative(t, password, 0, true); e != nil {
			fail("未启动 · " + e.Error())
		}
	}
}
