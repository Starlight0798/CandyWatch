package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"reflect"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/probe"
)

const (
	maxDiagnosticRounds    = 10
	diagnosticSamples      = 20
	diagnosticHistoryLimit = 20
)

type diagnosticVariant struct {
	Protocol string `json:"protocol"`
	Stream   bool   `json:"stream"`
	Effort   string `json:"effort"`
}

// Keep only comparison metrics, never upstream response text or routing secrets.
type diagnosticResult struct {
	Round           int       `json:"round"`
	Variant         int       `json:"variant"`
	Status          string    `json:"status"`
	HTTP            int       `json:"http"`
	MS              int64     `json:"ms"`
	Input           *int      `json:"input"`
	Cached          *int      `json:"cached"`
	Output          *int      `json:"output"`
	Reasoning       *int      `json:"reasoning"`
	CNY             *float64  `json:"cny"`
	UpperCNY        *float64  `json:"upperCny"`
	AssumedUncached bool      `json:"assumedUncached,omitempty"`
	Overhead        *Overhead `json:"overhead,omitempty"`
}

type diagnosticJob struct {
	ID       string              `json:"id"`
	Revision int                 `json:"revision"`
	Model    string              `json:"model"`
	Created  int64               `json:"created"`
	Baseline diagnosticVariant   `json:"baseline"`
	Status   string              `json:"status"`
	Rounds   int                 `json:"rounds"`
	Variants []diagnosticVariant `json:"variants"`
	Results  []diagnosticResult  `json:"results"`
}

type diagnosticRequest struct {
	Revision *int `json:"revision"`
	Rounds   int  `json:"rounds"`
	Variants []struct {
		Protocol string  `json:"protocol"`
		Stream   *bool   `json:"stream"`
		Effort   *string `json:"effort"`
	} `json:"variants"`
}

func (req diagnosticRequest) validate(cfg probe.Config) ([]diagnosticVariant, error) {
	if req.Revision == nil || req.Rounds < 1 || req.Rounds > maxDiagnosticRounds || len(req.Variants) == 0 {
		return nil, errors.New("请选择组合和 1–10 轮 / Select variants and 1–10 rounds")
	}
	seen := make(map[diagnosticVariant]bool)
	var variants []diagnosticVariant
	for _, v := range req.Variants {
		if (v.Protocol != "chat" && v.Protocol != "responses") || v.Stream == nil || v.Effort == nil {
			return nil, errors.New("诊断组合无效 / Invalid diagnostic variant")
		}
		cfg.Protocol, cfg.Stream, cfg.Effort = v.Protocol, *v.Stream, *v.Effort
		if err := probe.Validate(cfg); err != nil {
			return nil, err
		}
		variant := diagnosticVariant{cfg.Protocol, cfg.Stream, cfg.Effort}
		if seen[variant] {
			return nil, errors.New("请勿重复选择组合 / Duplicate variant")
		}
		seen[variant] = true
		variants = append(variants, variant)
	}
	return variants, nil
}

type diagnosticsResponse struct {
	Revision    int             `json:"revision"`
	Jobs        []diagnosticJob `json:"jobs"`
	UnitCNY     *float64        `json:"unitCny"`
	SampleCount int             `json:"sampleCount"`
	Upper       bool            `json:"upper"`
	Estimated   bool            `json:"estimated"`
}

func (a *App) diagnosticHistory(w http.ResponseWriter, r *http.Request) {
	a.Lock()
	m := a.cfg.monitor(r.PathValue("id"))
	conn := a.cfg.connection(m.Connection)
	revision := a.cfg.Revision
	pricing := a.cfg.pricing(m, conn, a.cfg.provider(conn.Provider))
	a.Unlock()
	if m.ID == "" {
		http.NotFound(w, r)
		return
	}
	data, err := a.store.diagnosticSummary(m, pricing)
	data.Revision = revision
	reply(w, data, err)
}

