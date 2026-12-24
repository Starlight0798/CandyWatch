package main

import (
	"database/sql"
	"fmt"
	"html"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/notify"
)

// Core incidents are shared. Optional rules are scoped to a channel, since
// two recipients may have different thresholds for the very same monitor.
type incident struct {
	Title, Reason, Channel string
	Since                  int64
	Failures               int
	Reminded               map[string]int64 `json:",omitempty"`
	Until                  int64            `json:",omitempty"`
}

// Older databases have incident flags but no transition timestamps. Start
// measuring at upgrade, without re-sending an already active alert.
func (st *State) restoreIncidents(now int64) {
	for _, v := range []struct {
		key, title string
		active     bool
	}{{"quality", "糖果测试异常 · 疑似降智", st.Quality}, {"offline", "接口异常或响应不完整", st.Offline}, {"input", "输入 Token 超限", st.InputHigh}} {
		if _, ok := st.Incidents[v.key]; !v.active || ok {
			continue
		}
		if st.Incidents == nil {
			st.Incidents = map[string]incident{}
		}
		st.Incidents[v.key] = incident{Title: v.title, Reason: "升级前已触发，从升级后开始计时", Since: now}
	}
}
func (a *App) additionalAlerts(channel, monitor string) []string {
	var labels []string
	for _, item := range a.states[monitor].Incidents {
		if item.Channel == channel {
			labels = append(labels, item.Title)
		}
	}
	slices.Sort(labels)
	return labels
}

func tokenText(v *int) string {
	if v == nil {
		return "未知"
	}
	return strconv.Itoa(*v)
}
func fieldText(text string) string {
	const maxChars = 120
	chars := []rune(strings.Join(strings.Fields(text), " "))
	if len(chars) > maxChars {
		return string(chars[:maxChars]) + "…"
	}
	return string(chars)
}

func (a *App) alertMessage(m Monitor, st *State, title, reason string, now int64) notify.Message {
	g := a.cfg.connection(m.Connection)
	p := a.cfg.provider(g.Provider)
	var body strings.Builder
	fmt.Fprintf(&body, "监控：%s\n供应商：%s / %s\n模型：%s", fieldText(m.Name), fieldText(p.Name), fieldText(g.Name), fieldText(m.Model))
	if m.Effort != "" {
		fmt.Fprintf(&body, " · %s", fieldText(m.Effort))
	}
	fmt.Fprintf(&body, "\n\n%s\n", reason)
	if st.Recent != "" {
		dots := strings.NewReplacer("+", "🟢", "-", "🔴", "?", "⚪").Replace(st.Recent)
		fmt.Fprintf(&body, "最近 %d 次：%s", len(st.Recent), dots)
		valid := len(st.Recent) - strings.Count(st.Recent, "?")
		fmt.Fprintf(&body, " · 可用率 %.1f%%", 100*float64(valid)/float64(len(st.Recent)))
		if valid > 0 {
			fmt.Fprintf(&body, " · 可判定通过率 %.1f%%", 100*float64(strings.Count(st.Recent, "+"))/float64(valid))
		}
		body.WriteByte('\n')
	}
	if r := st.Last; r != nil {
		fmt.Fprintf(&body, "最近一轮 #%d · %s · %d ms", r.Round, r.Status, r.MS)
		if r.HTTP != 0 {
			fmt.Fprintf(&body, " · HTTP %d", r.HTTP)
		}
		if r.Error != "" {
			fmt.Fprintf(&body, "\n诊断：%s", fieldText(r.Error))
		}
		if st.delay(m) > 0 && m.Schedule != nil {
			fmt.Fprintf(&body, "\n已自动降频，每 %d 个计划时点检测一次", *m.BackoffFactor)
		} else if st.delay(m) > 0 {
			fmt.Fprintf(&body, "\n已自动降频至每 %d 秒一次", int64(m.Interval)+st.delay(m))
		}
		if r.Question != nil {
			fmt.Fprintf(&body, "\n正确答案：%d", r.Question.Answer)
		}
		if r.Text != "" {
			fmt.Fprintf(&body, " · 模型回答：%s", fieldText(r.Text))
		}
		fmt.Fprintf(&body, "\nToken · 输入 %s / 输出 %s / 推理 %s\n", tokenText(r.Input), tokenText(r.Output), tokenText(r.Reasoning))
		if r.Cached != nil {
			fmt.Fprintf(&body, "其中缓存读取 %d\n", *r.Cached)
		}
	}
	body.WriteString(time.Unix(now, 0).Format("2006-01-02 15:04:05 -0700"))
	heading := "CandyWatch · " + title
	return notify.Message{Text: heading + "\n" + body.String(), HTML: "<b>" + html.EscapeString(heading) + "</b>\n" + html.EscapeString(body.String())}
}

