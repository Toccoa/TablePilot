package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"strings"
	"tablepilot/internal/database"
	"time"
)

type Version struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	At    int64  `json:"at"`
	Count int    `json:"count"`
}

const versionDDL = `CREATE TABLE IF NOT EXISTS schema_versions(
 uid TEXT PRIMARY KEY, source TEXT NOT NULL, ns TEXT NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL,
 amount INTEGER NOT NULL, payload BLOB NOT NULL, UNIQUE(source,ns,label));
 CREATE TRIGGER IF NOT EXISTS purge_versions AFTER DELETE ON profiles BEGIN DELETE FROM schema_versions WHERE source=OLD.id; END;`

func (s *Service) Versions(id, schema string) ([]Version, error) {
	if _, e := s.source(id); e != nil {
		return nil, e
	}
	rows, err := s.state.Query("SELECT uid,label,created,amount FROM schema_versions WHERE source=? AND ns=? ORDER BY created DESC,rowid DESC", id, schema)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Version{}
	for rows.Next() {
		var v Version
		if err = rows.Scan(&v.ID, &v.Name, &v.At, &v.Count); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (s *Service) ReadVersion(id, schema, key string) ([]database.Shape, error) {
	src, e := s.source(id)
	if e != nil {
		return nil, e
	}
	if key == "" {
		ctx, cancel := context.WithTimeout(context.Background(), time.Duration(src.Profile.Timeout)*time.Second)
		defer cancel()
		return src.Snapshot(ctx, schema)
	}
	var raw []byte
	e = s.state.QueryRow("SELECT payload FROM schema_versions WHERE source=? AND ns=? AND uid=?", id, schema, key).Scan(&raw)
	if e != nil {
		return nil, errors.New("版本不存在或无法读取")
	}
	var shapes []database.Shape
	if json.Unmarshal(raw, &shapes) != nil {
		return nil, errors.New("结构版本损坏")
	}
	return shapes, nil
}
func (s *Service) SaveVersion(id, schema, label string) (Version, error) {
	label = strings.TrimSpace(label)
	if label == "" || len(label) > 160 || strings.ContainsAny(label, "\r\n\x00") {
		return Version{}, errors.New("请填写单行版本名，最多 160 字节")
	}
	items, e := s.ReadVersion(id, schema, "")
	if e != nil {
		return Version{}, e
	}
	raw, e := json.Marshal(items)
	if e != nil {
		return Version{}, e
	}
	v := Version{uuid.NewString(), label, time.Now().UnixMilli(), len(items)}
	r, e := s.state.Exec(`INSERT INTO schema_versions(uid,source,ns,label,created,amount,payload)
 SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM profiles WHERE id=?) AND (SELECT COUNT(*) FROM schema_versions WHERE source=? AND ns=?)<50`, v.ID, id, schema, label, v.At, v.Count, raw, id, id, schema)
	if e != nil {
		return Version{}, errors.New("保存失败，请检查版本名是否重复或本机存储是否可用")
	}
	n, e := r.RowsAffected()
	if e != nil || n != 1 {
		return Version{}, errors.New("连接已移除或已达到每个 Schema 50 个版本的上限")
	}
	return v, nil
}
func (s *Service) DeleteVersion(id, schema, key, proof string) error {
	r, e := s.state.Exec("DELETE FROM schema_versions WHERE uid=? AND source=? AND ns=? AND label=?", key, id, schema, proof)
	if e != nil {
		return e
	}
	n, e := r.RowsAffected()
	if e != nil || n != 1 {
		return errors.New("版本名确认不匹配或版本已移除")
	}
	return nil
}
