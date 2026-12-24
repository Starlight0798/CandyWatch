package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/probe"
)

func checkBoardFields(t *testing.T, body string) {
	t.Helper()
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body), &fields); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"order", "summary", "method", "ranking", "events", "minSamples"} {
		if _, ok := fields[key]; ok {
			t.Errorf("obsolete field %q in %s", key, body)
		}
	}
}

func TestBoardLegacySettings(t *testing.T) {
	s, _ := timelineFixture(t, ":memory:")
	a := &App{store: s, cfg: Config{Monitors: []Monitor{{ID: "a"}, {ID: "b"}, {ID: "private"}}}}
	for _, tc := range []struct {
		flag         string
		wantTimeline bool
	}{{`"timeline":false,`, false}, {`"timeline":true,`, true}, {"", false}} {
		legacy := `{` + tc.flag + `"enabled":true,"mode":"password","Digest":[1],"title":"Legacy","days":7,
			"order":["ranking","summary","method","events","routes"],"minSamples":10,
			"ranking":true,"summary":true,"method":true,"events":true,"filters":false,
			"price":true,"multiplier":true,"contextCost":true,"endToEnd":true,
			"routes":[{"id":"a","alias":"A"},{"id":"b","alias":"B"}],"monitorOrder":["b","private","a"]}`
		sealed := s.Seal(nil, nil, []byte(legacy), []byte("board_settings"))
		if _, err := s.Exec(`INSERT OR REPLACE INTO board_settings VALUES(1,?)`, sealed); err != nil {
			t.Fatal(err)
		}
		if err := a.loadBoard(); err != nil {
			t.Fatal(err)
		}
		b := a.board.settings
		want := BoardOptions{
			Enabled: true, Mode: "password", Title: "Legacy", Days: 7, Timeline: tc.wantTimeline,
			Price: true, Multiplier: true, ContextCost: true, EndToEnd: true,
			Routes: []BoardRoute{{ID: "b", Alias: "B"}, {ID: "a", Alias: "A"}},
		}
		if got := b.orderedOptions(); !reflect.DeepEqual(got, want) || b.Digest != [32]byte{1} {
			t.Fatalf("legacy sharing settings changed for %q: %+v", tc.flag, got)
		}
		checkBoardFields(t, encoded(b))
	}
}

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
	if !opt.Timeline || !opt.Filters || opt.Enabled || opt.Details || opt.EndToEnd {
		t.Fatalf("unexpected defaults: %+v", opt)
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
	for _, tc := range []struct{ timeline, endToEnd bool }{{true, false}, {true, true}, {false, true}, {false, false}} {
		opt.Timeline, opt.EndToEnd = tc.timeline, tc.endToEnd
		body := encoded(struct {
			BoardOptions
			Revision string `json:"revision"`
		}{opt, a.board.revision})
		w := httptest.NewRecorder()
		a.boardSettings(w, httptest.NewRequest("PUT", boardBase+"/settings", strings.NewReader(body)))
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		checkBoardFields(t, w.Body.String())
		if previous != "" {
			get(previous, 409)
		}
		if err := a.loadBoard(); err != nil {
			t.Fatal(err)
		}
		var config struct {
			Timeline *bool `json:"timeline"`
			EndToEnd *bool `json:"endToEnd"`
		}
		configBody := get("", 200)
		checkBoardFields(t, configBody)
		if err := json.Unmarshal([]byte(configBody), &config); err != nil || config.EndToEnd == nil || *config.EndToEnd != tc.endToEnd || config.Timeline == nil || *config.Timeline != tc.timeline {
			t.Fatalf("public settings after reload, want %+v: %s, %v", tc, configBody, err)
		}
		previous = "/data?hours=1&timeline=24&revision=" + a.board.revision
		data := get(previous, 200)
		checkBoardFields(t, data)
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
		if opt.Timeline {
			if len(mixed.Points) != 6 || len(mixed.TimelinePoints) != 7 || mixed.TimelinePoints[0].At != now-7200 || mixed.Points[0].Status != "ok" || mixed.AvgMS == nil || *mixed.AvgMS != 765 {
				t.Fatalf("timeline and statistics windows not preserved: %s", data)
			}
			if strings.Contains(data, `"input"`) || strings.Contains(data, `"output"`) {
				t.Fatalf("tokens present without consent: %s", data)
			}
		}
		for _, line := range response.Routes {
			if !opt.Timeline && (len(line.Points) != 0 || line.TimelinePoints != nil) {
				t.Fatalf("points present without consent: %s", data)
			}
			if line.Multiplier != nil || line.Price != nil || line.ContextPatterns != nil || line.ContextCost != nil {
				t.Fatalf("unrelated sharing enabled: %s", data)
			}
		}
		if !tc.endToEnd {
			if strings.Contains(data, `"endToEnd"`) {
				t.Fatalf("rate present without consent: %s", data)
			}
		} else if mixed.EndToEnd == nil || *mixed.EndToEnd != 1.0/6 || failed.EndToEnd == nil || *failed.EndToEnd != 0 || empty.EndToEnd != nil {
			t.Fatalf("unexpected end-to-end rates: %s", data)
		}
	}
}
