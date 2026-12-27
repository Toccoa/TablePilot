package desktop

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"tablepilot/internal/database"
)

type Pair struct {
	Window database.Window `json:"window"`
	From   string          `json:"from"`
	To     string          `json:"to"`
	Left   database.Object `json:"left"`
	Right  database.Object `json:"right"`
}
type syncTicket struct {
	pair     Pair
	revision string
	indices  []int
	src, dst *database.Source
	expires  time.Time
}

func (s *Service) compare(p Pair) (database.Difference, *database.Editor, *database.Source, *database.Source, error) {
	a, e := s.source(p.From)
	if e != nil {
		return database.Difference{}, nil, nil, nil, e
	}
	b, e := s.source(p.To)
	if e != nil {
		return database.Difference{}, nil, nil, nil, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(a.Profile.Timeout+b.Profile.Timeout)*time.Second)
	defer cancel()
	diff, ed, e := database.Compare(ctx, a, b, p.Left, p.Right, p.Window)
	return diff, ed, a, b, e
}
func (s *Service) CompareRows(p Pair) (database.Difference, error) {
	d, _, _, _, err := s.compare(p)
	return d, err
}
func (d syncTicket) prepare(s *Service) (*database.Editor, Review, error) {
	diff, ed, a, b, e := s.compare(d.pair)
	if e != nil {
		return nil, Review{}, e
	}
	if a != d.src || b != d.dst || diff.Revision != d.revision {
		return nil, Review{}, errors.New("源表或目标表已变化，请重新比较")
	}
	if b.Profile.Env == "生产" && !b.Profile.AllowProduction {
		return nil, Review{}, errors.New("生产连接未开启写入")
	}
	var changes []database.Change
	seen := map[int]bool{}
	for _, i := range d.indices {
		if i < 0 || i >= len(diff.Rows) || seen[i] {
			return nil, Review{}, errors.New("选择的差异无效")
		}
		seen[i] = true
		changes = append(changes, diff.Rows[i].Change)
	}
	plans, e := ed.Preview(changes)
	return ed, Review{ID: uuid.NewString(), Statements: plans, Target: ed.Target(), Columns: ed.Columns}, e
}
func (s *Service) PreviewSync(p Pair, revision string, selected []int) (Review, error) {
	if len(selected) == 0 || len(selected) > 500 {
		return Review{}, errors.New("每批请选择 1–500 行")
	}
	a, err := s.source(p.From)
	if err != nil {
		return Review{}, err
	}
	b, err := s.source(p.To)
	if err != nil {
		return Review{}, err
	}
	t := syncTicket{p, revision, append([]int(nil), selected...), a, b, time.Now().Add(2 * time.Minute)}
	_, r, e := t.prepare(s)
	if e != nil {
		return Review{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.syncs == nil {
		s.syncs = map[string]syncTicket{}
	}
	for k, v := range s.syncs {
		if v.dst == b || time.Now().After(v.expires) {
			delete(s.syncs, k)
		}
	}
	s.syncs[r.ID] = t
	return r, nil
}
func (s *Service) ApplySync(token, table, prod string, allowDelete bool) error {
	s.mu.Lock()
	t, ok := s.syncs[token]
	delete(s.syncs, token)
	s.mu.Unlock()
	if !ok || time.Now().After(t.expires) {
		return errors.New("预览已过期，请重新核对")
	}
	p := t.dst.Profile
	if table != t.pair.Right.Name || p.Env == "生产" && (!p.AllowProduction || prod != p.Name) {
		return errors.New("请确认目标表名和生产连接名")
	}
	x := &editSession{exclusive: true, id: p.ID, editor: t.dst.Console(), token: token, tab: token}
	x.mu.Lock()
	defer x.mu.Unlock()
	if e := s.register(x, t.dst); e != nil {
		return e
	}
	defer s.forget(x)
	ed, r, e := t.prepare(s)
	if e != nil {
		return e
	}
	for _, v := range r.Statements {
		if v.Change.Op == "delete" && !allowDelete {
			return errors.New("请确认删除目标端记录")
		}
	}
	x.editor = ed
	if err := ed.Execute(r.Statements, false); err != nil {
		if ed.Active() {
			if e := ed.Finish(false); e != nil {
				return fmt.Errorf("回滚未获确认，请核对目标库 · %w", e)
			}
		}
		return fmt.Errorf("本批同步未提交 · %w", err)
	}
	if e = ed.Finish(true); e != nil {
		return fmt.Errorf("提交结果未知，请先核对目标库 · %w", e)
	}
	return nil
}
