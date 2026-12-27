package desktop

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"
	"tablepilot/internal/database"
)

type editSession struct {
	exclusive             bool
	console               bool
	mu                    sync.Mutex
	id, tab, token        string
	editor                *database.Editor
	profile               database.Profile
	expires, previewUntil time.Time
	preview               Review
	revision              string
	staged                int
	closed                bool
}
type EditView struct {
	Token string            `json:"token"`
	Data  database.Snapshot `json:"data"`
}
type Review struct {
	Target     string                   `json:"target"`
	Columns    []database.EditColumn    `json:"columns"`
	ID         string                   `json:"id"`
	Statements []database.StatementPlan `json:"statements"`
	Manual     bool                     `json:"manual"`
}
type Outcome struct {
	State    string             `json:"state"`
	Message  string             `json:"message"`
	Revision string             `json:"revision"`
	Data     *database.Snapshot `json:"data,omitempty"`
}

func (s *Service) OpenEdit(id, tab, schema, table, confirm string) (EditView, error) {
	return s.OpenPageEdit(id, tab, schema, table, confirm, database.Page{Size: 500})
}
func (s *Service) OpenPageEdit(id, tab, schema, table, confirm string, page database.Page) (EditView, error) {
	src, err := s.source(id)
	if err != nil {
		return EditView{}, err
	}
	if tab == "" {
		return EditView{}, errors.New("缺少目标标签")
	}
	p := src.Profile
	if p.Env == "生产" && (!p.AllowProduction || confirm != p.Name) {
		return EditView{}, errors.New("生产连接需在配置中允许写入，并输入完整连接名")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(p.Timeout)*time.Second)
	defer cancel()
	ed, err := src.EditPage(ctx, schema, table, page)
	if err != nil {
		return EditView{}, err
	}
	x := &editSession{id: id, tab: tab, token: uuid.NewString(), profile: p, editor: ed, expires: time.Now().Add(10 * time.Minute)}
	if err = s.register(x, src); err != nil {
		return EditView{}, err
	}
	return EditView{x.token, ed.Snapshot}, nil
}

