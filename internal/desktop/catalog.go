package desktop

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/zalando/go-keyring"
	"tablepilot/internal/database"
)

//go:embed sample.sql
var sampleSQL string

const vaultName = "TablePilot"

type Service struct {
	perf        meter
	workload    workload
	native      map[string]nativePlan
	tools       map[string]*toolJob
	headless    bool
	stopTools   context.CancelFunc
	workers     sync.WaitGroup
	tasks       map[string]*copyTask
	archives    map[string]*archiveTicket
	files       fileStore
	caches      map[string]*resultFile
	windows     map[string]string
	syncs       map[string]syncTicket
	transfers   map[string]*transferJob
	designs     map[string]DesignReview
	removing    map[string]bool
	edits       map[string]*editSession
	state       *sql.DB
	statePath   string
	mu          sync.Mutex
	live        map[string]*database.Source
	jobs        map[string]*job
	expired     [64]jobExpiry
	expiredNext int
	closed      bool
}
type Connection struct {
	Profile database.Profile `json:"profile"`
	Version string           `json:"version"`
}

func New(dir string) (*Service, error) { return newService(dir, false) }
func newService(dir string, headless bool) (*Service, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "profiles.sqlite")
	db, err := sql.Open("sqlite", database.SQLiteURI(path, false))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	service := &Service{removing: map[string]bool{}, edits: map[string]*editSession{}, state: db, statePath: path, live: map[string]*database.Source{}, jobs: map[string]*job{}}
	if err = service.init(dir); err != nil {
		db.Close()
		return nil, err
	}
	service.headless = headless
	if !headless {
		service.startScheduler()
	}
	return service, nil
}
func (s *Service) init(dir string) error {
	if _, err := s.state.Exec("CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, config TEXT NOT NULL);CREATE TABLE IF NOT EXISTS setup(version INTEGER);" + versionDDL + ";" + directoryDDL + ";" + auditDDL + taskDDL + scheduleDDL + nativeDDL + rewriteDDL + journalDDL); err != nil {
		return err
	}
	var n int
	if err := s.state.QueryRow("SELECT count(*) FROM setup").Scan(&n); err != nil || n > 0 {
		return err
	}
	path := filepath.Join(dir, "orders.sqlite")
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		sample, e := sql.Open("sqlite", database.SQLiteURI(path, false))
		if e != nil {
			return e
		}
		defer sample.Close()
		if _, e = sample.Exec("BEGIN;" + sampleSQL + "COMMIT;"); e != nil {
			return e
		}
	}
	profile := database.Profile{ID: "sample", Name: "商城示例", Kind: database.SQLite, DB: path, Env: "本地", Timeout: 30}
	data, _ := json.Marshal(profile)
	if _, err := s.state.Exec("INSERT OR IGNORE INTO profiles VALUES(?,?)", profile.ID, string(data)); err != nil {
		return err
	}
	_, err := s.state.Exec("INSERT INTO setup VALUES(1)")
	return err
}
func (s *Service) Profiles() ([]database.Profile, error) {
	rows, err := s.state.Query("SELECT config FROM profiles ORDER BY rowid")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []database.Profile{}
	for rows.Next() {
		var data string
		var p database.Profile
		if err = rows.Scan(&data); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(data), &p); err != nil {
			return nil, errors.New("本地连接配置损坏")
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
func (s *Service) profile(id string) (database.Profile, error) {
	var data string
	var p database.Profile
	if err := s.state.QueryRow("SELECT config FROM profiles WHERE id=?", id).Scan(&data); err != nil {
		return p, errors.New("找不到此连接")
	}
	err := json.Unmarshal([]byte(data), &p)
	return p, err
}
func (s *Service) open(ctx context.Context, p database.Profile, password string) (*database.Source, error) {
	if p.Kind == database.SQLite {
		f, _ := os.Stat(p.DB)
		own, _ := os.Stat(s.statePath)
		if f != nil && own != nil && os.SameFile(f, own) {
			return nil, errors.New("无法连接应用的内部配置库")
		}
	}
	return database.Open(ctx, p, password)
}
func (s *Service) Test(p database.Profile, password string) (string, error) {
	src, err := s.open(context.Background(), p, password)
	if err != nil {
		return "", err
	}
	defer src.Close()
	return src.Version, nil
}

// New connections receive an opaque ID. Saved passwords can only be used with
// the persisted endpoint, never with host or user fields supplied by the UI.
func (s *Service) Create(p database.Profile, password string) (Connection, error) {
	p.ID = uuid.NewString()
	if p.Kind == database.SQLite {
		p.Host = ""
		p.Port = 0
		p.User = ""
		p.TLS = false
		p.Remember = false
	}
	src, err := s.open(context.Background(), p, password)
	if err != nil {
		return Connection{}, err
	}
	if p.Remember {
		if err = keyring.Set(vaultName, p.ID, password); err != nil {
			src.Close()
			return Connection{}, errors.New("无法保存到系统凭证服务，请取消勾选记住密码后重试")
		}
	}
	raw, _ := json.Marshal(p)
	if _, err = s.state.Exec("INSERT INTO profiles VALUES(?,?)", p.ID, string(raw)); err != nil {
		if p.Remember {
			_ = keyring.Delete(vaultName, p.ID)
		}
		src.Close()
		return Connection{}, errors.New("本地配置保存失败")
	}
	return s.attach(src)
}
func (s *Service) Connect(id, password string, useSaved bool) (Connection, error) {
	p, err := s.profile(id)
	if err != nil {
		return Connection{}, err
	}
	if p.Remember && useSaved {
		password, err = keyring.Get(vaultName, id)
		if err != nil {
			return Connection{}, errors.New("无法读取系统凭证，请手动输入密码")
		}
	}
	src, err := s.open(context.Background(), p, password)
	if err != nil {
		return Connection{}, err
	}
	return s.attach(src)
}
func (s *Service) attach(src *database.Source) (Connection, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := src.Profile.ID
	if s.closed || s.removing[id] {
		src.Close()
		return Connection{}, errors.New("工作台已关闭")
	}
	if _, err := s.profile(id); err != nil {
		src.Close()
		return Connection{}, err
	}
	if old := s.live[id]; old != nil {
		src.Close()
		src = old
	} else {
		s.live[id] = src
	}
	return Connection{Profile: src.Profile, Version: src.Version}, nil
}
func (s *Service) Disconnect(id string) error {
	s.mu.Lock()
	if s.held(id) {
		s.mu.Unlock()
		return errors.New("请先关闭此连接的独立查询窗口")
	}
	for _, x := range s.edits {
		if x.id == id {
			s.mu.Unlock()
			return errors.New("请先处理事务并退出表格编辑")
		}
	}
	src := s.live[id]
	delete(s.live, id)
	for k, c := range s.caches {
		if c.source == id {
			s.dropCache(k)
		}
	}
	for k, t := range s.syncs {
		if t.src == src || t.dst == src {
			delete(s.syncs, k)
		}
	}
	for k, j := range s.transfers {
		if j.source == src {
			if j.cancel != nil {
				j.cancel()
			}
			delete(s.transfers, k)
		}
	}
	for k, t := range s.native {
		if t.src == src {
			delete(s.native, k)
		}
	}
	for k, t := range s.archives {
		if t.src == src || t.dst == src {
			delete(s.archives, k)
		}
	}
	for k, v := range s.designs {
		if v.source == src {
			delete(s.designs, k)
		}
	}
	for key, j := range s.jobs {
		if j.id == id {
			s.removeJob(key, j)
		}
	}
	s.mu.Unlock()
	if src != nil {
		src.Close()
	}
	return nil
}
func (s *Service) Remove(id string) error {
	s.mu.Lock()
	if s.held(id) {
		s.mu.Unlock()
		return errors.New("请先关闭此连接的独立查询窗口")
	}
	if s.removing[id] {
		s.mu.Unlock()
		return errors.New("正在移除连接")
	}
	for _, x := range s.edits {
		if x.id == id {
			s.mu.Unlock()
			return errors.New("请先处理事务并退出表格编辑")
		}
	}
	s.removing[id] = true
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.removing, id); s.mu.Unlock() }()
	p, err := s.profile(id)
	if err != nil {
		return err
	}
	if p.Remember {
		if err = keyring.Delete(vaultName, id); err != nil && !errors.Is(err, keyring.ErrNotFound) {
			return errors.New("无法清除系统凭证，连接配置已保留")
		}
	}
	if _, err = s.state.Exec("DELETE FROM profiles WHERE id=?", id); err != nil {
		return err
	}
	return s.Disconnect(id)
}
func (s *Service) source(id string) (*database.Source, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if src := s.live[id]; src != nil {
		return src, nil
	}
	return nil, errors.New("已断开，请重新连接")
}
func (s *Service) Objects(id string) ([]database.Object, error) {
	src, err := s.source(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return src.Objects(ctx)
}
func (s *Service) Columns(id, schema, name string) ([]database.Column, error) {
	src, err := s.source(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return src.Columns(ctx, schema, name)
}

// Shutdown is kept outside the Wails service method set.
func Shutdown(s *Service) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.workload.close()
	for _, j := range s.transfers {
		if j.cancel != nil {
			j.cancel()
		}
	}
	for k, j := range s.jobs {
		s.removeJob(k, j)
	}
	if s.stopTools != nil {
		s.stopTools()
	}
	for _, job := range s.tools {
		if job.stop != nil {
			job.stop()
		}
	}
	for _, v := range s.tasks {
		if v.cancel != nil {
			v.cancel()
		}
	}
	for key := range s.caches {
		s.dropCache(key)
	}
	clear(s.windows)
	var sessions []*editSession
	for _, x := range s.edits {
		sessions = append(sessions, x)
	}
	var ids []string
	for id := range s.live {
		ids = append(ids, id)
	}
	s.mu.Unlock()
	s.workers.Wait()
	for _, x := range sessions {
		x.mu.Lock()
		if x.editor.Active() {
			_ = x.editor.Finish(false)
		}
		s.forget(x)
		x.mu.Unlock()
	}
	for _, id := range ids {
		s.Disconnect(id)
	}
	s.state.Close()
}
