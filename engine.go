package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"math"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/notify"
	"github.com/Starlight0798/CandyWatch/internal/probe"
)

// Daily accounting belongs to the reservation date, even for calls spanning midnight.
type Daily struct {
	ResetAt       int64   `json:"resetAt"`
	Spent         float64 `json:"spent"`
	SpentCNY      float64 `json:"spentCny"`
	CorrectionCNY float64 `json:"correctionCny"`
	Correction    float64 `json:"correction"`
	Unknown       bool    `json:"unknown"`
}

func midnight(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, t.Location())
}

func (d *Daily) roll(now int64) {
	if now >= d.ResetAt {
		*d = Daily{ResetAt: midnight(time.Unix(now, 0)).AddDate(0, 0, 1).Unix()}
	}
}

func (d *Daily) charge(cost, cny *float64) {
	if cost == nil || cny == nil {
		d.Unknown = true
		return
	}
	// Compensate rounding when accumulating many small charges.
	add := func(total, correction *float64, amount float64) {
		y := amount - *correction
		sum := *total + y
		*correction = (sum - *total) - y
		*total = sum
	}
	add(&d.Spent, &d.Correction, *cost)
	add(&d.SpentCNY, &d.CorrectionCNY, *cny)
}

func (d Daily) reached(unit string, cap float64) bool {
	spent := d.Spent
	if unit == "CNY" {
		spent = d.SpentCNY
	}
	return spent > 0 && math.Nextafter(spent, math.Inf(1)) >= cap
}

type Usage struct {
	Daily
	Used     int `json:"used"`
	Previous int `json:"previous"`
}

func (u Usage) blocked(m Monitor) string {
	if m.RunLimit != nil && u.Used >= *m.RunLimit {
		return "检测次数已用完"
	}
	if m.DailyBudget != nil {
		if u.Unknown {
			return "今日费用未知，已拦停"
		}
		if u.reached(m.BudgetUnit, *m.DailyBudget) {
			return "已达每日预算"
		}
	}
	return ""
}

type Progress struct {
	Usage
	CandyVersion        int    `json:"candyVersion"`
	InputHigh           bool   `json:"inputHigh"`
	Inputs              []int  `json:"inputHistory,omitempty"`
	Next                int64  `json:"next"`
	Quality             bool   `json:"quality"`
	Offline             bool   `json:"offline"`
	Window              string `json:"window"`
	Bad, Good, Down, Up int
	Recent              string              `json:"recentOutcomes,omitempty"`
	Incidents           map[string]incident `json:"incidents,omitempty"`
}
type State struct {
	Progress
	Blocked         string `json:"blocked"`
	PeerHigh        bool   `json:"peerHigh"`
	DriftHigh       bool   `json:"driftHigh"`
	Slowed          bool   `json:"slowed"`
	BaselineSamples int    `json:"baselineSamples"`
	Running         bool   `json:"running"`
	Queued          bool   `json:"queued"`
	Last            *Run   `json:"last,omitempty"`
}

// Skip whole regular slots, preserving the alignment with other monitors.
func (p *Progress) delay(m Monitor) int64 {
	if m.BackoffFactor == nil || p.Down < m.Consecutive {
		return 0
	}
	return int64((*m.BackoffFactor - 1) * m.Interval)
}

// Skip scheduled slots, even if the interval changes during backoff.
func (p *Progress) applyBackoff(m Monitor) {
	if p.delay(m) > 0 {
		for range *m.BackoffFactor - 1 {
			p.Next = scheduledNext(m, p.Next)
		}
	}
}

func (r *Run) comparableInput() bool {
	return r.Input != nil && *r.Input > 0 && (r.Status == "pass" || r.Status == "wrong" || r.Status == "format")
}

