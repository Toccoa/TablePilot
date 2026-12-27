package desktop

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"tablepilot/internal/database"
)

var chooseInput = func() (string, error) {
	return application.Get().Dialog.OpenFile().SetTitle("选择大文件 · CSV / TSV").CanChooseFiles(true).AddFilter("CSV / TSV", "*.csv;*.tsv").PromptForSingleSelection()
}
var chooseOutput = func(format, ext string) (string, error) {
	return application.Get().Dialog.SaveFile().SetFilename("TablePilot-"+time.Now().Format("20060102-150405")+ext).AddFilter(format, "*"+ext).PromptForSingleSelection()
}

type Transfer struct {
	Token   string                `json:"token"`
	File    string                `json:"file"`
	Columns []database.EditColumn `json:"columns"`
}
type CSVReview struct {
	ID     string             `json:"id"`
	SQL    string             `json:"sql"`
	Rows   int                `json:"rows"`
	Sample database.CSVSample `json:"sample"`
}
type transferJob struct {
	Transfer
	source                      *database.Source
	schema, table, path, review string
	info                        os.FileInfo
	plan                        database.CSVPlan
	expires, expiresReview      time.Time
	cancel                      context.CancelFunc
	progress                    atomic.Int64
	closing                     bool
}

func (s *Service) PickStream(id, schema, table string) (Transfer, error) {
	path, err := chooseInput()

	if err != nil || path == "" {
		return Transfer{}, err
	}
	return s.openStream(id, schema, table, path)
}
func (s *Service) openStream(id, schema, table, path string) (Transfer, error) {
	src, err := s.source(id)
	if err != nil {
		return Transfer{}, err
	}
	if src.Profile.Env == "生产" && !src.Profile.AllowProduction {
		return Transfer{}, errors.New("生产连接未允许写入")
	}
	st, err := os.Stat(path)
	if err != nil || !st.Mode().IsRegular() {
		return Transfer{}, errors.New("请选择普通 CSV 文件")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cols, err := src.ImportColumns(ctx, schema, table)
	if err != nil {
		return Transfer{}, err
	}
	j := &transferJob{Transfer: Transfer{Token: uuid.NewString(), File: filepath.Base(path), Columns: cols}, source: src, schema: schema, table: table, path: path, info: st}
	return s.addTransfer(j)
}
func (s *Service) NewExport(id string) (Transfer, error) {
	src, err := s.source(id)
	if err != nil {
		return Transfer{}, err
	}
	return s.addTransfer(&transferJob{Transfer: Transfer{Token: uuid.NewString()}, source: src})
}
func (s *Service) addTransfer(j *transferJob) (Transfer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.live[j.source.Profile.ID] != j.source {
		return Transfer{}, errors.New("连接已变化")
	}
	if s.transfers == nil {
		s.transfers = map[string]*transferJob{}
	}
	for k, v := range s.transfers {
		if v.cancel == nil && time.Now().After(v.expires) {
			delete(s.transfers, k)
		}
	}
	if len(s.transfers) >= 12 {
		return Transfer{}, errors.New("传输任务过多，请先关闭其他任务")
	}
	j.expires = time.Now().Add(30 * time.Minute)
	s.transfers[j.Token] = j
	return j.Transfer, nil
}
func (s *Service) runTransfer(token string, importing bool, run func(context.Context, *transferJob) error) error {
	s.mu.Lock()
	j := s.transfers[token]
	if s.closed || j == nil || j.cancel != nil || time.Now().After(j.expires) || s.live[j.source.Profile.ID] != j.source || importing != (j.path != "") {
		s.mu.Unlock()
		return errors.New("传输任务忙或已过期，请重新选择文件")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	j.cancel = cancel
	j.progress.Store(0)
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		j.cancel = nil
		if j.closing {
			delete(s.transfers, token)
		} else {
			j.expires = time.Now().Add(30 * time.Minute)
		}
		s.mu.Unlock()
	}()
	return run(ctx, j)
}
func (s *Service) TransferProgress(token string) int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if j := s.transfers[token]; j != nil {
		return j.progress.Load()
	}
	return 0
}
func (s *Service) CloseTransfer(token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if j := s.transfers[token]; j != nil {
		if j.cancel != nil {
			j.closing = true
			j.cancel()
		} else {
			delete(s.transfers, token)
		}
	}
}
func (j *transferJob) count(n int) { j.progress.Store(int64(n)) }
func (j *transferJob) open() (*os.File, error) {
	info, err := os.Stat(j.path)
	if err != nil || !os.SameFile(j.info, info) || info.Size() != j.info.Size() || !info.ModTime().Equal(j.info.ModTime()) {
		return nil, errors.New("源文件已替换或修改，请重新选择")
	}
	f, err := os.Open(j.path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil || !os.SameFile(j.info, st) {
		f.Close()
		return nil, errors.New("文件已变化")
	}
	return f, nil
}
func (s *Service) SampleStream(token string, o database.CSVOptions) (sample database.CSVSample, err error) {
	err = s.runTransfer(token, true, func(ctx context.Context, j *transferJob) error {
		j.review = ""
		f, e := j.open()
		if e != nil {
			return e
		}
		defer f.Close()
		sample, e = database.ReadSample(ctx, f, o)
		return e
	})
	return
}
func (s *Service) ReviewStream(token string, o database.CSVOptions) (v CSVReview, err error) {
	err = s.runTransfer(token, true, func(ctx context.Context, j *transferJob) error {
		release, err := s.workload.acquire(ctx, &s.workload.bulk)
		if err != nil {
			return err
		}
		defer release()
		j.review = ""
		f, e := j.open()
		if e != nil {
			return e
		}
		defer f.Close()
		plan, e := j.source.PrepareCSV(ctx, j.schema, j.table, f, o, j.Columns, j.count)
		if e != nil {
			return e
		}
		j.plan = plan
		j.review = uuid.NewString()
		j.expiresReview = time.Now().Add(2 * time.Minute)
		v = CSVReview{j.review, plan.SQL, plan.Rows, plan.Sample}
		return nil
	})
	return
}
func (s *Service) ApplyStream(token, review, table, prod string) error {
	return s.runTransfer(token, true, func(ctx context.Context, j *transferJob) error {
		release, err := s.workload.acquire(ctx, &s.workload.bulk)
		if err != nil {
			return err
		}
		defer release()
		p := j.source.Profile
		if review == "" || j.review != review || time.Now().After(j.expiresReview) || table != j.table || p.Env == "生产" && (!p.AllowProduction || prod != p.Name) {
			return errors.New("请重新预览并确认表名和生产连接名")
		}
		j.review = ""
		f, e := j.open()
		if e != nil {
			return e
		}
		defer f.Close()
		x := &editSession{exclusive: true, id: p.ID, editor: j.source.Console(), token: token, tab: token}
		x.mu.Lock()
		defer x.mu.Unlock()
		if e = s.register(x, j.source); e != nil {
			return e
		}
		defer s.forget(x)
		return j.plan.Apply(ctx, f, j.count)
	})
}
func (s *Service) ExportStream(token string, spec database.ExportSpec) (n int, err error) {
	err = s.runTransfer(token, false, func(ctx context.Context, j *transferJob) error {
		if spec.Format != "CSV" && spec.Format != "JSON" {
			return errors.New("不支持此格式")
		}
		ext := "." + strings.ToLower(spec.Format)
		path, e := chooseOutput(spec.Format, ext)
		if e != nil {
			return e
		}
		if path == "" {
			n = -1
			return nil
		}
		if !strings.EqualFold(filepath.Ext(path), ext) {
			return errors.New("文件扩展名应为 " + ext)
		}
		release, err := s.workload.acquire(ctx, &s.workload.bulk)
		if err != nil {
			return err
		}
		defer release()
		return publishFile(ctx, path, func(w io.Writer) error {
			n, e = j.source.Export(ctx, spec, w, j.count)
			return e
		})
	})
	return
}

// Publish only a fully flushed file. Link is atomic and refuses existing names.
func publishFile(ctx context.Context, path string, write func(io.Writer) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return errors.New("请指定新的文件名，已有文件不会被覆盖")
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".tablepilot-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	out := bufio.NewWriterSize(f, 128<<10)
	if err = write(out); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = out.Flush(); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	return os.Link(f.Name(), path)
}
