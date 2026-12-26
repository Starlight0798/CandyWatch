package app

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/notify"
)

type reportBill struct {
	runs, v1, v2, unknown, unknownCNY, legacy int64
	cost, cny                                 float64
}

type reportStats struct {
	// The embedded bill follows the quality sample; all covers actual spending.
	reportBill
	all                                           reportBill
	passed, judged, ms                            int64
	wrong, formatErr, timeout, incomplete, errors int64
	failureSeconds, outageSeconds, untimed        int64
	cacheSamples, input, cached                   int64
	latency, ttft                                 []int64
	tps                                           float64
	tpsCount, validMS                             int64
}

func reportAmount(label string, amount float64, unknown int64) string {
	if unknown > 0 {
		return fmt.Sprintf("已知%s%.6f，未知 %d 笔", label, amount, unknown)
	}
	return fmt.Sprintf("%s%.6f", label, amount)
}

func (b reportBill) archives() string {
	var counts []string
	if b.v1 > 0 {
		counts = append(counts, fmt.Sprintf("V1 %d 笔", b.v1))
	}
	if b.v2 > 0 {
		counts = append(counts, fmt.Sprintf("V2 %d 笔", b.v2))
	}
	return strings.Join(counts, "、")
}

func (r reportStats) format(costOnly bool) string {
	b := r.all
	cost := reportAmount("费用 $", b.cost, b.unknown) + "（USD 额度） · " +
		reportAmount("预估成本 ¥", b.cny, b.unknownCNY) + "（CNY）"
	if counts := b.archives(); counts != "" {
		cost += "（含 " + counts + "）"
	}
	if costOnly {
		return fmt.Sprintf("检测 %d 次 · %s", b.runs, cost)
	}
	text := fmt.Sprintf("V%d 检测 %d 次 · %s", candy.Version, r.runs, r.quality())
	if r.runs > 0 {
		text += fmt.Sprintf(" · 平均延迟 %.0fms", float64(r.ms)/float64(r.runs))
	}
	return text + fmt.Sprintf("\n  全版本 %d 次 · %s", b.runs, cost)
}

func (r reportBill) projection() string {
	const days = 30
	if r.runs == 0 {
		return "预计 30 天支出：无检测样本"
	}
	usd, cny := "未知", "未知"
	if r.runs > r.unknown {
		usd = fmt.Sprintf("$%.6f", r.cost*days)
	}
	if r.hasCNY() {
		cny = fmt.Sprintf("¥%.6f", r.cny*days)
	}
	return fmt.Sprintf("预计 %d 天支出（昨日已知费用 × %d）：CNY %s · USD 额度 %s", days, days, cny, usd)
}

func (r reportBill) hasCNY() bool { return r.runs > r.unknownCNY }

func (s *Store) reportEvents(ids []string, start, end int64) (string, error) {
	var quality, outage, recovery int
	// Both legacy and current events store the transition in the message heading.
	err := s.QueryRow(`WITH changes AS (SELECT replace(replace(data->>'message','🔴 ',''),'🟢 ','') AS msg FROM events
 WHERE data->>'channel'='' AND data->>'at'>=? AND data->>'at'<?
 AND data->>'monitor' IN (SELECT value FROM json_each(?)))
 SELECT count(*) FILTER (WHERE msg LIKE 'CandyWatch · 糖果测试异常%'),
 count(*) FILTER (WHERE msg LIKE 'CandyWatch · 接口异常%'),
 count(*) FILTER (WHERE msg LIKE 'CandyWatch · 糖果测试恢复%' OR msg LIKE 'CandyWatch · 接口恢复%')
 FROM changes`, start, end, encoded(ids)).Scan(&quality, &outage, &recovery)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("质量异常 %d · 接口异常 %d · 恢复 %d", quality, outage, recovery), nil
}

