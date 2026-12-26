package app

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

func storageFixture(t *testing.T) (*Store, string, []byte) {
	t.Helper()
	key := bytes.Repeat([]byte{7}, 32)
	path := filepath.Join(t.TempDir(), "candy 测试.db")
	s, err := open(path, key)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	if err = storageInit(s); err != nil {
		t.Fatal(err)
	}
	path, err = storagePath(s)
	if err != nil {
		t.Fatal(err)
	}
	return s, path, key
}
func storageExec(t *testing.T, s *Store, query string, args ...any) {
	t.Helper()
	if _, err := s.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}
func storageCount(t *testing.T, s *Store, want int, query string) {
	t.Helper()
	var got int
	if err := s.QueryRow(query).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("%s: got %d want %d", query, got, want)
	}
}

func TestStorageBackfillAndPrune(t *testing.T) {
	s, path, _ := storageFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 6, 1, 4, 0, 0, 0, time.UTC)
	old := now.AddDate(0, 0, -100).Unix()
	storageExec(t, s, `INSERT INTO rounds VALUES(1,?1),(2,?1),(3,?1),(4,?1),(5,?1),(6,?1)`, encoded(candy.Generate(1, 0)))
	storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) VALUES
 (1,'a',?1,'{"status":"pass","ms":2,"cost":1,"input":100,"stream":true,"ttftMs":3}'),
 (2,'a',?1,'{"status":"wrong","cost":2,"cny":null}'),
 (2,'b',?1,'{"status":"timeout"}'),
 (3,'a',?2,'{"status":"error"}')`, old, old+3600)
	if err := storageRollup(ctx, s); err != nil {
		t.Fatal(err)
	}
	if err := (&App{store: s}).storageDaily(ctx, path, now); err != nil {
		t.Fatal(err)
	}
	storageCount(t, s, 4, "SELECT count(*) FROM runs")
	if _, err := os.Stat(path + ".backups"); !os.IsNotExist(err) {
		t.Fatalf("unexpected auto backup %v", err)
	}
	storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) VALUES(4,'a',?,'{"status":"pass"}'),(5,'a',?,'{"status":"pass"}')`, old, now.Unix())
	storageExec(t, s, `UPDATE storage_settings SET days=90`)
	if err := (&App{store: s}).storageDaily(ctx, path, now); err != nil {
		t.Fatal(err)
	}
	storageCount(t, s, 3, "SELECT count(*) FROM runs WHERE id IN (3,5,6)")
	storageCount(t, s, 3, "SELECT count(*) FROM runs")
	storageCount(t, s, 4, "SELECT count(*) FROM rounds WHERE id IN (2,4,5,6)")
	storageCount(t, s, 4, "SELECT count(*) FROM rounds")
	if err := storageInit(s); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := storageRollup(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	if err := (&App{store: s}).storageDaily(ctx, path, now.AddDate(0, 0, 1)); err != nil {
		t.Fatal(err)
	}
	storageCount(t, s, 4, "SELECT removed FROM storage_settings")
	storageCount(t, s, 2, "SELECT count(*) FROM runs")
	for _, width := range []int{storageHour, storageDay} {
		trend, err := storageTrend(s, width, candy.Version, "a", now.Unix()-86400)
		if err != nil {
			t.Fatal(err)
		}
		if len(trend) != 1+storageHour/width {
			t.Fatalf("%d: %s", width, trend)
		}
		var bucket map[string]int
		if err = json.Unmarshal(trend[len(trend)-1], &bucket); err != nil {
			t.Fatal(err)
		}
		for k, n := range map[string]int{"samples": 4 - storageHour/width, "passed": 2, "wrong": 1, "usd": 3, "usdCount": 2, "cny": 1, "cnyCount": 1, "input": 100, "ttft": 3, "streams": 1} {
			if bucket[k] != n {
				t.Errorf("%s: %v", k, bucket)
			}
		}
	}
}

