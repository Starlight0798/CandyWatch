package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

// Only these projections cross the public boundary. In particular, never marshal
// a Run, Pricing, incident, or monitor into a board response.
type boardPoint struct {
	At     int64  `json:"at"`
	Slot   int    `json:"slot"` // Distinguish separate rounds in the same second without publishing database IDs.
	Status string `json:"status"`
	MS     int64  `json:"ms"`
	Input  *int   `json:"input,omitempty"`
	Output *int   `json:"output,omitempty"`

	ContextDelta *int `json:"contextDelta,omitempty"`
}

type boardEvent struct {
	At    int64  `json:"at"`
	Route int    `json:"route"`
	Kind  string `json:"kind"`
}

type boardPrice struct {
	Input  float64 `json:"input"`
	Output float64 `json:"output"`
}

type boardPatterns struct {
	Pattern string `json:"pattern"`
	Samples int    `json:"samples"`
}

type boardContextCost struct {
	Known         int      `json:"known"`
	ExtraCNY      *float64 `json:"extraCny,omitempty"`
	Upper         int      `json:"upper"`
	UpperExtraCNY *float64 `json:"upperExtraCny,omitempty"`
	Missing       int      `json:"missing"`
}

type boardLine struct {
	Name           string       `json:"name"`
	Provider       string       `json:"provider"`
	Group          string       `json:"group"`
	Model          string       `json:"model"`
	Enabled        bool         `json:"enabled"`
	Status         string       `json:"status"`
	Multiplier     *float64     `json:"multiplier,omitempty"`
	Price          *boardPrice  `json:"price,omitempty"`
	Points         []boardPoint `json:"points"`
	TimelinePoints []boardPoint `json:"timelinePoints,omitzero"`
	Total          int          `json:"total"`
	Valid          int          `json:"valid"`
	Correct        int          `json:"correct"`
	EndToEnd       *float64     `json:"endToEnd,omitempty"`
	AvgMS          *float64     `json:"avgMs"`

	ContextPatterns *boardPatterns    `json:"contextPatterns,omitempty"`
	ContextCost     *boardContextCost `json:"contextCost,omitempty"`
}

// Classify only this board window's aligned checks, newest first. Keep the
// latest reference source separate from other baselines without publishing it.
func boardDistribution(samples []*Overhead) *boardPatterns {
	rows := make([]contextRow, 0, len(samples))
	indices := make([]int, 0, len(samples))
	for i := len(samples) - 1; i >= 0; i-- {
		if samples[i].Source == samples[len(samples)-1].Source {
			indices = append(indices, len(rows))
			rows = append(rows, contextRow{Overhead: samples[i]})
		}
	}
	return &boardPatterns{Pattern: contextPattern(rows, indices), Samples: len(rows)}
}

func (cost *boardContextCost) add(h *Overhead) {
	switch {
	case h != nil && h.ExtraCNY != nil:
		cost.Known++
		if cost.ExtraCNY == nil {
			cost.ExtraCNY = new(float64)
		}
		*cost.ExtraCNY += *h.ExtraCNY
	case h != nil && h.UpperExtraCNY != nil:
		cost.Upper++
		if cost.UpperExtraCNY == nil {
			cost.UpperExtraCNY = new(float64)
		}
		*cost.UpperExtraCNY += *h.UpperExtraCNY
	default:
		cost.Missing++
	}
}

// Use the scheduler connection only to locate the WAL database (or when the
// database lives entirely on that connection, as in in-memory tests).
func boardRead(s *Store, read func(*sql.DB) error) (err error) {
	var path string
	if err := s.QueryRow(`SELECT file FROM pragma_database_list WHERE name='main'`).Scan(&path); err != nil {
		return err
	}
	if path == "" {
		return read(s.DB)
	}
	db, err := sql.Open("sqlite", strings.Replace(storageURI(path), "?mode=rw", "?mode=ro", 1))
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	return read(db)
}

type boardTarget struct {
	ID, Model, Effort, Group, Provider, Protocol string
	Stream                                       bool
}

