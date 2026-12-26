package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"slices"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/notify"
)

const contextNotifySchema = `
CREATE TABLE IF NOT EXISTS context_notify(monitor TEXT PRIMARY KEY,data TEXT NOT NULL);`

type ContextNotifyConfig struct {
	Enabled      bool     `json:"enabled"`
	Baseline     bool     `json:"baseline"`
	NewMode      bool     `json:"newMode"`
	DailySummary bool     `json:"dailySummary"`
	DailyCNY     *float64 `json:"dailyCny,omitempty"`
}

func (c *ContextNotifyConfig) validate() error {
	if c == nil {
		return nil
	}
	if c.DailyCNY != nil && (*c.DailyCNY <= 0 || math.IsNaN(*c.DailyCNY) || math.IsInf(*c.DailyCNY, 0)) {
		return errors.New("额外费用阈值须大于 0")
	}
	if c.Enabled && !c.Baseline && !c.NewMode && !c.DailySummary && c.DailyCNY == nil {
		return errors.New("请至少选择一项上下文提醒")
	}
	return nil
}

// Keep informational transitions out of Progress, incidents and scoring.
// The cursor and outbox advance together, including on a day boundary.
type contextNotifyState struct {
	LastID     int64
	Inputs     []float64
	High       bool
	Reference  float64
	RaisedDay  string
	ModeDay    string
	CostDay    string
	PriorCost  string `json:",omitempty"`
	SummaryDay string
}

