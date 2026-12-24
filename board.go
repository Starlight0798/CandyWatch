package main

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const boardBase = "/api/board"
const boardTTL = 20 * time.Second

func validateBoardListener(admin, public string) error {
	a, err := netip.ParseAddrPort(admin)
	if err != nil || !a.Addr().IsLoopback() || a.Port() == 0 {
		return errors.New("公开看板要求管理端使用回环 IP 和有效端口")
	}
	p, err := netip.ParseAddrPort(public)
	if err != nil || !p.Addr().Is4() || p.Port() == 0 || p.Port() == a.Port() {
		return errors.New("-public-listen 需要独立的 IPv4 地址和有效端口")
	}
	return nil
}

type BoardRoute struct {
	ID    string `json:"id"`
	Alias string `json:"alias"`
}
type BoardOptions struct {
	Enabled      bool         `json:"enabled"`
	Mode         string       `json:"mode"`
	Title        string       `json:"title"`
	Description  string       `json:"description"`
	Days         int          `json:"days"`
	MinSamples   int          `json:"minSamples"`
	ShowProvider bool         `json:"showProvider"`
	ShowGroup    bool         `json:"showGroup"`
	ShowModel    bool         `json:"showModel"`
	Order        []string     `json:"order"`
	Summary      bool         `json:"summary"`
	Method       bool         `json:"method"`
	Filters      bool         `json:"filters"`
	Timeline     bool         `json:"timeline"`
	Details      bool         `json:"details"`
	Ranking      bool         `json:"ranking"`
	Events       bool         `json:"events"`
	Tokens       bool         `json:"tokens"`
	Multiplier   bool         `json:"multiplier"`
	Price        bool         `json:"price"`
	EndToEnd     bool         `json:"endToEnd"`
	Routes       []BoardRoute `json:"routes"`

	ContextHeatmap  bool `json:"contextHeatmap"`
	ContextPatterns bool `json:"contextPatterns"`
	ContextCost     bool `json:"contextCost"`
}
type boardSettings struct {
	BoardOptions
	Digest       [32]byte
	MonitorOrder []string `json:"monitorOrder,omitzero"`
}

func boardModules() []string {
	return []string{"summary", "routes", "ranking", "events", "method"}
}
func boardText(v string, n int) bool {
	return strings.TrimSpace(v) == v && utf8.RuneCountInString(v) <= n && strings.IndexFunc(v, unicode.IsControl) < 0
}
func (b BoardOptions) validateContext() error {
	if b.ContextHeatmap && (!b.Timeline || !b.Tokens) || b.ContextPatterns && !b.Tokens {
		return errors.New("上下文分布需公开 Token 用量，热力图还需开启时间轴 / Context patterns require token sharing; the heatmap also requires the timeline")
	}
	if b.ContextCost && (!b.Price || !b.Multiplier) {
		return errors.New("费用差额需公开价格和倍率 / Cost impact requires sharing prices and multipliers")
	}
	return nil
}
func (b boardSettings) validate(c Config) error {
	if b.Mode != "open" && b.Mode != "link" && b.Mode != "password" || (b.Mode == "open") != (b.Digest == [32]byte{}) {
		return errors.New("请检查访问方式和访问码 / Invalid access mode or code")
	}
	if b.Title == "" || !boardText(b.Title, 80) || !boardText(b.Description, 300) {
		return errors.New("标题或简介无效 / Invalid title or description")
	}
	if b.Days != 1 && b.Days != 7 && b.Days != 30 || b.MinSamples < 1 || b.MinSamples > 10000 || b.Details && !b.Timeline {
		return errors.New("请检查显示范围、样本数和时间线 / Invalid display options")
	}
	modules := boardModules()
	for _, name := range modules {
		if len(b.Order) != len(modules) || !slices.Contains(b.Order, name) {
			return errors.New("模块顺序无效 / Invalid module order")
		}
	}
	if b.Routes == nil || b.Enabled && len(b.Routes) == 0 {
		return errors.New("请选择公开线路 / Select routes to share")
	}
	ids, names := map[string]bool{}, map[string]bool{}
	for _, r := range b.Routes {
		if r.ID == "" || c.monitor(r.ID).ID == "" || ids[r.ID] || !boardText(r.Alias, 80) || r.Alias != "" && names[r.Alias] {
			return errors.New("线路或别名无效或重复 / Invalid or duplicate route or alias")
		}
		ids[r.ID], names[r.Alias] = true, true
	}
	if b.MonitorOrder != nil {
		if err := validateMonitorOrder(c, b.MonitorOrder); err != nil {
			return err
		}
	}
	return b.validateContext()
}

