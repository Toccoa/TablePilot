package desktop

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"tablepilot/internal/database"
	"time"
)

type diskPage struct {
	at          int64
	size, first int
}
type resultFile struct {
	life        context.Context
	closeLife   context.CancelFunc
	extended    bool
	mu          sync.Mutex
	view        *orderedRows
	indexing    bool
	source, tab string
	f           *os.File
	seal        cipher.AEAD
	size        int64
	count       int
	pages       []diskPage
	header      database.Batch
	expiry      *time.Timer
}
type CachePage struct {
	Original int            `json:"original"`
	Data     database.Batch `json:"data"`
	Total    int            `json:"total"`
	Index    int            `json:"index"`
	Pages    int            `json:"pages"`
	Offset   int            `json:"offset"`
	Bytes    int64          `json:"bytes"`
}

func newResultFile(id, tab string) (*resultFile, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	seal, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	f, err := os.CreateTemp("", "tablepilot-result-*.tmp")
	if err != nil {
		return nil, err
	}
	life, closeLife := context.WithCancel(context.Background())
	return &resultFile{f: f, source: id, tab: tab, seal: seal, life: life, closeLife: closeLife}, nil
}
func (c *resultFile) append(b database.Batch) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.f == nil {
		return errors.New("已清理缓存")
	}
	if b.Cols != nil {
		c.header.Cols = b.Cols
		c.header.Types = b.Types
	}
	raw := b.Packed
	if raw == nil {
		var err error
		raw, err = json.Marshal(b.Rows)
		if err != nil {
			return err
		}
	}
	buf := c.seal.Seal(nil, nil, raw, nil)
	limit := int64(130 << 20)
	if c.extended {
		limit = 1030 << 20
	}
	if c.size+int64(len(buf)) > limit {
		return errors.New("已超过单个缓存文件容量上限")
	}
	n, err := c.f.Write(buf)
	if err != nil {
		return err
	}
	c.pages = append(c.pages, diskPage{c.size, n, c.count})
	c.count += len(b.Rows) + b.PackedCount
	c.size += int64(n)
	if b.Done {
		c.header.Done = true
		c.header.Clipped = b.Clipped
		c.header.Truncated = b.Truncated
		c.header.MS = b.MS
	}
	return nil
}
func (s *Service) CachePage(token string, index int) (CachePage, error) {
	defer s.workload.interactive()()
	s.mu.Lock()
	c := s.caches[token]
	s.mu.Unlock()
	var empty CachePage
	if c == nil {
		return empty, errors.New("缓存已失效，请重新执行")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.read(index)
}
func (c *resultFile) read(index int) (CachePage, error) {
	var empty CachePage
	if c.f == nil || index < 0 {
		return empty, errors.New("缓存已失效")
	}
	if c.expiry != nil {
		c.expiry.Reset(20 * time.Minute)
	}
	if c.view != nil {
		return c.selected(index)
	}
	if index >= len(c.pages) {
		return empty, errors.New("该页尚不可用")
	}
	raw, err := c.decrypt(index)
	b := c.header
	if err != nil || json.Unmarshal(raw, &b.Rows) != nil {
		return empty, errors.New("缓存内容校验失败，请清理并重新查询")
	}
	return CachePage{c.count, b, c.count, index, len(c.pages), c.pages[index].first, c.size}, nil
}
func (c *resultFile) decrypt(index int) ([]byte, error) {
	return c.decryptInto(index, nil)
}
func (c *resultFile) decryptInto(index int, buf []byte) ([]byte, error) {
	if c.f == nil || index < 0 || index >= len(c.pages) {
		return nil, errors.New("缓存已失效")
	}
	p := c.pages[index]
	if cap(buf) < p.size {
		buf = make([]byte, p.size)
	} else {
		buf = buf[:p.size]
	}
	if _, err := c.f.ReadAt(buf, p.at); err != nil {
		return nil, err
	}
	return c.seal.Open(buf[:0], nil, buf, nil)
}

// Caller holds Service.mu. The per-file lock never acquires Service.mu.
func (s *Service) dropCache(token string) {
	c := s.caches[token]
	if c == nil {
		return
	}
	delete(s.caches, token)
	c.closeLife()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.expiry != nil {
		c.expiry.Stop()
	}
	c.f.Close()
	os.Remove(c.f.Name())
	c.f = nil
	c.seal = nil
	if c.view != nil {
		c.view.file.close()
	}
	c.view = nil
}
func (s *Service) StartCached(id, tab, text string) (string, error) {
	return s.start(id, tab, text, queryOptions{large: true})
}
func (s *Service) StartExtended(id, tab, text string) (string, error) {
	return s.start(id, tab, text, queryOptions{large: true, extended: true})
}