func loadContextNotify(tx *sql.Tx, id string) (contextNotifyState, error) {
	var s contextNotifyState
	var raw []byte
	err := tx.QueryRow(`SELECT data FROM context_notify WHERE monitor=?`, id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	err = json.Unmarshal(raw, &s)
	return s, err
}

func (s contextNotifyState) save(tx *sql.Tx, id string) error {
	_, err := tx.Exec(`INSERT OR REPLACE INTO context_notify(monitor,data) VALUES(?,?)`, id, encoded(s))
	return err
}

func (a *App) contextMessage(tx *sql.Tx, m Monitor, topic, text string, now int64) error {
	msg := notify.Message{Text: fmt.Sprintf("CandyWatch · 上下文提醒（仅供参考）\n监控：%s · %s\n%s", fieldText(m.Name), fieldText(m.Model), text)}
	e := Event{At: now, Monitor: m.ID, Name: m.Name, Message: msg.Text}
	for _, id := range m.Channels {
		if err := enqueue(tx, a.cfg.channel(id), "context:"+topic, e, msg); err != nil {
			return err
		}
	}
	return nil
}

const (
	contextHistory = 10
	contextRecent  = 5
	contextVotes   = 4
	contextRise    = 512
	contextRatio   = 1.5
	contextBand    = 64 // Same token tolerance as contextPattern.
	contextModeMin = 5
	contextWindow  = 100
)

// Comparable reported inputs remain stable when later peers revise Overhead.
func (s *contextNotifyState) addInput(tx *sql.Tx, r Run) error {
	if len(s.Inputs) == 0 {
		rows, err := tx.Query(`SELECT data->>'input' FROM current_runs WHERE monitor=? AND id<?
 AND data->>'groupId'=? AND data->>'model'=? AND data->>'protocol'=? AND data->>'stream'=? AND data->>'effort'=?
 AND data->>'status' IN ('pass','wrong','format') AND data->>'input'>0 ORDER BY id DESC LIMIT ?`,
			r.Monitor, r.ID, r.GroupID, r.Model, r.Protocol, r.Stream, r.Effort, contextWindow-1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var input float64
			if err := rows.Scan(&input); err != nil {
				return err
			}
			s.Inputs = append(s.Inputs, input)
		}
		if err := rows.Err(); err != nil {
			return err
		}
	}
	s.Inputs = append([]float64{float64(*r.Input)}, s.Inputs[:min(len(s.Inputs), contextWindow-1)]...)
	return nil
}

func (s *contextNotifyState) baseline(day string) string {
	if len(s.Inputs) < contextRecent+contextHistory {
		return ""
	}
	if !s.High {
		// Freeze the reference until recovery, so a sustained step cannot clear itself.
		s.Reference = fingerprintMedian(append([]float64(nil), s.Inputs[contextRecent:contextRecent+contextHistory]...))
	}
	high := 0
	for _, input := range s.Inputs[:contextRecent] {
		if input-s.Reference >= contextRise && input > s.Reference*contextRatio {
			high++
		}
	}
	if s.High && contextRecent-high >= contextVotes {
		s.High = false
		return fmt.Sprintf("输入基线恢复：最近 5 次中 %d 次回到范围内，历史中位数 %.1f Token。", contextRecent-high, s.Reference)
	}
	if !s.High && high >= contextVotes && s.RaisedDay != day {
		s.High, s.RaisedDay = true, day
		return fmt.Sprintf("输入基线升高：最近 5 次中 %d 次比历史中位数 %.1f Token 增加至少 512 Token 且超过 50%%。", high, s.Reference)
	}
	return ""
}

// Count interleaved occurrences, not consecutive runs. The first established
// level is the reference, not a change.
func (s *contextNotifyState) newMode(day string) string {
	if s.ModeDay == day || len(s.Inputs) < 2*contextModeMin {
		return ""
	}
	level := s.Inputs[0]
	count := 0
	for _, input := range s.Inputs {
		if math.Abs(input-level) <= contextBand {
			count++
		}
	}
	// Don't announce the original level when two levels alternate.
	if math.Abs(s.Inputs[len(s.Inputs)-1]-level) <= contextBand {
		return ""
	}
	if count != contextModeMin {
		return ""
	}
	s.ModeDay = day
	return fmt.Sprintf("新输入模式：约 %.0f Token 的档位在最近 %d 次有效输入中累计出现 %d 次。", level, len(s.Inputs), count)
}

func clearContextNotify(tx *sql.Tx, id string) error {
	if _, err := tx.Exec(`DELETE FROM outbox WHERE monitor=? AND topic LIKE 'context:%'`, id); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM context_notify WHERE monitor=?`, id)
	return err
}

func (a *App) reconcileContext(tx *sql.Tx, c Config) error {
	for _, old := range a.cfg.Monitors {
		if old.ContextNotify == nil || !old.ContextNotify.Enabled {
			continue
		}
		next := c.monitor(old.ID)
		cfg := next.ContextNotify
		if cfg == nil || !cfg.Enabled || !reflect.DeepEqual(a.cfg.connection(old.Connection).probe(old), c.connection(next.Connection).probe(next)) {
			if err := clearContextNotify(tx, old.ID); err != nil {
				return err
			}
			continue
		}
		if !reflect.DeepEqual(old.ContextNotify, cfg) {
			// Changing one rule must not re-arm unrelated daily reminders.
			if _, err := tx.Exec(`DELETE FROM outbox WHERE monitor=? AND (
 (topic='context:baseline' AND ?) OR (topic='context:mode' AND ?) OR
 (topic='context:cost' AND ?) OR (topic='context:summary' AND ?))`, old.ID,
				!cfg.Baseline, !cfg.NewMode, !reflect.DeepEqual(old.ContextNotify.DailyCNY, cfg.DailyCNY), !cfg.DailySummary); err != nil {
				return err
			}
			s, err := loadContextNotify(tx, old.ID)
			if err != nil {
				return err
			}
			if !cfg.Baseline {
				s.High = false
			}
			if !cfg.DailySummary {
				s.SummaryDay = ""
			}
			if !cfg.Baseline && !cfg.NewMode {
				s.Inputs = nil
			}
			if err := s.save(tx, old.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

func (a *App) observeContext(tx *sql.Tx, m Monitor, r Run, now int64) error {
	cfg := m.ContextNotify
	if cfg == nil || !cfg.Enabled || len(m.Channels) == 0 {
		return nil
	}
	s, err := loadContextNotify(tx, m.ID)
	if err != nil || r.ID <= s.LastID {
		return err
	}
	s.LastID = r.ID
	day := time.Unix(r.At, 0).Format(time.DateOnly)
	if cfg.DailySummary && s.SummaryDay == "" {
		s.SummaryDay = day
	}
	if (cfg.Baseline || cfg.NewMode) && r.comparableInput() {
		if err := s.addInput(tx, r); err != nil {
			return err
		}
		if cfg.Baseline {
			if text := s.baseline(day); text != "" {
				if _, err := tx.Exec(`DELETE FROM outbox WHERE monitor=? AND topic='context:baseline'`, m.ID); err != nil {
					return err
				}
				if err := a.contextMessage(tx, m, "baseline", text, now); err != nil {
					return err
				}
			}
		}
		if cfg.NewMode {
			if text := s.newMode(day); text != "" {
				if err := a.contextMessage(tx, m, "mode", text, now); err != nil {
					return err
				}
			}
		}
	}
	return s.save(tx, m.ID)
}

func (m Monitor) notifiesContextCost() bool {
	return m.ContextNotify != nil && m.ContextNotify.Enabled && m.ContextNotify.DailyCNY != nil && len(m.Channels) > 0
}

func (a *App) settleContextCost(tx *sql.Tx, r *Run, now int64) error {
	// A faster monitor can complete another round while its peers are
	// queued. Never count that other round's provisional row in this bill.
	pending := slices.DeleteFunc(a.pendingCost[r.Monitor], func(id int64) bool { return id == r.ID })
	if len(pending) == 0 {
		delete(a.pendingCost, r.Monitor)
	} else {
		a.pendingCost[r.Monitor] = pending
	}
	m := a.cfg.monitor(r.Monitor)
	if !m.notifiesContextCost() {
		return nil
	}
	s, err := loadContextNotify(tx, m.ID)
	start := midnight(time.Unix(r.At, 0))
	day := start.Format(time.DateOnly)
	if err != nil || s.LastID < r.ID || s.CostDay == day || s.PriorCost == day {
		return err
	}
	// Use only stored current-version differences, never upper bounds or cached totals.
	query := `SELECT total(max(0,data->>'$.overhead.extraCny')) FROM current_runs
 WHERE monitor=? AND at>=? AND at<?`
	args := []any{m.ID, start.Unix(), start.AddDate(0, 0, 1).Unix()}
	if len(pending) > 0 {
		query += ` AND id NOT IN (SELECT value FROM json_each(?))`
		args = append(args, encoded(pending))
	}
	var positive float64
	if err := tx.QueryRow(query, args...).Scan(&positive); err != nil {
		return err
	}
	limit := *m.ContextNotify.DailyCNY
	if positive <= limit {
		return nil
	}
	// Rounds spanning midnight may settle in reverse date order.
	s.PriorCost, s.CostDay = s.CostDay, day
	text := fmt.Sprintf("%s 已知正额外费用 ¥%.6f，超过阈值 ¥%g（相对未缓存基线，不计上限估算）。", day, positive, limit)
	if err := a.contextMessage(tx, m, "cost", text, now); err != nil {
		return err
	}
	return s.save(tx, m.ID)
}

func (a *App) contextSummary(tx *sql.Tx, m Monitor, now time.Time) error {
	s, err := loadContextNotify(tx, m.ID)
	day := now.Format(time.DateOnly)
	if err != nil || s.SummaryDay == "" || s.SummaryDay >= day {
		return err
	}
	end := midnight(now)
	start := end.AddDate(0, 0, -1)
	var runs, samples, priced, delta int64
	var positive float64
	err = tx.QueryRow(`SELECT count(*),count(d),count(c),coalesce(sum(d),0),total(max(0,c)) FROM (
 SELECT data->>'$.overhead.delta' d,data->>'$.overhead.extraCny' c FROM current_runs WHERE monitor=? AND at>=? AND at<?
)`, m.ID, start.Unix(), end.Unix()).Scan(&runs, &samples, &priced, &delta, &positive)
	if err != nil {
		return err
	}
	if runs > 0 {
		text := fmt.Sprintf("%s 上下文日报 · %d 次检测\n输入差值合计 %+d Token（可比 %d 次）\n%s（相对未缓存基线，不计上限估算）", start.Format(time.DateOnly), runs, delta, samples, reportAmount("正额外费用 ¥", positive, runs-priced))
		if err := a.contextMessage(tx, m, "summary", text, now.Unix()); err != nil {
			return err
		}
	}
	s.SummaryDay = day
	return s.save(tx, m.ID)
}