func (a *App) emit(tx *sql.Tx, m Monitor, st *State, key, title, reason string, channels []string, now int64) error {
	msg := a.alertMessage(m, st, title, reason, now)
	e := Event{At: now, Monitor: m.ID, Name: m.Name, Message: msg.Text}
	if _, err := tx.Exec(`INSERT INTO events(data) VALUES(?)`, encoded(e)); err != nil {
		return err
	}
	for _, id := range channels {
		if err := enqueue(tx, a.cfg.channel(id), key, e, msg); err != nil {
			return err
		}
	}
	return nil
}

func clearIncident(tx *sql.Tx, m Monitor, st *State, key string) error {
	delete(st.Incidents, key)
	_, err := tx.Exec(`DELETE FROM outbox WHERE monitor=? AND topic IN (?,?)`, m.ID, key, "reminder:"+key)
	return err
}

// A recovery supersedes unsent warnings and reminders for the same incident.
func (a *App) transition(tx *sql.Tx, m Monitor, st *State, key string, item incident, active, failed bool, recovery string, now int64) error {
	old, exists := st.Incidents[key]
	if exists && old.Until != 0 && old.Until <= now {
		if err := clearIncident(tx, m, st, key); err != nil {
			return err
		}
		exists = false
	}
	if exists == active {
		if exists && failed {
			old.Failures++
			st.Incidents[key] = old
		}
		return nil
	}
	ids := m.Channels
	if item.Channel != "" {
		ids = []string{item.Channel}
	}
	if err := clearIncident(tx, m, st, key); err != nil {
		return err
	}
	if active {
		item.Since = now
		if st.Incidents == nil {
			st.Incidents = make(map[string]incident)
		}
		st.Incidents[key] = item
		return a.emit(tx, m, st, key, item.Title+" 🔴", item.Reason, ids, now)
	}
	if recovery == "" {
		return nil
	}
	reason := fmt.Sprintf("异常持续 %s · 记录到 %d 次失败", time.Duration(now-old.Since)*time.Second, old.Failures)
	return a.emit(tx, m, st, key, recovery+" 🟢", reason, ids, now)
}

