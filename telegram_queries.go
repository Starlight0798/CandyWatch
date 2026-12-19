package main

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/notify"
)

const (
	queryWindow     = 24 * time.Hour
	bestSamples     = 30
	bestPassPercent = 95
)

func (a *App) analytics(ch Channel, command, header string, monitors []Monitor, ids []string, now time.Time) (notify.Message, error) {
	end := now.Unix() + 1 // include observations recorded in the current second
	start := end - int64(queryWindow/time.Second)
	window := "近 24 小时"
	if command == "/rank" {
		start = midnight(now).Unix()
		window = "今日"
	}
	stats, total, err := a.reportRuns(monitors, start, end, command)
	if err != nil {
		return notify.Message{}, err
	}
	header += fmt.Sprintf(" · Candy V%d · %s · %d 条线路", candy.Version, window, len(monitors))
	var previous map[string]*reportStats
	states := a.publicStates(now.Unix(), a.ledgers(now.Unix()))
	switch command {
	case "/rank", "/best", "/compare":
		return a.compareRoutes(ch, command, header, monitors, stats, states), nil
	case "/cache":
		var prior reportStats
		previous, prior, err = a.reportRuns(monitors, start-(end-start), start, command)
		if err != nil {
			return notify.Message{}, err
		}
		header += "\n对比前 24 小时 · " + total.cacheChange(prior)
	case "/incidents":
		events, err := a.store.reportEvents(ids, start, end)
		if err != nil {
			return notify.Message{}, err
		}
		header += "\n期间事件（全版本）：" + events + "\n" + total.failures()
		header += "\n按当前检测间隔估算，至下次检测或窗口结束，跨线路累加"
	case "/health":
		header += "\n" + total.quality()
	case "/latency":
		header += "\n按总耗时 P50 升序（含失败），首字和速率仅统计有记录的样本"
		first := make([]Monitor, 0, len(monitors))
		for _, m := range monitors {
			r := stats[m.ID]
			if len(r.ttft) > 0 {
				first = append(first, m)
			}
		}
		slices.SortStableFunc(first, func(x, y Monitor) int {
			return cmp.Compare(reportP50(stats[x.ID].ttft), reportP50(stats[y.ID].ttft))
		})
		if len(first) > 0 {
			var top []string
			for _, m := range first[:min(3, len(first))] {
				top = append(top, fmt.Sprintf("%s %dms", fieldText(m.Name), reportP50(stats[m.ID].ttft)))
			}
			header += "\n首字 P50 Top 3：" + strings.Join(top, " · ")
		}
		slices.SortStableFunc(monitors, func(x, y Monitor) int {
			a, b := stats[x.ID].latency, stats[y.ID].latency
			if len(a) == 0 || len(b) == 0 {
				return cmp.Compare(len(b), len(a))
			}
			return cmp.Compare(reportP50(a), reportP50(b))
		})
	}
	var active, other []string
	for _, m := range monitors {
		r := stats[m.ID]
		st := states[m.ID]
		line := fieldText(m.Name) + "："
		switch command {
		case "/latency":
			line += r.timings()
		case "/cache":
			line += r.cacheChange(*previous[m.ID])
		case "/health":
			line += r.quality()
			if !m.Enabled {
				line += " · 定时已暂停"
			}
			if st.Blocked != "" {
				line += " · 已拦停"
			}
			if st.Last != nil && st.Last.Question != nil && st.Last.Question.Version == candy.Version {
				line += fmt.Sprintf(" · 最近 %s (%dms)", time.Unix(st.Last.At, 0).In(now.Location()).Format("01-02 15:04"), st.Last.MS)
			}
		case "/incidents":
			line += r.failures()
		}
		if command == "/incidents" || command == "/health" {
			alerts := a.ongoingAlerts(ch.ID, m.ID)
			if len(alerts) > 0 {
				line += " · 当前：" + strings.Join(alerts, "、")
				var since int64
				for _, item := range st.Incidents {
					if (item.Channel == "" || item.Channel == ch.ID) && item.Since > 0 && (since == 0 || item.Since < since) {
						since = item.Since
					}
				}
				if since > 0 && since <= now.Unix() {
					line += fmt.Sprintf("（最长持续 %s）", time.Duration(now.Unix()-since)*time.Second)
				}
				active = append(active, line)
				continue
			}
		}
		other = append(other, line)
	}
	if command == "/incidents" || command == "/health" {
		header += fmt.Sprintf("\n当前持续告警 %d 条线路", len(active))
	}
	return reportMessage(ch, header, append(active, other...)), nil
}