func (a *App) ongoingAlerts(channel, id string) []string {
	st := a.states[id]
	var alerts []string
	if st.Quality {
		alerts = append(alerts, "质量异常（疑似降智）")
	}
	if st.Offline {
		alerts = append(alerts, "接口异常或响应不完整")
	}
	if st.InputHigh {
		alerts = append(alerts, "输入 Token 超限")
	}
	for _, key := range []string{"drift", "peer"} {
		if item, ok := st.Incidents[key]; ok && item.Channel == "" {
			alerts = append(alerts, item.Title)
		}
	}
	return append(alerts, a.additionalAlerts(channel, id)...)
}

func reportMessage(ch Channel, header string, lines []string) notify.Message {
	var msg notify.Message
	const maxBytes = 4000
	if ch.Kind == "telegram" && ch.Bot {
		msg.Buttons = notify.TelegramMenu()
	}
	var text strings.Builder
	const cutoff = "\n… 内容过长，已截断"
	if len(header) > maxBytes-len(cutoff) {
		end := maxBytes - len(cutoff)
		for !utf8.RuneStart(header[end]) {
			end--
		}
		msg.Text = header[:end] + cutoff
		return msg
	}
	text.WriteString(header)
	for i, line := range lines {
		omitted := fmt.Sprintf("\n… 已省略 %d 条线路", len(lines)-i)
		if text.Len()+1+len(line)+len(omitted) > maxBytes {
			if text.Len()+len(omitted) <= maxBytes {
				text.WriteString(omitted)
			} else {
				text.WriteString(cutoff)
			}
			break
		}
		text.WriteByte('\n')
		text.WriteString(line)
	}
	msg.Text = text.String()
	return msg
}

