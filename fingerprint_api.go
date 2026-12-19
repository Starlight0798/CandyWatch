package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
)

func (s *Store) initFingerprint() error {
	_, err := s.Exec(`CREATE TABLE IF NOT EXISTS fingerprint_settings(
 id INTEGER PRIMARY KEY CHECK(id=1), history INTEGER NOT NULL CHECK(history BETWEEN 3 AND 300),
 recent INTEGER NOT NULL CHECK(recent BETWEEN 2 AND 100), consecutive INTEGER NOT NULL CHECK(consecutive BETWEEN 1 AND 20),
 external INTEGER NOT NULL CHECK(external IN (0,1)));
 INSERT INTO fingerprint_settings VALUES(1,30,10,3,0) ON CONFLICT(id) DO NOTHING`)
	return err
}

func readFingerprintSettings(tx *sql.Tx) (fingerprintSettings, error) {
	var s fingerprintSettings
	err := tx.QueryRow(`SELECT history,recent,consecutive,external FROM fingerprint_settings WHERE id=1`).Scan(&s.History, &s.Recent, &s.Consecutive, &s.External)
	return s, err
}

// Use run IDs for observation order, including multiple results in one second.
func fingerprintRows(ctx context.Context, tx *sql.Tx, monitor string, span period, before int64, limit int, judged bool) ([]Run, error) {
	q := `SELECT id,data FROM current_runs WHERE monitor=?`
	args := []any{monitor}
	if before > 0 {
		q += ` AND id<?`
		args = append(args, before)
	}
	if span.To != 0 {
		q += ` AND at>=? AND at<?`
		args = append(args, span.From, span.To)
	}
	if judged {
		q += ` AND data->>'status' IN ('pass','wrong','format')`
	}
	q += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	runs := make([]Run, 0, limit)
	for rows.Next() {
		var data []byte
		var id int64
		var r Run
		if err := rows.Scan(&id, &data); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(data, &r); err != nil {
			return nil, err
		}
		r.ID = id
		r.Text = ""
		r.Error = ""
		r.Question = nil
		r.Pricing = nil
		runs = append(runs, r)
	}
	return runs, rows.Err()
}

// One extra window distinguishes crossing the threshold from staying above it.
func fingerprintContext(ctx context.Context, tx *sql.Tx, monitor string, span period, before int64, s fingerprintSettings) (fingerprintTracker, error) {
	t := fingerprintTracker{settings: s}
	prior, err := fingerprintRows(ctx, tx, monitor, span, before, s.size()+s.Consecutive-1, true)
	if err != nil {
		return t, err
	}
	for _, r := range slices.Backward(prior) {
		t.add(r)
	}
	return t, nil
}

func (a *App) observeFingerprint(tx *sql.Tx, m Monitor, r Run) ([]Event, error) {
	if r.Status != "pass" && r.Status != "wrong" && r.Status != "format" {
		return nil, nil
	}
	s, err := readFingerprintSettings(tx)
	if err != nil || !s.External {
		return nil, err
	}
	var current bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM current_runs WHERE id=?)`, r.ID).Scan(&current); err != nil || !current {
		return nil, err
	}
	t, err := fingerprintContext(context.Background(), tx, m.ID, period{}, r.ID, s)
	if err != nil {
		return nil, err
	}
	change := t.add(r)
	if change == "" {
		return nil, nil
	}
	return []Event{{At: r.At, Monitor: m.ID, Name: m.Name, Message: fmt.Sprintf("连续 %d 次检测到%s（历史 %d 次 / 近期 %d 次），请核对上游配置与路由。", s.Consecutive, change, s.History, s.Recent)}}, nil
}

type fingerprintChange struct {
	ID      int64  `json:"id"`
	At      int64  `json:"at"`
	Message string `json:"message"`
}

type fingerprintPage struct {
	Settings   fingerprintSettings   `json:"settings"`
	Comparison fingerprintComparison `json:"comparison"`
	Changes    []fingerprintChange   `json:"changes"`
	Rows       []Run                 `json:"rows"`
	More       bool                  `json:"more"`
}

func (a *App) fingerprintRoutes(api *http.ServeMux) {
	api.HandleFunc("PUT /api/fingerprint/settings", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			History, Recent, Consecutive int
			External                     *bool
		}
		if !decode(w, r, &input) {
			return
		}
		if input.History < 3 || input.History > 300 || input.Recent < 2 || input.Recent > 100 || input.Consecutive < 1 || input.Consecutive > 20 || input.External == nil {
			http.Error(w, "请设置历史 3–300 次、近期 2–100 次、连续异常 1–20 次及通知开关", 400)
			return
		}
		s := fingerprintSettings{input.History, input.Recent, input.Consecutive, *input.External}
		a.Lock()
		err := a.store.QueryRow(`UPDATE fingerprint_settings SET history=?,recent=?,consecutive=?,external=? WHERE id=1 RETURNING external`, s.History, s.Recent, s.Consecutive, s.External).Scan(&s.External)
		a.Unlock()
		reply(w, s, err)
	})
	api.HandleFunc("GET /api/fingerprint", func(w http.ResponseWriter, r *http.Request) {
		span, ok := parsePeriod(w, r)
		if !ok {
			return
		}
		q := r.URL.Query()
		monitor := q.Get("monitor")
		a.Lock()
		known := a.cfg.monitor(monitor).ID != ""
		a.Unlock()
		if !known || len(q["monitor"]) != 1 || span.To == 0 {
			http.Error(w, "请选择监控项和时间范围", 400)
			return
		}
		var before int64
		if q.Has("before") {
			var err error
			before, err = strconv.ParseInt(q.Get("before"), 10, 64)
			if err != nil || before <= 0 || len(q["before"]) != 1 {
				http.Error(w, "无效游标", 400)
				return
			}
		}
		const pageSize = 200
		page := fingerprintPage{Changes: []fingerprintChange{}}
		var tracker fingerprintTracker
		err := a.store.transaction(func(tx *sql.Tx) error {
			var err error
			page.Settings, err = readFingerprintSettings(tx)
			if err != nil {
				return err
			}
			page.Rows, err = fingerprintRows(r.Context(), tx, monitor, span, before, pageSize+1, false)
			if err != nil || len(page.Rows) == 0 {
				return err
			}
			if len(page.Rows) > pageSize {
				page.More = true
				page.Rows = page.Rows[:pageSize]
			}
			tracker, err = fingerprintContext(r.Context(), tx, monitor, span, page.Rows[len(page.Rows)-1].ID, page.Settings)
			return err
		})
		if err != nil {
			reply(w, nil, err)
			return
		}
		for _, row := range slices.Backward(page.Rows) {
			if message := tracker.add(row); message != "" {
				page.Changes = append(page.Changes, fingerprintChange{row.ID, row.At, message})
			}
		}
		slices.Reverse(page.Changes)
		page.Comparison = tracker.current
		reply(w, page, nil)
	})
}