func TestStorageMaintenanceBatches(t *testing.T) {
	s, path, key := storageFixture(t)
	const n = storageBatch + 5
	storageExec(t, s, `WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<?)
 INSERT INTO rounds(id,question) SELECT i,? FROM seq`, n, encoded(candy.Generate(2, 0)))
	storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) SELECT id,'a',1,'{"status":"pass"}' FROM rounds`)
	storageExec(t, s, `UPDATE storage_settings SET days=90,clock='00:00'`)
	a := &App{store: s, queues: map[string][]job{"shared": {{round: 1}}}}
	ctx, cancel := context.WithCancel(context.Background())
	defer func() { cancel(); a.wg.Wait() }()
	if err := a.startStorage(ctx); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		state, err := storageRead(s)
		if err != nil {
			t.Fatal(err)
		}
		if state.LastClean != "" {
			break
		}
		if state.Failed || time.Now().After(deadline) {
			t.Fatalf("maintenance: %+v", state)
		}
		time.Sleep(10 * time.Millisecond)
	}
	storageCount(t, s, 2, `SELECT count(*) FROM runs`)
	storageCount(t, s, 1, `SELECT count(*) FROM rounds WHERE id=1`)
	storageCount(t, s, n-2, `SELECT removed FROM storage_settings`)
	storageCount(t, s, 2*n, `SELECT sum(samples) FROM storage_rollups`)
	if err := storageBackup(ctx, path, time.Now(), false, 0); err != nil {
		t.Fatal(err)
	}
	copies, err := storageCopies(path + ".backups")
	if err != nil || len(copies) != 1 {
		t.Fatal(err, copies)
	}
	restored := filepath.Join(t.TempDir(), "new.db")
	if err = restoreStorage(restored, filepath.Join(path+".backups", copies[0].Name), key); err != nil {
		t.Fatal(err)
	}
	db, err := open(restored, key)
	if err != nil {
		t.Fatal(err)
	}
	storageExec(t, db, `INSERT INTO rounds(question) VALUES(?)`, encoded(candy.Generate(3, 0)))
	storageExec(t, db, `INSERT INTO runs(round,monitor,at,data) VALUES(last_insert_rowid(),'a',1,'{"status":"pass"}')`)
	if err = storageRollup(ctx, db); err != nil {
		t.Fatal(err)
	}
	storageCount(t, db, n+1, `SELECT cursor FROM storage_settings`)
	storageCount(t, db, 2*(n+1), `SELECT sum(samples) FROM storage_rollups`)
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
}
func TestStorageFailureAtomic(t *testing.T) {
	s, _, _ := storageFixture(t)
	storageExec(t, s, `INSERT INTO rounds VALUES(1,?)`, encoded(candy.Generate(4, 0)))
	storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) VALUES(1,'a',1,'{"status":"pass"}');
 CREATE TRIGGER fail_day BEFORE INSERT ON storage_rollups WHEN new.width=86400 BEGIN SELECT raise(ABORT,'fail'); END`)
	if err := storageRollup(context.Background(), s); err == nil {
		t.Fatal("expected failure")
	}
	storageCount(t, s, 0, `SELECT cursor FROM storage_settings`)
	storageCount(t, s, 0, `SELECT count(*) FROM storage_rollups`)
}

