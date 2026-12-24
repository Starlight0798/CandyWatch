package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

//go:embed web/dist
var assets embed.FS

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
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, 0, errors.New("查询参数无效")
	}
	values, present := q["version"]
	if !present {
		return q, candy.Version, nil
	}
	if len(values) == 1 {
		switch values[0] {
		case "1":
			return q, 1, nil
		case strconv.Itoa(candy.Version):
			return q, candy.Version, nil
		}
	}
	return nil, 0, errors.New("无效的题目版本")
}

func (a *App) routes(password string) http.Handler {
	api := http.NewServeMux()
	a.auditRoutes(api)
	a.timelineRoutes(api)
	a.incidentRoutes(api)
	a.fingerprintRoutes(api)
	api.HandleFunc("GET /api/billing", a.billingSummary)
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
		q, version, err := versionQuery(r)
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
		span, ok := parsePeriod(w, r)
		if !ok {
			return
		}
		if span.To == 0 {
			b, err := a.store.stats()
			reply(w, b, err)
			return
		}
		b, err := a.store.statsWindow(span, true)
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
		rows, err := a.store.compareWindow(selection, model, span, width, *req.Common)
		reply(w, rows, err)
	})
	root := http.NewServeMux()
	sub, err := fs.Sub(assets, "web/dist")
	if err != nil {
		panic(err)
	}
	root.Handle("/", http.FileServerFS(sub))
	root.Handle("/api/", sessionHandler(api, sha256.Sum256([]byte(password)), "candy", "/api/"))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		root.ServeHTTP(w, r)
	})
}

func (a *App) managementRoutes(api *http.ServeMux) {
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
		if !decode(w, r, &c) {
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
func main() {
	addr := flag.String("listen", "127.0.0.1:8080", "HTTP listen address")
	public := flag.String("public-listen", "", "optional independent public board IPv4 listen address")
	path := flag.String("db", "candywatch.db", "SQLite path")
	restore := flag.String("restore", "", "restore offline SQLite backup and exit (stop server first)")
	skipStartup := flag.Bool("skip-startup-notice", false, "suppress startup summaries for this process during maintenance")
	flag.Parse()
	password := os.Getenv("CANDY_PASSWORD")
	key, err := hex.DecodeString(os.Getenv("CANDY_KEY"))
	if len(password) < 12 || err != nil || len(key) != 32 {
		log.Fatal("请设置 CANDY_PASSWORD（至少 12 字节）与 CANDY_KEY（64 位十六进制随机密钥）")
	}
	if *restore != "" {
		if err := restoreStorage(*path, *restore, key); err != nil {
			log.Fatal(err)
		}
		log.Print("已完成离线恢复")
		return
	}
	if *public != "" {
		if err := validateBoardListener(*addr, *public); err != nil {
			log.Fatal(err)
		}
	}
	s, err := open(*path, key)
	if err != nil {
		log.Fatal(err)
	}
	a, err := newApp(s)
	if err != nil {
		log.Fatal(err)
	}
	serve := func(network, address string, handler http.Handler) *http.Server {
		ln, err := net.Listen(network, address)
		if err != nil {
			log.Fatal(err)
		}
		srv := &http.Server{Handler: handler, ReadTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute}
		go func() {
			log.Printf("CandyWatch listening on %s", ln.Addr())
			if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
				log.Fatal(err)
			}
		}()
		return srv
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err = s.recordRelease(buildRevision()); err != nil {
		log.Fatal(err)
	}
	if err = a.startStorage(ctx); err != nil {
		log.Fatal(err)
	}
	a.board.listen = *public != ""
	servers := []*http.Server{serve("tcp", *addr, a.routes(password))}
	if *public != "" {
		servers = append(servers, serve("tcp4", *public, a.publicBoard()))
	}
	if err := a.notifications(ctx, time.Now(), !*skipStartup); err != nil {
		log.Fatal(err)
	}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			for _, srv := range servers {
				if err = srv.Shutdown(context.Background()); err != nil {
					log.Fatal(err)
				}
			}
			a.Lock()
			a.stopDiagnostics("interrupted")
			a.Unlock()
			a.wg.Wait()
			if err = s.Close(); err != nil {
				log.Fatal(err)
			}
			return
		case now := <-tick.C:
			if err := a.notifications(ctx, now, false); err != nil {
				log.Fatal(err)
			}
			if err = a.dispatch(now.Unix(), ""); err != nil {
				if errors.Is(err, errQuestion) {
					log.Print(err)
					continue
				}
				log.Fatal(err)
			}
		}
	}
}
