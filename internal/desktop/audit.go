package desktop

import (
	"errors"
	"tablepilot/internal/database"
	"time"
)

const auditDDL = "CREATE TABLE IF NOT EXISTS audit(at INTEGER,source TEXT,endpoint TEXT,operation TEXT,object TEXT,status TEXT);"

type AuditRow struct {
	At        int64  `json:"at"`
	Source    string `json:"source"`
	Operation string `json:"operation"`
	Object    string `json:"object"`
	Status    string `json:"status"`
}

func (s *Service) AuditLog() ([]AuditRow, error) {
	rows, e := s.state.Query("SELECT at,endpoint,operation,object,status FROM audit ORDER BY rowid DESC LIMIT 200")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []AuditRow{}
	for rows.Next() {
		var r AuditRow
		if e = rows.Scan(&r.At, &r.Source, &r.Operation, &r.Object, &r.Status); e != nil {
			return nil, e
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
func (s *Service) audited(p database.Profile, op, obj string, fn func() error) error {
	res, e := s.state.Exec("INSERT INTO audit VALUES(?,?,?,?,?,?)", time.Now().UnixMilli(), p.ID, p.Name+" · "+p.Env, op, obj, "待核实")
	if e != nil {
		return errors.New("审计记录不可写，已阻止执行")
	}
	id, e := res.LastInsertId()
	if e != nil {
		return e
	}
	e = fn()
	status := "已完成"
	if e != nil {
		status = "异常 · 请核实"
	}
	if _, err := s.state.Exec("UPDATE audit SET status=? WHERE rowid=?", status, id); err != nil {
		return errors.New("审计状态更新失败，请核实实际结果，勿直接重试")
	}
	return e
}
func (s *Service) PreviewMigration(id string, d database.Design) (DesignReview, error) {
	if d.Action != "add" && d.Action != "create" || len(d.Fields) == 0 {
		return DesignReview{}, errors.New("只能逐项创建表或增加可空字段")
	}
	for _, f := range d.Fields {
		if f.Default != nil || d.Action == "add" && !f.Nullable {
			return DesignReview{}, errors.New("不允许默认值或新增非空列")
		}
	}
	return s.reviewDesign(id, d, true)
}
