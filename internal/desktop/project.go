package desktop

import (
	"errors"
	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const directoryDDL = "CREATE TABLE IF NOT EXISTS project_dirs(project TEXT PRIMARY KEY, path TEXT NOT NULL)"

type ProjectDir struct {
	Path    string   `json:"path"`
	Files   []string `json:"files"`
	Partial bool     `json:"partial"`
}

var chooseProject = func() (string, error) {
	return application.Get().Dialog.OpenFile().SetTitle("关联项目 SQL 目录").CanChooseFiles(false).CanChooseDirectories(true).PromptForSingleSelection()
}

func (s *Service) PickProjectDirectory() (string, error) {
	path, err := chooseProject()
	if err != nil || path == "" {
		return "", err
	}
	return s.grantDir(path)
}
func (s *Service) grantDir(path string) (string, error) {
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	d, err := os.Stat(path)
	if err != nil || !d.IsDir() {
		return "", errors.New("无法使用此目录")
	}
	key := uuid.NewString()
	_, err = s.state.Exec("INSERT INTO project_dirs VALUES(?,?)", key, path)
	return key, err
}
func (s *Service) ReleaseDirectory(key string) error {
	s.files.Lock()
	defer s.files.Unlock()
	_, err := s.state.Exec("DELETE FROM project_dirs WHERE project=?", key)
	return err
}
func (s *Service) directory(key string) (string, *os.Root, error) {
	var path string
	if s.state.QueryRow("SELECT path FROM project_dirs WHERE project=?", key).Scan(&path) != nil {
		return "", nil, errors.New("目录授权已失效，请重新关联")
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || resolved != path {
		return "", nil, errors.New("目录已移动或失效，请重新关联")
	}
	r, err := os.OpenRoot(path)
	return path, r, err
}
func (s *Service) ProjectDirectory(key string) (ProjectDir, error) {
	path, r, err := s.directory(key)
	d := ProjectDir{Path: path, Files: []string{}}
	if err != nil {
		return d, err
	}
	defer r.Close()
	count := 0
	err = fs.WalkDir(r.FS(), ".", func(p string, e fs.DirEntry, err error) error {
		if err != nil {
			if p == "." {
				return err
			}
			d.Partial = true
			return nil
		}
		count++
		if count > 12000 || len(d.Files) >= 2000 {
			d.Partial = true
			return fs.SkipAll
		}
		if p != "." && (strings.HasPrefix(e.Name(), ".") || e.Name() == "node_modules" || strings.Count(p, "/") >= 8) {
			if e.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if e.Type().IsRegular() && strings.EqualFold(filepath.Ext(p), ".sql") {
			d.Files = append(d.Files, p)
		}
		return nil
	})
	return d, err
}

// Return a detached copy. A project grant never gives write access.
func (s *Service) ProjectSQL(key, name string) (string, error) {
	if !fs.ValidPath(name) || strings.ContainsAny(name, "\\:") || !strings.EqualFold(filepath.Ext(name), ".sql") {
		return "", errors.New("无效的 SQL 相对路径")
	}
	_, r, err := s.directory(key)
	if err != nil {
		return "", err
	}
	defer r.Close()
	parts := strings.Split(name, "/")
	for i, p := range parts {
		if strings.HasPrefix(p, ".") || p == "node_modules" || i >= 8 {
			return "", errors.New("此路径不在目录列表中")
		}
		info, e := r.Lstat(filepath.Join(parts[:i+1]...))
		if e != nil || info.Mode()&os.ModeSymlink != 0 || i == len(parts)-1 && !info.Mode().IsRegular() {
			return "", errors.New("不支持链接或特殊文件")
		}
	}
	f, err := r.Open(filepath.FromSlash(name))
	if err != nil {
		return "", err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, scriptLimit+1))
	if err != nil {
		return "", err
	}
	if err = validSQL(name, b); err != nil {
		return "", err
	}
	return strings.ReplaceAll(strings.TrimPrefix(string(b), "\ufeff"), "\r\n", "\n"), nil
}