func (s *Store) diagnosticSummary(m Monitor, pricing *Pricing) (diagnosticsResponse, error) {
	data := diagnosticsResponse{Jobs: []diagnosticJob{}}
	rows, err := s.Query(`SELECT data FROM diagnostics WHERE monitor=? ORDER BY rowid DESC LIMIT ?`, m.ID, diagnosticHistoryLimit)
	if err != nil {
		return data, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		var j diagnosticJob
		if err := rows.Scan(&raw); err != nil {
			return data, err
		}
		if err := json.Unmarshal(raw, &j); err != nil {
			return data, err
		}
		data.Jobs = append(data.Jobs, j)
	}
	if err := rows.Err(); err != nil || pricing == nil {
		return data, err
	}
	// Reprice recent usage at today's rates and group cache policy.
	runs, err := s.history(m.ID, 0, diagnosticSamples)
	if err != nil {
		return data, err
	}
	var total float64
	for _, run := range runs {
		if run.GroupID != m.Connection || run.Model != m.Model {
			continue
		}
		run.estimate(pricing)
		switch {
		case run.CNY != nil:
			data.Estimated = data.Estimated || run.AssumedUncached
			total += *run.CNY
		case run.UpperCNY != nil:
			total += *run.UpperCNY
			data.Upper = true
		default:
			continue
		}
		data.SampleCount++
	}
	if data.SampleCount > 0 {
		mean := total / float64(data.SampleCount)
		data.UnitCNY = &mean
	}
	return data, nil
}

// Only the worker mutates job results. App.Lock protects cancellation and admission.
type activeDiagnostic struct {
	id     string
	cancel context.CancelCauseFunc
}

func (a *App) stopDiagnostics(reason string) {
	for _, task := range a.diagnostics {
		task.cancel(errors.New(reason))
	}
}

// A diagnostic uses a snapshot of the route, timeout and effective pricing.
// Edits to unrelated monitors or notifications don't invalidate that work.
func (a *App) stopChangedDiagnostics(c Config) {
	for id, task := range a.diagnostics {
		old, m := a.cfg.monitor(id), c.monitor(id)
		prior, conn := a.cfg.connection(old.Connection), c.connection(m.Connection)
		before, site := a.cfg.provider(prior.Provider), c.provider(conn.Provider)
		if m.ID == "" || !conn.Enabled || !site.Enabled || m.Connection != old.Connection || conn.Provider != prior.Provider ||
			m.Timeout != old.Timeout || !reflect.DeepEqual(conn.probe(m), prior.probe(old)) ||
			!reflect.DeepEqual(c.pricing(m, conn, site), a.cfg.pricing(old, prior, before)) {
			task.cancel(errors.New("changed"))
		}
	}
}

func (a *App) cancelDiagnostic(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if !decode(w, r, &req) {
		return
	}
	a.Lock()
	task := a.diagnostics[r.PathValue("id")]
	if task == nil || task.id != req.ID {
		a.Unlock()
		http.Error(w, "任务已结束或不存在 / Job no longer running", http.StatusConflict)
		return
	}
	task.cancel(errors.New("cancelled"))
	a.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) startDiagnostic(w http.ResponseWriter, r *http.Request) {
	var req diagnosticRequest
	if !decode(w, r, &req) {
		return
	}
	a.Lock()
	job, err := a.scheduleDiagnostic(r.PathValue("id"), req)
	a.Unlock()
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	reply(w, job, nil)
}

