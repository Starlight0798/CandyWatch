package main

import (
	"context"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"
)

const insightBins = 12
const minP95Samples = 20

type insightCondition struct {
	Model    string  `json:"model"`
	Effort   *string `json:"effort"`
	Protocol string  `json:"protocol"`
	Stream   *bool   `json:"stream"`
}

type insightRun struct {
	at, round                                      int64
	monitor, name, model, effort, protocol, status string
	stream                                         *bool
	ms, ttft, tps, cost                            *float64
	input, cached                                  *int64
	unit, read, multiplier, paid, credits          *float64
}

// Request counts and token counts have different denominators. Never count
// missing cache telemetry as a miss, or an unpriced call as free.
type insightTotals struct {
	N        int     `json:"n"`
	Valid    int     `json:"valid"`
	Pass     int     `json:"pass"`
	Known    int     `json:"known"`
	Spend    float64 `json:"spend"`
	Wasted   float64 `json:"wasted"`
	CacheN   int     `json:"cacheN"`
	Hits     int     `json:"hits"`
	Input    int64   `json:"input"`
	Cached   int64   `json:"cached"`
	SavingN  int     `json:"savingN"`
	Saved    float64 `json:"saved"`
	Uncached float64 `json:"uncached"`
}

func (r insightRun) saving(cny bool) *float64 {
	if r.cost == nil || r.input == nil || r.cached == nil || r.unit == nil || r.read == nil || r.multiplier == nil {
		return nil
	}
	v := float64(*r.cached) * (*r.unit - *r.read) * *r.multiplier / 1e6
	if cny {
		if r.paid == nil || r.credits == nil || *r.credits <= 0 {
			return nil
		}
		v *= *r.paid / *r.credits
	}
	return &v
}

func (r insightRun) valid() bool {
	return r.status == "pass" || r.status == "wrong" || r.status == "format"
}

func (s *insightTotals) add(r insightRun, saving *float64) {
	s.N++
	if r.valid() {
		s.Valid++
	}
	if r.status == "pass" {
		s.Pass++
	}
	if r.cost != nil {
		s.Known++
		s.Spend += *r.cost
		if r.status != "pass" {
			s.Wasted += *r.cost
		}
	}
	if r.input != nil && r.cached != nil {
		s.CacheN++
		s.Input += *r.input
		s.Cached += *r.cached
		if *r.cached > 0 {
			s.Hits++
		}
	}
	if saving != nil {
		s.SavingN++
		s.Saved += *saving
		s.Uncached += *r.cost + *saving
	}
}

type insightDistribution struct {
	N      int      `json:"n"`
	P50    *float64 `json:"p50"`
	P90    *float64 `json:"p90"`
	P95    *float64 `json:"p95"`
	P99    *float64 `json:"p99"`
	SD     *float64 `json:"sd"`
	values []float64
}

func (d *insightDistribution) observe(v *float64) {
	if v != nil {
		d.values = append(d.values, *v)
	}
}
func (d *insightDistribution) finish() {
	n := len(d.values)
	d.N = n
	if n == 0 {
		return
	}
	slices.Sort(d.values)
	var mean, m2 float64
	for i, x := range d.values {
		delta := x - mean
		mean += delta / float64(i+1)
		m2 += delta * (x - mean)
	}
	sd := math.Sqrt(m2 / float64(n))
	d.SD = &sd
	// Nearest rank. A tail needs at least one observation in its last slice.
	rank := func(p int) *float64 { v := d.values[(p*n-1)/100]; return &v }
	d.P50 = rank(50)
	if n >= minP95Samples {
		d.P90 = rank(90)
		d.P95 = rank(95)
	}
	if n >= 100 {
		d.P99 = rank(99)
	}
	d.values = nil
}

func insightWilson(k, n int) *[2]float64 {
	if n == 0 {
		return nil
	}
	const z = 1.959963984540054
	p, count := float64(k)/float64(n), float64(n)
	scale := 1 + z*z/count
	mid := (p + z*z/(2*count)) / scale
	radius := z * math.Sqrt((p*(1-p)+z*z/(4*count))/count) / scale
	return &[2]float64{max(0, mid-radius), min(1, mid+radius)}
}