// A deleted or retargeted monitor must never transfer consent to its replacement.
func (b boardSettings) prune(old, next Config) boardSettings {
	routes := []BoardRoute{}
	for _, r := range b.Routes {
		x, y := old.monitor(r.ID), next.monitor(r.ID)
		p, q := old.connection(x.Connection), next.connection(y.Connection)
		if y.ID != "" && x.Connection == y.Connection && x.Model == y.Model && x.Effort == y.Effort && p.Provider == q.Provider && p.BaseURL == q.BaseURL && (!b.ShowGroup || p.Name == q.Name) && (!b.ShowProvider || old.provider(p.Provider).Name == next.provider(q.Provider).Name) {
			routes = append(routes, r)
		}
	}
	b.Routes = routes
	if len(routes) == 0 {
		b.Enabled = false
	}
	// Manual order follows monitor IDs, independently of sharing consent. Keep
	// surviving IDs in place and append new monitors in configuration order.
	if b.MonitorOrder != nil {
		order := make([]string, 0, len(next.Monitors))
		for _, id := range b.MonitorOrder {
			if next.monitor(id).ID != "" {
				order = append(order, id)
			}
		}
		for _, m := range next.Monitors {
			if old.monitor(m.ID).ID == "" {
				order = append(order, m.ID)
			}
		}
		b.MonitorOrder = order
	}
	return b
}

func (b boardSettings) orderedOptions() BoardOptions {
	opt := b.BoardOptions
	if b.MonitorOrder == nil {
		return opt
	}
	shared := make(map[string]BoardRoute, len(b.Routes))
	for _, route := range b.Routes {
		shared[route.ID] = route
	}
	opt.Routes = make([]BoardRoute, 0, len(b.Routes))
	for _, id := range b.MonitorOrder {
		if route, ok := shared[id]; ok {
			opt.Routes = append(opt.Routes, route)
		}
	}
	return opt
}

func (s *Store) saveBoard(tx *sql.Tx, b boardSettings) error {
	sealed := s.Seal(nil, nil, []byte(encoded(b)), []byte("board_settings"))
	_, err := tx.Exec(`INSERT OR REPLACE INTO board_settings VALUES(1,?)`, sealed)
	return err
}
func (a *App) loadBoard() error {
	var data []byte
	// Preserve the original layout for pre-editor settings without changing sharing consent.
	b := boardSettings{BoardOptions: BoardOptions{Order: boardModules(), Summary: true, Method: true, Filters: true}}
	err := a.store.QueryRow(`SELECT data FROM board_settings WHERE id=1`).Scan(&data)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		b.Title, b.Mode, b.Days, b.MinSamples, b.Routes = "CandyWatch", "open", 1, 10, []BoardRoute{}
	case err != nil:
		return err
	default:
		plain, err := a.store.Open(nil, nil, data, []byte("board_settings"))
		if err != nil {
			return err
		}
		if err = json.Unmarshal(plain, &b); err != nil {
			return err
		}
	}
	if err = b.validate(a.cfg); err != nil {
		return err
	}
	a.publishBoard(b)
	return nil
}

type boardState struct {
	listen   bool
	settings boardSettings
	revision string
	public   http.Handler
	preview  http.Handler
}

