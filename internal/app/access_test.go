package app

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestAdminAccess(t *testing.T) {
	s, err := open(filepath.Join(t.TempDir(), "test.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	secret := rand.Text()
	a.cfg.Providers = []Provider{{ID: "p", Name: "example", Website: secret, Notes: secret, BaseURL: secret}}
	a.cfg.Connections = []Connection{{ID: "g", Provider: "p", Key: &secret, BaseURL: secret, Headers: map[string]string{"X-Private": secret}, ExtraBody: map[string]any{"routing": secret}}}
	a.cfg.Monitors = []Monitor{{ID: "m", Connection: "g", Model: "model", Channels: []string{secret}}}
	a.cfg.Channels = []Channel{{ID: secret, Name: secret, URL: &secret, Secret: &secret, SiteURL: secret}}
	a.states["m"] = &State{}
	password := rand.Text()
	admin := a.routes(password, http.NotFoundHandler())
	proxy := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("X-Forwarded-Proto", "https")
		admin.ServeHTTP(w, r)
	})
	call := func(h http.Handler, method, path, body string, cookie *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		if path != "access" {
			r.Header.Set("X-CandyWatch", "1")
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d", method, path, w.Code, status)
		}
		return w
	}
	sessionCookie := func(w *httptest.ResponseRecorder) *http.Cookie {
		t.Helper()
		cookies := w.Result().Cookies()
		if len(cookies) != 1 {
			t.Fatalf("got %d session cookies, want 1", len(cookies))
		}
		return cookies[0]
	}
	var info struct{ ReadOnly *bool }
	if err := json.Unmarshal(call(admin, "GET", "access", "", nil, 200).Body.Bytes(), &info); err != nil || info.ReadOnly == nil || *info.ReadOnly {
		t.Fatal("incorrect admin access response")
	}
	call(admin, "GET", "snapshot", "", nil, 401)
	call(admin, "GET", "snapshot", "", &http.Cookie{Name: "candy", Value: rand.Text()}, 401)
	login := encoded(map[string]string{"password": password})
	local := sessionCookie(call(admin, "POST", "login", login, nil, 204))
	if local.Name != "candy" || local.Path != "/api/" || !local.HttpOnly || local.Secure || local.SameSite != http.SameSiteStrictMode {
		t.Fatal("invalid local session cookie")
	}
	if !strings.Contains(call(admin, "GET", "snapshot", "", local, 200).Body.String(), secret) || a.cfg.Connections[0].BaseURL != secret || a.cfg.Monitors[0].Channels[0] != secret {
		t.Fatal("missing admin configuration")
	}
	proxied := sessionCookie(call(proxy, "POST", "login", login, nil, 204))
	if proxied.Name != local.Name || proxied.Value == local.Value || proxied.Path != "/api/" || !proxied.Secure || !proxied.HttpOnly || proxied.SameSite != http.SameSiteStrictMode {
		t.Fatal("invalid proxied HTTPS session cookie")
	}
	call(proxy, "GET", "snapshot", "", proxied, 200)
	deleted := sessionCookie(call(proxy, "POST", "logout", "", proxied, 204))
	if deleted.Name != proxied.Name || deleted.Path != proxied.Path || !deleted.Secure || deleted.MaxAge >= 0 {
		t.Fatal("invalid logout cookie")
	}
	call(proxy, "GET", "snapshot", "", proxied, 401)
	call(admin, "GET", "snapshot", "", local, 200)
	for range maxFailures {
		call(admin, "POST", "login", encoded(map[string]string{"password": rand.Text()}), nil, 401)
	}
	call(admin, "POST", "login", login, nil, 429)
}