type insightWindow struct {
	insightTotals
	Matched      int                 `json:"matched"`
	Rounds       int                 `json:"rounds"`
	Availability *[2]float64         `json:"availability"`
	Accuracy     *[2]float64         `json:"accuracy"`
	MS           insightDistribution `json:"ms"`
	TTFT         insightDistribution `json:"ttft"`
	TPS          insightDistribution `json:"tps"`
}

func (s *insightWindow) finish() {
	s.Availability = insightWilson(s.Valid, s.N)
	s.Accuracy = insightWilson(s.Pass, s.Valid)
	s.MS.finish()
	s.TTFT.finish()
	s.TPS.finish()
}

type insightRow struct {
	insightCondition
	Monitor  string                 `json:"monitor"`
	Name     string                 `json:"name"`
	Excluded string                 `json:"excluded"`
	Current  insightWindow          `json:"current"`
	Previous insightWindow          `json:"previous"`
	Trend    map[int]*insightTotals `json:"trend"`
}
type insightReport struct {
	Rows       []*insightRow          `json:"rows"`
	Current    insightTotals          `json:"current"`
	Previous   insightTotals          `json:"previous"`
	Trend      map[int]*insightTotals `json:"trend"`
	Bins       int                    `json:"bins"`
	MonthStart int64                  `json:"monthStart"`
	MonthEnd   int64                  `json:"monthEnd"`
	MonthN     int                    `json:"monthN"`
	MonthKnown int                    `json:"monthKnown"`
	MonthSpend *float64               `json:"monthSpend"`
}

