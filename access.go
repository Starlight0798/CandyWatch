package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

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

func sessionHandler(api http.Handler, expected [32]byte, name, prefix string) http.Handler {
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
			reply(w, map[string]bool{"readOnly": false}, nil)
			return
		}
		if r.Header.Get("X-CandyWatch") != "1" {
			http.Error(w, "请求来源无效", 403)
			return
		}
		setCookie := func(value string, maxAge int) {
			http.SetCookie(w, &http.Cookie{
				Name: name, Path: cookiePath, Value: value, MaxAge: maxAge,
				HttpOnly: true, SameSite: http.SameSiteStrictMode,
				Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https",
			})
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
			setCookie(token, int(sessionTTL.Seconds()))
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
			setCookie("", -1)
			w.WriteHeader(204)
			return
		}
		if !valid {
			http.Error(w, "请登录", 401)
			return
		}
		api.ServeHTTP(w, r)
	})
}
