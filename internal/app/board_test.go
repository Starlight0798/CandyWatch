package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/probe"
)

func TestBoardEndToEnd(t *testing.T) {
	s, _ := timelineFixture(t, ":memory:")
	a := &App{store: s, cfg: Config{
		Providers:   []Provider{{ID: "p", Name: "private provider", Enabled: true}},
		Connections: []Connection{{ID: "g", Provider: "p", Name: "private group", Protocol: "responses", Enabled: true}},
	}}
	for _, id := range []string{"mixed", "failed", "empty", "unshared"} {
		a.cfg.Monitors = append(a.cfg.Monitors, Monitor{ID: id, Connection: "g", Model: "private model", Enabled: true})
	}
	now := time.Now().Unix()
	insert := func(id, status string, at int64) {
		t.Helper()
		r := insertTimelineRun(t, s, id, at, probe.Result{Status: status, Text: "private answer", Error: "private error", Input: new(123)})
		r.GroupID, r.Protocol, r.Model = "g", "responses", "private model"
		if _, err := s.Exec(`UPDATE runs SET data=? WHERE id=?`, encoded(r), r.ID); err != nil {
			t.Fatal(err)
		}
	}
	for i, status := range []string{"pass", "wrong", "format", "error", "timeout", "incomplete"} {
		insert("mixed", status, now-60+int64(i))
	}
	insert("mixed", "pass", now-7200)
	insert("failed", "timeout", now-60)
	insert("unshared", "pass", now-60)

	if err := a.loadBoard(); err != nil {
		t.Fatal(err)
	}
	opt := a.board.settings.BoardOptions
	if opt.EndToEnd {
		t.Fatal("end-to-end accuracy enabled by default")
	}
	opt.Enabled = true
	opt.Routes = []BoardRoute{{ID: "mixed"}, {ID: "failed"}, {ID: "empty"}}
	public := a.publicBoard(http.NotFoundHandler())
	get := func(path string, status int) string {
		t.Helper()
		r := httptest.NewRequest("GET", boardBase+path, nil)
		r.Header.Set("X-CandyWatch", "1")
		w := httptest.NewRecorder()
		public.ServeHTTP(w, r)
		if w.Code != status || strings.Contains(w.Body.String(), "private") {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	var previous string
	for _, enabled := range []bool{false, true, false} {
		opt.EndToEnd = enabled
		body := encoded(struct {
			BoardOptions
			Revision string `json:"revision"`
		}{opt, a.board.revision})
		w := httptest.NewRecorder()
		a.boardSettings(w, httptest.NewRequest("PUT", boardBase+"/settings", strings.NewReader(body)))
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		if previous != "" {
			get(previous, 409)
		}
		if err := a.loadBoard(); err != nil {
			t.Fatal(err)
		}
		var config struct {
			EndToEnd *bool `json:"endToEnd"`
		}
		if err := json.Unmarshal([]byte(get("", 200)), &config); err != nil || config.EndToEnd == nil || *config.EndToEnd != enabled {
			t.Fatalf("public setting after reload, want %t: %+v, %v", enabled, config, err)
		}
		previous = "/data?hours=1&revision=" + a.board.revision
		data := get(previous, 200)
		var response struct {
			Routes []boardLine `json:"routes"`
		}
		if err := json.Unmarshal([]byte(data), &response); err != nil || len(response.Routes) != 3 {
			t.Fatalf("unexpected routes: %v: %s", err, data)
		}
		mixed, failed, empty := response.Routes[0], response.Routes[1], response.Routes[2]
		if mixed.Total != 6 || mixed.Valid != 3 || mixed.Correct != 1 || failed.Total != 1 || empty.Total != 0 {
			t.Fatal(data)
		}
		for _, line := range response.Routes {
			if len(line.Points) != 0 || line.TimelinePoints != nil || line.Multiplier != nil || line.Price != nil || line.ContextPatterns != nil || line.ContextCost != nil {
				t.Fatalf("unrelated sharing enabled: %s", data)
			}
		}
		if !enabled {
			if strings.Contains(data, `"endToEnd"`) {
				t.Fatalf("rate present without consent: %s", data)
			}
		} else if mixed.EndToEnd == nil || *mixed.EndToEnd != 1.0/6 || failed.EndToEnd == nil || *failed.EndToEnd != 0 || empty.EndToEnd != nil {
			t.Fatalf("unexpected end-to-end rates: %s", data)
		}
	}
}
