package app

import (
	"context"
	"database/sql"
	"net/http"
	"net/url"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

// Keep integer totals until the final division, including for the editor.
type usageSample struct {
	Count     int  `json:"count"`
	Input     int  `json:"input"`
	Output    int  `json:"output"`
	Cached    *int `json:"cached"`
	Estimated int  `json:"estimated"`
}

type forecastCost struct {
	Estimated int     `json:"estimated"`
	Count     int     `json:"count"`
	USD       float64 `json:"USD"`
	CNY       float64 `json:"CNY"`
}

// Filter before LIMIT so failures and incomplete usage don't consume slots.
// current_runs follows candy.Version; monitor_time supports the reverse scan.
func recentUsage(ctx context.Context, db *sql.DB, monitor string, limit int, split, assumeUncached bool) (usageSample, error) {
	var u usageSample
	var missing int
	err := db.QueryRowContext(ctx, `SELECT count(*), coalesce(sum(inp),0), coalesce(sum(outp),0),
 sum(cached), count(*)-count(cached) FROM (
 SELECT data->>'input' AS inp, data->>'output' AS outp,
 CASE WHEN data->>'input'=0 THEN 0 ELSE data->>'cached' END AS cached
 FROM current_runs WHERE monitor=? AND data->>'status' IN ('pass','wrong','format')
 AND inp>=0 AND outp>=0 AND (cached BETWEEN 0 AND inp OR (NOT ? AND cached IS NULL))
 ORDER BY at DESC,id DESC LIMIT ?
)`, monitor, split && !assumeUncached, limit).Scan(&u.Count, &u.Input, &u.Output, &u.Cached, &missing)
	if missing > 0 {
		if split && assumeUncached {
			// SUM skips missing counts; retain the reads from all reporting samples.
			u.Estimated = missing
			if u.Cached == nil {
				u.Cached = new(int)
			}
		} else {
			u.Cached = nil
		}
	}
	return u, err
}

func (u usageSample) cost(p *Pricing) *forecastCost {
	if u.Count == 0 {
		return nil
	}
	var r Run
	r.Input, r.Output, r.Cached = &u.Input, &u.Output, u.Cached
	r.estimate(p)
	if r.Cost == nil {
		return nil
	}
	n := float64(u.Count)
	return &forecastCost{Count: u.Count, Estimated: u.Estimated, USD: *r.Cost / n, CNY: *r.CNY / n}
}

func (a *App) forecastUsage(w http.ResponseWriter, r *http.Request) {
	// The editor may have unsaved prices that change whether cache data is required.
	q, err := url.ParseQuery(r.URL.RawQuery)
	split := q.Get("split")
	if err != nil || len(q) != 1 || len(q["split"]) != 1 || (split != "true" && split != "false") {
		http.Error(w, "缓存计费参数无效", http.StatusBadRequest)
		return
	}
	id := r.PathValue("id")
	a.Lock()
	limit, m := a.cfg.ForecastSamples, a.cfg.monitor(id)
	assumeUncached := a.cfg.connection(m.Connection).AssumeUncached
	a.Unlock()
	if m.ID == "" {
		http.NotFound(w, r)
		return
	}
	var u usageSample
	err = a.store.billingReader(r.Context(), func(db *sql.DB) error {
		var err error
		u, err = recentUsage(r.Context(), db, id, limit, split == "true", assumeUncached)
		return err
	})
	reply(w, map[string]any{"version": candy.Version, "limit": limit, "usage": u}, err)
}
