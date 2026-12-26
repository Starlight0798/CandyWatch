package app

import (
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/schedule"
)

// Only the requested model and effective request mode define a comparison.
// Never expose historical names, upstream responses or connection details.
type routeGroup struct {
	model, effort, protocol string
	stream                  bool
}

func (c Config) routeGroup(m Monitor) routeGroup {
	g := c.connection(m.Connection)
	if m.Protocol != "" {
		g.Protocol = m.Protocol
	}
	if m.Stream != nil {
		g.Stream = *m.Stream
	}
	return routeGroup{m.Model, m.Effort, g.Protocol, g.Stream}
}

type reportSample struct {
	status        string
	ms            int64
	usd, cny, tps sql.NullFloat64
	input, cached sql.NullInt64
	ttft          sql.NullInt64
	legacy        bool
}

func (r *reportBill) add(s reportSample) {
	r.runs++
	if s.usd.Valid {
		r.cost += s.usd.Float64
		if s.legacy {
			r.legacy++
		}
	} else {
		r.unknown++
	}
	if s.cny.Valid {
		r.cny += s.cny.Float64
	} else {
		r.unknownCNY++
	}
}

func (r *reportStats) add(s reportSample, seconds int64) {
	r.reportBill.add(s)
	r.ms += s.ms
	switch s.status {
	case "pass":
		r.passed++
		r.judged++
	case "wrong":
		r.wrong++
		r.judged++
	case "format":
		r.formatErr++
		r.judged++
	case "timeout":
		r.timeout++
	case "incomplete":
		r.incomplete++
	case "error":
		r.errors++
	}
	if s.status == "pass" || s.status == "wrong" || s.status == "format" {
		r.validMS += s.ms
	}
	if s.status != "pass" {
		if seconds < 0 {
			r.untimed++
		} else {
			r.failureSeconds += seconds
			if s.status != "wrong" && s.status != "format" {
				r.outageSeconds += seconds
			}
		}
	}
	if s.input.Valid && s.cached.Valid && s.input.Int64 > 0 && s.cached.Int64 >= 0 && s.cached.Int64 <= s.input.Int64 {
		r.input += s.input.Int64
		r.cached += s.cached.Int64
		r.cacheSamples++
	}
}

// Read the time index backwards so a failure covers at most one configured
// interval, ending earlier at the next observation or the window boundary.
func (a *App) reportRuns(monitors []Monitor, start, end int64, command string) (map[string]*reportStats, reportStats, error) {
	compare := command == "/compare" || command == "/rank" || command == "/best"
	latency := command == "/latency" || command == "/compare"
	var total reportStats
	stats := make(map[string]*reportStats, len(monitors))
	groups := make(map[string]routeGroup)
	plans := make(map[string]schedule.Plan, len(monitors))
	next := make(map[string]int64)
	ids := make([]string, 0, len(monitors))
	for _, m := range monitors {
		stats[m.ID] = &reportStats{}
		ids = append(ids, m.ID)
		plans[m.ID], next[m.ID] = m.plan(), end
		if compare {
			groups[m.ID] = a.cfg.routeGroup(m)
		}
	}
	// cnyValue uses 1:1 only for legacy rows. An explicit null is unknown.
	columns := `monitor,at,data->>'status',data->>'ms',data->>'cost',` + cnyValue + `,
 json_type(data,'$.cny') IS NULL,data->>'input',data->>'cached'`
	var id string
	var at int64
	var s reportSample
	var model, effort, protocol sql.NullString
	var stream sql.NullBool
	fields := []any{&id, &at, &s.status, &s.ms, &s.usd, &s.cny, &s.legacy, &s.input, &s.cached}
	if compare {
		columns += `,data->>'model',data->>'effort',data->>'protocol',data->>'stream'`
		fields = append(fields, &model, &effort, &protocol, &stream)
	}
	if latency {
		columns += `,data->>'ttftMs',data->>'tps'`
		fields = append(fields, &s.ttft, &s.tps)
	}
	source := "current_runs"
	billing := command == "/cost" || command == "/report" || command == "/daily" || command == "/weekly"
	var current bool
	var archive sql.NullInt64
	if billing {
		// Keep every bill, but count only members of the view as quality samples.
		source = "runs r"
		columns += `,EXISTS(SELECT 1 FROM current_runs c WHERE c.id=r.id),
 (SELECT q.question->>'version' FROM rounds q WHERE q.id=r.round AND q.question->>'version' IN (1,2))`
		fields = append(fields, &current, &archive)
	}
	rows, err := a.store.Query(`SELECT `+columns+` FROM `+source+`
 WHERE at>=? AND at<? AND monitor IN (SELECT value FROM json_each(?)) ORDER BY at DESC,id DESC`, start, end, encoded(ids))
	if err != nil {
		return nil, total, err
	}
	defer rows.Close()
	for rows.Next() {
		if err := rows.Scan(fields...); err != nil {
			return nil, reportStats{}, err
		}
		r := stats[id]
		if billing {
			r.all.add(s)
			total.all.add(s)
			switch archive.Int64 {
			case 1:
				r.all.v1++
				total.all.v1++
			case 2:
				r.all.v2++
				total.all.v2++
			}
			if !current || command == "/cost" {
				continue
			}
		}
		if compare {
			group := routeGroup{model.String, effort.String, protocol.String, stream.Bool}
			if group.model == "" || group.protocol == "" || !effort.Valid || !stream.Valid || group != groups[id] {
				continue
			}
		}
		switch s.status {
		case "pass", "wrong", "format", "timeout", "error", "incomplete":
		default:
			return nil, reportStats{}, fmt.Errorf("检测记录状态无效：%s @ %d", id, at)
		}
		step := int64(plans[id].IntervalAt(at))
		seconds := min(step, next[id]-at)
		if step <= 0 {
			seconds = -1
		}
		next[id] = at
		r.add(s, seconds)
		total.add(s, seconds)
		if latency {
			r.latency = append(r.latency, s.ms)
			if s.ttft.Valid {
				r.ttft = append(r.ttft, s.ttft.Int64)
			}
			if s.tps.Valid {
				r.tps += s.tps.Float64
				r.tpsCount++
			}
		}
	}
	if latency {
		for _, r := range stats {
			slices.Sort(r.latency)
			slices.Sort(r.ttft)
		}
	}
	return stats, total, rows.Err()
}