// Each publication owns its sessions and cached output. Switching policy retires both.
func (a *App) publishBoard(b boardSettings) {
	revision := rand.Text()
	api := a.boardAPI(a.cfg, b.orderedOptions(), revision)
	state := boardState{listen: a.board.listen, settings: b, revision: revision, preview: api, public: http.NotFoundHandler()}
	if b.Enabled {
		state.public = api
		if b.Mode != "open" {
			state.public = sessionHandler(api, b.Digest, "candy_board", boardBase+"/")
		}
	}
	a.board = state
}
func validateMonitorOrder(cfg Config, ids []string) error {
	if ids == nil || len(ids) != len(cfg.Monitors) {
		return errors.New("监控顺序必须包含全部监控 / Monitor order must include every monitor")
	}
	remaining := make(map[string]bool, len(ids))
	for _, m := range cfg.Monitors {
		remaining[m.ID] = true
	}
	for _, id := range ids {
		if !remaining[id] {
			return errors.New("监控顺序无效 / Invalid monitor order")
		}
		delete(remaining, id)
	}
	return nil
}

func (a *App) monitorOrder(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Revision *int     `json:"revision"`
		IDs      []string `json:"ids"`
	}
	if !decode(w, r, &in) {
		return
	}
	a.Lock()
	defer a.Unlock()
	if in.Revision == nil {
		http.Error(w, "缺少配置版本 / Missing revision", http.StatusBadRequest)
		return
	}
	if *in.Revision != a.cfg.Revision {
		http.Error(w, "配置已更新，请刷新 / Refresh settings", http.StatusConflict)
		return
	}
	if err := validateMonitorOrder(a.cfg, in.IDs); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	b := a.board.settings
	if b.MonitorOrder != nil && slices.Equal(b.MonitorOrder, in.IDs) {
		reply(w, true, nil)
		return
	}
	// Keep diagnostics applicable: the revision identifies probe configuration,
	// not presentation. Concurrent saves for the same revision serialize here.
	b.MonitorOrder = slices.Clone(in.IDs)
	if err := a.store.transaction(func(tx *sql.Tx) error { return a.store.saveBoard(tx, b) }); err != nil {
		reply(w, nil, err)
		return
	}
	a.publishBoard(b)
	reply(w, true, nil)
}

func (a *App) boardSettings(w http.ResponseWriter, r *http.Request) {
	var in struct {
		BoardOptions
		Revision string `json:"revision"`
		Code     string `json:"code"`
	}
	if r.Method == "PUT" && !decode(w, r, &in) {
		return
	}
	a.Lock()
	defer a.Unlock()
	b := a.board.settings
	if r.Method == "PUT" {
		if in.Revision != a.board.revision {
			http.Error(w, "配置已更新，请刷新 / Refresh settings", 409)
			return
		}
		if in.Mode != b.Mode {
			b.Digest = [32]byte{}
		}
		b.BoardOptions = in.BoardOptions
		if in.Code != "" {
			_, err := hex.DecodeString(in.Code)
			if in.Mode == "link" && (err != nil || len(in.Code) != 64) || in.Mode == "password" && (len(in.Code) < 12 || len(in.Code) > 128 || strings.TrimSpace(in.Code) != in.Code) {
				http.Error(w, "访问码无效 / Invalid access code", 400)
				return
			}
			b.Digest = sha256.Sum256([]byte(in.Code))
		}
		if err := b.validate(a.cfg); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		if err := a.store.transaction(func(tx *sql.Tx) error { return a.store.saveBoard(tx, b) }); err != nil {
			reply(w, nil, err)
			return
		}
		a.publishBoard(b)
	}
	reply(w, struct {
		BoardOptions
		Revision string `json:"revision"`
		Listen   bool   `json:"listen"`
		HasCode  bool   `json:"hasCode"`
	}{b.BoardOptions, a.board.revision, a.board.listen, b.Mode != "open"}, nil)
}
func (a *App) boardPreview(w http.ResponseWriter, r *http.Request) {
	a.Lock()
	h := a.board.preview
	a.Unlock()
	r.URL.Path = boardBase + strings.TrimPrefix(r.URL.Path, boardBase+"/preview")
	h.ServeHTTP(w, r)
}
func (a *App) publicBoard() http.Handler {
	sub, err := fs.Sub(assets, "web/dist")
	if err != nil {
		panic(err)
	}
	files := http.FileServerFS(sub)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		path := r.URL.Path
		if r.Method == "GET" || r.Method == "HEAD" {
			if path == "/api/access" {
				reply(w, map[string]bool{"board": true}, nil)
				return
			}
			if path == "/" || path == "/licenses.txt" || strings.HasPrefix(path, "/assets/") && fs.ValidPath(path[1:]) {
				files.ServeHTTP(w, r)
				return
			}
		}
		switch path {
		case boardBase, boardBase + "/login", boardBase + "/logout", boardBase + "/data", boardBase + "/detail":
			if r.Header.Get("X-CandyWatch") != "1" {
				http.Error(w, "Forbidden", 403)
				return
			}
			a.Lock()
			h := a.board.public
			a.Unlock()
			h.ServeHTTP(w, r)
		default:
			http.NotFound(w, r)
		}
	})
}

