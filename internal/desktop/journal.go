package desktop

import (
	"encoding/json"
	"errors"
	"time"
)

const journalDDL = `CREATE TABLE IF NOT EXISTS work_log(id TEXT PRIMARY KEY, kind TEXT, updated INTEGER, body TEXT, running INTEGER);
CREATE INDEX IF NOT EXISTS work_log_updated ON work_log(updated);`

// Keep the durable view separate from execution capabilities, files and secrets.
func (s *Service) rememberTask(id, kind string, body any, running bool) error {
	// Raw driver messages may contain data from a row or SQL text.
	switch v := body.(type) {
	case CopyStatus:
		if !running && v.State != "完成" && v.State != "已取消" {
			v.Detail = "任务未完成，请核对数据库和变更审计"
			body = v
		} else if !running && v.State == "已取消" {
			v.Detail = "任务已取消。可在本地审计中核对执行范围。"
			body = v
		}
	case ToolState:
		if !running && v.State != "完成" && v.State != "已取消" {
			v.Detail = "任务未完成，请核对文件、目标库和变更审计"
			body = v
		} else if !running && v.State == "已取消" {
			v.Detail = "任务已取消。可在本地审计中核对执行范围。"
			body = v
		}
	}
	raw, e := json.Marshal(body)
	if e != nil {
		return e
	}
	_, e = s.state.Exec("INSERT OR REPLACE INTO work_log VALUES(?,?,?,?,?)", id, kind, time.Now().UnixMilli(), string(raw), running)
	if e != nil {
		return errors.New("无法保存任务状态，请检查本机配置库")
	}
	if !running {
		_, _ = s.state.Exec("DELETE FROM work_log WHERE id IN (SELECT id FROM work_log WHERE running=0 ORDER BY updated DESC LIMIT -1 OFFSET 200)")
	}
	return nil
}
func (s *Service) archivedTasks(kind string, known map[string]bool, add func(string, bool)) error {
	rows, e := s.state.Query("SELECT id,body,running FROM work_log WHERE kind=? ORDER BY updated DESC LIMIT 250", kind)
	if e != nil {
		return e
	}
	defer rows.Close()
	for rows.Next() {
		var id, b string
		var active bool
		if e = rows.Scan(&id, &b, &active); e != nil {
			return e
		}
		if !known[id] {
			add(b, active)
		}
	}
	return rows.Err()
}
func (s *Service) dropTask(id, kind string) error {
	_, e := s.state.Exec("DELETE FROM work_log WHERE id=? AND kind=?", id, kind)
	return e
}

const uncertain = "上次未记录终态，或正在另一进程中运行。请检查目标和变更审计，勿重复执行。"