func boardTargets(cfg Config, opt BoardOptions) ([]boardTarget, error) {
	targets := make([]boardTarget, len(opt.Routes))
	for i, route := range opt.Routes {
		m := cfg.monitor(route.ID)
		g := cfg.connection(m.Connection)
		p := cfg.provider(g.Provider)
		if m.ID == "" || g.ID == "" || p.ID == "" {
			return nil, sql.ErrNoRows
		}
		if m.Protocol != "" {
			g.Protocol = m.Protocol
		}
		if m.Stream != nil {
			g.Stream = *m.Stream
		}
		targets[i] = boardTarget{m.ID, m.Model, m.Effort, g.ID, p.Name + " / " + g.Name, g.Protocol, g.Stream}
	}
	return targets, nil
}

// changes.cutoff also separates re-created monitors and target changes that
// leave no trace in the run payload (e.g. a different endpoint or key).
// Find candidate rounds by time, then align only matching, selected runs. A
// queued request can start later than the shared timestamp, even across a
// window boundary. Detail uses the same query with a one-second candidate set.
const boardSamples = `WITH cutoffs AS (
 SELECT c.monitor,max(c.cutoff) AS cutoff FROM changes c, json_each(c.detail) d
 WHERE c.monitor IN (SELECT value->>'ID' FROM json_each(?1))
 AND d.value->>'field' IN ('创建监控','删除监控','接入配置','分组','模型','推理强度','协议','流式','输出限制')
 GROUP BY c.monitor
), targets AS MATERIALIZED (
 SELECT j.key AS idx,j.value AS target,j.value->>'ID' AS monitor,c.cutoff,
 CASE WHEN s.data->>'offline' THEN 'down' WHEN s.data->>'quality' THEN 'quality'
 WHEN json_type(s.data,'$.incidents.drift')='object' THEN 'drift' ELSE '' END AS alert
 FROM json_each(?1) j LEFT JOIN cutoffs c ON c.monitor=j.value->>'ID'
 LEFT JOIN states s ON s.id=j.value->>'ID' AND s.data->>'candyVersion'=?5
), ticks AS MATERIALIZED (
 SELECT DISTINCT r.round FROM targets t CROSS JOIN runs r ON r.monitor=t.monitor
 WHERE r.at BETWEEN ?2 AND ?3
), aligned AS (
 SELECT t.idx,t.alert,r.id,r.round,min(r.at) OVER (PARTITION BY r.round) AS stamp
 FROM ticks k JOIN rounds q ON q.id=k.round CROSS JOIN targets t
 CROSS JOIN runs r ON r.round=k.round AND r.monitor=t.monitor
 WHERE r.at<=?4 AND q.question->>'version'=?5 AND (t.cutoff IS NULL OR r.id>t.cutoff)
 AND r.data->>'model'=t.target->>'Model' AND r.data->>'effort'=t.target->>'Effort'
 AND r.data->>'protocol'=t.target->>'Protocol' AND r.data->>'stream'=t.target->>'Stream'
 AND (r.data->>'groupId'=t.target->>'Group' OR
 (r.data->>'groupId' IS NULL AND r.data->>'provider'=t.target->>'Provider'))
), samples AS (
 SELECT *,dense_rank() OVER (PARTITION BY stamp ORDER BY round) AS slot FROM aligned
) `

