package app

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

const storageProof = "CandyWatch/storage/v1"
const storageMinDays = 90
const storageMaxDays = 36500
const storageMaxCopies = 365

// Serialize publication/rotation with policy changes, not with probe writes.
var storageLock sync.Mutex

type storagePolicy struct {
	Auto  bool   `json:"auto"`
	Clock string `json:"clock"`
	Keep  int    `json:"keep"`
	Days  int    `json:"days"`
}

func (p storagePolicy) valid() bool {
	t, err := time.Parse("15:04", p.Clock)
	return err == nil && t.Format("15:04") == p.Clock && p.Keep >= 1 && p.Keep <= storageMaxCopies && (p.Days == 0 || p.Days >= storageMinDays && p.Days <= storageMaxDays)
}

type storageState struct {
	Policy    storagePolicy `json:"policy"`
	Cursor    int64         `json:"cursor"`
	Removed   int64         `json:"removed"`
	LastAuto  string        `json:"lastAuto"`
	LastClean string        `json:"lastClean"`
	Failed    bool          `json:"failed"`
}

func storageRead(s *Store) (storageState, error) {
	var v storageState
	p := &v.Policy
	err := s.QueryRow(`SELECT auto,clock,keep,days,cursor,removed,last_auto,last_clean,failed FROM storage_settings WHERE id=1`).Scan(&p.Auto, &p.Clock, &p.Keep, &p.Days, &v.Cursor, &v.Removed, &v.LastAuto, &v.LastClean, &v.Failed)
	if err == nil && !p.valid() {
		err = errors.New("存储策略无效")
	}
	return v, err
}

func storageVerifyKey(s *Store) error {
	var proof []byte
	if err := s.QueryRow(`SELECT proof FROM storage_settings WHERE id=1`).Scan(&proof); err != nil {
		return err
	}
	raw, err := s.Open(nil, nil, proof, nil)
	if err != nil || string(raw) != storageProof {
		return errors.New("备份版本或 CANDY_KEY 不匹配")
	}
	return nil
}

