//go:build smoke

package desktop

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"tablepilot/internal/backuptrace"
	"tablepilot/internal/database"
	"time"
)

// Replace only the system file choosers. Exercise the real stream and storage code.
func init() {
	if os.Getenv("TABLEPILOT_SMOKE_STAGE") == "explorer" {
		sampleSQL += "CREATE VIEW daily_sales AS SELECT date(created_at) AS day, sum(amount) revenue FROM paid_orders GROUP BY 1;CREATE VIEW vip_sales AS SELECT o.amount,c.name FROM paid_orders o JOIN customers c ON o.customer_id=c.id;CREATE VIEW region_report AS SELECT name,sum(amount) AS total FROM vip_sales GROUP BY name;"
	}
	var fixture, bundle string
	chooseBundle = func() (string, error) { return bundle, nil }
	chooseSQL = func() (string, error) {
		if fixture == "" {
			dir, e := os.MkdirTemp("", "tp-sql-*")
			if e != nil {
				return "", e
			}
			if os.Getenv("TABLEPILOT_SMOKE_STAGE") == "harbor" {
				if err := os.WriteFile(filepath.Join(dir, "Revenue.sql"), []byte("SELECT r.product, r.amount FROM orders r\nWHERE r.amount > 0 ORDER BY r.amount"), 0600); err != nil {
					return "", err
				}
			}
			fixture = filepath.Join(dir, "Analytics.sql")
			return fixture, os.WriteFile(fixture, []byte("SELECT 999 AS file_example"), 0600)
		}
		return fixture, nil
	}
	chooseProject = func() (string, error) { p, err := chooseSQL(); return filepath.Dir(p), err }
	authorizeRoot = chooseProject
	chooseCopies = func() (string, error) { return os.MkdirTemp("", "tp-batch-") }
	chooseInput = func() (string, error) {
		f, e := os.CreateTemp("", "tp-smoke-*.csv")
		if e != nil {
			return "", e
		}
		defer f.Close()
		var data strings.Builder
		data.WriteString("id,label\n")
		for i := 1; i <= 620; i++ {
			fmt.Fprintf(&data, "%d,entry-%d\n", i, i)
		}
		_, e = f.WriteString(data.String())
		return f.Name(), e
	}
	chooseOutput = func(format, ext string) (string, error) {
		if os.Getenv("TABLEPILOT_SMOKE_STAGE") == "mixed" {
			return filepath.Join(os.Getenv("TP_MIXED_DIR"), "export"+ext), nil
		}
		if os.Getenv("TABLEPILOT_SMOKE_STAGE") == "machine" && os.Getenv("TP_MACHINE_OUT") != "" {
			return filepath.Join(os.Getenv("TP_MACHINE_OUT"), "export"+ext), nil
		}
		dir, e := os.MkdirTemp("", "tp-export-*")
		if ext == ".json" {
			bundle = filepath.Join(dir, "result.json")
		}
		path := filepath.Join(dir, "result"+ext)
		if ext == ".sqlite" {
			pickDrill = func(*Service) (string, error) { return path, nil }
		}
		return path, e
	}
}

// The smoke binary can share an isolated rehearsal fixture with both views.
func SmokeWorkload(s *Service) []int {
	s.workload.init()
	return []int{int(s.workload.foreground.Load()), len(s.workload.bulk.slot), len(s.workload.maintenance.slot)}
}

func SmokeBackup(ctx context.Context, s *Service, input, output string) error {
	opened := backuptrace.Measure(ctx, "openSource")
	src, err := s.open(ctx, database.Profile{Kind: database.SQLite, Name: "SQLite 样例", DB: input, Timeout: 10}, "")
	opened()
	if err != nil {
		return err
	}
	defer src.Close()
	return s.backupSQLiteContext(ctx, src, "SQLite 备份", output)
}

func SmokeRecentForegroundRestore(s *Service) bool {
	s.workload.mu.Lock()
	defer s.workload.mu.Unlock()
	return time.Now().Before(s.workload.favorUntil)
}
