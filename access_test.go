package main

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestViewerConfiguration(t *testing.T) {
	admin, viewer := "127.0.0.1:19480", "0.0.0.0:19481"
	adminPass, viewerPass := rand.Text(), rand.Text()
	if err := validateViewer(admin, viewer, adminPass, viewerPass); err != nil {
		t.Fatal(err)
	}
	for _, v := range [][3]string{
		{admin, viewer, adminPass}, {admin, viewer, "short"}, {admin, viewer, strings.Repeat(" ", 24)},
		{admin, "", viewerPass}, {admin, "0.0.0.0:19480", viewerPass}, {"0.0.0.0:19480", viewer, viewerPass},
	} {
		if validateViewer(v[0], v[1], adminPass, v[2]) == nil {
			t.Fatal("accepted invalid viewer configuration")
		}
	}
}

func TestViewerIsolation(t *testing.T) {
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
	a.states["m"] = &State{Progress: Progress{Incidents: map[string]incident{secret: {Channel: secret}}}}
	now := time.Now().Unix()
	for _, e := range []Event{{At: now, Monitor: "m", Message: "visible-alert"}, {At: now, Monitor: "m", Channel: secret, Error: secret}, {At: now, Message: secret}} {
		if _, err := s.Exec(`INSERT INTO events(data) VALUES(?)`, encoded(e)); err != nil {
			t.Fatal(err)
		}
	}
	ap, vp := rand.Text(), rand.Text()
	admin, viewer := a.routes(ap), a.console(vp, true)
	call := func(h http.Handler, method, path, body string, cookie *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		r.Header.Set("X-CandyWatch", "1")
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
	login := func(h http.Handler, pass string, status int) *http.Cookie {
		t.Helper()
		w := call(h, "POST", "login", encoded(map[string]string{"password": pass}), nil, status)
		if status != 204 {
			return nil
		}
		return w.Result().Cookies()[0]
	}
	for _, pair := range []struct {
		h      http.Handler
		viewer bool
	}{{viewer, true}, {admin, false}} {
		var info struct{ ReadOnly *bool }
		if err := json.Unmarshal(call(pair.h, "GET", "access", "", nil, 200).Body.Bytes(), &info); err != nil || info.ReadOnly == nil || *info.ReadOnly != pair.viewer {
			t.Fatal("incorrect listener mode")
		}
		call(pair.h, "GET", "snapshot", "", nil, 401)
	}
	login(viewer, ap, 401)
	login(admin, vp, 401)
	ac, vc, second := login(admin, ap, 204), login(viewer, vp, 204), login(viewer, vp, 204)
	if vc.Name == ac.Name || vc.Value == second.Value || !vc.HttpOnly {
		t.Fatal("expected separate sessions")
	}
	call(admin, "GET", "snapshot", "", &http.Cookie{Name: ac.Name, Value: vc.Value}, 401)
	call(viewer, "GET", "snapshot", "", &http.Cookie{Name: vc.Name, Value: ac.Value}, 401)
	for _, path := range []string{"snapshot", "alerts?from=" + encoded(now-10) + "&to=" + encoded(now+1)} {
		body := call(viewer, "GET", path, "", vc, 200).Body.String()
		if strings.Contains(body, secret) || !strings.Contains(body, "visible-alert") {
			t.Fatal("invalid viewer projection: ", path)
		}
	}
	if !strings.Contains(call(admin, "GET", "snapshot", "", ac, 200).Body.String(), secret) || a.cfg.Connections[0].BaseURL != secret || a.cfg.Monitors[0].Channels[0] != secret {
		t.Fatal("viewer projection modified admin state")
	}
	for _, path := range []string{"config", "storage", "fingerprint/settings", "test/c", "run/m", "reset/m", "storage/backup", "changes", "changes/1", "future"} {
		for _, method := range []string{"GET", "POST", "PUT", "DELETE"} {
			call(viewer, method, path, "{}", vc, 403)
		}
	}
	call(viewer, "GET", "timeline?mode=24&to="+encoded(now+1), "", vc, 200)
	call(viewer, "GET", "run/987654321", "", vc, 404)
	call(viewer, "POST", "run/123", "{}", vc, 403)
	call(viewer, "POST", "timeline", "{}", vc, 403)
	call(viewer, "POST", "compare", `{"ids":["m"],"hours":1,"common":false}`, vc, 200)
	call(viewer, "POST", "logout", "", vc, 204)
	call(viewer, "GET", "snapshot", "", vc, 401)
	call(viewer, "GET", "snapshot", "", second, 200)
	for range maxFailures {
		login(viewer, ap, 401)
	}
	login(viewer, vp, 429)
	login(admin, ap, 204)
}
