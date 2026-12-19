package main

import (
	"math"
	"slices"
	"strings"
)

type fingerprintSettings struct {
	History     int  `json:"history"`
	Recent      int  `json:"recent"`
	Consecutive int  `json:"consecutive"`
	External    bool `json:"external"`
}

func (s fingerprintSettings) size() int { return s.History + s.Recent }

type fingerprintMetric struct {
	Name   string `json:"name"`
	Unit   string `json:"unit"`
	Base   any    `json:"base"`
	Now    any    `json:"now"`
	BaseN  int    `json:"baseN"`
	NowN   int    `json:"nowN"`
	Change string `json:"change"`
}

type fingerprintCluster struct {
	Low         int `json:"low"`
	High        int `json:"high"`
	Count       int `json:"count"`
	first, last int
}

type fingerprintComparison struct {
	Samples  int                  `json:"samples"`
	Metrics  []fingerprintMetric  `json:"metrics"`
	Clusters []fingerprintCluster `json:"clusters"`
	Multi    bool                 `json:"multi"`
	Streaks  map[string]int       `json:"streaks"`
}

type fingerprintSample struct {
	input, output, reasoning, ttft, tps, cache []float64
	model, system, version, tier               []string
	pass, format                               float64
}

func fingerprintSummarize(rows []Run) fingerprintSample {
	var s fingerprintSample
	for _, r := range rows {
		if r.Input != nil {
			s.input = append(s.input, float64(*r.Input))
			if *r.Input > 0 && r.Cached != nil {
				s.cache = append(s.cache, 100*float64(*r.Cached)/float64(*r.Input))
			}
		}
		if r.Output != nil {
			s.output = append(s.output, float64(*r.Output))
		}
		if r.Reasoning != nil {
			s.reasoning = append(s.reasoning, float64(*r.Reasoning))
		}
		if r.TTFTMS != nil {
			s.ttft = append(s.ttft, float64(*r.TTFTMS))
		}
		if r.TPS != nil {
			s.tps = append(s.tps, *r.TPS)
		}
		if r.ReturnedModel != "" {
			s.model = append(s.model, r.ReturnedModel)
		}
		if r.SystemFingerprint != "" {
			s.system = append(s.system, r.SystemFingerprint)
		}
		if r.ModelVersion != "" {
			s.version = append(s.version, r.ModelVersion)
		}
		if r.ServiceTier != "" {
			s.tier = append(s.tier, r.ServiceTier)
		}
		if r.Status == "pass" {
			s.pass++
		}
		if r.Status == "format" {
			s.format++
		}
	}
	s.pass = 100 * s.pass / float64(len(rows))
	s.format = 100 * s.format / float64(len(rows))
	return s
}

func fingerprintMedian(v []float64) float64 {
	slices.Sort(v)
	return (v[(len(v)-1)/2] + v[len(v)/2]) / 2
}

// Require a majority; a tie between routes is not a model change.
func fingerprintMajority(v []string) string {
	count := make(map[string]int)
	for _, x := range v {
		count[x]++
		if count[x] > len(v)/2 {
			return x
		}
	}
	return ""
}