func storageInit(s *Store) error {
	err := s.transaction(func(tx *sql.Tx) error {
		var tables int
		if err := tx.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('storage_settings','storage_rollups')`).Scan(&tables); err != nil {
			return err
		}
		constraint := `CHECK(typeof(version)='integer' AND version BETWEEN 1 AND ` + strconv.Itoa(candy.Version) + `)`
		rollups := `CREATE TABLE storage_rollups(width INTEGER NOT NULL,version INTEGER NOT NULL ` + constraint + `,
   bucket INTEGER NOT NULL,monitor TEXT NOT NULL,` + storageColumns(" NUMERIC NOT NULL") + `,
   PRIMARY KEY(width,version,bucket,monitor),CHECK(samples=passed+wrong+format+timeout+error+incomplete)) WITHOUT ROWID;`
		if tables == 2 {
			var versioned, current bool
			if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('storage_rollups') WHERE name='version'),
 instr(sql,?)>0 FROM sqlite_master WHERE type='table' AND name='storage_rollups'`, constraint).Scan(&versioned, &current); err != nil {
				return err
			}
			if current {
				return nil
			}
			// Widen the V2 constraint without replaying pruned runs or moving the cursor.
			version := "version"
			if !versioned {
				version = "1" // Unversioned buckets are all V1.
			}
			_, err := tx.Exec(`ALTER TABLE storage_rollups RENAME TO storage_rollups_old;` + rollups + `
   INSERT INTO storage_rollups SELECT width,` + version + `,bucket,monitor,` + storageColumns("") + ` FROM storage_rollups_old;
   DROP TABLE storage_rollups_old;`)
			return err
		}
		if tables != 0 {
			return errors.New("存储表不完整")
		}
		if _, err := tx.Exec(`CREATE TABLE storage_settings(
   id INTEGER PRIMARY KEY CHECK(id=1),proof BLOB NOT NULL,auto INTEGER NOT NULL DEFAULT 0,clock TEXT NOT NULL DEFAULT '03:00',
   keep INTEGER NOT NULL DEFAULT 7,days INTEGER NOT NULL DEFAULT 0,cursor INTEGER NOT NULL DEFAULT 0,
   removed INTEGER NOT NULL DEFAULT 0,last_auto TEXT NOT NULL DEFAULT '',last_clean TEXT NOT NULL DEFAULT '',failed INTEGER NOT NULL DEFAULT 0);` + rollups); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO storage_settings(id,proof) VALUES(1,?)`, s.Seal(nil, nil, []byte(storageProof), nil))
		return err
	})
	if err != nil {
		return err
	}
	if err = storageVerifyKey(s); err != nil {
		return err
	}
	_, err = storageRead(s)
	return err
}

func (a *App) storageDaily(ctx context.Context, path string, now time.Time) error {
	day := now.Format(time.DateOnly)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		storageLock.Lock()
		more, err := a.storageDailyBatch(ctx, path, now, day)
		storageLock.Unlock()
		if err != nil || !more {
			return err
		}
	}
}

func (a *App) storageDailyBatch(ctx context.Context, path string, now time.Time, day string) (bool, error) {
	s := a.store
	v, err := storageRead(s)
	if err != nil {
		return false, err
	}
	p := v.Policy
	if now.Format("15:04") < p.Clock {
		return false, nil
	}
	if p.Auto && v.LastAuto < day {
		if err = storageBackup(ctx, path, now, true, p.Keep); err != nil {
			return false, err
		}
		if _, err = s.Exec(`UPDATE storage_settings SET last_auto=? WHERE id=1`, day); err != nil {
			return false, err
		}
	}
	if p.Days == 0 || v.LastClean >= day {
		return false, nil
	}
	// A shared round may already have completed results while its peers are queued.
	live := []int64{}
	a.Lock()
	for _, queue := range a.queues {
		for _, j := range queue {
			live = append(live, j.round)
		}
	}
	a.Unlock()
	more := false
	err = s.transaction(func(tx *sql.Tx) error {
		n, e := storagePrune(tx, now.Unix()-int64(p.Days)*storageDay, live)
		if e != nil {
			return e
		}
		more = n == storageBatch
		if !more {
			_, e = tx.Exec(`UPDATE storage_settings SET last_clean=? WHERE id=1`, day)
		}
		return e
	})
	return more, err
}

func (a *App) startStorage(ctx context.Context) error {
	s := a.store
	path, err := storagePath(s)
	if err != nil {
		return err
	}
	if err = storageInit(s); err != nil {
		return err
	}
	a.wg.Add(1)
	go func() {
		defer a.wg.Done()
		tick := time.NewTicker(time.Minute)
		defer tick.Stop()
		for {
			e := storageRollup(ctx, s)
			if e == nil {
				e = a.storageDaily(ctx, path, time.Now())
			}
			if ctx.Err() != nil {
				return
			}
			if e != nil {
				log.Printf("存储维护失败: %v", e)
			}
			if _, err := s.Exec(`UPDATE storage_settings SET failed=? WHERE id=1 AND failed<>?`, e != nil, e != nil); err != nil {
				log.Print(err)
			}
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
		}
	}()
	return nil
}

func (a *App) storageStatus(width, version int, monitor string, before int64) (any, error) {
	s := a.store
	names := map[string]string{}
	a.Lock()
	for _, m := range a.cfg.Monitors {
		names[m.ID] = m.Name
	}
	a.Unlock()
	path, err := storagePath(s)
	if err != nil {
		return nil, err
	}
	file, err := storageRegular(path)
	if err != nil {
		return nil, err
	}
	var wal int64
	if f, e := storageRegular(path + "-wal"); e == nil {
		wal = f.Size()
	} else if !errors.Is(e, os.ErrNotExist) {
		return nil, e
	}
	copies, err := storageCopies(path + ".backups")
	if err != nil {
		return nil, err
	}
	v, err := storageRead(s)
	if err != nil {
		return nil, err
	}
	var pending bool
	if err = s.QueryRow(`SELECT EXISTS(SELECT 1 FROM runs WHERE id>?)`, v.Cursor).Scan(&pending); err != nil {
		return nil, err
	}
	rows, err := s.Query(`SELECT DISTINCT monitor FROM storage_rollups WHERE width=86400 AND version=? ORDER BY monitor`, version)
	if err != nil {
		return nil, err
	}
	monitors := []map[string]string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		monitors = append(monitors, map[string]string{"id": id, "name": names[id]})
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
	trend, err := storageTrend(s, width, version, monitor, before)
	if err != nil {
		return nil, err
	}
	return map[string]any{"bytes": file.Size(), "wal": wal, "copies": copies, "state": v, "trend": trend, "monitors": monitors, "pending": pending, "local": time.Now().Format("15:04 MST -0700")}, nil
}

func (a *App) storageRoutes(api *http.ServeMux) {
	s := a.store
	api.HandleFunc("GET /api/storage", func(w http.ResponseWriter, r *http.Request) {
		q, version, err := versionQuery(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		width := storageDay
		switch q.Get("width") {
		case "hour":
			width = storageHour
		case "day", "":
		default:
			http.Error(w, "汇总周期无效", 400)
			return
		}
		var before int64
		if q.Has("before") {
			before, err = strconv.ParseInt(q.Get("before"), 10, 64)
			if err != nil || before <= 0 {
				http.Error(w, "时间无效", 400)
				return
			}
		}
		data, err := a.storageStatus(width, version, q.Get("monitor"), before)
		reply(w, data, err)
	})
	api.HandleFunc("PUT /api/storage", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Auto  *bool  `json:"auto"`
			Clock string `json:"clock"`
			Keep  int    `json:"keep"`
			Days  *int   `json:"days"`
		}
		if !decode(w, r, &input) {
			return
		}
		if input.Auto == nil || input.Days == nil || !(storagePolicy{*input.Auto, input.Clock, input.Keep, *input.Days}).valid() {
			http.Error(w, "请检查时间、份数及原始记录保留天数", 400)
			return
		}
		if !storageLock.TryLock() {
			http.Error(w, "正在维护，请稍后再试", 409)
			return
		}
		defer storageLock.Unlock()
		_, err := s.Exec(`UPDATE storage_settings SET auto=?,clock=?,keep=?,days=? WHERE id=1`, *input.Auto, input.Clock, input.Keep, *input.Days)
		reply(w, err == nil, err)
	})
	api.HandleFunc("POST /api/storage/backup", func(w http.ResponseWriter, r *http.Request) {
		if !storageLock.TryLock() {
			http.Error(w, "正在维护，请稍后再试", 409)
			return
		}
		defer storageLock.Unlock()
		path, err := storagePath(s)
		if err == nil {
			err = storageBackup(r.Context(), path, time.Now(), false, 0)
		}
		reply(w, err == nil, err)
	})
}