func (p *Progress) observeBaseline(m Monitor, r *Run) {
	if m.DriftRatio == nil || !r.comparableInput() {
		return
	}
	const samples = 10
	if len(p.Inputs) == samples {
		values := slices.Clone(p.Inputs)
		slices.Sort(values)
		median := (float64(values[samples/2-1]) + float64(values[samples/2])) / 2
		r.Baseline = &median
		// Freeze the reference during an incident: sustained changes cannot self-resolve.
		if r.drift() >= *m.DriftRatio {
			return
		}
		p.Inputs = p.Inputs[1:]
	}
	p.Inputs = append(p.Inputs, *r.Input)
}

func (r *Run) drift() float64 {
	v := float64(*r.Input)
	return max(v / *r.Baseline, *r.Baseline/v)
}

func (p *Progress) observeInput(m Monitor, input *int) string {
	if m.InputThreshold == nil || input == nil {
		return ""
	}
	high := *input > *m.InputThreshold
	if p.InputHigh == high {
		return ""
	}
	p.InputHigh = high
	if high {
		return fmt.Sprintf("输入 Token 超限 · %d > %d", *input, *m.InputThreshold)
	}
	return fmt.Sprintf("输入 Token 恢复 · %d ≤ %d", *input, *m.InputThreshold)
}
func (p *Progress) observe(m Monitor, status string) []string {
	var changes []string
	if status != "pass" && status != "wrong" && status != "format" {
		p.Up = 0
		p.Down++
		if !p.Offline && p.Down >= m.Consecutive {
			p.Offline = true
			changes = append(changes, "接口异常或响应不完整")
		}
		return changes
	}
	p.Down = 0
	p.Up++
	if p.Offline && p.Up >= m.Recovery {
		p.Offline = false
		changes = append(changes, "接口恢复")
	}
	if status == "pass" {
		p.Bad = 0
		p.Good++
		p.Window += "+"
	} else {
		p.Good = 0
		p.Bad++
		p.Window += "-"
	}
	if len(p.Window) > m.Window {
		p.Window = p.Window[len(p.Window)-m.Window:]
	}
	if p.Quality {
		if p.Good >= m.Recovery {
			p.Quality = false
			p.Window = ""
			changes = append(changes, "糖果测试恢复")
		}
	} else if p.Bad >= m.Consecutive || len(p.Window) == m.Window && strings.Count(p.Window, "-") >= m.Failures {
		p.Quality = true
		changes = append(changes, "糖果测试异常 · 疑似降智")
	}
	return changes
}

type App struct {
	sync.Mutex
	store       *Store
	board       boardState
	cfg         Config
	states      map[string]*State
	client      *http.Client
	retired     map[string]Daily
	queues      map[string][]job
	previous    int
	wg          sync.WaitGroup
	sending     map[string]bool
	bots        map[string]botSession
	diagnostics map[string]*activeDiagnostic
	reported    map[string]string
	pendingCost map[string][]int64
}