func (a *App) observeAlerts(tx *sql.Tx, m Monitor, st *State, now int64) error {
	r := st.Last
	outcome := "?"
	switch r.Status {
	case "pass":
		outcome = "+"
	case "wrong", "format":
		outcome = "-"
	}
	const shown = 10
	st.Recent += outcome
	if len(st.Recent) > shown {
		st.Recent = st.Recent[len(st.Recent)-shown:]
	}
	quality := incident{Title: "糖果测试异常 · 疑似降智", Failures: st.Bad, Reason: fmt.Sprintf("连续 %d 次糖果测试失败", st.Bad)}
	if st.Bad < m.Consecutive {
		quality.Failures = strings.Count(st.Window, "-")
		quality.Reason = fmt.Sprintf("最近 %d 次有效检测中有 %d 次失败", len(st.Window), quality.Failures)
	}
	if err := a.transition(tx, m, st, "quality", quality, st.Quality, outcome == "-", "糖果测试恢复", now); err != nil {
		return err
	}
	offline := incident{Title: "接口异常或响应不完整", Failures: st.Down, Reason: fmt.Sprintf("连续 %d 次请求失败或响应不完整", st.Down)}
	if err := a.transition(tx, m, st, "offline", offline, st.Offline, outcome == "?", "接口恢复", now); err != nil {
		return err
	}
	if m.InputThreshold != nil && r.Input != nil {
		input := incident{Title: "输入 Token 超限", Failures: 1, Reason: fmt.Sprintf("输入 Token %d > %d", *r.Input, *m.InputThreshold)}
		if err := a.transition(tx, m, st, "input", input, st.InputHigh, st.InputHigh, "输入 Token 恢复", now); err != nil {
			return err
		}
	}
	if r.Baseline != nil {
		high := r.drift() >= *m.DriftRatio
		item := incident{Title: "输入 Token 偏离基线", Failures: 1, Reason: fmt.Sprintf("输入 %d，历史中位数 %.1f，偏离 %.2f 倍（阈值 %g 倍）", *r.Input, *r.Baseline, r.drift(), *m.DriftRatio)}
		if err := a.transition(tx, m, st, "drift", item, high, high, "输入 Token 回到基线范围", now); err != nil {
			return err
		}
	}
	for _, id := range m.Channels {
		ch := a.cfg.channel(id)
		denied := r.HTTP == 401 || r.HTTP == 403
		if ch.AuthFailed && (denied || r.HTTP >= 200 && r.HTTP < 300) {
			auth := incident{Channel: id, Title: "API 鉴权失败", Failures: 1, Reason: fmt.Sprintf("HTTP %d，请检查 API Key 和访问权限", r.HTTP)}
			if err := a.transition(tx, m, st, "auth:"+id, auth, denied, denied, "API 鉴权恢复", now); err != nil {
				return err
			}
		}
		if ch.LatencyMS > 0 {
			slow := r.MS > int64(ch.LatencyMS)
			latency := incident{Channel: id, Title: "响应延迟异常", Failures: 1, Reason: fmt.Sprintf("耗时 %d ms > %d ms", r.MS, ch.LatencyMS)}
			if err := a.transition(tx, m, st, "slow:"+id, latency, slow, slow, "响应延迟恢复", now); err != nil {
				return err
			}
		}
	}
	return nil
}

// A round may include both parallel probes and serial, budget-limited lanes.
// Compare only after the last job settles, including jobs blocked before sending.
type peerRound struct {
	pending int
	runs    []*Run
}

func (p *peerRound) finish(a *App, tx *sql.Tx, r *Run, now int64) error {
	p.pending--
	if r != nil {
		p.runs = append(p.runs, r)
		if p.pending > 0 && a.cfg.monitor(r.Monitor).notifiesContextCost() {
			a.pendingCost[r.Monitor] = append(a.pendingCost[r.Monitor], r.ID)
		}
	}
	if p.pending > 0 {
		return nil
	}
	// A history estimate can be revised in either direction by the last
	// peer. Settle all returned jobs, even those outside the ratio sample.
	for _, run := range p.runs {
		if err := a.settleContextCost(tx, run, now); err != nil {
			return err
		}
	}
	p.runs = slices.DeleteFunc(p.runs, func(r *Run) bool { return !r.comparableInput() })
	type group struct{ model, effort string }
	type sample struct{ count, minimum int }
	groups := make(map[group]sample)
	for _, run := range p.runs {
		k := group{run.Model, run.Effort}
		s := groups[k]
		if s.count == 0 || *run.Input < s.minimum {
			s.minimum = *run.Input
		}
		s.count++
		groups[k] = s
	}
	for _, run := range p.runs {
		s := groups[group{run.Model, run.Effort}]
		st := a.states[run.Monitor]
		// Do not supersede more recent results, or report a different target.
		if s.count < 2 || st == nil || st.Last == nil || st.Last.ID != run.ID {
			continue
		}
		m := a.cfg.monitor(run.Monitor)
		if m.PeerRatio == nil {
			continue
		}
		high := float64(*run.Input)/float64(s.minimum) >= *m.PeerRatio
		item := incident{Title: "同轮输入 Token 异常偏高", Failures: 1, Reason: fmt.Sprintf("输入 %d，同轮相同模型、推理强度最低输入 %d，相差 %.2f 倍（阈值 %g 倍）", *run.Input, s.minimum, float64(*run.Input)/float64(s.minimum), *m.PeerRatio)}
		if err := a.transition(tx, m, st, "peer", item, high, high, "同轮输入 Token 差异恢复", now); err != nil {
			return err
		}
		if err := saveState(tx, m.ID, st); err != nil {
			return err
		}
	}
	return nil
}

