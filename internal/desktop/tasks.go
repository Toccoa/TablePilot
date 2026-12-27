package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"sort"
	"tablepilot/internal/database"
	"time"
)

const taskDDL = "CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY,source TEXT,target TEXT,data TEXT); CREATE TRIGGER IF NOT EXISTS clear_checkpoint AFTER DELETE ON profiles BEGIN DELETE FROM checkpoints WHERE source=OLD.id OR target=OLD.id; END;"

type CopyStatus struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Name   string `json:"name"`
	Table  string `json:"table"`
	State  string `json:"state"`
	Detail string `json:"detail"`
	Rows   int    `json:"rows"`
	Total  int    `json:"total"`
	At     int64  `json:"at"`
	Blocks bool   `json:"blocks"`
}
type marker struct {
	View     CopyStatus
	Request  ArchiveRequest
	Expected database.ArchiveReport
}
type copyTask struct {
	view   CopyStatus
	cancel context.CancelFunc
}

func (s *Service) saveMark(m marker) error {
	raw, e := json.Marshal(m)
	if e != nil {
		return e
	}
	_, e = s.state.Exec("INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?)", m.View.ID, m.Request.From, m.Request.To, string(raw))
	return e
}
func (s *Service) Copies() ([]CopyStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := []CopyStatus{}
	for _, t := range s.tasks {
		list = append(list, t.view)
	}
	rows, e := s.state.Query("SELECT data FROM checkpoints")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	for rows.Next() {
		var data string
		var m marker
		if rows.Scan(&data) != nil || json.Unmarshal([]byte(data), &m) != nil {
			continue
		}
		if s.tasks[m.View.ID] == nil {
			m.View.State = "暂停"
			list = append(list, m.View)
		}
	}
	if e = rows.Err(); e != nil {
		return nil, e
	}
	rows.Close()
	known := map[string]bool{}
	for _, v := range list {
		known[v.ID] = true
	}
	if e = s.archivedTasks("copy", known, func(raw string, running bool) {
		var v CopyStatus
		if json.Unmarshal([]byte(raw), &v) == nil {
			if running || v.State == "暂停" {
				v.State = "待核实"
				v.Detail = uncertain
				v.Blocks = false
			}
			list = append(list, v)
		}
	}); e != nil {
		return nil, e
	}
	sort.Slice(list, func(i, j int) bool { return list[i].At > list[j].At })
	return list, rows.Err()
}
func (s *Service) ControlCopy(id string, forget bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tasks[id]
	if t != nil && t.cancel != nil {
		if forget {
			return errors.New("请先停止任务")
		}
		t.cancel()
		t.view.State = "停止中"
		t.view.Detail = "正在停止，请等待事务结束"
		return nil
	}
	if !forget {
		return errors.New("任务已结束")
	}
	_, e := s.state.Exec("DELETE FROM checkpoints WHERE id=?", id)
	if e == nil {
		delete(s.tasks, id)
		return s.dropTask(id, "copy")
	}
	return e
}
func (s *Service) BeginCopy(token, proof, name string, blocks bool) (string, error) {
	s.mu.Lock()
	t := s.archives[token]
	delete(s.archives, token)
	s.mu.Unlock()
	if t == nil || time.Now().After(t.expiry) {
		return "", errors.New("预览已失效")
	}
	q := t.req
	table, label := q.Namespace, "逻辑恢复"
	if t.src != nil {
		table = q.Target
		label = t.src.Profile.Name + " / " + q.Schema + "." + q.Table
	} else if blocks {
		return "", errors.New("断点模式只支持表迁移")
	}
	p := t.dst.Profile
	v := CopyStatus{ID: uuid.NewString(), At: time.Now().UnixMilli(), Name: p.Name, Table: table, Label: label + " → " + p.Env + " · " + p.Name + " / " + q.Namespace + "." + q.Target, Total: t.report.Rows, Blocks: blocks}
	return s.launchCopy(t, marker{v, q, t.report}, proof, name)
}
func (s *Service) ResumeCopy(id, proof, name string) (string, error) {
	var raw string
	var m marker
	if s.state.QueryRow("SELECT data FROM checkpoints WHERE id=?", id).Scan(&raw) != nil || json.Unmarshal([]byte(raw), &m) != nil || m.View.ID != id {
		return "", errors.New("断点不存在")
	}
	src, e := s.source(m.Request.From)
	if e != nil {
		return "", e
	}
	dst, e := s.source(m.Request.To)
	if e != nil {
		return "", e
	}
	return s.launchCopy(&archiveTicket{src: src, dst: dst, req: m.Request, report: m.Expected}, m, proof, name)
}
func (s *Service) launchCopy(t *archiveTicket, m marker, proof, name string) (string, error) {
	p := t.dst.Profile
	q := t.req
	v := m.View
	if name != p.Name || v.Name != p.Name || proof != v.Table || p.Env == "生产" && (!p.AllowProduction || v.Blocks) {
		return "", errors.New("请核对目标。生产库仅允许授权的单事务模式")
	}
	if t.src != nil {
		if src, e := s.source(q.From); e != nil || src != t.src {
			return "", errors.New("来源连接变化")
		}
	}
	x := &editSession{exclusive: true, id: p.ID, editor: t.dst.Console(), token: v.ID, tab: v.ID}
	x.mu.Lock()
	if e := s.register(x, t.dst); e != nil {
		x.mu.Unlock()
		return "", e
	}
	s.mu.Lock()
	if s.tasks == nil {
		s.tasks = map[string]*copyTask{}
	}
	if s.closed {
		s.mu.Unlock()
		s.forget(x)
		x.mu.Unlock()
		return "", errors.New("应用正在关闭")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	v.State = "排队中"
	v.Detail = "等待维护任务空闲"
	if err := s.rememberTask(v.ID, "copy", v, true); err != nil {
		cancel()
		s.mu.Unlock()
		s.forget(x)
		x.mu.Unlock()
		return "", err
	}
	job := &copyTask{v, cancel}
	s.tasks[v.ID] = job
	s.workers.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.workers.Done()
		defer x.mu.Unlock()
		defer cancel()
		update := func(n int) {
			s.mu.Lock()
			job.view.Rows = n
			if job.view.State != "停止中" {
				job.view.Detail = "正在写入与核对"
			}
			s.mu.Unlock()
		}
		operation := "表迁移 · 单事务"
		if v.Blocks {
			operation = "表迁移 · 分批提交"
		} else if t.src == nil {
			operation = "逻辑恢复"
		}
		started := false
		err := s.runMaintenance(ctx, func() {
			started = true
			job.view.State = "运行中"
			job.view.Detail = "正在核对来源和目标"
		}, func() error {
			return s.audited(p, operation, q.Namespace+"."+q.Target, func() error {
				if !v.Blocks {
					_, e := t.receive(ctx, &t.report, update)
					return e
				}
				if e := s.saveMark(m); e != nil {
					return e
				}
				spec := database.CopySpec{Schema: q.Schema, Table: q.Table, Namespace: q.Namespace, Target: q.Target, Expected: t.report}
				return t.src.CopyBlocks(ctx, t.dst, spec, v.Rows, func(n int) error { m.View.Rows = n; update(n); return s.saveMark(m) })
			})
		})
		s.mu.Lock()
		defer s.mu.Unlock()
		// Publish the terminal state and release the write reservation together.
		// ResumeCopy must be able to acquire it as soon as Paused is visible.
		x.closed = true
		delete(s.edits, x.token)
		job.cancel = nil
		defer func() {
			if e := s.rememberTask(v.ID, "copy", job.view, false); e != nil {
				job.view.Detail += " · 终态保存失败"
			}
		}()
		if err == nil {
			job.view.State = "完成"
			job.view.Detail = "已提交并完成目标回读核对"
			if _, e := s.state.Exec("DELETE FROM checkpoints WHERE id=?", v.ID); e != nil {
				job.view.Detail += " · 请核实断点清理"
			}
		} else {
			job.view.State = "停止"
			var checkpoint int
			if v.Blocks && s.state.QueryRow("SELECT 1 FROM checkpoints WHERE id=?", v.ID).Scan(&checkpoint) == nil {
				job.view.State = "暂停"
			} else if errors.Is(err, context.Canceled) {
				job.view.State = "已取消"
			}
			job.view.Detail = "请核实实际结果 · " + err.Error()
			if !started {
				job.view.Detail = "尚未开始写入 · " + err.Error()
			} else if errors.Is(err, context.Canceled) {
				job.view.Detail = "已取消，请核实目标事务状态"
				if job.view.State == "暂停" {
					job.view.Detail = "已取消，已提交批次保留"
				}
			}
		}
	}()
	return v.ID, nil
}
