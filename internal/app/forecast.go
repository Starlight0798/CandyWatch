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
	Count  int  `json:"count"`
	Input  int  `json:"input"`
	Output int  `json:"output"`
	Cached *int `json:"cached"`
}

type forecastCost struct {
	Count int     `json:"count"`
	USD   float64 `json:"USD"`
	CNY   float64 `json:"CNY"`
}

// Filter before LIMIT so failures and incomplete usage don't consume slots.
// current_runs follows candy.Version; monitor_time supports the reverse scan.
func recentUsage(ctx context.Context, db *sql.DB, monitor string, limit int, split bool) (usageSample, error) {
	var u usageSample
	err := db.QueryRowContext(ctx, `SELECT count(*), coalesce(sum(inp),0), coalesce(sum(outp),0),
 CASE WHEN count(cached)=count(*) THEN sum(cached) END FROM (
 SELECT data->>'input' AS inp, data->>'output' AS outp,
 CASE WHEN data->>'input'=0 THEN 0 ELSE data->>'cached' END AS cached
 FROM current_runs WHERE monitor=? AND data->>'status' IN ('pass','wrong','format')
 AND inp>=0 AND outp>=0 AND (cached BETWEEN 0 AND inp OR (NOT ? AND cached IS NULL))
 ORDER BY at DESC,id DESC LIMIT ?
)`, monitor, split, limit).Scan(&u.Count, &u.Input, &u.Output, &u.Cached)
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
	return &forecastCost{Count: u.Count, USD: *r.Cost / n, CNY: *r.CNY / n}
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
	a.Unlock()
	if m.ID == "" {
		http.NotFound(w, r)
		return
	}
	var u usageSample
	err = a.store.billingReader(r.Context(), func(db *sql.DB) error {
		var err error
		u, err = recentUsage(r.Context(), db, id, limit, split == "true")
		return err
	})
	reply(w, map[string]any{"version": candy.Version, "limit": limit, "usage": u}, err)
}