func (a *App) checkIncidents(now int64) error {
	totals := a.ledgers(now)
	return a.store.transaction(func(tx *sql.Tx) error {
		for _, m := range a.cfg.Monitors {
			st := a.states[m.ID]
			dirty := false
			for _, id := range m.Channels {
				ch := a.cfg.channel(id)
				limit := func(key, title, reason string, on bool, until int64) error {
					topic := key + ":" + id
					old, ok := st.Incidents[topic]
					if ok == on && (!ok || old.Until == until) {
						return nil
					}
					dirty = true
					return a.transition(tx, m, st, topic, incident{Channel: id, Title: title, Reason: reason, Until: until}, on, false, "", now)
				}
				if ch.RunsExhausted && !st.Running {
					if err := limit("runs", "检测次数用完", fmt.Sprintf("已使用 %d 次，重置后可继续检测", st.Used), m.RunLimit != nil && st.Used >= *m.RunLimit, 0); err != nil {
						return err
					}
				}
				if ch.BudgetWarning || ch.BudgetExhausted {
					g := a.cfg.connection(m.Connection)
					p := a.cfg.provider(g.Provider)
					for _, scope := range []struct {
						label string
						d     Daily
						cap   *float64
						unit  string
					}{{"监控", st.Daily, m.DailyBudget, m.BudgetUnit}, {"分组", totals[g.ID].Daily, g.DailyBudget, g.BudgetUnit}, {"供应商", totals[p.ID].Daily, p.DailyBudget, p.BudgetUnit}} {
						d := scope.d
						d.roll(now)
						reached := func(fraction float64) bool {
							return scope.cap != nil && d.reached(scope.unit, fraction*(*scope.cap))
						}
						// Shared budget messages never expose spend belonging to unbound monitors.
						if ch.BudgetWarning {
							if err := limit("warn"+scope.label, scope.label+"每日预算预警", scope.unit+" · 已达到每日预算的 80%", reached(0.8) && !(ch.BudgetExhausted && reached(1)), d.ResetAt); err != nil {
								return err
							}
						}
						if ch.BudgetExhausted {
							if err := limit("spent"+scope.label, scope.label+"每日预算耗尽", scope.unit+" · 已达到每日预算上限，检测暂停至次日", reached(1), d.ResetAt); err != nil {
								return err
							}
						}
					}
				}
				if ch.RemindAfter == 0 {
					continue
				}
				for key, item := range st.Incidents {
					if item.Until != 0 || strings.HasPrefix(key, "runs:") || item.Channel != "" && item.Channel != id {
						continue
					}
					due := item.Since + int64(ch.RemindAfter)*60
					if last, ok := item.Reminded[id]; ok {
						due = last + int64(ch.RemindEvery)*60
					}
					if now < due {
						continue
					}
					reason := fmt.Sprintf("%s · 持续 %s，尚未恢复", item.Reason, time.Duration(now-item.Since)*time.Second)
					if err := a.emit(tx, m, st, "reminder:"+key, "🟠 持续异常 · "+item.Title, reason, []string{id}, now); err != nil {
						return err
					}
					if item.Reminded == nil {
						item.Reminded = map[string]int64{}
					}
					item.Reminded[id] = now
					st.Incidents[key] = item
					dirty = true
				}
			}
			if dirty {
				if err := saveState(tx, m.ID, st); err != nil {
					return err
				}
			}
		}
		return nil
	})
}
