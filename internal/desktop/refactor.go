package desktop

import (
	"errors"
	"fmt"
	"github.com/wailsapp/wails/v3/pkg/application"
	"os"
	"path/filepath"
	"strings"
)

type RewriteFile struct {
	Title  string `json:"title"`
	Text   string `json:"text"`
	File   string `json:"file"`
	Before string `json:"before"`
}

var chooseCopies = func() (string, error) {
	return application.Get().Dialog.OpenFile().SetTitle("选择重构副本的保存位置 · 将新建文件夹").CanChooseFiles(false).CanChooseDirectories(true).PromptForSingleSelection()
}

func (s *Service) SaveRewrites(root string, files []RewriteFile) (string, error) {
	if len(files) < 1 || len(files) > 12 {
		return "", errors.New("一次仅支持保存 1 至 12 份副本")
	}
	dir, err := chooseCopies()
	if err != nil || dir == "" {
		return "", err
	}
	return s.writeCopies(dir, root, files)
}
func (s *Service) writeCopies(dir, root string, files []RewriteFile) (string, error) {
	// Never accept a destination filename or directory from the WebView.
	dest, err := os.MkdirTemp(dir, "TablePilot-Refactor-")
	if err != nil {
		return "", err
	}
	committed := false
	var created []string
	defer func() {
		if !committed {
			for _, name := range created {
				os.Remove(name)
			}
			os.Remove(dest)
		}
	}()
	for i, f := range files {
		if len(f.Text) > 1<<20 || validSQL("copy.sql", []byte(f.Text)) != nil {
			return "", errors.New("重构内容无效或过大")
		}
		name := strings.TrimSuffix(filepath.Base(f.Title), ".sql")
		name = strings.Map(func(r rune) rune {
			if r < 32 || strings.ContainsRune("<>:\"/\\|?*.", r) {
				return '_'
			}
			return r
		}, name)
		if runes := []rune(name); len(runes) > 48 {
			name = string(runes[:48])
		}
		path := filepath.Join(dest, fmt.Sprintf("%02d-%s.sql", i+1, name))
		out, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return "", e
		}
		created = append(created, path)
		if _, e = out.WriteString(f.Text); e == nil {
			e = out.Sync()
		}
		closed := out.Close()
		if e != nil {
			return "", e
		}
		if closed != nil {
			return "", closed
		}
	}
	for _, f := range files {
		if f.File != "" {
			text, e := s.ProjectSQL(root, f.File)
			if e != nil || text != f.Before {
				return "", errors.New("有源文件已更改，已停止保存，请重新查找")
			}
		}
	}
	committed = true
	return dest, nil
}
