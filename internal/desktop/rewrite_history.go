package desktop

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const rewriteDDL = "CREATE TABLE IF NOT EXISTS rewrites(id TEXT PRIMARY KEY,root TEXT,stamp INTEGER,files BLOB);CREATE TRIGGER IF NOT EXISTS clear_rewrites AFTER DELETE ON project_dirs BEGIN DELETE FROM rewrites WHERE root=OLD.project;END;"

type revision struct {
	Name   string
	Before []byte
	After  [32]byte
}
type RewriteRecord struct {
	ID    string   `json:"id"`
	Stamp int64    `json:"stamp"`
	Names []string `json:"names"`
}

var authorizeRoot = func() (string, error) {
	return application.Get().Dialog.OpenFile().SetTitle("重新选择项目 SQL 根目录以授权写入").CanChooseFiles(false).CanChooseDirectories(true).PromptForSingleSelection()
}

func (s *Service) RewriteHistory(root string) ([]RewriteRecord, error) {
	rows, e := s.state.Query("SELECT id,stamp,(SELECT json_group_array(value->>'$.Name') FROM json_each(CAST(files AS TEXT))) FROM rewrites WHERE root=? ORDER BY rowid DESC", root)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	records := []RewriteRecord{}
	for rows.Next() {
		var r RewriteRecord
		var b []byte
		if e = rows.Scan(&r.ID, &r.Stamp, &b); e != nil {
			return nil, e
		}
		if e = json.Unmarshal(b, &r.Names); e != nil {
			return nil, e
		}

		records = append(records, r)
	}
	return records, rows.Err()
}
func (s *Service) ApplyRewrites(root, undo, proof string, files []RewriteFile) (string, error) {
	dir, e := authorizeRoot()
	if e != nil || dir == "" {
		return "", e
	}
	return s.replaceScripts(dir, root, undo, proof, files)
}

type scriptPatch struct {
	name      string
	old, next []byte
	mode      os.FileMode
}

func (s *Service) replaceScripts(dir, root, undo, proof string, files []RewriteFile) (string, error) {
	s.files.Lock()
	defer s.files.Unlock()
	path, r, e := s.directory(root)
	if e != nil {
		return "", e
	}
	defer r.Close()
	resolved, e := filepath.EvalSymlinks(dir)
	if e != nil || resolved != path {
		return "", errors.New("必须重新选择关联的项目根目录")
	}
	var rev []revision
	if undo != "" {
		var raw []byte
		if e = s.state.QueryRow("SELECT files FROM rewrites WHERE root=? AND id=?", root, undo).Scan(&raw); e != nil {
			return "", errors.New("无对应重构记录")
		}
		if e = json.Unmarshal(raw, &rev); e != nil {
			return "", e
		}
		files = nil
		for _, v := range rev {
			files = append(files, RewriteFile{File: v.Name})
		}
	}
	if len(files) == 0 || len(files) > 12 || proof != fmt.Sprint(len(files)) {
		return "", errors.New("请核对文件数量")
	}
	var changes []scriptPatch
	seen := map[string]bool{}
	for i, f := range files {
		key := strings.ToLower(f.File)
		if seen[key] {
			return "", errors.New("文件名重复")
		}
		seen[key] = true
		text, e := s.ProjectSQL(root, f.File)
		if e != nil {
			return "", e
		}
		name := filepath.FromSlash(f.File)
		info, e := r.Lstat(name)
		if e != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0222 == 0 || info.Size() > scriptLimit {
			return "", errors.New("文件不可替换")
		}
		for _, h := range s.files.handles {
			if x, e := os.Stat(h.path); e == nil && os.SameFile(info, x) {
				return "", errors.New("请先关闭已打开的原文件 · " + name)
			}
		}
		raw, e := r.ReadFile(name)
		if e != nil {
			return "", e
		}
		var next []byte
		if undo != "" {
			next = rev[i].Before
			if bytes.Equal(raw, next) {
				continue
			}
			if sha256.Sum256(raw) != rev[i].After {
				return "", errors.New("此文件已被编辑，拒绝覆盖 · " + name)
			}
		} else {
			if text != f.Before || strings.ReplaceAll(strings.TrimPrefix(string(raw), "\ufeff"), "\r\n", "\n") != f.Before || text == f.Text || strings.TrimSpace(f.Text) == "" {
				return "", errors.New("内容变化或无有效差异 · " + name)
			}
			if bytes.Contains(raw, []byte("\r\n")) {
				if strings.ContainsAny(text, "\r") || bytes.Contains(bytes.ReplaceAll(raw, []byte("\r\n"), nil), []byte("\n")) {
					return "", errors.New("混合换行符请另存副本")
				}
				f.Text = strings.ReplaceAll(f.Text, "\n", "\r\n")
			}
			if bytes.HasPrefix(raw, []byte("\ufeff")) {
				f.Text = "\ufeff" + f.Text
			}
			next = []byte(f.Text)
			rev = append(rev, revision{f.File, raw, sha256.Sum256(next)})
		}
		if e = validSQL(name, next); e != nil {
			return "", e
		}
		changes = append(changes, scriptPatch{name, raw, next, info.Mode().Perm()})
	}
	id := undo
	if undo == "" {
		id = uuid.NewString()
		var total int
		if e = s.state.QueryRow("SELECT count(*) FROM rewrites WHERE root=?", root).Scan(&total); e != nil || total >= 10 {
			return "", errors.New("该目录已保留 10 批快照，请先清理旧记录")
		}
		b, e := json.Marshal(rev)
		if e != nil {
			return "", e
		}
		if _, e = s.state.Exec("INSERT INTO rewrites VALUES(?,?,?,?)", id, root, time.Now().UnixMilli(), b); e != nil {
			return "", e
		}
	}
	for i, v := range changes {
		if e = replaceOne(r, v); e != nil {
			for j := i - 1; j >= 0; j-- {
				x := changes[j]
				x.old, x.next = x.next, x.old
				if replaceOne(r, x) != nil {
					return "", errors.New("部分文件可能已更改，快照已保留，请核对目录")
				}
			}
			return "", errors.New("替换停止，快照已保留 · " + v.name)
		}
	}
	if undo != "" {
		if _, e = s.state.Exec("DELETE FROM rewrites WHERE root=? AND id=?", root, id); e != nil {
			return "", e
		}
	}
	return id, nil
}
func replaceOne(r *os.Root, v scriptPatch) error {
	tmp := filepath.Join(filepath.Dir(v.name), ".tp-"+uuid.NewString())
	f, e := r.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	defer r.Remove(tmp)
	if _, e = f.Write(v.next); e == nil {
		e = f.Sync()
	}
	closed := f.Close()
	if e != nil {
		return e
	}
	if closed != nil {
		return closed
	}
	if e = r.Chmod(tmp, v.mode); e != nil {
		return e
	}
	prev, e := r.ReadFile(v.name)
	if e != nil || !bytes.Equal(prev, v.old) {
		return errors.New("已变化")
	}
	return r.Rename(tmp, v.name)
}
func (s *Service) ForgetRewrite(root, id string) error {
	s.files.Lock()
	defer s.files.Unlock()
	_, e := s.state.Exec("DELETE FROM rewrites WHERE root=? AND id=?", root, id)
	return e
}
