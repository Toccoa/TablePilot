package desktop

import (
	"errors"
	"strings"
)

// Auxiliary windows share a pool, never a session or a transaction.
func HoldWindow(s *Service, id, key string) (Connection, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	src := s.live[id]
	if src == nil || s.closed || s.removing[id] {
		return Connection{}, errors.New("请先连接数据库")
	}
	if len(s.windows) >= 8 {
		return Connection{}, errors.New("最多同时打开 8 个独立查询窗口")
	}
	if s.windows == nil {
		s.windows = map[string]string{}
	}
	s.windows[key] = id
	return Connection{Profile: src.Profile, Version: src.Version}, nil
}
func CloseWindow(s *Service, key string, release bool) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.edits {
		if strings.HasPrefix(x.tab, key+":") {
			return x.tab
		}
	}
	if release {
		delete(s.windows, key)
		for k, c := range s.caches {
			if strings.HasPrefix(c.tab, key+":") {
				s.dropCache(k)
			}
		}
		for k, j := range s.jobs {
			if strings.HasPrefix(j.tab, key+":") {
				s.removeJob(k, j)
			}
		}
	}
	return ""
}
func (s *Service) held(id string) bool {
	for _, v := range s.windows {
		if v == id {
			return true
		}
	}
	return false
}
func (s *Service) validTab(id, tab string) bool {
	if strings.HasPrefix(tab, "win-") {
		prefix, _, ok := strings.Cut(tab, ":")
		return ok && s.windows[prefix] == id
	}
	return true
}
