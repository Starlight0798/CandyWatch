package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

type timelineQuery struct {
	limit, hours, buckets int
}

func parseTimeline(mode string, q url.Values) (timelineQuery, bool) {
	counts := map[string]int{"24": 24, "48": 48, "100": 100}
	if limit, ok := counts[mode]; ok {
		return timelineQuery{limit: limit}, !q.Has("buckets")
	}
	hours, ok := map[string]int{"1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720}[mode]
	if !ok {
		return timelineQuery{}, false
	}
	buckets := 24
	if q.Has("buckets") {
		buckets, ok = counts[q.Get("buckets")]
		if !ok || len(q["buckets"]) != 1 {
			return timelineQuery{}, false
		}
	}
	return timelineQuery{hours: hours, buckets: buckets}, true
}

type timelineSample struct {
	ID        int64     `json:"id"`
	At        int64     `json:"at"`
	Round     int64     `json:"round"`
	Status    string    `json:"status"`
	MS        int64     `json:"ms"`
	HTTP      int       `json:"http"`
	TTFTMS    *int64    `json:"ttftMs,omitempty"`
	Reasoning *int      `json:"reasoning"`
	Output    *int      `json:"output"`
	CNY       *float64  `json:"cny,omitempty"`
	UpperCNY  *float64  `json:"upperCny,omitempty"`
	Answer    int       `json:"answer"`
	Text      string    `json:"text"`
	Overhead  *Overhead `json:"overhead,omitempty"`
}

type timelineBucket struct {
	From       int64           `json:"from"`
	To         int64           `json:"to"`
	Pass       int             `json:"pass"`
	Wrong      int             `json:"wrong"`
	Format     int             `json:"format"`
	Error      int             `json:"error"`
	Incomplete int             `json:"incomplete"`
	Timeout    int             `json:"timeout"`
	Latest     *timelineSample `json:"latest,omitempty"`
}

type timelineLine struct {
	Samples []timelineSample `json:"samples"`
	Buckets []timelineBucket `json:"buckets"`
}

func (a *App) timelineRoutes(api *http.ServeMux) {
	api.HandleFunc("GET /api/timeline", func(w http.ResponseWriter, r *http.Request) {
		q, err := url.ParseQuery(r.URL.RawQuery)
		for key, values := range q {
			if len(values) != 1 || (key != "mode" && key != "to" && key != "monitor" && key != "buckets") {
				http.Error(w, "无效时间线参数", 400)
				return
			}
		}
		const maxUnixSeconds = 253402300799 // Same upper bound as period.valid.
		to, parseErr := strconv.ParseUint(q.Get("to"), 10, 63)
		if err != nil || parseErr != nil || to == 0 || to > maxUnixSeconds {
			http.Error(w, "无效时间线参数", 400)
			return
		}
		query, ok := parseTimeline(q.Get("mode"), q)
		if !ok {
			http.Error(w, "无效时间线模式", 400)
			return
		}
		a.Lock()
		cfg := a.cfg
		a.Unlock()
		monitors := cfg.Monitors
		if q.Has("monitor") {
			m := cfg.monitor(q.Get("monitor"))
			if m.ID == "" {
				http.Error(w, "无效监控项", 400)
				return
			}
			monitors = []Monitor{m}
		}
		lines, err := a.store.timeline(r.Context(), monitors, int64(to), query)
		reply(w, map[string]any{"lines": lines}, err)
	})
	api.HandleFunc("GET /api/run/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseUint(r.PathValue("id"), 10, 63)
		if err != nil || id == 0 || r.URL.RawQuery != "" {
			http.Error(w, "无效检测记录参数", 400)
			return
		}
		var data, question []byte
		err = a.store.QueryRowContext(r.Context(), `SELECT r.data,q.question FROM runs r LEFT JOIN rounds q ON q.id=r.round WHERE r.id=?`, id).Scan(&data, &question)
		if errors.Is(err, sql.ErrNoRows) {
			http.Error(w, "检测记录不存在", 404)
			return
		}
		var run Run
		if err == nil {
			err = json.Unmarshal(data, &run)
		}
		if err == nil {
			err = json.Unmarshal(question, &run.Question)
		}
		run.ID = int64(id)
		reply(w, run, err)
	})
}