func (r reportBill) costChange(prev reportBill, weekly bool) string {
	label := "费用较前日"
	if weekly {
		label = "费用较前 7 天"
	}
	if prev.runs == 0 || r.runs == 0 {
		return label + "：缺少对比样本"
	}
	delta := func(unit string, current, previous float64, missing int64) string {
		if missing > 0 {
			return unit + "未知（有缺价）"
		}
		text := fmt.Sprintf("%s%+.6f", unit, current-previous)
		if previous > 0 {
			text += fmt.Sprintf(" (%+.1f%%)", 100*(current-previous)/previous)
		}
		return text
	}
	return label + "：" + delta("¥", r.cny, prev.cny, r.unknownCNY+prev.unknownCNY+r.legacy+prev.legacy) +
		" · " + delta("$", r.cost, prev.cost, r.unknown+prev.unknown)
}

func (r reportStats) cacheChange(prev reportStats) string {
	if r.input == 0 {
		return "缓存命中率未知（无有效输入与缓存配对）"
	}
	rate := 100 * float64(r.cached) / float64(r.input)
	change := "上期未知"
	if prev.input > 0 {
		change = fmt.Sprintf("较上期 %+.1f 个百分点", rate-100*float64(prev.cached)/float64(prev.input))
	}
	return fmt.Sprintf("缓存命中率 %.1f%% (%d/%d Token，覆盖 %d/%d 次) · %s", rate, r.cached, r.input, r.cacheSamples, r.runs, change)
}

func (r reportStats) failures() string {
	if r.runs == 0 {
		return "无检测样本"
	}
	if r.passed == r.runs {
		return "失败 0 次"
	}
	text := fmt.Sprintf("失败 %d 次（答错 %d · 格式 %d · 超时 %d · 错误 %d · 不完整 %d）", r.runs-r.passed, r.wrong, r.formatErr, r.timeout, r.errors, r.incomplete)
	if r.untimed > 0 {
		return text + " · 估算时长未知"
	}
	return text + fmt.Sprintf(" · 估算累计 %s（其中接口异常 %s）", time.Duration(r.failureSeconds)*time.Second, time.Duration(r.outageSeconds)*time.Second)
}

func reportRate(n, d int64) string {
	if d == 0 {
		return "—"
	}
	return fmt.Sprintf("%.1f%% (%d/%d)", 100*float64(n)/float64(d), n, d)
}

func (r reportStats) quality() string {
	formatted := r.passed + r.wrong
	return "可用率 " + reportRate(r.judged, r.runs) +
		" · 严格通过率 " + reportRate(r.passed, r.judged) +
		" · 数学正确率 " + reportRate(r.passed, formatted) +
		" · 格式遵循率 " + reportRate(formatted, r.judged)
}

func reportP50(sorted []int64) int64 { return sorted[(len(sorted)-1)/2] }

// These are retrospective highlights across the channel, not routing advice.
func dailyHighlights(monitors []Monitor, stats map[string]*reportStats) string {
	var stable, fast, cheap string
	var availability, ms, perPass float64
	for _, m := range monitors {
		r := stats[m.ID]
		if r.judged < bestSamples {
			continue
		}
		name := fieldText(m.Name)
		if v := float64(r.judged) / float64(r.runs); stable == "" || v > availability {
			stable, availability = name, v
		}
		if v := float64(r.validMS) / float64(r.judged); fast == "" || v < ms {
			fast, ms = name, v
		}
		if r.passed > 0 && r.unknownCNY == 0 && r.legacy == 0 {
			if v := r.cny / float64(r.passed); cheap == "" || v < perPass {
				cheap, perPass = name, v
			}
		}
	}
	if stable == "" {
		return fmt.Sprintf("\n暂无达到 %d 次有效回答的线路", bestSamples)
	}
	line := fmt.Sprintf("\n全渠道回顾 · 最稳定 %s %.1f%% · 最快 %s 有效均值 %.0fms", stable, availability*100, fast, ms)
	if cheap != "" {
		line += fmt.Sprintf(" · 最经济 %s ¥%.6f/答对", cheap, perPass)
	}
	return line
}

func (r reportStats) timings() string {
	if r.runs == 0 {
		return "无检测样本"
	}
	percentiles := func(values []int64) string {
		n := len(values)
		p50 := reportP50(values)
		if n < minP95Samples {
			return fmt.Sprintf("P50 %dms · P95 样本不足 (n=%d)", p50, n)
		}
		return fmt.Sprintf("P50 %dms · P95 %dms (n=%d)", p50, values[(95*n-1)/100], n)
	}
	parts := []string{fmt.Sprintf("平均 %.0fms", float64(r.ms)/float64(r.runs)), percentiles(r.latency)}
	if len(r.ttft) > 0 {
		parts = append(parts, "TTFT "+percentiles(r.ttft))
	}
	if r.tpsCount > 0 {
		parts = append(parts, fmt.Sprintf("平均 TPS %.2f (n=%d)", r.tps/float64(r.tpsCount), r.tpsCount))
	}
	return strings.Join(parts, " · ")
}
