package desktop

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"strings"
	"tablepilot/internal/database"
	"time"
)

func (s *Service) BeginRehearsal(token, db, name, password, proof string) (string, error) {
	t, e := s.takeNative(token, db, name, password)
	if e != nil {
		return "", e
	}
	if !t.restore || proof != "演练" || !strings.HasPrefix(db, "tp_drill_") || len(db) <= 9 || t.src.Profile.Env == "生产" {
		return "", errors.New("请使用 tp_drill_ 开头的独立非生产空库，并输入演练")
	}
	t.drill = true
	return s.launchNative(t, password, 0, false)
}

var pickDrill = func(s *Service) (string, error) { return s.PickSQLite() }

func (s *Service) RehearseSQLite() (string, error) {
	file, e := pickDrill(s)
	if e != nil || file == "" {
		return "", e
	}
	return s.startDrill(file)
}
func (s *Service) startDrill(file string) (string, error) {
	info, e := os.Lstat(file)
	if e != nil || !info.Mode().IsRegular() || info.Size() < 100 {
		return "", errors.New("请选择完整、已关闭的 SQLite 备份文件")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return "", errors.New("工作台已关闭")
	}
	if s.tools == nil {
		s.tools = map[string]*toolJob{}
	}
	for _, j := range s.tools {
		if j.source == "sqlite-drill" && j.stop != nil {
			return "", errors.New("已有 SQLite 演练在运行")
		}
	}
	id := uuid.NewString()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	v := ToolState{ID: id, Label: "SQLite 恢复演练 · " + filepath.Base(file), File: file, State: "排队中", Restore: true, Detail: "等待维护任务空闲", At: time.Now().UnixMilli()}
	if e = s.rememberTask(id, "native", v, true); e != nil {
		cancel()
		return "", e
	}
	j := &toolJob{ctx: ctx, stop: cancel, source: "sqlite-drill", view: v}
	s.tools[id] = j
	s.workers.Add(1)
	go func() {
		defer s.workers.Done()
		defer cancel()
		p := database.Profile{Name: "SQLite 演练", DB: file, Kind: database.SQLite, Env: "本地", Timeout: 60}
		var detail string
		err := s.runMaintenance(ctx, func() {
			j.view.State = "运行中"
			j.view.Detail = "正在还原至私有临时目录"
		}, func() error {
			return s.audited(p, "SQLite 恢复演练", filepath.Base(file), func() error {
				var err error
				detail, err = s.checkCopy(ctx, p, info)
				return err
			})
		})
		s.mu.Lock()
		defer s.mu.Unlock()
		j.stop = nil
		j.view.State = "完成"
		j.view.Detail = detail
		if err != nil {
			j.view.State = "未完成"
			j.view.Detail = err.Error()
			if errors.Is(err, context.Canceled) {
				j.view.State = "已取消"
				j.view.Detail = "本次演练已结束"
			}
		} else {
			j.bytes.Store(info.Size())
			j.view.Bytes = info.Size()
		}
		if s.rememberTask(id, "native", j.view, false) != nil {
			j.view.Detail += " · 请核对任务记录"
		}
	}()
	return id, nil
}
func (s *Service) checkCopy(ctx context.Context, p database.Profile, info os.FileInfo) (detail string, err error) {
	stable := func() bool {
		f, e := os.Lstat(p.DB)
		if e != nil || !os.SameFile(info, f) || !f.ModTime().Equal(info.ModTime()) || f.Size() != info.Size() {
			return false
		}
		for _, ext := range []string{"-wal", "-shm", "-journal"} {
			if _, e = os.Lstat(p.DB + ext); !os.IsNotExist(e) {
				return false
			}
		}
		return true
	}
	if !stable() {
		return "", errors.New("备份变化或存在关联日志，请使用已关闭的独立备份")
	}
	dir, e := os.MkdirTemp("", "tp-drill-")
	if e != nil {
		return "", e
	}
	defer func() {
		if os.RemoveAll(dir) != nil {
			err = errors.New("演练临时目录未清理，请检查 " + dir)
		}
	}()
	src, e := s.open(ctx, p, "")
	if e != nil {
		return "", e
	}
	defer src.Close()
	dest := filepath.Join(dir, "trial.sqlite")
	if e = src.BackupSQLite(ctx, dest, s.workload.checkpoint(ctx)); e != nil {
		return "", e
	}
	db, e := sql.Open("sqlite", database.SQLiteURI(dest, true))
	if e != nil {
		return "", e
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, e = db.ExecContext(ctx, "PRAGMA trusted_schema=OFF"); e != nil {
		return "", e
	}
	rows, e := db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if e != nil {
		return "", e
	}
	invalid := rows.Next()
	rows.Close()
	if invalid || rows.Err() != nil {
		return "", errors.New("演练副本外键检查未通过")
	}
	var n int
	if e = db.QueryRowContext(ctx, "SELECT count(*) FROM main.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").Scan(&n); e != nil {
		return "", e
	}
	if !stable() {
		return "", errors.New("演练期间原文件发生变化，请重新核对")
	}
	return fmt.Sprintf("临时副本已清理 · %d 张表 · 完整性和外键检查通过", n), nil
}