func (s *Store) timeline(ctx context.Context, monitors []Monitor, to int64, query timelineQuery) (lines map[string]timelineLine, err error) {
	// The engine has a single connection. Use a separate WAL reader for file
	// databases; private in-memory databases only exist on the original connection.
	var path string
	if err := s.QueryRowContext(ctx, `SELECT file FROM pragma_database_list WHERE name='main'`).Scan(&path); err != nil {
		return nil, err
	}
	db := s.DB
	if path != "" {
		db, err = sql.Open("sqlite", strings.Replace(storageURI(path), "?mode=rw", "?mode=ro", 1))
		if err != nil {
			return nil, err
		}
		defer func() { err = errors.Join(err, db.Close()) }()
	}
	lines = make(map[string]timelineLine, len(monitors))
	for _, m := range monitors {
		line := timelineLine{Samples: []timelineSample{}, Buckets: []timelineBucket{}}
		if err := line.load(ctx, db, m.ID, to, query); err != nil {
			return nil, err
		}
		lines[m.ID] = line
	}
	return lines, nil
}

const timelineFields = `r.id,r.at,r.round,r.data->>'status',r.data->>'ms',r.data->>'http',
 r.data->>'ttftMs',r.data->>'reasoning',r.data->>'output',r.data->>'cny',r.data->>'upperCny',
 q.question->>'answer',substr(r.data->>'text',1,40),r.data->'overhead'`

const timelineRecent = `SELECT ` + timelineFields + `
 FROM current_runs r LEFT JOIN rounds q ON q.id=r.round
 WHERE r.monitor=? AND r.at<? ORDER BY r.at DESC,r.id DESC LIMIT ?`

// Group only compact keys, then fetch one payload per occupied bucket. The
// monitor_time index also orders equal timestamps by rowid (runs.id).
const timelineGrouped = `WITH counts AS (
 SELECT (at-?2)/?4 AS slot,data->>'status' AS verdict,count(*) AS n,max(at) AS last_at
 FROM current_runs WHERE monitor=?1 AND at>=?2 AND at<?3 GROUP BY slot,verdict
), totals(slot,last_at,pass,wrong,format,error,incomplete,timeout) AS (
 SELECT slot,max(last_at),sum(n*(verdict='pass')),sum(n*(verdict='wrong')),
 sum(n*(verdict='format')),sum(n*(verdict='error')),sum(n*(verdict='incomplete')),sum(n*(verdict='timeout'))
 FROM counts GROUP BY slot
)
 SELECT t.slot,t.pass,t.wrong,t.format,t.error,t.incomplete,t.timeout,` + timelineFields + ` FROM totals t
 JOIN current_runs r ON r.id=(SELECT max(id) FROM current_runs WHERE monitor=?1 AND at=t.last_at)
 LEFT JOIN rounds q ON q.id=r.round`

func (line *timelineLine) load(ctx context.Context, db *sql.DB, monitor string, to int64, query timelineQuery) error {
	var rows *sql.Rows
	var err error
	if query.limit > 0 {
		rows, err = db.QueryContext(ctx, timelineRecent, monitor, to, query.limit)
	} else {
		span := int64(query.hours) * storageHour
		from, width := to-span, span/int64(query.buckets)
		line.Buckets = make([]timelineBucket, query.buckets)
		for i := range line.Buckets {
			start := from + int64(i)*width
			line.Buckets[i] = timelineBucket{From: start, To: start + width}
		}
		rows, err = db.QueryContext(ctx, timelineGrouped, monitor, from, to, width)
	}
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var sample timelineSample
		var b timelineBucket
		var slot int
		var fields []any
		var raw []byte
		if query.limit == 0 {
			fields = []any{&slot, &b.Pass, &b.Wrong, &b.Format, &b.Error, &b.Incomplete, &b.Timeout}
		}
		fields = append(fields, &sample.ID, &sample.At, &sample.Round, &sample.Status, &sample.MS, &sample.HTTP, &sample.TTFTMS, &sample.Reasoning, &sample.Output, &sample.CNY, &sample.UpperCNY, &sample.Answer, &sample.Text, &raw)
		if err := rows.Scan(fields...); err != nil {
			return err
		}
		if raw != nil {
			if err := json.Unmarshal(raw, &sample.Overhead); err != nil {
				return err
			}
		}
		if query.limit > 0 {
			line.Samples = append(line.Samples, sample)
		} else {
			b.From, b.To, b.Latest = line.Buckets[slot].From, line.Buckets[slot].To, &sample
			line.Buckets[slot] = b
		}
	}
	slices.Reverse(line.Samples)
	return rows.Err()
}
