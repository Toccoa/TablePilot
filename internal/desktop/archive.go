package desktop

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"io"
	"os"
	"path/filepath"
	"strings"
	"tablepilot/internal/backuptrace"
	"tablepilot/internal/database"
	"time"
)

func sqliteCopy(src *database.Source, path string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	return sqliteCopyContext(ctx, src, path, nil)
}

func sqliteCopyContext(ctx context.Context, src *database.Source, path string, checkpoint func() error) error {
	if !strings.EqualFold(filepath.Ext(path), ".sqlite") {
		return errors.New("请选择新的 .sqlite 文件")
	}
	if _, e := os.Lstat(path); !errors.Is(e, os.ErrNotExist) {
		return errors.New("只允许创建新文件")
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, e := os.Lstat(path + suffix); !errors.Is(e, os.ErrNotExist) {
			return errors.New("存在同名日志文件，换一个文件名")
		}
	}
	dir, e := os.MkdirTemp(filepath.Dir(path), ".tablepilot-copy-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(dir)
	temp := filepath.Join(dir, "copy.sqlite")
	if e = src.BackupSQLite(ctx, temp, checkpoint); e != nil {
		return e
	}
	published := backuptrace.Measure(ctx, "publish")
	defer published()
	if e = os.Chmod(temp, 0600); e != nil {
		return e
	}
	if f, e := os.Stat(temp + "-wal"); e == nil && f.Size() > 0 {
		return errors.New("副本日志尚未落盘")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return os.Link(temp, path)
}
func (s *Service) SQLiteCopy(id string, restore bool) (bool, error) {
	var src *database.Source
	var e error
	op := "SQLite 备份"
	if restore {
		path, err := s.PickSQLite()
		if path == "" || err != nil {
			return false, err
		}
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() < 100 {
			return false, errors.New("请选择有效的 SQLite 备份")
		}
		src, e = s.open(context.Background(), database.Profile{Name: "本地副本", Env: "本地", Kind: database.SQLite, DB: path, Timeout: 60}, "")
		if e == nil {
			defer src.Close()
		}
		op = "SQLite 恢复到新文件"
	} else {
		src, e = s.source(id)
	}
	if e != nil {
		return false, e
	}
	path, e := chooseOutput("SQLite", ".sqlite")
	if path == "" || e != nil {
		return false, e
	}
	e = s.backupSQLite(src, op, path)
	return e == nil, e
}
func (s *Service) backupSQLite(src *database.Source, op, path string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	return s.backupSQLiteContext(ctx, src, op, path)
}

func (s *Service) backupSQLiteContext(ctx context.Context, src *database.Source, op, path string) error {
	admitted := backuptrace.Measure(ctx, "admission")
	return s.runMaintenance(ctx, func() {}, func() error {
		admitted()
		audited := backuptrace.Measure(ctx, "auditAndCopy")
		defer audited()
		return s.audited(src.Profile, op, filepath.Base(path), func() error {
			copied := backuptrace.Measure(ctx, "privateFile")
			defer copied()
			return sqliteCopyContext(ctx, src, path, s.workload.checkpointFor(ctx, "backup"))
		})
	})
}
func (s *Service) BackupData(id, schema string) (bool, error) {
	src, e := s.source(id)
	if e != nil {
		return false, e
	}
	path, e := chooseOutput("TablePilot", ".tpdata")
	if path == "" || e != nil {
		return false, e
	}
	if !strings.EqualFold(filepath.Ext(path), ".tpdata") {
		return false, errors.New("请选择新 .tpdata 文件")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	e = s.runMaintenance(ctx, func() {}, func() error {
		return s.audited(src.Profile, "逻辑备份", schema, func() error {
			return publishFile(ctx, path, func(w io.Writer) error { return src.Archive(ctx, schema, "", w) })
		})
	})
	return e == nil, e
}

type ArchiveRequest struct {
	From      string `json:"from"`
	Schema    string `json:"schema"`
	Table     string `json:"table"`
	To        string `json:"to"`
	Namespace string `json:"namespace"`
	Target    string `json:"target"`
}
type archiveTicket struct {
	req      ArchiveRequest
	src, dst *database.Source
	path     string
	report   database.ArchiveReport
	expiry   time.Time
}
type ArchivePreview struct {
	Origin string                 `json:"origin"`
	Token  string                 `json:"token"`
	Report database.ArchiveReport `json:"report"`
	Proof  string                 `json:"proof"`
}

func (t *archiveTicket) run(expected *database.ArchiveReport) (database.ArchiveReport, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	return t.receive(ctx, expected, nil)
}
func (t *archiveTicket) receive(ctx context.Context, expected *database.ArchiveReport, progress func(int)) (database.ArchiveReport, error) {
	q := t.req
	if t.src == nil {
		info, e := os.Lstat(t.path)
		if e != nil || !info.Mode().IsRegular() {
			return database.ArchiveReport{}, errors.New("请选择普通备份文件")
		}
		f, e := os.Open(t.path)
		if e != nil {
			return database.ArchiveReport{}, e
		}
		defer f.Close()
		return t.dst.ReceiveProgress(ctx, q.Namespace, "", f, expected, progress)
	}
	r, w := io.Pipe()
	defer r.Close()
	go func() { w.CloseWithError(t.src.Archive(ctx, q.Schema, q.Table, w)) }()
	return t.dst.ReceiveProgress(ctx, q.Namespace, q.Target, r, expected, progress)
}
func (s *Service) PreviewArchive(q ArchiveRequest) (v ArchivePreview, e error) {
	t := &archiveTicket{req: q}
	if t.dst, e = s.source(q.To); e != nil {
		return
	}
	p := t.dst.Profile
	if p.Env == "生产" && !p.AllowProduction {
		return v, errors.New("此生产连接未授权写入")
	}
	if q.From != "" {
		if q.Table == "" || q.Target == "" {
			return v, errors.New("请选择来源表和目标表")
		}
		t.src, e = s.source(q.From)
		if e != nil {
			return
		}
	} else {
		if q.Target != "" {
			return v, errors.New("请指定目标 Schema")
		}
		t.path, e = application.Get().Dialog.OpenFile().SetTitle("选择逻辑备份").CanChooseFiles(true).AddFilter("TablePilot", "*.tpdata").PromptForSingleSelection()
		if e != nil || t.path == "" {
			return
		}
	}
	return s.stageArchive(t)
}
func (s *Service) stageArchive(t *archiveTicket) (v ArchivePreview, e error) {
	t.report, e = t.run(nil)
	if e != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.archives == nil {
		s.archives = map[string]*archiveTicket{}
	}
	for k, x := range s.archives {
		if x.dst == t.dst || time.Now().After(x.expiry) {
			delete(s.archives, k)
		}
	}
	v.Origin = filepath.Base(t.path)
	v.Proof = t.req.Namespace
	if t.src != nil {
		v.Origin = t.src.Profile.Env + " · " + t.src.Profile.Name + " / " + t.req.Schema + "." + t.req.Table
		v.Proof = t.req.Target
	}
	v.Token = uuid.NewString()
	v.Report = t.report
	t.expiry = time.Now().Add(2 * time.Minute)
	s.archives[v.Token] = t
	return
}
func (s *Service) ApplyArchive(token, proof, connection string) error {
	s.mu.Lock()
	t := s.archives[token]
	delete(s.archives, token)
	s.mu.Unlock()
	if t == nil || time.Now().After(t.expiry) {
		return errors.New("预览已失效，请重新核对")
	}
	p := t.dst.Profile
	name, op := t.req.Namespace, "逻辑恢复"
	if t.src != nil {
		name = t.req.Target
		op = "表迁移"
		if src, e := s.source(t.req.From); e != nil || src != t.src {
			return errors.New("来源连接已变更")
		}
	}
	if name != proof || connection != p.Name || p.Env == "生产" && !p.AllowProduction {
		return errors.New("请确认目标和连接名")
	}
	x := &editSession{exclusive: true, id: p.ID, editor: t.dst.Console(), token: token, tab: token}
	x.mu.Lock()
	defer x.mu.Unlock()
	if e := s.register(x, t.dst); e != nil {
		return e
	}
	defer s.forget(x)
	return s.audited(p, op, t.req.Namespace+" · "+strings.Join(t.report.Tables, ", "), func() error { _, err := t.run(&t.report); return err })
}
