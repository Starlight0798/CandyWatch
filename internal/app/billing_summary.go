package app

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/schedule"
)

type billingRow struct {
	ID         string           `json:"id"`
	Name       string           `json:"name"`
	Provider   string           `json:"provider"`
	Group      string           `json:"group"`
	Model      string           `json:"model"`
	Multiplier float64          `json:"multiplier"`
	Interval   int              `json:"interval"`
	Schedule   *schedule.Window `json:"schedule,omitempty"`
	Enabled    bool             `json:"enabled"`
	Forecast   *forecastCost    `json:"forecast,omitempty"`
	pricing    *Pricing
	billingTotals
}

type billingTotals struct {
	N           int     `json:"n"`
	Pass        int     `json:"pass"`
	Known       int     `json:"known"`
	Upper       int     `json:"upper"`
	Backfilled  int     `json:"backfilled"`
	Estimated   int     `json:"estimated"`
	Cost        float64 `json:"cost"`
	CNY         float64 `json:"cny"`
	UpperCost   float64 `json:"upperCost"`
	UpperCNY    float64 `json:"upperCny"`
	Saved       float64 `json:"saved"`
	SavedCNY    float64 `json:"savedCny"`
	SavedN      int     `json:"savedN"`
	Input       int64   `json:"input"`
	InputN      int     `json:"inputN"`
	Extra       float64 `json:"extra"`
	ExtraCNY    float64 `json:"extraCny"`
	ExtraTokens int64   `json:"extraTokens"`
	PeerN       int     `json:"peerN"`
	ExtraN      int     `json:"extraN"`
}

func billingPeriod(name string, now time.Time) (period, bool) {
	day := midnight(now)
	end := now.Unix() + 1
	switch name {
	case "today":
		return period{day.Unix(), end}, true
	case "yesterday":
		return period{day.AddDate(0, 0, -1).Unix(), day.Unix()}, true
	case "week":
		sinceMonday := (int(day.Weekday()) + 6) % 7
		return period{day.AddDate(0, 0, -sinceMonday).Unix(), end}, true
	case "month":
		return period{day.AddDate(0, 0, 1-day.Day()).Unix(), end}, true
	case "30d":
		return period{end - 30*86400, end}, true
	default:
		return period{}, false
	}
}

func (a *App) billingSummary(w http.ResponseWriter, r *http.Request) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	name := q.Get("period")
	span, ok := billingPeriod(name, time.Now())
	if err != nil || len(q) != 1 || len(q["period"]) != 1 || !ok {
		http.Error(w, "请选择有效的账单周期", http.StatusBadRequest)
		return
	}

	a.Lock()
	limit := a.cfg.ForecastSamples
	rows := make([]billingRow, len(a.cfg.Monitors))
	for i, m := range a.cfg.Monitors {
		g := a.cfg.connection(m.Connection)
		p := a.cfg.provider(g.Provider)
		rows[i] = billingRow{
			ID: m.ID, Name: m.Name, Provider: p.Name, Group: g.Name, Model: m.Model,
			pricing:    a.cfg.pricing(m, g, p),
			Multiplier: g.Multiplier, Interval: m.Interval, Schedule: m.Schedule, Enabled: m.Enabled && g.Enabled && p.Enabled,
		}
	}
	a.Unlock()

	err = a.store.loadBilling(r.Context(), span, rows, limit)
	w.Header().Set("Cache-Control", "no-store")
	reply(w, map[string]any{"period": name, "start": span.From, "end": span.To, "rows": rows, "version": candy.Version, "forecastSamples": limit}, err)
}

