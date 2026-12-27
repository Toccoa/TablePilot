package desktop

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"tablepilot/internal/database"
	"time"
)

const nativeDDL = backupDDL + "CREATE TABLE IF NOT EXISTS native_files(digest TEXT NOT NULL,kind TEXT NOT NULL,created INTEGER,PRIMARY KEY(digest,kind));"

type NativeReview struct {
	Token   string `json:"token"`
	Program string `json:"program"`
	File    string `json:"file"`
	Digest  string `json:"digest"`
}
type nativePlan struct {
	NativeReview
	src       *database.Source
	restore   bool
	programID os.FileInfo
	expires   time.Time
	drill     bool
	planID    string
}

func nativeTool(p database.Profile, restore bool) (string, string) {
	if p.Kind == database.MySQL {
		if restore {
			return "mysql", ".sql"
		}
		return "mysqldump", ".sql"
	}
	if restore {
		return "pg_restore", ".dump"
	}
	return "pg_dump", ".dump"
}
func (s *Service) PreviewNative(id string, restore, choose bool) (NativeReview, error) {
	var empty NativeReview
	src, e := s.source(id)
	if e != nil {
		return empty, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if e = src.CheckNative(ctx, restore); e != nil {
		return empty, e
	}
	name, ext := nativeTool(src.Profile, restore)
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	tool, e := exec.LookPath(name)
	if choose || e != nil || !filepath.IsAbs(tool) {
		tool, e = application.Get().Dialog.OpenFile().SetTitle("选择可信的 " + name).CanChooseFiles(true).PromptForSingleSelection()
		if tool == "" || e != nil {
			return empty, e
		}
	}
	if !strings.EqualFold(filepath.Base(tool), name) {
		return empty, errors.New("请选择 " + name)
	}
	var path string
	if restore {
		path, e = application.Get().Dialog.OpenFile().SetTitle("选择本机生成的原生备份").CanChooseFiles(true).AddFilter("原生备份", "*"+ext).PromptForSingleSelection()
	} else {
		path, e = chooseOutput("原生备份", ext)
	}
	if e != nil || path == "" {
		return empty, e
	}
	return s.nativeReview(src, restore, tool, path)
}
func (s *Service) nativeReview(src *database.Source, restore bool, tool, path string) (NativeReview, error) {
	var empty NativeReview
	_, ext := nativeTool(src.Profile, restore)
	if !strings.EqualFold(filepath.Ext(path), ext) {
		return empty, errors.New("需要 " + ext + " 文件")
	}
	tool, e := filepath.EvalSymlinks(tool)
	if e != nil || !filepath.IsAbs(tool) {
		return empty, errors.New("找不到原生程序")
	}
	info, e := os.Stat(tool)
	if e != nil || !info.Mode().IsRegular() {
		return empty, errors.New("需要普通可执行文件")
	}
	v := NativeReview{Token: uuid.NewString(), Program: tool, File: path}
	if restore {
		f, e := nativeInput(path)
		if e != nil {
			return empty, e
		}
		defer f.Close()
		h := sha256.New()
		if _, e = io.Copy(h, f); e != nil {
			return empty, e
		}
		v.Digest = fmt.Sprintf("%x", h.Sum(nil))
		var created int64
		if s.state.QueryRow("SELECT created FROM native_files WHERE digest=? AND kind=?", v.Digest, src.Profile.Kind).Scan(&created) != nil {
			return empty, errors.New("仅支持本机生成且内容完整的同引擎备份")
		}
		var manifest string
		if s.state.QueryRow("SELECT manifest FROM native_checks WHERE digest=? AND kind=?", v.Digest, src.Profile.Kind).Scan(&manifest) != nil {
			return empty, errors.New("旧归档缺少表结构和行数清单，请通过独立工具校验恢复")
		}
	} else if _, e = os.Lstat(path); !errors.Is(e, os.ErrNotExist) {
		return empty, errors.New("请选择新文件")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.native == nil {
		s.native = map[string]nativePlan{}
	}
	for k, t := range s.native {
		if t.src == src || time.Now().After(t.expires) {
			delete(s.native, k)
		}
	}
	s.native[v.Token] = nativePlan{v, src, restore, info, time.Now().Add(2 * time.Minute), false, ""}
	return v, nil
}
func nativeInput(path string) (*os.File, error) {
	info, e := os.Lstat(path)
	if e != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return nil, errors.New("请选择非空普通备份文件")
	}
	return os.Open(path)
}
func (s *Service) ExecuteNative(token, proof, connection, password string) error {
	t, e := s.takeNative(token, proof, connection, password)
	if e != nil {
		return e
	}
	return s.runNative(context.Background(), t, password, io.Discard)
}
func (s *Service) takeNative(token, proof, connection, password string) (nativePlan, error) {
	s.mu.Lock()
	t, ok := s.native[token]
	delete(s.native, token)
	s.mu.Unlock()
	if !ok || time.Now().After(t.expires) {
		return nativePlan{}, errors.New("原生操作预览已失效")
	}
	p := t.src.Profile
	if proof != p.DB || connection != p.Name || strings.ContainsAny(password, "\r\n\x00") {
		return nativePlan{}, errors.New("请确认连接名、数据库名和凭据格式")
	}
	return t, nil
}
func (s *Service) runNative(parent context.Context, t nativePlan, password string, progress io.Writer) error {
	p := t.src.Profile
	token := t.Token
	x := &editSession{exclusive: true, id: p.ID, editor: t.src.Console(), token: token, tab: token}
	x.mu.Lock()
	defer x.mu.Unlock()
	if e := s.register(x, t.src); e != nil {
		return e
	}
	defer s.forget(x)
	ctx, cancel := context.WithTimeout(parent, 30*time.Minute)
	defer cancel()
	op := "原生备份"
	if t.restore {
		op = "原生恢复"
		if t.drill {
			op = "原生恢复演练"
		}
	}
	return s.audited(p, op, p.DB, func() error {
		dir, e := os.MkdirTemp("", "tp-native-")
		if e != nil {
			return e
		}
		defer os.RemoveAll(dir)
		info, e := os.Stat(t.Program)
		if e != nil || !os.SameFile(t.programID, info) || !t.programID.ModTime().Equal(info.ModTime()) || t.programID.Size() != info.Size() {
			return errors.New("程序已改变，请重新核对")
		}
		if e = t.src.CheckNative(ctx, t.restore); e != nil {
			return e
		}
		cmd, e := t.command(ctx, dir, password)
		if e != nil {
			return e
		}
		if t.restore {
			f, e := nativeInput(t.File)
			if e != nil {
				return e
			}
			defer f.Close()
			copyFile, e := os.CreateTemp(dir, "restore-*")
			if e != nil {
				return e
			}
			defer copyFile.Close()
			h := sha256.New()
			if _, e = io.Copy(io.MultiWriter(h, copyFile, progress), f); e != nil || fmt.Sprintf("%x", h.Sum(nil)) != t.Digest {
				return errors.New("文件已改变，停止恢复")
			}
			if _, e = copyFile.Seek(0, 0); e != nil {
				return e
			}
			if e = t.src.CheckNative(ctx, true); e != nil {
				return e
			}
			var expected string
			if s.state.QueryRow("SELECT manifest FROM native_checks WHERE digest=? AND kind=?", t.Digest, p.Kind).Scan(&expected) != nil {
				return errors.New("缺少恢复清单")
			}
			cmd.Stdin = copyFile
			if e = cmd.Run(); e != nil {
				return fmt.Errorf("原生恢复未完成，请核对目标库和工具版本，勿直接重试 · %w", e)
			}
			got, err := t.src.NativeManifest(ctx)
			if err != nil || got != expected {
				return errors.New("恢复已执行，表结构或行数校验未通过，请隔离目标库并人工核对")
			}
			return nil
		}
		manifest, e := t.src.NativeManifest(ctx)
		if e != nil {
			return fmt.Errorf("无法生成结构与行数清单 · %w", e)
		}
		h := sha256.New()
		e = publishFile(ctx, t.File, func(w io.Writer) error {
			cmd.Stdout = io.MultiWriter(w, h, progress)
			if e := cmd.Run(); e != nil {
				return fmt.Errorf("原生备份失败，请检查凭据、工具版本、证书和权限 · %w", e)
			}
			if fmt.Sprintf("%x", h.Sum(nil)) == fmt.Sprintf("%x", sha256.Sum256(nil)) {
				return errors.New("工具未生成归档")
			}
			return nil
		})
		if e != nil {
			return e
		}
		digest := fmt.Sprintf("%x", h.Sum(nil))
		_, e = s.state.Exec("INSERT OR REPLACE INTO native_files VALUES(?,?,?)", digest, p.Kind, time.Now().UnixMilli())
		if e == nil {
			_, e = s.state.Exec("INSERT OR IGNORE INTO native_checks VALUES(?,?,?)", digest, p.Kind, manifest)
		}
		if e == nil && t.planID != "" {
			e = s.retain(p.ID, t.planID, t.File, digest)
		}
		if e != nil {
			return errors.New("文件已保存，但未能登记摘要，请勿用于自动恢复")
		}
		return nil
	})
}
func (t nativePlan) command(ctx context.Context, dir, password string) (*exec.Cmd, error) {
	p := t.src.Profile
	port := strconv.Itoa(p.Port)
	args := []string{"--host=" + p.Host, "--port=" + port}
	env := []string{"HOME=" + dir, "TMPDIR=" + dir, "LANG=C", "PATH=" + os.Getenv("PATH")}
	if runtime.GOOS == "windows" {
		env = append(env, "SystemRoot="+os.Getenv("SystemRoot"), "APPDATA="+dir, "USERPROFILE="+dir, "TEMP="+dir, "TMP="+dir)
	}
	cred := filepath.Join(dir, "credentials")
	var secret string
	if p.Kind == database.MySQL {
		secret = "[client]\npassword=\"" + strings.NewReplacer("\\", "\\\\", "\"", "\\\"").Replace(password) + "\"\n"
		args = append([]string{"--defaults-file=" + cred, "--protocol=TCP", "--user=" + p.User, "--default-character-set=utf8mb4"}, args...)
		if p.TLS {
			args = append(args, "--ssl-mode=VERIFY_IDENTITY")
		} else {
			args = append(args, "--ssl-mode=DISABLED")
		}
		if t.restore {
			args = append(args, "--binary-mode", "--local-infile=0", "--batch", "--database="+p.DB)
		} else {
			args = append(args, "--quick", "--single-transaction", "--no-tablespaces", "--set-gtid-purged=OFF", "--skip-add-drop-table", "--skip-add-locks", "--skip-triggers", "--hex-blob", p.DB)
		}
	} else {
		escape := strings.NewReplacer("\\", "\\\\", ":", "\\:").Replace
		secret = strings.Join([]string{escape(p.Host), port, escape(p.DB), escape(p.User), escape(password)}, ":") + "\n"
		mode := "disable"
		if p.TLS {
			mode = "verify-full"
			env = append(env, "PGSSLROOTCERT=system")
		}
		env = append(env, "PGPASSFILE="+cred, "PGSSLMODE="+mode, "PGCONNECT_TIMEOUT=10")
		args = append(args, "--no-password", "--username="+p.User, "--dbname="+p.DB)
		if t.restore {
			args = append(args, "--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error")
		} else {
			args = append(args, "--format=custom")
		}
	}
	if e := os.WriteFile(cred, []byte(secret), 0600); e != nil {
		return nil, e
	}
	cmd := exec.CommandContext(ctx, t.Program, args...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.WaitDelay = 3 * time.Second
	return cmd, nil
}
