package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if dec.Decode(dst) != nil || dec.Decode(new(any)) != io.EOF {
		http.Error(w, "请求格式错误", 400)
		return false
	}
	return true
}
func reply(w http.ResponseWriter, v any, err error) {
	if err != nil {
		log.Print(err)
		http.Error(w, "数据读取失败，请查看服务日志", 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if err = json.NewEncoder(w).Encode(v); err != nil {
		log.Print(err)
	}
}

func versionQuery(r *http.Request) (url.Values, int, error) {
	return parseVersionQuery(r, false)
}

func parseVersionQuery(r *http.Request, allowAll bool) (url.Values, int, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, 0, errors.New("查询参数无效")
	}
	values, present := q["version"]
	if allowAll && (!present || len(values) == 1 && values[0] == "all") {
		return q, allVersions, nil
	}
	if !present {
		return q, candy.Version, nil
	}
	if len(values) == 1 {
		version, err := strconv.Atoi(values[0])
		if err == nil && version >= 1 && version <= candy.Version && strconv.Itoa(version) == values[0] {
			return q, version, nil
		}
	}
	return nil, 0, errors.New("无效的题目版本")
}

func (a *App) routes(password string, dashboard http.Handler) http.Handler {
	api := http.NewServeMux()
	a.auditRoutes(api)
	a.timelineRoutes(api)
	a.incidentRoutes(api)
	a.fingerprintRoutes(api)
	api.HandleFunc("GET /api/billing", a.billingSummary)
	api.HandleFunc("GET /api/billing/usage/{id}", a.forecastUsage)
	a.insightRoutes(api)
	a.storageRoutes(api)
	a.managementRoutes(api)
	api.HandleFunc("GET /api/snapshot", func(w http.ResponseWriter, r *http.Request) {
		a.Lock()
		recent, err := a.store.history("", 0, 120)
		events, e := a.store.events()
		now := time.Now().Unix()
		totals := a.ledgers(now)
		order := a.board.settings.MonitorOrder
		payload := encoded(map[string]any{
			"config": a.cfg.public(), "manualOrder": order != nil, "monitorOrder": order,
			"ledgers": totals, "states": a.publicStates(now, totals), "recent": recent, "events": events,
		})
		a.Unlock()
		if err == nil && e == nil {
			digest := sha256.Sum256([]byte(payload))
			tag := `"` + hex.EncodeToString(digest[:]) + `"`
			w.Header().Set("Cache-Control", "private, no-cache")
			w.Header().Set("ETag", tag)
			if r.Header.Get("If-None-Match") == tag {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
		reply(w, json.RawMessage(payload), errors.Join(err, e))
	})
	api.HandleFunc("GET /api/history", func(w http.ResponseWriter, r *http.Request) {
		var before, after int64
		q, version, err := parseVersionQuery(r, true)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if q.Has("before") {
			before, err = strconv.ParseInt(q.Get("before"), 10, 64)
			if err != nil || before <= 0 {
				http.Error(w, "无效游标", 400)
				return
			}
		}
		if q.Has("after") {
			after, err = strconv.ParseInt(q.Get("after"), 10, 64)
			if err != nil || after <= 0 || before > 0 && before <= after {
				http.Error(w, "无效游标", 400)
				return
			}
		}
		status := q.Get("status")
		switch status {
		case "", "abnormal", "wrong", "format", "timeout", "error", "incomplete", "pass":
		default:
			http.Error(w, "无效检测结果", 400)
			return
		}
		span, ok := parsePeriod(w, r)
		if !ok {
			return
		}
		list, err := a.store.historyPage(q.Get("monitor"), before, after, 101, span, version, status)
		reply(w, map[string]any{"rows": list[:min(100, len(list))], "more": len(list) > 100}, err)
	})
	api.HandleFunc("GET /api/stats", func(w http.ResponseWriter, r *http.Request) {
		_, version, err := versionQuery(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		span, ok := parsePeriod(w, r)
		if !ok {
			return
		}
		b, err := a.store.versionStats(span, span.To != 0, version)
		reply(w, b, err)
	})
	api.HandleFunc("POST /api/compare", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			IDs    []string
			Hours  int
			Common *bool
		}
		if !decode(w, r, &req) {
			return
		}
		width, ok := map[int]int{1: 60, 6: 300, 24: 900, 168: 3600}[req.Hours]
		if !ok || req.Common == nil || len(req.IDs) == 0 {
			http.Error(w, "请选择监控项、比较范围和同轮条件", 400)
			return
		}
		a.Lock()
		cfg := a.cfg
		a.Unlock()
		selection := map[string]string{}
		var model string
		for _, id := range req.IDs {
			m := cfg.monitor(id)
			_, dup := selection[id]
			if m.ID == "" || dup || model != "" && model != m.Model {
				http.Error(w, "请选择相同模型的不同监控项", 400)
				return
			}
			model = m.Model
			selection[id] = m.Effort
		}
		since := time.Now().Add(-time.Duration(req.Hours) * time.Hour).Unix()
		span, ok := parsePeriod(w, r)
		if !ok {
			return
		}
		if span.To == 0 {
			span = period{since, time.Now().Unix() + 1}
		}
		_, version, err := versionQuery(r)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		rows, err := a.store.compareWindow(selection, model, span, width, *req.Common, version)
		reply(w, rows, err)
	})
	root := http.NewServeMux()
	root.Handle("/", dashboard)
	root.Handle("/api/", sessionHandler(api, sha256.Sum256([]byte(password)), "candy", "/api/"))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		root.ServeHTTP(w, r)
	})
}