// summary reads only local data. The caller holds a.Lock.
func (a *App) summary(ch Channel, command string, now time.Time) (notify.Message, error) {
	day := midnight(now)
	var title string
	var analytics bool
	switch command {
	case "/start", "/help":
		var menu strings.Builder
		menu.WriteString("CandyWatch · 本渠道查询（只读）")
		for _, row := range notify.TelegramMenu() {
			for _, b := range row {
				fmt.Fprintf(&menu, "\n%s %s", b.Data, b.Text)
			}
		}
		return reportMessage(ch, menu.String(), nil), nil
	case "/weekly":
		title = "每周报告"
		day = day.AddDate(0, 0, -7)
	case "/rank", "/best", "/health", "/latency", "/cache", "/incidents", "/compare":
		analytics = true
		for _, row := range notify.TelegramMenu() {
			for _, b := range row {
				if command == b.Data {
					title = b.Text
				}
			}
		}
	case "/status":
		title = "当前状态"
	case "/alerts":
		title = "持续告警"
	case "/startup":
		title = "服务已启动"
	case "/cost":
		title = "今日费用"
	case "/report":
		title = "今日报告"
	case "/daily":
		title = "昨日简报"
		day = day.AddDate(0, 0, -1)
	default:
		return notify.Message{}, fmt.Errorf("未知查询命令：%s", command)
	}

	var monitors []Monitor
	var ids []string
	for _, m := range a.cfg.Monitors {
		if slices.Contains(m.Channels, ch.ID) {
			monitors = append(monitors, m)
			ids = append(ids, m.ID)
		}
	}
	header := "CandyWatch · " + title
	if command == "/status" || command == "/startup" {
		header += fmt.Sprintf(" · Candy V%d", candy.Version)
	}
	if len(monitors) == 0 {
		return reportMessage(ch, header+"\n本渠道未绑定监控", nil), nil
	}
	if analytics {
		return a.analytics(ch, command, header, monitors, ids, now)
	}
	costOnly := command == "/cost"
	daily := command == "/daily"
	weekly := command == "/weekly"
	history := command == "/report" || daily || weekly
	var stats, previous map[string]*reportStats
	if history || costOnly {
		days := 1
		if weekly {
			days = 7
		}
		start, end := day.Unix(), day.AddDate(0, 0, days).Unix()
		var total reportStats
		var err error
		stats, total, err = a.reportRuns(monitors, start, end, command)
		if err != nil {
			return notify.Message{}, err
		}
		header += " · " + day.Format(time.DateOnly)
		if weekly {
			header += " 至 " + day.AddDate(0, 0, days-1).Format(time.DateOnly)
		}
		if costOnly {
			header += " · 全版本账单"
		} else {
			header += fmt.Sprintf("\n检测统计与答对成本仅 Candy V%d · 账单含全版本", candy.Version)
		}
		header += "\n" + total.format(costOnly)
		if total.all.legacy > 0 {
			header += fmt.Sprintf("\n旧记录 %d 笔缺少 CNY，按美元额度 1:1 计入人民币费用", total.all.legacy)
		}
		if daily {
			header += "\n" + total.all.projection()
		}
		if daily || weekly {
			var prior reportStats
			previous, prior, err = a.reportRuns(monitors, day.AddDate(0, 0, -days).Unix(), start, command)
			if err != nil {
				return notify.Message{}, err
			}
			header += "\n" + total.all.costChange(prior.all, weekly) + "\n" + total.cacheChange(prior) + "\n" + total.failures()
			if counts := prior.all.archives(); counts != "" {
				header += "\n上期费用含 " + counts
			}
			header += dailyHighlights(monitors, stats)
			slices.SortStableFunc(monitors, func(a, b Monitor) int {
				x, y := stats[a.ID].all, stats[b.ID].all
				switch {
				case x.hasCNY() && !y.hasCNY():
					return -1
				case !x.hasCNY() && y.hasCNY():
					return 1
				default:
					return cmp.Compare(y.cny, x.cny)
				}
			})
			const topRoutes = 3
			var top []string
			for _, m := range monitors[:min(topRoutes, len(monitors))] {
				r := stats[m.ID].all
				if !r.hasCNY() {
					break
				}
				top = append(top, fmt.Sprintf("%s ¥%.6f", fieldText(m.Name), r.cny))
			}
			if len(top) > 0 {
				header += "\n已知费用 Top 线路：" + strings.Join(top, " · ")
			}
		}
		if history {
			events, err := a.store.reportEvents(ids, start, end)
			if err != nil {
				return notify.Message{}, err
			}
			if weekly {
				header += "\n期间事件（全版本）：" + events
			} else {
				header += "\n当日事件（全版本）：" + events
			}
		}
	}

	var lines, other []string
	active := 0
	for i, m := range monitors {
		line := fieldText(m.Name)
		if history || costOnly {
			line += "：" + stats[m.ID].format(costOnly)
			if daily || weekly {
				line += "\n  " + stats[m.ID].all.costChange(previous[m.ID].all, weekly)
				line += "\n  " + stats[m.ID].failures() + " · " + stats[m.ID].cacheChange(*previous[m.ID])
			}
			if (daily || weekly) && stats[m.ID].all.hasCNY() {
				line = fmt.Sprintf("%d. %s", i+1, line)
			}
		} else if command == "/status" || command == "/startup" {
			st := a.states[m.ID]
			switch {
			case st.Running:
				line += "：检测中"
			case st.Queued:
				line += "：排队中"
			case st.Last == nil:
				line += "：暂无检测"
			case st.Last.Question == nil || st.Last.Question.Version == 0:
				line += "：最近检测版本未知"
			case st.Last.Question.Version != candy.Version:
				line += fmt.Sprintf("：最近检测为 Candy V%d，未计入 V%d", st.Last.Question.Version, candy.Version)
			default:
				line += fmt.Sprintf("：最近 %s · %dms", st.Last.Status, st.Last.MS)
			}
			if !m.Enabled {
				line += " · 定时已暂停"
			}
		}
		var alerts []string
		if !costOnly {
			alerts = a.ongoingAlerts(ch.ID, m.ID)
		}
		if len(alerts) > 0 {
			active++
			line += " · 当前：" + strings.Join(alerts, "、")
		}
		if daily || weekly || len(alerts) > 0 {
			lines = append(lines, line)
		} else if command != "/alerts" {
			other = append(other, line)
		}
	}
	header += fmt.Sprintf("\n共 %d 条线路", len(monitors))
	if !costOnly {
		header += fmt.Sprintf(" · 当前持续告警 %d 条线路", active)
	}
	if daily || weekly {
		header += "\n全版本监控费用排行（按已知 CNY 降序）"
	}
	return reportMessage(ch, header, append(lines, other...)), nil
}