func newApp(s *Store) (*App, error) {
	if err := s.initFingerprint(); err != nil {
		return nil, err
	}
	if err := s.restoreOverhead(); err != nil {
		return nil, err
	}
	c, err := s.load()
	if err != nil {
		return nil, err
	}
	a := &App{cfg: c, store: s, states: map[string]*State{}, client: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if err := a.loadBoard(); err != nil {
		return nil, err
	}
	if _, err := s.Exec(`UPDATE diagnostics SET data=json_set(data,'$.status','interrupted') WHERE data->>'status'='running'`); err != nil {
		return nil, err
	}
	a.diagnostics = make(map[string]*activeDiagnostic)
	a.sending = make(map[string]bool)
	a.bots = make(map[string]botSession)
	a.reported = make(map[string]string)
	a.pendingCost = make(map[string][]int64)
	a.queues = make(map[string][]job)
	a.retired = make(map[string]Daily)
	rows, err := s.Query(`SELECT id,data FROM retired WHERE data->>'resetAt'>?`, time.Now().Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var data []byte
		var d Daily
		if err = rows.Scan(&id, &data); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(data, &d); err != nil {
			return nil, err
		}
		a.retired[id] = d
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	for _, m := range c.Monitors {
		var b []byte
		st := &State{}
		if err = s.QueryRow(`SELECT data FROM states WHERE id=?`, m.ID).Scan(&b); err != nil {
			return nil, err
		}
		var saved persistedProgress
		if err = json.Unmarshal(b, &saved); err != nil {
			return nil, err
		}
		st.Progress = saved.Progress
		last, err := s.history(m.ID, 0, 1)
		if err != nil {
			return nil, err
		}
		if len(last) > 0 && (saved.LastRunID == nil || *saved.LastRunID == last[0].ID) {
			st.Last = &last[0]
			if st.Previous == 0 {
				st.Previous = st.Last.Question.Answer
			}
		}
		// On upgrades, account for calls made today before the daily ledger existed.
		if st.ResetAt == 0 {
			start := midnight(time.Now())
			st.ResetAt = start.AddDate(0, 0, 1).Unix()
			err = s.QueryRow(`SELECT total(data->>'cost'),total(`+cnyValue+`),count(*)>count(data->>'cost') FROM runs WHERE monitor=? AND at>=? AND at<?`, m.ID, start.Unix(), st.ResetAt).Scan(&st.Spent, &st.SpentCNY, &st.Unknown)
			if err != nil {
				return nil, err
			}
		}
		st.restoreIncidents(time.Now().Unix())
		a.states[m.ID] = st
	}
	err = s.QueryRow(`SELECT question->>'answer' FROM rounds ORDER BY id DESC LIMIT 1`).Scan(&a.previous)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	// V1 persisted no version. Keep billing, reservations and transport state, but
	// never carry question-dependent samples or unsent quality alerts into V2.
	if err := s.transaction(func(tx *sql.Tx) error {
		for _, m := range c.Monitors {
			st := a.states[m.ID]
			if st.CandyVersion == candy.Version {
				continue
			}
			if st.CandyVersion != 0 && st.CandyVersion != 1 {
				return fmt.Errorf("不支持的监控题面版本：%d", st.CandyVersion)
			}
			st.CandyVersion = candy.Version
			st.Inputs, st.InputHigh, st.Quality = nil, false, false
			st.Recent, st.Window, st.Bad, st.Good = "", "", 0, 0
			for _, key := range []string{"quality", "input", "drift", "peer", "fingerprint"} {
				if err := clearIncident(tx, m, st, key); err != nil {
					return err
				}
			}
			if err := saveState(tx, m.ID, st); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	return a, nil
}
func next(now int64, interval int) int64 { n := int64(interval); return (now/n + 1) * n }
func (a *App) update(c Config) error {
	a.Lock()
	defer a.Unlock()
	if c.Revision != a.cfg.Revision {
		return errors.New("配置已更新，请关闭编辑窗口并刷新后重试")
	}
	if err := c.prepare(a.cfg); err != nil {
		return err
	}
	c.Revision++
	states := map[string]*State{}
	for _, m := range c.Monitors {
		old := a.cfg.monitor(m.ID)
		st, ok := a.states[m.ID]
		conn, prior := c.connection(m.Connection), a.cfg.connection(old.Connection)
		sameTarget := ok && reflect.DeepEqual(conn.probe(m), prior.probe(old))
		if ok && reflect.DeepEqual(m, old) && sameTarget && conn.Multiplier == prior.Multiplier && reflect.DeepEqual(conn.DailyBudget, prior.DailyBudget) && reflect.DeepEqual(c.provider(conn.Provider).DailyBudget, a.cfg.provider(prior.Provider).DailyBudget) {
			states[m.ID] = st
			continue
		}
		if ok && st.Running {
			return errors.New("该监控正在执行，请稍后编辑")
		}
		fresh := &State{Progress: Progress{CandyVersion: candy.Version, Next: scheduledNext(m, time.Now().Unix())}}
		if sameTarget {
			fresh.Last = st.Last
			fresh.Progress = st.Progress
			if old.Interval != m.Interval || !reflect.DeepEqual(old.Schedule, m.Schedule) || old.Enabled != m.Enabled || st.delay(old) != st.delay(m) {
				fresh.Next = scheduledNext(m, time.Now().Unix())
				fresh.applyBackoff(m)
			}
		}
		if ok {
			fresh.Usage = st.Usage
			if !reflect.DeepEqual(m.InputThreshold, old.InputThreshold) {
				fresh.InputHigh = false
			}
		} else {
			fresh.roll(time.Now().Unix())
		}
		states[m.ID] = fresh
	}
	for id, st := range a.states {
		if states[id] == nil && st.Running {
			return errors.New("检测中，请稍后删除")
		}
	}
	// Deleted children still count against both parent budgets until midnight.
	now := time.Now().Unix()
	retired := map[string]Daily{}
	for id, d := range a.retired {
		if d.ResetAt > now {
			retired[id] = d
		}
	}
	for _, m := range a.cfg.Monitors {
		if states[m.ID] == nil {
			conn := a.cfg.connection(m.Connection)
			for _, id := range []string{conn.ID, conn.Provider} {
				retired[id] = mergeDay(retired[id], a.states[m.ID].Daily, now)
			}
		}
	}
	sharing := a.board.settings.prune(a.cfg, c)
	err := a.store.transaction(func(tx *sql.Tx) error {
		if err := recordChanges(tx, a.cfg, c, now); err != nil {
			return err
		}
		if err := a.reconcileNotifications(tx, c, states); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM retired`); err != nil {
			return err
		}
		for id, d := range retired {
			if _, err := tx.Exec(`INSERT INTO retired VALUES(?,?)`, id, encoded(d)); err != nil {
				return err
			}
		}
		encrypted := a.store.Seal(nil, nil, []byte(encoded(c)), nil)
		if _, err := tx.Exec(`INSERT OR REPLACE INTO settings VALUES(1,?)`, encrypted); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM states`); err != nil {
			return err
		}
		for id, st := range states {
			if err := saveState(tx, id, st); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(`DELETE FROM diagnostics WHERE monitor NOT IN (SELECT id FROM states)`); err != nil {
			return err
		}
		return a.store.saveBoard(tx, sharing)
	})
	if err != nil {
		return err
	}
	a.stopChangedDiagnostics(c)
	a.stopChangedBots(c)
	a.cfg = c
	a.publishBoard(sharing)
	a.states = states
	a.retired = retired
	return nil
}

func (a *App) resetRuns(id string) error {
	a.Lock()
	defer a.Unlock()
	st := a.states[id]
	if st == nil || a.cfg.monitor(id).RunLimit == nil {
		return errors.New("监控不存在或未开启限次")
	}
	if st.Running {
		return errors.New("监控正在执行")
	}
	updated := *st
	updated.Used = 0
	updated.Incidents = maps.Clone(st.Incidents)
	if err := a.store.transaction(func(tx *sql.Tx) error {
		for _, ch := range a.cfg.monitor(id).Channels {
			if err := clearIncident(tx, a.cfg.monitor(id), &updated, "runs:"+ch); err != nil {
				return err
			}
		}
		return saveState(tx, id, &updated)
	}); err != nil {
		return err
	}
	*st = updated
	return nil
}

type ledger struct {
	Daily
	Blocked string `json:"blocked"`
}

func mergeDay(d, part Daily, now int64) Daily {
	d.roll(now)
	part.roll(now)
	d.charge(&part.Spent, &part.SpentCNY)
	d.Unknown = d.Unknown || part.Unknown
	return d
}
func (a *App) ledgers(now int64) map[string]ledger {
	totals := map[string]ledger{}
	for _, m := range a.cfg.Monitors {
		d := totals[m.Connection]
		d.Daily = mergeDay(d.Daily, a.states[m.ID].Daily, now)
		totals[m.Connection] = d
	}
	finish := func(id, label string, enabled bool, budget *float64, unit string) {
		d := totals[id]
		d.Daily = mergeDay(d.Daily, a.retired[id], now)
		if !enabled {
			d.Blocked = label + "已暂停"
		} else if msg := (Usage{Daily: d.Daily}).blocked(Monitor{DailyBudget: budget, BudgetUnit: unit}); msg != "" {
			d.Blocked = label + msg
		}
		totals[id] = d
	}
	for _, g := range a.cfg.Connections {
		// Retired charges were attributed to both ancestors at deletion time.
		p := totals[g.Provider]
		p.Daily = mergeDay(p.Daily, totals[g.ID].Daily, now)
		totals[g.Provider] = p
		finish(g.ID, "分组", g.Enabled, g.DailyBudget, g.BudgetUnit)
	}
	for _, p := range a.cfg.Providers {
		finish(p.ID, "供应商", p.Enabled, p.DailyBudget, p.BudgetUnit)
	}
	return totals
}
func (a *App) blocked(m Monitor, st State, totals map[string]ledger) string {
	g := a.cfg.connection(m.Connection)
	if reason := totals[g.Provider].Blocked; reason != "" {
		return reason
	}
	if reason := totals[g.ID].Blocked; reason != "" {
		return reason
	}
	return st.blocked(m)
}

// Snapshot a copy: an in-flight result still belongs to the day it was reserved.
func (a *App) publicStates(now int64, totals map[string]ledger) map[string]State {
	states := make(map[string]State, len(a.states))
	for _, m := range a.cfg.Monitors {
		st := *a.states[m.ID]
		st.roll(now)
		st.Blocked = a.blocked(m, st, totals)
		_, st.PeerHigh = st.Incidents["peer"]
		_, st.DriftHigh = st.Incidents["drift"]
		st.Slowed = st.delay(m) > 0
		st.BaselineSamples = len(st.Inputs)
		st.Inputs = nil
		states[m.ID] = st
	}
	return states
}

type job struct {
	m     Monitor
	q     candy.Question
	round int64
	lane  string
	peers *peerRound
}

// Monitors with a shared cap keep the same puzzle, but settle one charge
// before reserving the next. Independent budgets still run in parallel.
func (a *App) lane(m Monitor) string {
	g := a.cfg.connection(m.Connection)
	if a.cfg.provider(g.Provider).DailyBudget != nil {
		return g.Provider
	}
	if g.DailyBudget != nil {
		return g.ID
	}
	return m.ID
}

func reserve(tx *sql.Tx, st State, j job, now int64) (State, error) {
	st.roll(now)
	st.Next = scheduledNext(j.m, now)
	st.Previous = j.q.Answer
	st.Running = true
	st.Queued = false
	if j.m.RunLimit != nil {
		st.Used++
	}
	return st, saveState(tx, j.m.ID, &st)
}

var errQuestion = errors.New("糖果题自检失败，已取消本批检测")

// Record a local failure separately from model verdicts and defer scheduled
// monitors to the next normal slot, without consuming runs or budget.
func (a *App) questionFailure(batch []Monitor, now int64, manual string, cause error) error {
	if err := a.store.transaction(func(tx *sql.Tx) error {
		for _, m := range batch {
			st := *a.states[m.ID]
			if manual == "" {
				st.Next = scheduledNext(m, now)
				if err := saveState(tx, m.ID, &st); err != nil {
					return err
				}
			}
			if err := a.emit(tx, m, &State{}, "question", "系统异常 · 糖果题自检失败", "未调用模型，未计入质量统计。"+cause.Error(), m.Channels, now); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return fmt.Errorf("糖果题自检失败（%v），无法保存告警：%w", cause, err)
	}
	if manual == "" {
		for _, m := range batch {
			a.states[m.ID].Next = scheduledNext(m, now)
		}
	}
	return fmt.Errorf("%w：%v", errQuestion, cause)
}
func (a *App) dispatch(now int64, manual string) error {
	return a.dispatchWith(now, manual, candy.GenerateAvoiding)
}

func (a *App) dispatchWith(now int64, manual string, generate func(map[int]bool) (candy.Question, error)) error {
	a.Lock()
	defer a.Unlock()
	var batch []Monitor
	totals := a.ledgers(now)
	excluded := map[int]bool{a.previous: true}
	for _, m := range a.cfg.Monitors {
		st := a.states[m.ID]
		if manual != "" {
			if m.ID != manual {
				continue
			}
			if st.Running {
				return errors.New("监控正在执行")
			}
		} else if !m.Enabled || st.Running || st.Next > now {
			continue
		}
		st.roll(now)
		if reason := a.blocked(m, *st, totals); reason != "" {
			if manual != "" {
				return errors.New(reason)
			}
			continue
		}
		excluded[st.Previous] = true
		batch = append(batch, m)
	}
	if len(batch) == 0 {
		if manual != "" {
			return errors.New("监控不存在")
		}
		return nil
	}
	// Validate both halves of a split batch before making any reservations.
	q, err := generate(excluded)
	var second candy.Question
	if errors.Is(err, candy.ErrExhausted) {
		q, err = generate(map[int]bool{a.previous: true})
		if err == nil {
			second, err = generate(map[int]bool{q.Answer: true})
		}
	}
	if err != nil {
		return a.questionFailure(batch, now, manual, err)
	}
	jobs := make([]job, 0, len(batch))
	first := map[string]State{}
	err = a.store.transaction(func(tx *sql.Tx) error {
		for len(batch) > 0 {
			res, err := tx.Exec(`INSERT INTO rounds(question) VALUES(?)`, encoded(q))
			if err != nil {
				return err
			}
			round, err := res.LastInsertId()
			if err != nil {
				return err
			}
			var remaining []Monitor
			var peers *peerRound
			for _, m := range batch {
				if m.PeerRatio != nil || m.notifiesContextCost() {
					peers = &peerRound{}
					break
				}
			}
			for _, m := range batch {
				st := *a.states[m.ID]
				if st.Previous == q.Answer {
					remaining = append(remaining, m)
					continue
				}
				j := job{m, q, round, a.lane(m), peers}
				if peers != nil {
					peers.pending++
				}
				jobs = append(jobs, j)
				if _, started := first[j.lane]; !started && len(a.queues[j.lane]) == 0 {
					first[j.lane], err = reserve(tx, st, j, now)
					if err != nil {
						return err
					}
				}
			}
			batch = remaining
			if len(batch) > 0 {
				if second.Version != candy.Version || second.Answer == q.Answer {
					return errors.New("无效的拆分轮次")
				}
				q = second
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	a.previous = q.Answer
	for _, j := range jobs {
		a.queues[j.lane] = append(a.queues[j.lane], j)
		if len(a.queues[j.lane]) == 1 {
			*a.states[j.m.ID] = first[j.lane]
			a.start(j)
		} else {
			st := a.states[j.m.ID]
			st.Running = true
			st.Queued = true
		}
	}
	return nil
}
func (a *App) start(j job) {
	conn := a.cfg.connection(j.m.Connection)
	site := a.cfg.provider(conn.Provider)
	pricing := a.cfg.pricing(j.m, conn, site)
	conn.Provider = site.Name
	a.wg.Go(func() {
		a.execute(j, conn, pricing)
		a.Lock()
		defer a.Unlock()
		queue := a.queues[j.lane][1:]
		for len(queue) > 0 {
			pending := queue[0]
			st := a.states[pending.m.ID]
			st.Queued = false
			st.Running = false
			now := time.Now().Unix()
			st.roll(now)
			if a.blocked(pending.m, *st, a.ledgers(now)) == "" {
				err := a.store.transaction(func(tx *sql.Tx) error { var err error; *st, err = reserve(tx, *st, pending, now); return err })
				if err != nil {
					log.Fatal("保存检测预约失败：", err)
				}
				a.queues[j.lane] = queue
				a.start(pending)
				return
			}
			if pending.peers != nil {
				err := a.store.transaction(func(tx *sql.Tx) error { return pending.peers.finish(a, tx, nil, now) })
				if err != nil {
					log.Fatal("保存同轮比较失败：", err)
				}
			}
			queue = queue[1:]
		}
		delete(a.queues, j.lane)
	})
}
func (a *App) probeCandy(parent context.Context, m Monitor, conn Connection, pricing *Pricing, q candy.Question) Run {
	ctx, cancel := context.WithTimeout(parent, time.Duration(m.Timeout)*time.Second)
	defer cancel()
	cfg := conn.probe(m)
	start := time.Now()
	result := probe.Run(ctx, a.client, cfg, q.Prompt)
	elapsed := time.Since(start)
	r := Run{
		Result: result, At: start.Unix(), Monitor: m.ID, Name: m.Name,
		Model: m.Model, Provider: conn.Provider + " / " + conn.Name, Effort: m.Effort,
		GroupID:  conn.ID,
		Protocol: cfg.Protocol, Stream: cfg.Stream, MS: elapsed.Milliseconds(),
	}
	if r.Status == "ok" {
		// End-to-end throughput includes reasoning and time waiting for the first visible token.
		if r.Stream && r.Output != nil && elapsed > 0 {
			tps := float64(*r.Output) / elapsed.Seconds()
			r.TPS = &tps
		}
		r.Status = candy.Judge(q.Answer, r.Text)
	}
	r.estimate(pricing)
	return r
}

func (a *App) execute(j job, conn Connection, pricing *Pricing) {
	m, q, round := j.m, j.q, j.round
	r := a.probeCandy(context.Background(), m, conn, pricing, q)
	r.Round = round
	a.Lock()
	defer a.Unlock()
	st := a.states[m.ID]
	st.Running = false
	st.observe(m, r.Status)
	st.applyBackoff(m)
	st.observeBaseline(m, &r)
	st.charge(r.Cost, r.CNY)
	st.observeInput(m, r.Input)
	now := time.Now().Unix()
	err := a.store.transaction(func(tx *sql.Tx) error {
		if err := r.reference(tx, q.Prompt); err != nil {
			return err
		}
		res, err := tx.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,?,?,?)`, round, m.ID, r.At, encoded(r))
		if err != nil {
			return err
		}
		r.ID, err = res.LastInsertId()
		if err != nil {
			return err
		}
		if err := peerReferences(tx, &r, a.states); err != nil {
			return err
		}
		r.Question = &q
		st.Last = &r
		if err := a.observeContext(tx, m, r, now); err != nil {
			return err
		}
		changes, err := a.observeFingerprint(tx, m, r)
		if err != nil {
			return err
		}
		for _, change := range changes {
			if err := a.emit(tx, m, st, "fingerprint", "行为指纹", change.Message, m.Channels, now); err != nil {
				return err
			}
		}
		if err := a.observeAlerts(tx, m, st, now); err != nil {
			return err
		}
		if j.peers != nil {
			if err := j.peers.finish(a, tx, &r, now); err != nil {
				return err
			}
		}
		return saveState(tx, m.ID, st)
	})
	if err != nil {
		log.Fatal("保存检测结果失败：", err)
	}
	if err := a.pump(now); err != nil {
		log.Fatal("读取通知队列失败：", err)
	}
}
func (a *App) deliver(ch Channel, e Event) error {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	err := notify.Send(ctx, a.client, ch.target(), e.Message)
	e.Channel = ch.Name
	e.At = time.Now().Unix()
	if err != nil {
		e.Error = err.Error()
	}
	_, dbErr := a.store.Exec(`INSERT INTO events(data) VALUES(?)`, encoded(e))
	return errors.Join(err, dbErr)
}