// Serialize mutations within a tab, never hold the service lock over database I/O.
func (s *Service) lockEdit(token string) (*editSession, error) {
	s.mu.Lock()
	x := s.edits[token]
	s.mu.Unlock()
	if x != nil {
		x.mu.Lock()
		if !x.closed {
			return x, nil
		}
		x.mu.Unlock()
	}
	return nil, errors.New("编辑会话已失效，请刷新表后核对结果")
}
func (s *Service) forget(x *editSession) {
	x.closed = true
	s.mu.Lock()
	delete(s.edits, x.token)
	s.mu.Unlock()
}
func (x *editSession) expired() bool { return x.profile.Env == "生产" && time.Now().After(x.expires) }
func (s *Service) PreviewEdit(token string, changes []database.Change, manual bool) (Review, error) {
	x, err := s.lockEdit(token)
	if err != nil {
		return Review{}, err
	}
	defer x.mu.Unlock()
	x.preview = Review{}
	if x.console {
		return Review{}, errors.New("请从表格页提交变更")
	}
	if x.expired() {
		return Review{}, errors.New("生产临时写入已过期，请处理现有事务后退出编辑并重新解锁")
	}
	if x.editor.Active() && !manual {
		return Review{}, errors.New("当前事务中不能自动提交")
	}
	if x.staged+len(changes) > 500 {
		return Review{}, errors.New("每个事务最多变更 500 行")
	}
	plans, err := database.GuardRead(x.editor, func() ([]database.StatementPlan, error) { return x.editor.Preview(changes) })
	if err != nil {
		return Review{}, err
	}
	x.preview = Review{ID: uuid.NewString(), Statements: plans, Manual: manual}
	x.previewUntil = time.Now().Add(2 * time.Minute)
	x.expires = time.Now().Add(10 * time.Minute)
	return x.preview, nil
}
func (s *Service) DismissPreview(token, previewID string) {
	x, err := s.lockEdit(token)
	if err != nil {
		return
	}
	defer x.mu.Unlock()
	if x.preview.ID == previewID {
		x.preview = Review{}
	}
}
func (s *Service) ApplyEdit(token, previewID, confirmation string, allowDelete bool) (Outcome, error) {
	x, err := s.lockEdit(token)
	if err != nil {
		return Outcome{}, err
	}
	defer x.mu.Unlock()
	plan := x.preview
	if previewID == "" || plan.ID != previewID || time.Now().After(x.previewUntil) || x.expired() {
		return Outcome{}, errors.New("预览或授权已失效，请重新核对")
	}
	if x.profile.Env == "生产" && confirmation != x.profile.Name {
		return Outcome{}, errors.New("请核对生产连接名称")
	}
	for _, stmt := range plan.Statements {
		if stmt.Change.Op == "delete" && !allowDelete {
			return Outcome{}, errors.New("请先确认删除的记录")
		}
	}
	x.preview = Review{} // single-use, even on failure
	hadTransaction := x.editor.Active()
	err = x.editor.Execute(plan.Statements, plan.Manual && !x.console)
	if err != nil {
		if x.editor.Active() {
			if rollbackErr := x.editor.Finish(false); rollbackErr != nil {
				s.forget(x)
				return Outcome{State: "unknown", Message: "回滚未获确认，请重新连接复核。" + err.Error()}, nil
			}
		}
		if hadTransaction {
			s.forget(x)
			return Outcome{State: "rolledback", Message: "执行失败，整个手动事务已回滚，包括此前批次。" + err.Error()}, nil
		}
		if x.console {
			return Outcome{State: "failed", Message: "本次写入未提交，请核对 SQL 后重新预览。" + err.Error()}, nil
		}
		return Outcome{State: "failed", Message: "本批未提交，草稿已保留。" + err.Error()}, nil
	}
	if plan.Manual {
		x.staged += len(plan.Statements)
		x.revision = uuid.NewString()
		x.expires = time.Now().Add(10 * time.Minute)
		var snapshot *database.Snapshot
		if !x.console {
			v := x.editor.Snapshot
			snapshot = &v
		}
		return Outcome{State: "active", Revision: x.revision, Data: snapshot, Message: fmt.Sprintf("事务内已执行 %d 行，尚未提交", x.staged)}, nil
	}
	return s.endEdit(x, true), nil
}
func (s *Service) endEdit(x *editSession, commit bool) Outcome {
	defer s.forget(x)
	err := x.editor.Finish(commit)
	if err != nil {
		action := "回滚"
		if commit {
			action = "提交"
		}
		return Outcome{State: "unknown", Message: action + "结果未知，请重新连接并按主键复核。不要重复执行。" + err.Error()}
	}
	if commit {
		return Outcome{State: "committed", Message: "变更已提交"}
	}
	return Outcome{State: "rolledback", Message: "事务已回滚"}
}
func (s *Service) FinishEdit(token, revision string, commit bool, confirmation string) (Outcome, error) {
	x, err := s.lockEdit(token)
	if err != nil {
		return Outcome{}, err
	}
	defer x.mu.Unlock()
	if !x.editor.Active() || revision == "" || revision != x.revision {
		return Outcome{}, errors.New("事务状态已变化，请重新核对")
	}
	if commit && x.editor.RollbackOnly() {
		return Outcome{}, errors.New("当前事务异常，请回滚并重新核对")
	}
	if commit && x.profile.Env == "生产" && confirmation != x.profile.Name {
		return Outcome{}, errors.New("请核对生产连接名称")
	}
	return s.endEdit(x, commit), nil
}
func (s *Service) CloseEdit(token string) error {
	x, err := s.lockEdit(token)
	if err != nil {
		return nil
	}
	defer x.mu.Unlock()
	if x.editor.Active() {
		return errors.New("请先提交或回滚当前事务")
	}
	s.forget(x)
	return nil
}
func EditingTab(s *Service) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.edits {
		return x.tab
	}
	return ""
}