func compareFingerprint(rows []Run, s fingerprintSettings) fingerprintComparison {
	var c fingerprintComparison
	c.Samples = len(rows)
	c.Clusters, c.Multi = fingerprintClusters(rows)
	if len(rows) < s.size() {
		return c
	}
	b, n := fingerprintSummarize(rows[:s.History]), fingerprintSummarize(rows[s.History:])
	enough := func(m fingerprintMetric) bool { return m.BaseN*2 >= s.History && m.NowN*2 >= s.Recent }
	numeric := func(name, unit string, base, now []float64, relative, floor float64) {
		m := fingerprintMetric{Name: name, Unit: unit, BaseN: len(base), NowN: len(now)}
		if len(base) > 0 {
			m.Base = fingerprintMedian(base)
		}
		if len(now) > 0 {
			m.Now = fingerprintMedian(now)
		}
		if enough(m) {
			x, y := m.Base.(float64), m.Now.(float64)
			if math.Abs(y-x) >= max(floor, relative*x) {
				if y > x {
					m.Change = "升高"
				} else {
					m.Change = "降低"
				}
			}
		}
		c.Metrics = append(c.Metrics, m)
	}
	numeric("输入", "Token", b.input, n.input, .1, 8)
	numeric("输出", "Token", b.output, n.output, .5, 4)
	numeric("推理", "Token", b.reasoning, n.reasoning, .5, 8)
	numeric("首字延迟", "ms", b.ttft, n.ttft, .5, 300)
	numeric("吞吐量", "TPS", b.tps, n.tps, .4, 2)
	numeric("缓存命中率", "%", b.cache, n.cache, 0, 25)
	rate := func(name string, x, y float64) {
		m := fingerprintMetric{Name: name, Unit: "%", Base: x, Now: y, BaseN: s.History, NowN: s.Recent}
		if y-x >= 20 {
			m.Change = "升高"
		} else if x-y >= 20 {
			m.Change = "降低"
		}
		c.Metrics = append(c.Metrics, m)
	}
	rate("严格通过率", b.pass, n.pass)
	rate("格式错误率", b.format, n.format)
	category := func(name string, base, now []string) {
		x, y := fingerprintMajority(base), fingerprintMajority(now)
		m := fingerprintMetric{Name: name, BaseN: len(base), NowN: len(now)}
		if x != "" {
			m.Base = x
		}
		if y != "" {
			m.Now = y
		}
		if enough(m) && x != "" && y != "" && x != y {
			m.Change = "变更"
		}
		c.Metrics = append(c.Metrics, m)
	}
	category("返回模型", b.model, n.model)
	category("系统指纹", b.system, n.system)
	category("模型版本", b.version, n.version)
	category("服务等级", b.tier, n.tier)
	return c
}

// Tight bands must recur and overlap in time. A single A → B migration
// should appear as drift, not as simultaneous routing.
func fingerprintClusters(rows []Run) ([]fingerprintCluster, bool) {
	type point struct{ value, index int }
	var points []point
	for i, r := range rows {
		if r.comparableInput() {
			points = append(points, point{*r.Input, i})
		}
	}
	slices.SortFunc(points, func(a, b point) int { return a.value - b.value })
	var clusters []fingerprintCluster
	minimum := max(3, (len(points)+9)/10)
	for len(points) > 0 {
		p := points[0]
		band := fingerprintCluster{Low: p.value, first: p.index, last: p.index}
		for len(points) > 0 && points[0].value-p.value <= max(2, p.value/25) {
			q := points[0]
			points = points[1:]
			band.High = q.value
			band.Count++
			band.first = min(band.first, q.index)
			band.last = max(band.last, q.index)
		}
		if band.Count >= minimum {
			clusters = append(clusters, band)
		}
	}
	for i, a := range clusters {
		for _, b := range clusters[i+1:] {
			if b.Low-a.High >= max(8, a.High/10) && a.first < b.last && b.first < a.last {
				return clusters, true
			}
		}
	}
	return clusters, false
}

func (c fingerprintComparison) signals() []string {
	var out []string
	for _, m := range c.Metrics {
		if m.Change != "" {
			out = append(out, m.Name+m.Change)
		}
	}
	if c.Multi {
		out = append(out, "疑似多路由")
	}
	return out
}

type fingerprintTracker struct {
	settings fingerprintSettings
	rows     []Run
	current  fingerprintComparison
}

// Feed the same ordered, judged observations to the page and the transactional hook.
func (t *fingerprintTracker) add(r Run) string {
	if r.Status != "pass" && r.Status != "wrong" && r.Status != "format" {
		return ""
	}
	if len(t.rows) > 0 {
		prev := t.rows[len(t.rows)-1]
		if prev.Model != r.Model || prev.Effort != r.Effort || prev.Protocol != r.Protocol || prev.Stream != r.Stream || prev.Provider != r.Provider {
			t.rows = nil
			t.current = fingerprintComparison{}
		}
	}
	t.rows = append(t.rows, r)
	if len(t.rows) > t.settings.size() {
		t.rows = t.rows[1:]
	}
	c := compareFingerprint(t.rows, t.settings)
	c.Streaks = map[string]int{}
	var changes []string
	if len(t.rows) == t.settings.size() {
		for _, signal := range c.signals() {
			count := t.current.Streaks[signal] + 1
			c.Streaks[signal] = min(count, t.settings.Consecutive)
			if count == t.settings.Consecutive {
				changes = append(changes, signal)
			}
		}
	}
	t.current = c
	return strings.Join(changes, "、")
}
