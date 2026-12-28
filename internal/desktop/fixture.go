package desktop

import (
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"tablepilot/internal/database"
)

// seedFixture is called only by test code and smoke builds in isolated profiles.
func seedFixture(s *Service, dir, script string) error {
	path := filepath.Join(dir, "orders.sqlite")
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		sample, e := sql.Open("sqlite", database.SQLiteURI(path, false))
		if e != nil {
			return e
		}
		defer sample.Close()
		if _, e = sample.Exec("BEGIN;" + script + "COMMIT;"); e != nil {
			return e
		}
	}
	profile := database.Profile{ID: "sample", Name: "商城示例", Kind: database.SQLite, DB: path, Env: "本地", Timeout: 30}
	data, _ := json.Marshal(profile)
	_, err := s.state.Exec("INSERT OR IGNORE INTO profiles VALUES(?,?)", profile.ID, string(data))
	return err
}
