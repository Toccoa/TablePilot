package desktop

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"tablepilot/internal/database"
)

type Console struct {
	Token    string `json:"token"`
	Revision string `json:"revision"`
}

func (s *Service) OpenConsole(id, tab, confirmation string, manual bool) (Console, error) {
	src, err := s.source(id)
	if err != nil {
		return Console{}, err
	}
	p := src.Profile
	if tab == "" || p.Env == "生产" && (!p.AllowProduction || confirmation != p.Name) {
		return Console{}, errors.New("请核对目标连接与生产写入权限")
	}
	x := &editSession{id: id, tab: tab, profile: p, console: true, editor: src.Console(), token: uuid.NewString(), expires: time.Now().Add(10 * time.Minute)}
	x.mu.Lock()
	defer x.mu.Unlock()
	if err = s.register(x, src); err != nil {
		return Console{}, err
	}
	if manual {
		if err = x.editor.BeginConsole(); err != nil {
			s.forget(x)
			return Console{}, err
		}
		x.revision = uuid.NewString()
	}
	return Console{x.token, x.revision}, nil
}
func (s *Service) register(x *editSession, src *database.Source) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.validTab(x.id, x.tab) || s.closed || s.removing[x.id] || s.live[x.id] != src {
		return errors.New("连接已变化，请重试")
	}
	count := 0
	for _, v := range s.edits {
		if v.tab == x.tab {
			return errors.New("该标签已处于写入模式")
		}
		if v.id == x.id {
			if v.exclusive || x.exclusive {
				return errors.New("请先结束此连接上的写入会话或传输任务")
			}
			count++
		}
	}
	if count >= 6 || len(s.edits) >= 12 {
		return errors.New("写入会话已满，请先处理其他事务")
	}
	s.edits[x.token] = x
	return nil
}
func (s *Service) PreviewSQL(token, text string) (Review, error) {
	x, err := s.lockEdit(token)
	if err != nil {
		return Review{}, err
	}
	defer x.mu.Unlock()
	x.preview = Review{}
	if !x.console || x.expired() {
		return Review{}, errors.New("请结束当前会话并重新开启写入")
	}
	plans, err := database.GuardRead(x.editor, func() ([]database.StatementPlan, error) { return x.editor.PrepareSQL(text) })
	if err != nil {
		return Review{}, err
	}
	if x.staged+len(plans) > 500 {
		return Review{}, errors.New("本事务累计超过 500 行，请缩小范围")
	}
	x.preview = Review{ID: uuid.NewString(), Statements: plans, Manual: x.editor.Active(), Target: x.editor.Target(), Columns: x.editor.Columns}
	x.previewUntil = time.Now().Add(2 * time.Minute)
	x.expires = time.Now().Add(10 * time.Minute)
	return x.preview, nil
}
func (s *Service) ReadSQL(token, text string) (database.Batch, error) {
	x, err := s.lockEdit(token)
	if err != nil {
		return database.Batch{}, err
	}
	defer x.mu.Unlock()
	if !x.console || !x.editor.Active() {
		return database.Batch{}, errors.New("当前没有手动事务")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(x.profile.Timeout)*time.Second)
	defer cancel()
	return database.GuardRead(x.editor, func() (database.Batch, error) { return x.editor.ReadConsole(ctx, text) })
}

func (s *Service) Browse(id, schema, name string, page database.Page) (database.PageResult, error) {
	defer s.workload.interactive()()
	src, err := s.source(id)
	if err != nil {
		return database.PageResult{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(src.Profile.Timeout)*time.Second)
	defer cancel()
	return src.Browse(ctx, schema, name, page)
}
func (s *Service) PageEdit(token string, page database.Page) (database.Snapshot, error) {
	x, err := s.lockEdit(token)
	if err != nil {
		return database.Snapshot{}, err
	}
	defer x.mu.Unlock()
	if x.console {
		return database.Snapshot{}, errors.New("请从表格编辑页翻页")
	}
	x.preview = Review{}
	return database.GuardRead(x.editor, func() (database.Snapshot, error) { return x.editor.ChangePage(page) })
}
