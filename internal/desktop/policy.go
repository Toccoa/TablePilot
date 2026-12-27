package desktop

import (
	"errors"
	"github.com/google/uuid"
	"github.com/zalando/go-keyring"
	"os"
	"path/filepath"
	"time"
)

const backupDDL = `CREATE TABLE IF NOT EXISTS native_checks(digest TEXT,kind TEXT,manifest TEXT,PRIMARY KEY(digest,kind));
CREATE TABLE IF NOT EXISTS backup_policy(id TEXT PRIMARY KEY,generation TEXT,background INTEGER,keep INTEGER);
CREATE TABLE IF NOT EXISTS automatic_files(generation TEXT,path TEXT PRIMARY KEY,digest TEXT);
CREATE TRIGGER IF NOT EXISTS clear_backup_policy AFTER DELETE ON schedules BEGIN
 DELETE FROM automatic_files WHERE generation=(SELECT generation FROM backup_policy WHERE id=OLD.id);
 DELETE FROM backup_policy WHERE id=OLD.id;
END;`

func (s *Service) ConfigurePlan(id, proof string, background bool, keep int) error {
	p, e := s.profile(id)
	if e != nil || p.Name != proof || !p.Remember || !(keep == 0 || keep == 3 || keep == 7 || keep == 14 || keep == 30) {
		return errors.New("请确认连接名、系统凭据和保留数量")
	}
	res, e := s.state.Exec(`INSERT INTO backup_policy SELECT id,?,?,? FROM schedules WHERE id=? ON CONFLICT(id) DO UPDATE SET background=excluded.background,keep=excluded.keep`, uuid.NewString(), background, keep, id)
	if e != nil {
		return e
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return errors.New("计划已移除")
	}
	return nil
}

// RunBackupTick never creates a profile store or opens the desktop UI.
func RunBackupTick(dir string) error {
	if _, e := os.Stat(filepath.Join(dir, "profiles.sqlite")); e != nil {
		return e
	}
	s, e := newService(dir, true)
	if e != nil {
		return e
	}
	defer Shutdown(s)
	s.dueBackups(time.Now(), keyring.Get)
	s.workers.Wait()
	return nil
}

// Only registered scheduled files enter the archive. Keep the original digest valid for recovery.
func (s *Service) retain(id, generation, path, digest string) error {
	var keep int
	if s.state.QueryRow("SELECT keep FROM backup_policy WHERE id=? AND generation=?", id, generation).Scan(&keep) != nil {
		return nil
	}
	if _, e := s.state.Exec("INSERT INTO automatic_files VALUES(?,?,?)", generation, path, digest); e != nil {
		return e
	}
	if keep <= 0 {
		return nil
	}
	rows, e := s.state.Query("SELECT path,digest FROM automatic_files WHERE generation=? ORDER BY rowid DESC LIMIT -1 OFFSET ?", generation, keep)
	if e != nil {
		return e
	}
	var old [][2]string
	for rows.Next() {
		var v [2]string
		if e = rows.Scan(&v[0], &v[1]); e != nil {
			rows.Close()
			return e
		}
		old = append(old, v)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		return e
	}
	dir := filepath.Dir(path)
	for _, v := range old {
		if filepath.Dir(v[0]) != dir || v[0] == path {
			continue
		}
		var n int
		if s.state.QueryRow("SELECT count(*) FROM backup_policy WHERE id=? AND generation=? AND keep=?", id, generation, keep).Scan(&n) != nil || n != 1 {
			return nil
		}
		if !archiveBackup(v[0], v[1]) {
			continue
		}
		if _, e = s.state.Exec("DELETE FROM automatic_files WHERE generation=? AND path=?", generation, v[0]); e != nil {
			return e
		}
	}
	return nil
}

func archiveBackup(path, digest string) bool {
	dir := filepath.Dir(path)
	if real, e := filepath.EvalSymlinks(dir); e != nil || real != dir {
		return false
	}
	f, e := os.Lstat(path)
	if e != nil || !f.Mode().IsRegular() {
		return false
	}
	h, e := fingerprint(path)
	if e != nil || h != digest {
		return false
	}
	archive := filepath.Join(dir, "TablePilot-Archive")
	if e = os.Mkdir(archive, 0700); e != nil && !os.IsExist(e) {
		return false
	}
	if st, e := os.Lstat(archive); e != nil || !st.IsDir() {
		return false
	}
	dest := filepath.Join(archive, filepath.Base(path))
	if e = os.Link(path, dest); e != nil {
		return false
	}
	a, e := os.Lstat(dest)
	if e != nil || !os.SameFile(f, a) {
		return false
	}
	b, e := os.Lstat(path)
	if e != nil || !os.SameFile(a, b) || !f.ModTime().Equal(b.ModTime()) || f.Size() != b.Size() {
		return false
	}
	return os.Remove(path) == nil
}