// Load only the requested editor field, never whole credentials or polling snapshots.
func (a *App) savedField(get func(Config, string) (any, bool)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		a.Lock()
		value, ok := get(a.cfg, r.PathValue("id"))
		revision := a.cfg.Revision
		a.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Get("revision") != strconv.Itoa(revision) {
			http.Error(w, "配置已更新，请重新打开编辑器", http.StatusConflict)
			return
		}
		reply(w, value, nil)
	}
}

func (a *App) managementRoutes(api *http.ServeMux) {
	api.HandleFunc("GET /api/connections/{id}/headers", a.savedField(func(c Config, id string) (any, bool) {
		g := c.connection(id)
		return g.Headers, g.ID != ""
	}))
	api.HandleFunc("GET /api/connections/{id}/extraBody", a.savedField(func(c Config, id string) (any, bool) {
		g := c.connection(id)
		return g.ExtraBody, g.ID != ""
	}))
	api.HandleFunc("GET /api/channels/{id}/url", a.savedField(func(c Config, id string) (any, bool) {
		ch := c.channel(id)
		switch ch.Kind {
		case "dingtalk", "telegram", "webhook":
			return ch.URL, ch.URL != nil
		}
		return nil, false
	}))
	api.HandleFunc("GET /api/context", a.contextAnalysis)
	api.HandleFunc("GET /api/diagnostics/{id}", a.diagnosticHistory)
	api.HandleFunc("POST /api/diagnostics/{id}", a.startDiagnostic)
	api.HandleFunc("POST /api/diagnostics/{id}/cancel", a.cancelDiagnostic)
	api.HandleFunc("PUT /api/monitor-order", a.monitorOrder)
	api.HandleFunc("GET /api/board/settings", a.boardSettings)
	api.HandleFunc("PUT /api/board/settings", a.boardSettings)
	api.HandleFunc("GET /api/board/preview", a.boardPreview)
	api.HandleFunc("GET /api/board/preview/", a.boardPreview)
	api.HandleFunc("POST /api/billing/preview", a.backfill(false))
	api.HandleFunc("POST /api/billing/apply", a.backfill(true))
	api.HandleFunc("PUT /api/config", func(w http.ResponseWriter, r *http.Request) {
		var c Config
		a.Lock()
		c.ForecastSamples = a.cfg.ForecastSamples
		a.Unlock()
		if !decode(w, r, &c) {
			return
		}
		if c.ForecastSamples == 0 {
			http.Error(w, "费用预估样本数须为 1–1000 的整数", 400)
			return
		}
		if err := a.update(c); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		w.WriteHeader(204)
	})
	api.HandleFunc("POST /api/reset/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := a.resetRuns(r.PathValue("id")); err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		w.WriteHeader(204)
	})
	api.HandleFunc("POST /api/run/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := a.dispatch(time.Now().Unix(), r.PathValue("id")); err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		w.WriteHeader(204)
	})
	api.HandleFunc("POST /api/test/{id}", func(w http.ResponseWriter, r *http.Request) {
		a.Lock()
		ch := a.cfg.channel(r.PathValue("id"))
		a.Unlock()
		if ch.ID == "" {
			http.NotFound(w, r)
			return
		}
		if err := a.deliver(ch, Event{Message: "CandyWatch · 通知渠道测试"}); err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		w.WriteHeader(204)
	})
}