// UNIQUE(round,monitor) makes two reported inputs a peer match. Keep zero
// deltas in the sample count, and charge the cached part of each delta first.
// Without a cache count, only the cheaper rate is guaranteed for the excess.
const billingQuery = `WITH samples AS (
 SELECT monitor,round,data->>'model' AS model,data->>'effort' AS effort,data->>'status' AS status,
 data->>'cost' AS cost,` + cnyValue + ` AS cny,data->>'upperCost' AS upperCost,data->>'upperCny' AS upperCny,
 data->>'assumedUncached' AS estimated,data->>'backfilled' AS backfilled,data->>'input' AS inp,data->>'cached' AS cached,
 data->>'$.pricing.input' AS unit,data->>'$.pricing.cached' AS rate,data->>'$.pricing.multiplier' AS multiplier,
 data->>'$.pricing.paid' AS paid,data->>'$.pricing.credits' AS credits
 FROM current_runs WHERE at>=? AND at<? AND monitor IN (SELECT value FROM json_each(?))
), matched AS (
 SELECT monitor,status,cost,cny,upperCost,upperCny,backfilled,estimated,inp,cached,unit,rate,multiplier,
 CASE WHEN credits>0 THEN 1.0*paid/credits END AS exchange,
 CASE WHEN model IS NOT NULL AND effort IS NOT NULL AND count(inp) OVER peers>1
      THEN inp-min(inp) OVER peers END AS delta
 FROM samples WINDOW peers AS (PARTITION BY round,model,effort)
), priced AS (
 SELECT *,CASE WHEN cost IS NOT NULL AND inp IS NOT NULL THEN cached*(unit-rate)*multiplier/1e6 END AS saved,
 CASE WHEN rate IS NULL OR estimated THEN delta*unit
      WHEN cached IS NULL THEN delta*min(unit,rate)
      ELSE (delta-min(delta,cached))*unit+min(delta,cached)*rate END * multiplier/1e6 AS extra
 FROM matched
)
SELECT monitor,count(*),count(*) FILTER(WHERE status='pass'),count(cost),count(upperCost),count(*) FILTER(WHERE backfilled),count(*) FILTER(WHERE estimated),
 total(cost),total(cny) FILTER(WHERE cost IS NOT NULL),total(upperCost),total(upperCny) FILTER(WHERE upperCost IS NOT NULL),
 total(saved),total(saved*exchange),count(saved),coalesce(sum(inp),0),count(inp),
 total(extra),total(extra*exchange),coalesce(sum(delta),0),count(delta),count(extra*exchange)
 FROM priced GROUP BY monitor`

func (s *Store) loadBilling(ctx context.Context, span period, rows []billingRow, limit int) (err error) {
	if len(rows) == 0 {
		return nil
	}
	ids := make([]string, len(rows))
	byID := make(map[string]*billingRow, len(rows))
	for i := range rows {
		ids[i] = rows[i].ID
		byID[ids[i]] = &rows[i]
	}

	return s.billingReader(ctx, func(db *sql.DB) error {
		for i := range rows {
			r := &rows[i]
			if !r.Enabled || r.pricing == nil {
				continue
			}
			split := r.pricing.Cached != nil && *r.pricing.Cached != r.pricing.Input
			u, err := recentUsage(ctx, db, r.ID, limit, split, r.pricing.AssumeUncached)
			if err != nil {
				return err
			}
			r.Forecast = u.cost(r.pricing)
		}
		return billingHistory(ctx, db, span, ids, byID)
	})
}

func (s *Store) billingReader(ctx context.Context, read func(*sql.DB) error) (err error) {
	// As in timeline, keep the long scan off the engine's single connection.
	// A private in-memory database is only visible on that connection.
	var path string
	if err := s.QueryRowContext(ctx, `SELECT file FROM pragma_database_list WHERE name='main'`).Scan(&path); err != nil {
		return err
	}
	db := s.DB
	if path != "" {
		db, err = sql.Open("sqlite", strings.Replace(storageURI(path), "?mode=rw", "?mode=ro", 1))
		if err != nil {
			return err
		}
		defer func() { err = errors.Join(err, db.Close()) }()
	}
	return read(db)
}

func billingHistory(ctx context.Context, db *sql.DB, span period, ids []string, byID map[string]*billingRow) error {
	result, err := db.QueryContext(ctx, billingQuery, span.From, span.To, encoded(ids))
	if err != nil {
		return err
	}
	defer result.Close()
	for result.Next() {
		var id string
		var t billingTotals
		if err := result.Scan(&id, &t.N, &t.Pass, &t.Known, &t.Upper, &t.Backfilled, &t.Estimated,
			&t.Cost, &t.CNY, &t.UpperCost, &t.UpperCNY, &t.Saved, &t.SavedCNY, &t.SavedN,
			&t.Input, &t.InputN, &t.Extra, &t.ExtraCNY, &t.ExtraTokens, &t.PeerN, &t.ExtraN); err != nil {
			return err
		}
		byID[id].billingTotals = t
	}
	return result.Err()
}
