package desktop

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
)

const scriptLimit = 4 << 20

type SQLFile struct {
	Token string `json:"token"`
	Name  string `json:"name"`
	Path  string `json:"path"`
	Text  string `json:"text"`
}
type sqlHandle struct {
	path      string
	hash      [32]byte
	bom, crlf bool
}
type fileStore struct {
	sync.Mutex
	handles map[string]sqlHandle
}

func validSQL(path string, b []byte) error {
	if !strings.EqualFold(filepath.Ext(path), ".sql") || len(b) > scriptLimit || !utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0 {
		return errors.New("仅支持 4 MiB 以内的 UTF-8 .sql 文本文件")
	}
	return nil
}
func readSQL(path string) ([]byte, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() || fi.Size() > scriptLimit {
		return nil, errors.New("请选择普通 SQL 文件，最大 4 MiB，不支持符号链接")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, scriptLimit+1))
	if err != nil {
		return nil, err
	}
	return b, validSQL(path, b)
}
func (s *fileStore) attach(path string, b []byte) SQLFile {
	if s.handles == nil {
		s.handles = map[string]sqlHandle{}
	}
	token := uuid.NewString()
	bom := bytes.HasPrefix(b, []byte("\ufeff"))
	s.handles[token] = sqlHandle{path, sha256.Sum256(b), bom, bytes.Contains(b, []byte("\r\n"))}
	text := strings.TrimPrefix(string(b), "\ufeff")
	return SQLFile{token, filepath.Base(path), path, strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")}
}
func (s *fileStore) open(path string) (SQLFile, error) {
	s.Lock()
	defer s.Unlock()
	b, err := readSQL(path)
	if err != nil {
		return SQLFile{}, err
	}
	return s.attach(path, b), nil
}

var chooseSQL = func() (string, error) {
	return application.Get().Dialog.OpenFile().SetTitle("打开 SQL 脚本").AddFilter("SQL", "*.sql").CanChooseFiles(true).PromptForSingleSelection()
}

func (s *Service) OpenSQL() (SQLFile, error) {
	path, err := chooseSQL()
	if path == "" || err != nil {
		return SQLFile{}, err
	}
	return s.files.open(path)
}
func (s *Service) ReleaseSQL(token string) {
	s.files.Lock()
	defer s.files.Unlock()
	delete(s.files.handles, token)
}

// The client may only send a native dialog handle, never a destination path.
func (s *Service) SaveSQL(token, text string) (SQLFile, error) {
	var path string
	if token == "" {
		p, err := application.Get().Dialog.SaveFile().SetFilename("Query.sql").AddFilter("SQL", "*.sql").PromptForSingleSelection()
		if p == "" || err != nil {
			return SQLFile{}, err
		}
		path = p
	}
	return s.files.write(token, path, text)
}
func (s *fileStore) write(token, path, text string) (SQLFile, error) {
	s.Lock()
	defer s.Unlock()
	h, ok := s.handles[token]
	if token != "" && !ok {
		return SQLFile{}, errors.New("文件授权已失效，请另存为新文件")
	}
	if ok {
		path = h.path
		if h.crlf {
			text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\n", "\r\n")
		}
		if h.bom {
			text = "\ufeff" + text
		}
	}
	b := []byte(text)
	if err := validSQL(path, b); err != nil {
		return SQLFile{}, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tablepilot-sql-*")
	if err != nil {
		return SQLFile{}, err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(b); err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err != nil {
		return SQLFile{}, err
	}
	if closeErr != nil {
		return SQLFile{}, closeErr
	}
	if ok {
		prev, e := readSQL(path)
		if e != nil || sha256.Sum256(prev) != h.hash {
			return SQLFile{}, errors.New("磁盘文件已变化或无法读取，已停止保存。请另存新文件或重新打开核对")
		}
		info, statErr := os.Lstat(path)
		if statErr != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0222 == 0 {
			return SQLFile{}, errors.New("源文件不可写，已停止保存")
		}
		writable, openErr := os.OpenFile(path, os.O_WRONLY, 0)
		if openErr != nil {
			return SQLFile{}, openErr
		}
		if e := writable.Close(); e != nil {
			return SQLFile{}, e
		}
		if e := os.Chmod(tmp.Name(), info.Mode().Perm()); e != nil {
			return SQLFile{}, e
		}
		err = os.Rename(tmp.Name(), path)
	} else {
		// Linking the staged file fails if another writer won the destination.
		err = os.Link(tmp.Name(), path)
		if errors.Is(err, os.ErrExist) {
			return SQLFile{}, errors.New("为保护现有脚本，另存时请选择新文件名")
		}
	}
	if err != nil {
		return SQLFile{}, err
	}
	delete(s.handles, token)
	return s.attach(path, b), nil
}
