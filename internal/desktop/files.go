package desktop

import (
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func (s *Service) PickSQLite() (string, error) {
	return application.Get().Dialog.OpenFile().SetTitle("选择 SQLite 数据库").CanChooseFiles(true).PromptForSingleSelection()
}
func (s *Service) SaveExport(format, contents string) (bool, error) {
	if format != "CSV" && format != "JSON" && format != "SQL" && format != "SVG" {
		return false, errors.New("无效导出格式")
	}
	ext := "." + strings.ToLower(format)
	path, err := chooseOutput(format, ext)
	if err != nil || path == "" {
		return false, err
	}
	if !strings.EqualFold(filepath.Ext(path), ext) {
		return false, errors.New("请选择 " + ext + " 文件")
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".tablepilot-export-*")
	if err != nil {
		return false, err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(contents)
	closeErr := f.Close()
	if err != nil {
		return false, err
	}
	if closeErr != nil {
		return false, closeErr
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return false, err
	}
	return true, nil
}