type routeScore struct {
	monitor  Monitor
	stats    *reportStats
	perPass  float64
	excluded string
}

func (a *App) scoreRoute(m Monitor, r *reportStats, best bool, st State) routeScore {
	s := routeScore{monitor: m, stats: r}
	switch {
	case r.runs == 0:
		s.excluded = "无匹配样本"
	case r.unknownCNY > 0 || r.legacy > 0 || r.unknown > 0:
		s.excluded = "费用未知或不完整"
	case r.passed == 0:
		s.excluded = "无答对样本"
	default:
		s.perPass = r.cny / float64(r.passed)
		if best {
			conn := a.cfg.connection(m.Connection)
			site := a.cfg.provider(conn.Provider)
			switch {
			case !m.Enabled || !conn.Enabled || !site.Enabled || st.Blocked != "":
				s.excluded = "暂停或拦停"
			case a.cfg.pricing(m, conn, site) == nil:
				s.excluded = "当前计价未知"
			case st.Offline || st.Quality || r.judged != r.runs:
				s.excluded = "存在接口或质量异常"
			case r.judged < bestSamples:
				s.excluded = "样本不足"
			case 100*r.passed < bestPassPercent*r.judged:
				s.excluded = "严格通过率不足"
			}
		}
	}
	return s
}

func (a *App) compareRoutes(ch Channel, command, header string, monitors []Monitor, stats map[string]*reportStats, states map[string]State) notify.Message {
	best := command == "/best"
	header += "\n仅统计与当前模型、推理强度、协议和流式设置一致的记录。答对成本 = 匹配请求总成本（CNY） / 答对次数，组内升序。"
	if best {
		header += fmt.Sprintf("\n每组推荐 1 条：至少 %d 次，全部可判定、费用完整、严格通过率 ≥ %d%%，排除暂停、拦停和当前接口或质量异常。", bestSamples, bestPassPercent)
	}
	var order []routeGroup
	groups := make(map[routeGroup][]routeScore)
	for _, m := range monitors {
		g := a.cfg.routeGroup(m)
		if _, ok := groups[g]; !ok {
			order = append(order, g)
		}
		groups[g] = append(groups[g], a.scoreRoute(m, stats[m.ID], best, states[m.ID]))
	}
	var lines []string
	for _, g := range order {
		routes := groups[g]
		slices.SortStableFunc(routes, func(x, y routeScore) int {
			switch {
			case x.excluded != "" && y.excluded == "":
				return 1
			case x.excluded == "" && y.excluded != "":
				return -1
			}
			return cmp.Or(cmp.Compare(x.perPass, y.perPass), cmp.Compare(y.stats.passed, x.stats.passed))
		})
		effort := g.effort
		if effort == "" {
			effort = "未指定强度"
		}
		mode := "非流式"
		if g.stream {
			mode = "流式"
		}
		label := fmt.Sprintf("【%s · %s · %s · %s】\n", fieldText(g.model), fieldText(effort), fieldText(g.protocol), mode)
		if best && routes[0].excluded != "" {
			label += "暂无符合条件的推荐线路\n"
		}
		for i, route := range routes {
			if best && i > 0 && routes[0].excluded == "" {
				break
			}
			r := route.stats
			name := fieldText(route.monitor.Name)
			line := name + "：" + r.quality()
			if route.excluded != "" {
				line += " · 不参与排名：" + route.excluded
			} else {
				line = fmt.Sprintf("%d. %s · 答对成本 ¥%.6f", i+1, line, route.perPass)
				if best {
					line = "推荐：" + line
				}
			}
			if command == "/compare" && r.runs > 0 {
				line += "\n  " + r.timings() + " · " + reportAmount("匹配请求合计 ¥", r.cny, r.unknownCNY)
				if r.legacy > 0 {
					line += fmt.Sprintf("（含 %d 笔旧记录按 1:1 折算）", r.legacy)
				}
			}
			lines = append(lines, label+line)
			label = ""
		}
	}
	return reportMessage(ch, header, lines)
}
