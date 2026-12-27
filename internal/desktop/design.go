package desktop

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"tablepilot/internal/database"
)

type DesignReview struct {
	Token             string `json:"token"`
	SQL               string `json:"sql"`
	Risk              bool   `json:"risk"`
	source            *database.Source
	table             string
	expires           time.Time
	plan              database.DesignPlan
	operation, object string
}

func (s *Service) PreviewDesign(id string, r database.Design) (DesignReview, error) {
	return s.reviewDesign(id, r, false)
}
func (s *Service) reviewDesign(id string, r database.Design, migration bool) (DesignReview, error) {
	src, err := s.source(id)
	if err != nil {
		return DesignReview{}, err
	}
	p := src.Profile
	if p.Env == "生产" && !p.AllowProduction {
		return DesignReview{}, errors.New("此生产连接未授权写入")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(p.Timeout)*time.Second)
	defer cancel()
	plan, err := src.PlanDesign(ctx, r)
	if err != nil {
		return DesignReview{}, err
	}
	proof := r.Table
	if r.Action == "routine" && p.Kind == database.MySQL {
		proof = r.Name
	}
	op := "结构 · " + r.Action
	if migration {
		op = "迁移 · " + r.Action
	}
	v := DesignReview{uuid.NewString(), plan.PreviewSQL(), migration || plan.Risk, src, proof, time.Now().Add(2 * time.Minute), plan, op, r.Schema + "." + proof}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.designs == nil {
		s.designs = make(map[string]DesignReview)
	}
	for k, old := range s.designs {
		if old.source == src || time.Now().After(old.expires) {
			delete(s.designs, k)
		}
	}
	s.designs[v.Token] = v
	return v, nil
}
func (s *Service) ApplyDesign(token, table, production string) error {
	s.mu.Lock()
	v, ok := s.designs[token]
	delete(s.designs, token)
	s.mu.Unlock()
	if !ok || time.Now().After(v.expires) {
		return errors.New("结构预览已失效，请重新核对")
	}
	p := v.source.Profile
	if v.Risk && table != v.table || p.Env == "生产" && (!p.AllowProduction || p.Name != production) {
		return errors.New("对象名或生产连接名确认失败")
	}
	x := &editSession{exclusive: true, id: p.ID, editor: v.source.Console(), token: token, tab: token}
	x.mu.Lock()
	defer x.mu.Unlock()
	if err := s.register(x, v.source); err != nil {
		return err
	}
	defer s.forget(x)
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(p.Timeout)*time.Second)
	defer cancel()
	return s.audited(p, v.operation, v.object, func() error { return v.source.ExecuteDesign(ctx, v.plan) })
}

func (s *Service) Attributes(id, schema, name string) ([]database.Attribute, error) {
	src, err := s.source(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return src.Attributes(ctx, schema, name)
}
