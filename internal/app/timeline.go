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

	"github.com/Starlight0798/CandyWatch/internal/candy"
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
	Version   int       `json:"version"`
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
	Versions   []int           `json:"versions,omitempty"`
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
 q.question->>'version',q.question->>'answer',substr(r.data->>'text',1,40),r.data->'overhead'`

const timelineRecent = `SELECT ` + timelineFields + `
 FROM runs r JOIN rounds q ON q.id=r.round
 WHERE r.monitor=?1 AND r.at<?2 AND q.question->>'version' BETWEEN 1 AND ?4
 ORDER BY r.at DESC,r.id DESC LIMIT ?3`

// Order compact keys once to identify the latest check and version changes.
// Keep repeated transitions (e.g. V1 → V2 → V1), not every check's version.
const timelineGrouped = `WITH checks AS (
 SELECT (r.at-?2)/?4 AS slot,r.at,r.id,r.data->>'status' AS verdict,q.question->>'version' AS version
 FROM runs r JOIN rounds q ON q.id=r.round
 WHERE r.monitor=?1 AND r.at>=?2 AND r.at<?3 AND q.question->>'version' BETWEEN 1 AND ?5
), ranked AS (
 SELECT *,row_number() OVER w AS pos,lead(version) OVER w AS previous
 FROM checks WINDOW w AS (PARTITION BY slot ORDER BY at DESC,id DESC)
), totals AS (
 SELECT slot,max(id) FILTER (WHERE pos=1) AS latest,
 sum(verdict='pass') AS pass,sum(verdict='wrong') AS wrong,sum(verdict='format') AS format,
 sum(verdict='error') AS error,sum(verdict='incomplete') AS incomplete,sum(verdict='timeout') AS timeout,
 json_group_array(version ORDER BY at,id) FILTER (WHERE version IS NOT previous) AS versions
 FROM ranked GROUP BY slot
)
 SELECT t.slot,t.pass,t.wrong,t.format,t.error,t.incomplete,t.timeout,t.versions,` + timelineFields + ` FROM totals t
 JOIN runs r ON r.id=t.latest JOIN rounds q ON q.id=r.round`

func (line *timelineLine) load(ctx context.Context, db *sql.DB, monitor string, to int64, query timelineQuery) error {
	var rows *sql.Rows
	var err error
	if query.limit > 0 {
		rows, err = db.QueryContext(ctx, timelineRecent, monitor, to, query.limit, candy.Version)
	} else {
		span := int64(query.hours) * storageHour
		from, width := to-span, span/int64(query.buckets)
		line.Buckets = make([]timelineBucket, query.buckets)
		for i := range line.Buckets {
			start := from + int64(i)*width
			line.Buckets[i] = timelineBucket{From: start, To: start + width}
		}
		rows, err = db.QueryContext(ctx, timelineGrouped, monitor, from, to, width, candy.Version)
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
		var raw, versions []byte
		if query.limit == 0 {
			fields = []any{&slot, &b.Pass, &b.Wrong, &b.Format, &b.Error, &b.Incomplete, &b.Timeout, &versions}
		}
		fields = append(fields, &sample.ID, &sample.At, &sample.Round, &sample.Status, &sample.MS, &sample.HTTP, &sample.TTFTMS, &sample.Reasoning, &sample.Output, &sample.CNY, &sample.UpperCNY, &sample.Version, &sample.Answer, &sample.Text, &raw)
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
			if err := json.Unmarshal(versions, &b.Versions); err != nil {
				return err
			}
			b.From, b.To, b.Latest = line.Buckets[slot].From, line.Buckets[slot].To, &sample
			line.Buckets[slot] = b
		}
	}
	slices.Reverse(line.Samples)
	return rows.Err()
}
