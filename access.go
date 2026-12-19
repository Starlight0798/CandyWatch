package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

func validateViewer(admin, viewer, password, viewerPassword string) error {
	a, err := netip.ParseAddrPort(admin)
	if err != nil || !a.Addr().IsLoopback() || a.Port() == 0 {
		return errors.New("启用只读入口时 -listen 必须绑定回环 IP 和有效端口")
	}
	v, err := netip.ParseAddrPort(viewer)
	if err != nil || !v.Addr().Is4() || v.Port() == 0 || v.Port() == a.Port() {
		return errors.New("-viewer-listen 需要 IPv4 地址和独立的有效端口")
	}
	if password == viewerPassword || !utf8.ValidString(viewerPassword) || utf8.RuneCountInString(strings.TrimSpace(viewerPassword)) < 20 {
		return errors.New("请设置独立的 CANDY_VIEWER_PASSWORD（至少 20 个字符，不可与管理密码相同）")
	}
	return nil
}

// Called only on a public copy. Never expose endpoint URLs, channel settings,
// custom routing fields, or free-form notes to the viewer.
func (c Config) viewerConfig() Config {
	c.Prices = []Price{}
	c.Channels = []Channel{}
	c.Providers = slices.Clone(c.Providers)
	for i := range c.Providers {
		p := &c.Providers[i]
		p.BaseURL, p.Website, p.Notes = "", "", ""
	}
	for i := range c.Connections {
		g := &c.Connections[i]
		g.BaseURL, g.HasHeaders, g.HasExtraBody = "", false, false
	}
	c.Monitors = slices.Clone(c.Monitors)
	for i := range c.Monitors {
		c.Monitors[i].Channels = []string{}
	}
	return c
}

func viewerAlerts(events []Event) []Event {
	return slices.DeleteFunc(events, func(e Event) bool {
		return e.Monitor == "" || e.Channel != "" || e.Error != ""
	})
}

func (a *App) viewerEvents(w http.ResponseWriter, r *http.Request) {
	p, ok := parsePeriod(w, r)
	if !ok {
		return
	}
	if p.To == 0 {
		http.Error(w, "请选择时间段", http.StatusBadRequest)
		return
	}
	events, err := collectJSON(a.store.Query(`SELECT data FROM events WHERE data->>'at'>=? AND data->>'at'<? AND data->>'monitor'!='' AND data->>'channel'='' AND data->>'error'='' ORDER BY id DESC LIMIT 200`, p.From, p.To))
	reply(w, map[string]any{"changes": []string{}, "events": events, "version": ""}, err)
}

func viewerAllowed(method, path string) bool {
	switch path {
	case "/api/snapshot", "/api/history", "/api/timeline", "/api/stats", "/api/billing", "/api/alerts", "/api/incidents", "/api/insights", "/api/fingerprint":
		return method == http.MethodGet
	case "/api/compare": // query with a JSON selection, never schedules probes
		return method == http.MethodPost
	}
	if raw, ok := strings.CutPrefix(path, "/api/run/"); ok && method == http.MethodGet {
		id, err := strconv.ParseUint(raw, 10, 63)
		return err == nil && id > 0
	}
	return false
}

const (
	sessionTTL   = 24 * time.Hour
	maxFailures  = 5
	lockDuration = 15 * time.Minute
	maxLoginIPs  = 4096
	maxSessions  = 256
)

type loginFailures struct {
	count int
	until time.Time
}

// Each listener owns a separate session store. Cookies are not scoped by port.
func authenticated(api http.Handler, password string, readOnly bool) http.Handler {
	name := "candy"
	if readOnly {
		name = "candy_viewer"
	}
	return sessionHandler(api, sha256.Sum256([]byte(password)), name, "/api/", readOnly)
}

func sessionHandler(api http.Handler, expected [32]byte, name, prefix string, readOnly bool) http.Handler {
	cookiePath := prefix
	if name == "candy_board" {
		cookiePath = strings.TrimSuffix(prefix, "/")
	}
	var mu sync.Mutex
	sessions := make(map[string]time.Time)
	failures := make(map[string]loginFailures)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if prefix == "/api/" && r.Method == "GET" && r.URL.Path == "/api/access" {
			reply(w, map[string]bool{"readOnly": readOnly}, nil)
			return
		}
		if r.Header.Get("X-CandyWatch") != "1" {
			http.Error(w, "请求来源无效", 403)
			return
		}
		if r.Method == "POST" && r.URL.Path == prefix+"login" {
			var password string
			r.Body = http.MaxBytesReader(w, r.Body, 4096)
			if prefix == "/api/" {
				var body struct{ Password string }
				if !decode(w, r, &body) {
					return
				}
				password = body.Password
			} else {
				var body struct{ Code string }
				if !decode(w, r, &body) {
					return
				}
				password = body.Code
			}
			ip, _, err := net.SplitHostPort(r.RemoteAddr)
			if err != nil {
				http.Error(w, "请求地址无效", 400)
				return
			}
			got := sha256.Sum256([]byte(password))
			mu.Lock()
			defer mu.Unlock()
			now := time.Now()
			for addr, f := range failures {
				if !now.Before(f.until) {
					delete(failures, addr)
				}
			}
			f, seen := failures[ip]
			if f.count >= maxFailures || (!seen && len(failures) >= maxLoginIPs) {
				http.Error(w, "尝试过于频繁，请稍后再试", 429)
				return
			}
			if subtle.ConstantTimeCompare(got[:], expected[:]) != 1 {
				f.count++
				f.until = now.Add(lockDuration)
				failures[ip] = f
				http.Error(w, "密码错误", 401)
				return
			}
			delete(failures, ip)
			for token, expiry := range sessions {
				if !now.Before(expiry) {
					delete(sessions, token)
				}
			}
			cookie, err := r.Cookie(name)
			if err == nil {
				delete(sessions, cookie.Value)
			}
			if len(sessions) >= maxSessions {
				http.Error(w, "在线会话已满", 429)
				return
			}
			token := rand.Text()
			sessions[token] = now.Add(sessionTTL)
			http.SetCookie(w, &http.Cookie{Name: name, Path: cookiePath, Value: token, MaxAge: int(sessionTTL.Seconds()), HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"})
			w.WriteHeader(204)
			return
		}
		cookie, err := r.Cookie(name)
		logout := r.Method == "POST" && r.URL.Path == prefix+"logout"
		valid := false
		if err == nil {
			mu.Lock()
			valid = time.Now().Before(sessions[cookie.Value])
			if logout || !valid {
				delete(sessions, cookie.Value)
			}
			mu.Unlock()
		}
		if logout {
			http.SetCookie(w, &http.Cookie{Name: name, Path: cookiePath, MaxAge: -1})
			w.WriteHeader(204)
			return
		}
		if !valid {
			http.Error(w, "请登录", 401)
			return
		}
		if readOnly && !viewerAllowed(r.Method, r.URL.Path) {
			http.Error(w, "只读入口无权执行此操作", 403)
			return
		}
		api.ServeHTTP(w, r)
	})
}