func TestStorageInvalidVersion(t *testing.T) {
	for _, question := range []string{`{}`, `{"version":null}`, `{"version":true}`, `{"version":"3"}`, `{"version":3.0}`, `{"version":4}`} {
		t.Run(question, func(t *testing.T) {
			s, _, _ := storageFixture(t)
			storageExec(t, s, `INSERT INTO rounds VALUES(1,'{"version":1,"answer":20}'),(2,?)`, question)
			storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) VALUES(1,'a',1,'{"status":"pass"}'),(2,'a',1,'{"status":"wrong"}')`)
			if err := storageRollup(context.Background(), s); err == nil {
				t.Fatal("accepted invalid version")
			}
			storageCount(t, s, 0, `SELECT cursor FROM storage_settings`)
			storageCount(t, s, 0, `SELECT count(*) FROM storage_rollups`)
			storageCount(t, s, 2, `SELECT count(*) FROM runs`)
		})
	}
}

func TestStorageV2Migration(t *testing.T) {
	s, _, _ := storageFixture(t)
	storageExec(t, s, `DROP TABLE storage_rollups;
 CREATE TABLE storage_rollups(width INTEGER NOT NULL,version INTEGER NOT NULL CHECK(version IN (1,2)),
 bucket INTEGER NOT NULL,monitor TEXT NOT NULL,`+storageColumns(" NUMERIC NOT NULL")+`,
 PRIMARY KEY(width,version,bucket,monitor),CHECK(samples=passed+wrong+format+timeout+error+incomplete)) WITHOUT ROWID;
 INSERT INTO rounds VALUES(1,'{"version":1}'),(2,'{"version":2}');
 INSERT INTO runs(round,monitor,at,data) VALUES(1,'a',1,'{"status":"wrong","cost":7}'),(2,'a',1,'{"status":"pass","cost":2}')`)
	if err := storageRollup(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	storageExec(t, s, `DELETE FROM runs WHERE id=1; UPDATE storage_settings SET removed=1;
 INSERT INTO rounds VALUES(3,?);`, encoded(candy.Generate(1, 0)))
	storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) VALUES(3,'a',1,'{"status":"format","cost":3}')`)
	if err := storageInit(s); err != nil {
		t.Fatal(err)
	}
	storageCount(t, s, 2, `SELECT cursor FROM storage_settings WHERE removed=1`)
	if err := storageRollup(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	storageCount(t, s, 2, `SELECT count(*) FROM storage_rollups WHERE version=1 AND wrong=1 AND usd=7`)
	storageCount(t, s, 2, `SELECT count(*) FROM storage_rollups WHERE version=2 AND passed=1 AND usd=2`)
	storageCount(t, s, 2, `SELECT count(*) FROM storage_rollups WHERE version=3 AND format=1 AND usd=3`)
}

func TestStorageLegacyBackupMigration(t *testing.T) {
	s, path, key := storageFixture(t)
	ctx := context.Background()
	now := time.Date(2026, 6, 1, 4, 0, 0, 0, time.UTC)
	storageExec(t, s, `INSERT INTO rounds VALUES(1,'{"version":1,"answer":20}'),(2,'{"version":1,"answer":21}');
 INSERT INTO runs(round,monitor,at,data) VALUES(1,'a',1,'{"status":"wrong","cost":7}'),(2,'a',1,'{"status":"pass"}');
 UPDATE storage_settings SET days=90`)
	if err := storageRollup(ctx, s); err != nil {
		t.Fatal(err)
	}
	if err := (&App{store: s}).storageDaily(ctx, path, now); err != nil {
		t.Fatal(err)
	}
	// Reproduce the deployed schema with one pruned sample and one pending V1 run.
	storageExec(t, s, `ALTER TABLE storage_rollups RENAME TO versioned;
 CREATE TABLE storage_rollups(width INTEGER NOT NULL,bucket INTEGER NOT NULL,monitor TEXT NOT NULL,`+storageColumns(" NUMERIC NOT NULL")+`,
 PRIMARY KEY(width,bucket,monitor),CHECK(samples=passed+wrong+format+timeout+error+incomplete)) WITHOUT ROWID;
 INSERT INTO storage_rollups SELECT width,bucket,monitor,`+storageColumns("")+` FROM versioned;
 DROP TABLE versioned;
 INSERT INTO rounds VALUES(3,'{"version":1,"answer":22}');
 INSERT INTO runs(round,monitor,at,data) VALUES(3,'a',1,'{"status":"timeout"}')`)
	if err := storageBackup(ctx, path, now, false, 0); err != nil {
		t.Fatal(err)
	}
	copies, err := storageCopies(path + ".backups")
	if err != nil || len(copies) != 1 {
		t.Fatal(err, copies)
	}
	target := filepath.Join(t.TempDir(), "legacy.db")
	if err = restoreStorage(target, filepath.Join(path+".backups", copies[0].Name), key); err != nil {
		t.Fatal(err)
	}
	db, err := open(target, key)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	}()
	if err = storageInit(db); err != nil {
		t.Fatal(err)
	}
	storageCount(t, db, 1, `SELECT count(*) FROM storage_settings WHERE removed=1 AND days=90 AND cursor=2`)
	storageCount(t, db, 2, `SELECT count(*) FROM runs`)
	storageExec(t, db, `INSERT INTO rounds VALUES(4,?)`, encoded(candy.Generate(1, 0)))
	storageExec(t, db, `INSERT INTO runs(round,monitor,at,data) VALUES(4,'a',1,'{"status":"pass","cost":2}')`)
	if err = storageRollup(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err = storageInit(db); err != nil {
		t.Fatal(err)
	}
	storageCount(t, db, 2, `SELECT count(*) FROM storage_rollups WHERE version=1 AND samples=3 AND wrong=1 AND timeout=1 AND usd=7`)
	storageCount(t, db, 2, `SELECT count(*) FROM storage_rollups WHERE version=3 AND samples=1 AND passed=1 AND usd=2`)
	if err = storageBackup(ctx, target, now, false, 0); err != nil {
		t.Fatal(err)
	}
}

func TestStorageBackupRestore(t *testing.T) {
	s, path, key := storageFixture(t)
	now := time.Date(2026, 6, 1, 3, 0, 0, 0, time.FixedZone("test", 8*3600))
	ctx := context.Background()
	storageExec(t, s, `INSERT INTO events(data) VALUES('{"message":"not-public"}')`)
	if err := storageBackup(ctx, path, now, false, 0); err != nil {
		t.Fatal(err)
	}
	storageExec(t, s, `UPDATE storage_settings SET auto=1,keep=2`)
	for _, at := range []time.Time{now.Add(-time.Minute), now, now.Add(time.Minute), now.AddDate(0, 0, 1), now.AddDate(0, 0, 2)} {
		if err := (&App{store: s}).storageDaily(ctx, path, at); err != nil {
			t.Fatal(err)
		}
	}
	copies, err := storageCopies(path + ".backups")
	if err != nil {
		t.Fatal(err)
	}
	if len(copies) != 3 || copies[2].Auto || copies[1].At != now.AddDate(0, 0, 1).Unix() {
		t.Fatal(copies)
	}
	backup := filepath.Join(path+".backups", copies[2].Name)
	if err := restoreStorage(path, backup, key); err == nil {
		t.Fatal("accepted live WAL target")
	}
	target := filepath.Join(t.TempDir(), "restored.db")
	if err := os.WriteFile(target, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := restoreStorage(target, backup, make([]byte, 32)); err == nil {
		t.Fatal("accepted wrong key")
	}
	if b, err := os.ReadFile(target); err != nil || string(b) != "original" {
		t.Fatal("changed target", err)
	}
	if err := restoreStorage(target, backup, key); err != nil {
		t.Fatal(err)
	}
	restored, err := open(target, key)
	if err != nil {
		t.Fatal(err)
	}
	storageCount(t, restored, 1, `SELECT count(*) FROM events WHERE data->>'message'='not-public'`)
	storageCount(t, restored, 0, `SELECT auto FROM storage_settings`)
	if err := restored.Close(); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(t.TempDir(), "other.db")
	db, err := sql.Open("sqlite", other)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TABLE unrelated(x)`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	if err = restoreStorage(target, other, key); err == nil {
		t.Fatal("accepted unrelated SQLite")
	}
}

func TestStorageAPI(t *testing.T) {
	s, path, _ := storageFixture(t)
	a := &App{store: s}
	api := http.NewServeMux()
	a.storageRoutes(api)
	request := func(method, url, body string, code int) string {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, url, strings.NewReader(body))
		r.Header.Set("X-CandyWatch", "1")
		api.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s: %d %s", url, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	for _, invalid := range []string{`{}`, `{"auto":true,"clock":"03:00","keep":7,"days":89}`, `{"auto":true,"clock":"24:00","keep":7,"days":0}`, `{"auto":false,"clock":"03:00","keep":0,"days":90}`} {
		request("PUT", "/api/storage", invalid, 400)
	}
	for _, version := range []string{"", "0", "4", "02", "03", "+3", "x", "%zz", "1&version=2"} {
		request("GET", "/api/storage?version="+version, "", 400)
	}
	storageExec(t, s, `INSERT INTO rounds VALUES(1,'{"version":1,"answer":20}'),(2,?),(3,'{"version":2,"answer":21}')`, encoded(candy.Generate(1, 0)))
	storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) VALUES
 (1,'a',1,'{"status":"wrong"}'),(1,'old',1,'{"status":"wrong"}'),(2,'a',1,'{"status":"pass"}'),(3,'a',1,'{"status":"timeout"}')`)
	if err := storageRollup(context.Background(), s); err != nil {
		t.Fatal(err)
	}
	for _, width := range []string{"hour", "day"} {
		url := "/api/storage?width=" + width
		for _, suffix := range []string{"", "&version=3"} {
			body := request("GET", url+suffix, "", 200)
			if !strings.Contains(body, `"samples":1`) || !strings.Contains(body, `"passed":1`) || strings.Contains(body, `"old"`) {
				t.Fatal(body)
			}
		}
		if body := request("GET", url+"&version=2", "", 200); !strings.Contains(body, `"samples":1`) || !strings.Contains(body, `"timeout":1`) {
			t.Fatal(body)
		}
		if body := request("GET", url+"&version=1", "", 200); !strings.Contains(body, `"samples":2`) || !strings.Contains(body, `"wrong":2`) || !strings.Contains(body, `"old"`) {
			t.Fatal(body)
		}
	}
	request("POST", "/api/storage/backup", "", 200)
	body := request("GET", "/api/storage?width=hour", "", 200)
	if strings.Contains(body, path) || strings.Contains(body, "proof") || !strings.Contains(body, `"clock":"03:00"`) || !strings.Contains(body, "manual-") {
		t.Fatal(body)
	}
	request("PUT", "/api/storage", `{"auto":true,"clock":"12:00","keep":3,"days":90}`, 200)
	state, err := storageRead(s)
	if err != nil || state.Policy != (storagePolicy{true, "12:00", 3, 90}) {
		t.Fatal(state, err)
	}
}
