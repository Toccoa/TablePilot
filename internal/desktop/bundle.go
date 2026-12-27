package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"tablepilot/internal/database"
	"unicode/utf8"
)

type ProjectGroup struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Parent string `json:"parent"`
}
type Bundle struct {
	Version  int                `json:"version"`
	Groups   []ProjectGroup     `json:"groups"`
	Links    map[string]string  `json:"links"`
	Profiles []database.Profile `json:"profiles"`
}

var groupID = regexp.MustCompile("^g-[a-zA-Z0-9_-]{1,90}$")

func (b *Bundle) clean() error {
	invalid := errors.New("配置包格式错误、版本不兼容或含重复标识")
	if b.Version != 1 || len(b.Groups) > 256 || len(b.Profiles) > 500 || len(b.Links) > 500 {
		return invalid
	}
	groups := map[string]bool{}
	for _, g := range b.Groups {
		if _, ok := groups[g.ID]; ok || !groupID.MatchString(g.ID) || strings.TrimSpace(g.Name) == "" || utf8.RuneCountInString(g.Name) > 60 {
			return invalid
		}
		groups[g.ID] = g.Parent == ""
	}
	for _, g := range b.Groups {
		if g.Parent != "" && !groups[g.Parent] {
			return invalid
		}
	}
	ids := map[string]bool{}
	for i := range b.Profiles {
		p := &b.Profiles[i]
		p.Remember = false
		p.AllowProduction = false
		if ids[p.ID] || p.ID == "" || len(p.ID) > 100 || !slices.Contains([]string{"本地", "开发", "测试", "预发布", "生产"}, p.Env) || strings.ContainsAny(p.Name+p.Host+p.User+p.DB, "\x00\r\n\t") {
			return invalid
		}
		if p.Kind == database.SQLite {
			if !filepath.IsAbs(p.DB) || strings.HasPrefix(p.DB, "\\\\") || strings.HasPrefix(p.DB, "//") || p.SSH != nil || p.Timeout < 1 || p.Timeout > 600 || strings.TrimSpace(p.Name) == "" || len(p.Name) > 160 {
				return invalid
			}
		} else if e := p.Validate(); e != nil {
			return e
		}
		ids[p.ID] = true
	}
	for k, v := range b.Links {
		if _, ok := groups[v]; !ok || !ids[k] {
			return invalid
		}
	}
	return nil
}
func (s *Service) ExportBundle(b Bundle) (bool, error) {
	if err := b.clean(); err != nil {
		return false, err
	}
	raw, e := json.MarshalIndent(b, "", "  ")
	if e != nil || len(raw) > 2<<20 {
		return false, errors.New("配置包超过 2 MiB")
	}
	path, e := chooseOutput("JSON", ".json")
	if path == "" || e != nil {
		return false, e
	}
	if !strings.EqualFold(filepath.Ext(path), ".json") {
		return false, errors.New("请选择新 JSON 文件")
	}
	e = publishFile(context.Background(), path, func(w io.Writer) error { _, e := w.Write(raw); return e })
	return e == nil, e
}

var chooseBundle = func() (string, error) {
	return application.Get().Dialog.OpenFile().SetTitle("导入连接与项目").CanChooseFiles(true).AddFilter("JSON", "*.json").PromptForSingleSelection()
}

func (s *Service) PickBundle() (*Bundle, error) {
	path, e := chooseBundle()
	if path == "" || e != nil {
		return nil, e
	}
	info, e := os.Lstat(path)
	if e != nil || !info.Mode().IsRegular() || info.Size() > 2<<20 {
		return nil, errors.New("请选择 2 MiB 以内的普通文件")
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	var b Bundle
	d := json.NewDecoder(io.LimitReader(f, 2<<20+1))
	d.DisallowUnknownFields()
	if d.Decode(&b) != nil || d.Decode(new(any)) != io.EOF {
		return nil, errors.New("无效的配置 JSON")
	}
	return &b, b.clean()
}
func (s *Service) ImportBundle(b Bundle) (Bundle, error) {
	if e := b.clean(); e != nil {
		return Bundle{}, e
	}
	tx, e := s.state.Begin()
	if e != nil {
		return Bundle{}, e
	}
	defer tx.Rollback()
	links := map[string]string{}
	for i, p := range b.Profiles {
		old := p.ID
		p.ID = uuid.NewString()
		if v := b.Links[old]; v != "" {
			links[p.ID] = v
		}
		b.Profiles[i] = p
		raw, _ := json.Marshal(p)
		if _, e = tx.Exec("INSERT INTO profiles VALUES(?,?)", p.ID, string(raw)); e != nil {
			return Bundle{}, e
		}
	}
	b.Links = links
	return b, tx.Commit()
}