func (a *App) scheduleDiagnostic(id string, req diagnosticRequest) (diagnosticJob, error) {
	var job diagnosticJob
	m := a.cfg.monitor(id)
	if m.ID == "" || req.Revision == nil || *req.Revision != a.cfg.Revision {
		return job, errors.New("配置已更新，请刷新重试 / Settings changed, refresh and try again")
	}
	conn := a.cfg.connection(m.Connection)
	site := a.cfg.provider(conn.Provider)
	cfg := conn.probe(m)
	if !conn.Enabled || !site.Enabled || (cfg.Protocol != "chat" && cfg.Protocol != "responses") {
		return job, errors.New("需要已启用的供应商和分组，以及 Chat 或 Responses 协议 / Requires an enabled provider and group with Chat or Responses")
	}
	if a.diagnostics[id] != nil {
		return job, errors.New("此监控已有诊断正在运行 / Diagnostic already running")
	}
	variants, err := req.validate(cfg)
	if err != nil {
		return job, err
	}
	job = diagnosticJob{
		ID: rand.Text(), Revision: a.cfg.Revision, Model: m.Model, Created: time.Now().Unix(),
		Baseline: diagnosticVariant{cfg.Protocol, cfg.Stream, cfg.Effort}, Status: "running",
		Rounds: req.Rounds, Variants: variants, Results: []diagnosticResult{},
	}
	err = a.store.transaction(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO diagnostics(id,monitor,data) VALUES(?,?,?)`, job.ID, id, encoded(job)); err != nil {
			return err
		}
		_, err := tx.Exec(`DELETE FROM diagnostics WHERE rowid IN (SELECT rowid FROM diagnostics WHERE monitor=? ORDER BY rowid DESC LIMIT -1 OFFSET ?)`, id, diagnosticHistoryLimit)
		return err
	})
	if err != nil {
		log.Print("创建诊断失败：", err)
		return diagnosticJob{}, errors.New("无法保存诊断 / Cannot save diagnostic")
	}
	ctx, cancel := context.WithCancelCause(context.Background())
	a.diagnostics[id] = &activeDiagnostic{job.ID, cancel}
	pricing := a.cfg.pricing(m, conn, site)
	a.wg.Go(func() {
		defer cancel(nil)
		a.runDiagnostic(ctx, m, conn, pricing, job)
	})
	return job, nil
}

func (a *App) runDiagnostic(ctx context.Context, m Monitor, conn Connection, pricing *Pricing, job diagnosticJob) {
	previous := 0
	for round := range job.Rounds {
		q, err := candy.GenerateAvoiding(map[int]bool{previous: true})
		if err != nil {
			log.Print("诊断出题失败：", err)
			job.Status = "failed"
			break
		}
		previous = q.Answer
		// Rotate the first variant so the same protocol does not always warm the cache.
		for offset := range job.Variants {
			if ctx.Err() != nil {
				break
			}
			i := (round + offset) % len(job.Variants)
			v := job.Variants[i]
			m.Protocol, m.Stream, m.Effort = v.Protocol, &v.Stream, v.Effort
			r := a.probeCandy(ctx, m, conn, pricing, q)
			if ctx.Err() != nil && r.Status == "error" {
				r.Status = "cancelled"
			}
			if err := r.reference(a.store, q.Prompt); err != nil {
				log.Print("诊断上下文估算失败：", err)
				job.Status = "failed"
			}
			job.Results = append(job.Results, diagnosticResult{
				Round: round + 1, Variant: i, Status: r.Status, HTTP: r.HTTP, MS: r.MS,
				Input: r.Input, Cached: r.Cached, Output: r.Output, Reasoning: r.Reasoning,
				CNY: r.CNY, UpperCNY: r.UpperCNY, AssumedUncached: r.AssumedUncached, Overhead: r.Overhead,
			})
			if job.Status == "failed" {
				break
			}
			if len(job.Results) < job.Rounds*len(job.Variants) && ctx.Err() == nil {
				if _, err := a.store.Exec(`UPDATE diagnostics SET data=? WHERE id=?`, encoded(job), job.ID); err != nil {
					log.Print("保存诊断进度失败：", err)
					job.Status = "failed"
					break
				}
			}
		}
		if ctx.Err() != nil || job.Status == "failed" {
			break
		}
	}
	a.Lock()
	defer a.Unlock()
	if cause := context.Cause(ctx); cause != nil {
		job.Status = cause.Error()
	} else if job.Status == "running" {
		job.Status = "completed"
	}
	if _, err := a.store.Exec(`UPDATE diagnostics SET data=? WHERE id=?`, encoded(job), job.ID); err != nil {
		log.Fatal("保存诊断结果失败：", err)
	}
	delete(a.diagnostics, m.ID)
}