func (s *Store) insights(ctx context.Context, from, to int64, cny bool) (*insightReport, error) {
	price := `data->>'cost'`
	if cny {
		price = cnyValue
	}
	// Calendar spend is independent of the selected duration. Aggregate only
	// cost columns for this read; never hydrate prompts, text or round data.
	end := time.Unix(to-1, 0)
	month := time.Date(end.Year(), end.Month(), 1, 0, 0, 0, 0, end.Location())
	out := &insightReport{Rows: []*insightRow{}, Bins: insightBins, Trend: map[int]*insightTotals{}, MonthStart: month.Unix(), MonthEnd: to}
	if err := s.QueryRowContext(ctx, `SELECT count(*),count(amount),sum(amount) FROM (SELECT `+price+` AS amount FROM runs WHERE at>=? AND at<?)`, out.MonthStart, to).Scan(&out.MonthN, &out.MonthKnown, &out.MonthSpend); err != nil {
		return nil, err
	}
	width := to - from
	rows, err := s.QueryContext(ctx, `SELECT at,round,monitor,
 data->>'name',data->>'model',data->>'effort',data->>'protocol',data->>'stream',
 data->>'status',data->>'ms',data->>'ttftMs',data->>'tps',`+price+`,data->>'input',data->>'cached',
 data->>'$.pricing.input',data->>'$.pricing.cached',data->>'$.pricing.multiplier',
 data->>'$.pricing.paid',data->>'$.pricing.credits'
 FROM current_runs WHERE at>=? AND at<? ORDER BY at,id`, from-width, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type condition struct {
		model, effort, protocol, mode string
		missingEffort                 bool
	}
	type key struct {
		condition
		monitor string
	}
	type cohort struct {
		condition
		current bool
	}
	items := map[key]*insightRow{}
	// UNIQUE(round,monitor) makes the second occurrence a distinct peer.
	// Clear the first pointer after crediting it, so a third peer cannot double count.
	rounds := map[cohort]map[int64]*insightWindow{}
	for rows.Next() {
		var r insightRun
		var name, model, effort, protocol *string
		if err := rows.Scan(&r.at, &r.round, &r.monitor, &name, &model, &effort, &protocol, &r.stream, &r.status, &r.ms, &r.ttft, &r.tps, &r.cost, &r.input, &r.cached, &r.unit, &r.read, &r.multiplier, &r.paid, &r.credits); err != nil {
			return nil, err
		}
		if name != nil {
			r.name = *name
		}
		if model != nil {
			r.model = *model
		}
		if effort != nil {
			r.effort = *effort
		}
		if protocol != nil {
			r.protocol = *protocol
		}
		c := condition{model: r.model, effort: r.effort, protocol: r.protocol, missingEffort: effort == nil}
		if r.stream != nil {
			c.mode = strconv.FormatBool(*r.stream)
		}
		k := key{c, r.monitor}
		item := items[k]
		if item == nil {
			item = &insightRow{insightCondition: insightCondition{r.model, effort, r.protocol, r.stream}, Monitor: r.monitor, Trend: map[int]*insightTotals{}}
			items[k] = item
			out.Rows = append(out.Rows, item)
		}
		item.Name = r.name
		current := r.at >= from
		w, total := &item.Previous, &out.Previous
		saving := r.saving(cny)
		if current {
			w, total = &item.Current, &out.Current
			bin := int((r.at - from) * insightBins / width)
			for _, trend := range []map[int]*insightTotals{item.Trend, out.Trend} {
				if trend[bin] == nil {
					trend[bin] = &insightTotals{}
				}
				trend[bin].add(r, saving)
			}
		}
		w.insightTotals.add(r, saving)
		total.add(r, saving)
		if r.valid() {
			w.MS.observe(r.ms)
			if r.stream != nil && *r.stream {
				w.TTFT.observe(r.ttft)
				w.TPS.observe(r.tps)
			}
		}
		group := cohort{c, current}
		if rounds[group] == nil {
			rounds[group] = map[int64]*insightWindow{}
		}
		seen := rounds[group]
		if peer, ok := seen[r.round]; ok {
			w.Matched++
			if peer != nil {
				peer.Matched++
				seen[r.round] = nil
			}
		} else {
			seen[r.round] = w
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for k, item := range items {
		item.Current.Rounds = len(rounds[cohort{k.condition, true}])
		item.Previous.Rounds = len(rounds[cohort{k.condition, false}])
		item.Current.finish()
		item.Previous.finish()
	}
	return out, nil
}

// Eligibility uses live health and configuration, never the last result of a
// historical window. Do not hold the scheduler lock while querying SQLite.
func (a *App) insightExclusion(row *insightRow, states map[string]State) string {
	m := a.cfg.monitor(row.Monitor)
	g := a.cfg.connection(m.Connection)
	site := a.cfg.provider(g.Provider)
	st, ok := states[row.Monitor]
	if !ok || !m.Enabled || !g.Enabled || !site.Enabled {
		return "已停用或移除"
	}
	if st.Blocked != "" {
		return st.Blocked
	}
	if st.Offline || st.Quality {
		return "持续故障"
	}
	if m.Protocol != "" {
		g.Protocol = m.Protocol
	}
	if m.Stream != nil {
		g.Stream = *m.Stream
	}
	if row.Stream == nil || row.Protocol == "" || row.Model == "" || row.Model != m.Model || row.Effort == nil || *row.Effort != m.Effort || row.Protocol != g.Protocol || *row.Stream != g.Stream {
		return "条件已变更或缺失"
	}
	if row.Current.Known != row.Current.N || a.cfg.pricing(m, g, site) == nil {
		return "计价不全"
	}
	if row.Current.Pass == 0 || row.Current.MS.P50 == nil {
		return "缺少正确或耗时样本"
	}
	return ""
}

func (a *App) insightRoutes(api *http.ServeMux) {
	api.HandleFunc("GET /api/insights", func(w http.ResponseWriter, r *http.Request) {
		q, err := url.ParseQuery(r.URL.RawQuery)
		from, e1 := strconv.ParseInt(q.Get("from"), 10, 64)
		to, e2 := strconv.ParseInt(q.Get("to"), 10, 64)
		unit := q.Get("currency")
		span := period{From: from, To: to}
		if err != nil || len(q) != 3 || len(q["from"]) != 1 || len(q["to"]) != 1 || len(q["currency"]) != 1 || e1 != nil || e2 != nil || !span.valid() || (unit != "CNY" && unit != "USD") {
			http.Error(w, "请选择有效时间范围（最多 366 天）和币种", http.StatusBadRequest)
			return
		}
		result, err := a.store.insights(r.Context(), from, to, unit == "CNY")
		if err == nil {
			a.Lock()
			now := time.Now().Unix()
			states := a.publicStates(now, a.ledgers(now))
			for _, row := range result.Rows {
				row.Excluded = a.insightExclusion(row, states)
			}
			a.Unlock()
		}
		w.Header().Set("Cache-Control", "no-store")
		reply(w, result, err)
	})
}