// publishBoard gates public access; the admin preview also works before enabling sharing.
func buildBoard(s *Store, cfg Config, opt BoardOptions, now int64, window boardWindow) (any, error) {
	if err := opt.validateContext(); err != nil {
		return nil, err
	}
	if window.hours <= 0 || max(window.hours, window.timelineHours) > opt.Days*24 {
		return nil, sql.ErrNoRows
	}
	targets, err := boardTargets(cfg, opt)
	if err != nil {
		return nil, err
	}
	since := now - int64(window.hours)*storageHour
	timelineSince := since
	separate := opt.Timeline && (window.limit > 0 || window.timelineHours > 0)
	if separate {
		if window.limit > 0 {
			timelineSince = now - int64(opt.Days)*storageDay
		} else {
			timelineSince = now - int64(window.timelineHours)*storageHour
		}
	}
	lines := make([]boardLine, len(targets))
	events := []boardEvent{}
	type summary struct {
		ms          int64
		drift       *float64
		overheads   []*Overhead
		kind, alert string
	}
	sums := make([]summary, len(lines))
	for i, target := range targets {
		m := cfg.monitor(target.ID)
		g := cfg.connection(target.Group)
		p := cfg.provider(g.Provider)
		sums[i].drift = m.DriftRatio
		l := &lines[i]
		l.Points = []boardPoint{}
		if separate {
			l.TimelinePoints = []boardPoint{}
		}
		if opt.ContextCost {
			l.ContextCost = &boardContextCost{}
		}
		l.Enabled = m.Enabled && g.Enabled && p.Enabled
		if opt.ShowProvider {
			l.Provider = p.Name
		}
		if opt.ShowGroup {
			l.Group = g.Name
		}
		if opt.ShowModel {
			l.Model = m.Model
		}
		// Build titles only from fields explicitly allowed on the public board.
		switch {
		case opt.Routes[i].Alias != "":
			l.Name = opt.Routes[i].Alias
		case l.Provider != "" && l.Group != "":
			l.Name = l.Provider + " · " + l.Group
		case l.Provider != "":
			l.Name = l.Provider
		case l.Group != "":
			l.Name = l.Group
		case l.Model != "":
			l.Name = l.Model
		default:
			l.Name = "#" + strconv.Itoa(i+1)
		}
		if opt.Multiplier {
			l.Multiplier = &g.Multiplier
		}
		if opt.Price {
			if price := cfg.pricing(m, g, p); price != nil {
				l.Price = &boardPrice{price.Input, price.Output}
			}
		}
	}
	err = boardRead(s, func(db *sql.DB) error {
		// Every round stamped in the union has a matching run in ticks. Rank
		// only after alignment and slot assignment, even at a same-second cut.
		position := "0"
		if separate && window.limit > 0 {
			position = "row_number() OVER (PARTITION BY idx ORDER BY stamp DESC,round DESC)"
		}
		rows, err := db.Query(boardSamples+`, ranked AS (
 SELECT *,`+position+` AS pos FROM samples WHERE stamp>=?2
) SELECT x.idx,x.stamp,x.slot,x.alert,r.data->>'status',r.data->>'ms',
 r.data->>'input',r.data->>'output',r.data->>'baseline',CASE WHEN ?6 THEN r.data->>'overhead' END,x.pos
 FROM ranked x CROSS JOIN runs r ON r.id=x.id WHERE x.stamp>=?7 OR x.pos<=?8 ORDER BY x.stamp,x.round,x.idx`,
			encoded(targets), min(since, timelineSince), now, now, candy.Version,
			opt.ContextHeatmap || opt.ContextPatterns || opt.ContextCost, since, window.limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var i, pos int
			var pt boardPoint
			var alert string
			var r Run
			var overhead []byte
			if err := rows.Scan(&i, &pt.At, &pt.Slot, &alert, &r.Status, &pt.MS, &r.Input, &r.Output, &r.Baseline, &overhead, &pos); err != nil {
				return err
			}
			l, sum := &lines[i], &sums[i]
			if overhead != nil {
				if err := json.Unmarshal(overhead, &r.Overhead); err != nil {
					return err
				}
			}
			if opt.ContextHeatmap && r.Overhead != nil {
				pt.ContextDelta = &r.Overhead.Delta
			}
			pt.Status = r.Status
			kind := ""
			switch r.Status {
			case "pass":
				pt.Status = "ok"
			case "format", "wrong":
				kind = "quality"
			case "error", "timeout", "incomplete":
				kind = "down"
			default:
				return errors.New("invalid board run status")
			}
			if opt.Tokens {
				pt.Input, pt.Output = r.Input, r.Output
			}
			if separate && pt.At >= timelineSince && pos <= window.limit && (window.limit > 0 || pt.At < now) {
				l.TimelinePoints = append(l.TimelinePoints, pt)
			}
			if pt.At < since {
				continue
			}
			if opt.Timeline {
				l.Points = append(l.Points, pt)
			}
			if opt.ContextPatterns && r.Overhead != nil {
				sum.overheads = append(sum.overheads, r.Overhead)
			}
			if l.ContextCost != nil {
				l.ContextCost.add(r.Overhead)
			}
			l.Total++
			sum.ms += pt.MS
			if kind != "down" {
				l.Valid++
			}
			if pt.Status == "ok" {
				l.Correct++
			}
			// Events describe observed transitions, not replays of private alerts.
			if kind == "" && sum.drift != nil && r.comparableInput() && r.Baseline != nil && *r.Baseline > 0 && r.drift() >= *sum.drift {
				kind = "drift"
			}
			if opt.Events && kind != sum.kind {
				event := kind
				if event == "" {
					event = "recovered"
				}
				events = append(events, boardEvent{pt.At, i, event})
			}
			sum.kind, sum.alert = kind, alert
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	for i := range lines {
		l, sum := &lines[i], &sums[i]
		if opt.ContextPatterns {
			l.ContextPatterns = boardDistribution(sum.overheads)
		}
		switch {
		case !l.Enabled:
			l.Status = "paused"
		case l.Total == 0:
			l.Status = "unknown"
		case sum.alert == "down" || sum.kind == "down":
			l.Status = "down"
		case sum.alert == "quality":
			l.Status = "quality"
		case sum.kind == "quality":
			l.Status = "wrong"
		case sum.kind == "drift" || sum.alert == "drift" && sum.drift != nil:
			l.Status = "drift"
		default:
			l.Status = "normal"
		}
		if l.Total > 0 {
			avg := float64(sum.ms) / float64(l.Total)
			l.AvgMS = &avg
			if opt.EndToEnd {
				l.EndToEnd = new(float64(l.Correct) / float64(l.Total))
			}
		}
	}
	slices.Reverse(events)
	data := map[string]any{"updated": now, "title": opt.Title, "description": opt.Description, "hours": window.hours, "days": opt.Days, "minSamples": opt.MinSamples, "routes": lines, "events": events}
	if opt.ContextHeatmap {
		data["contextHeatmap"] = true
	}
	return data, nil
}

func boardDetail(s *Store, cfg Config, opt BoardOptions, now int64, route int, at int64, slot int) (any, error) {
	if !opt.Timeline || !opt.Details || route < 0 || route >= len(opt.Routes) || at > now || at < now-int64(opt.Days)*storageDay {
		return nil, sql.ErrNoRows
	}
	targets, err := boardTargets(cfg, opt)
	if err != nil {
		return nil, err
	}
	var question, raw []byte
	var status string
	var matches int
	err = boardRead(s, func(db *sql.DB) error {
		return db.QueryRow(boardSamples+`SELECT q.question,r.data->>'status',r.data->'text',count(*) OVER ()
 FROM samples x CROSS JOIN runs r ON r.id=x.id CROSS JOIN rounds q ON q.id=x.round WHERE x.idx=?6 AND x.stamp=?2 AND x.slot=?7`,
			encoded(targets), at, at, now, candy.Version, route, slot).Scan(&question, &status, &raw, &matches)
	})
	if err != nil {
		return nil, err
	}
	var q candy.Question
	if matches != 1 || json.Unmarshal(question, &q) != nil || candy.Validate(q) != nil {
		return nil, sql.ErrNoRows
	}
	v := q.Values
	prompt := fmt.Sprintf(`袋中有圆形和五角星形糖果，按苹果、桃子、西瓜口味分别为：
圆形：%d、%d、%d 颗
五角星形：%d、%d、%d 颗
事先确定两种形状各摸多少颗，不放回，摸完前不知道口味。最少共摸多少颗，才能保证摸到圆形苹果和五角星形桃子，或圆形桃子和五角星形苹果？`, v[0], v[1], v[2], v[3], v[4], v[5])
	answer := ""
	var text string
	if (status == "pass" || status == "wrong") && json.Unmarshal(raw, &text) == nil && candy.Judge(q.Answer, text) == status {
		// Only a feasible count of candies can be shown, never an arbitrary
		// digit string, an identifier, or a number extracted from prose.
		total := 0
		for _, n := range v {
			total += n
		}
		if n, err := strconv.Atoi(strings.TrimSpace(text)); err == nil && n > 0 && n <= total {
			answer = strconv.Itoa(n)
		}
	}
	return map[string]string{"question": prompt, "expected": strconv.Itoa(q.Answer), "answer": answer}, nil
}