type boardEntry struct {
	until time.Time
	data  []byte
}

type boardWindow struct {
	hours, timelineHours, limit int
}

func parseBoardWindow(q url.Values, days int) (boardWindow, bool) {
	var window boardWindow
	if len(q["hours"]) != 1 || len(q["timeline"]) > 1 {
		return window, false
	}
	window.hours = map[string]int{"1": 1, "24": 24, "168": 168, "720": 720}[q.Get("hours")]
	if window.hours == 0 || window.hours > days*24 {
		return window, false
	}
	if !q.Has("timeline") {
		return window, !q.Has("buckets")
	}
	query, ok := parseTimeline(q.Get("timeline"), q)
	// The board groups public points in the browser, so all bucket counts share a cache entry.
	window.limit, window.timelineHours = query.limit, query.hours
	return window, ok && window.timelineHours <= days*24
}

func (a *App) boardAPI(cfg Config, b BoardOptions, revision string) http.Handler {
	var mu sync.Mutex
	cache := map[boardWindow]boardEntry{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == boardBase {
			reply(w, map[string]any{
				"mode": b.Mode, "days": b.Days, "revision": revision, "order": b.Order,
				"summary": b.Summary, "method": b.Method, "filters": b.Filters,
				"timeline": b.Timeline, "details": b.Details, "ranking": b.Ranking, "events": b.Events,
				"endToEnd": b.EndToEnd,
			}, nil)
			return
		}
		q, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil || len(q["revision"]) > 1 {
			http.Error(w, "Invalid query", 400)
			return
		}
		if q.Get("revision") != revision {
			http.Error(w, "Refresh board", 409)
			return
		}
		switch r.URL.Path {
		case boardBase + "/data":
			window, ok := parseBoardWindow(q, b.Days)
			if !ok {
				http.Error(w, "Invalid range", 400)
				return
			}
			mu.Lock()
			entry := cache[window]
			if !time.Now().Before(entry.until) {
				data, err := buildBoard(a.store, cfg, b, time.Now().Unix(), window)
				if err != nil {
					mu.Unlock()
					reply(w, nil, err)
					return
				}
				entry = boardEntry{time.Now().Add(boardTTL), []byte(encoded(data))}
				cache[window] = entry
			}
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			if _, err = w.Write(entry.data); err != nil {
				log.Print(err)
			}
		case boardBase + "/detail":
			idx, e1 := strconv.Atoi(q.Get("route"))
			at, e2 := strconv.ParseInt(q.Get("at"), 10, 64)
			slot, e3 := strconv.Atoi(q.Get("slot"))
			if !b.Details || !b.Timeline || e1 != nil || e2 != nil || e3 != nil || slot < 1 || idx < 0 || idx >= len(b.Routes) {
				http.NotFound(w, r)
				return
			}
			data, err := boardDetail(a.store, cfg, b, time.Now().Unix(), idx, at, slot)
			if errors.Is(err, sql.ErrNoRows) {
				http.NotFound(w, r)
				return
			}
			reply(w, data, err)
		default:
			http.NotFound(w, r)
		}
	})
}
