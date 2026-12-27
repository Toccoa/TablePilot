package desktop

import (
	"context"
	"tablepilot/internal/database"
	"time"
)

func (s *Service) Catalog(id, schema string) (database.Catalog, error) {
	src, e := s.source(id)
	if e != nil {
		return database.Catalog{}, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return src.Catalog(ctx, schema)
}
func (s *Service) Metrics(id string) (database.Metrics, error) {
	src, e := s.source(id)
	if e != nil {
		return database.Metrics{}, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return src.Metrics(ctx)
}

func (s *Service) Definition(id, schema, kind, name, owner string) (database.Definition, error) {
	src, e := s.source(id)
	if e != nil {
		return database.Definition{}, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return src.Definition(ctx, schema, kind, name, owner)
}

func (s *Service) Lineage(id string) (database.Flow, error) {
	src, e := s.source(id)
	if e != nil {
		return database.Flow{}, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return src.Lineage(ctx)
}
