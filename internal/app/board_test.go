package app

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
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
		flags                     string
		timeline, tokens, heatmap bool
	}{
		{`"timeline":false,`, false, false, false},
		{`"timeline":true,`, true, false, false},
		{`"timeline":true,"tokens":true,`, true, true, false},
		{`"timeline":true,"tokens":true,"contextHeatmap":true,`, true, true, true},
		{"", false, false, false},
	} {
		legacy := `{` + tc.flags + `"enabled":true,"mode":"password","Digest":[1],"title":"Legacy","days":7,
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
			Enabled: true, Mode: "password", Title: "Legacy", Days: 7, Timeline: tc.timeline,
			Tokens: tc.tokens, ContextHeatmap: tc.heatmap,
			Price: true, Multiplier: true, ContextCost: true, EndToEnd: true,
			Routes: []BoardRoute{{ID: "b", Alias: "B"}, {ID: "a", Alias: "A"}},
		}
		if got := b.orderedOptions(); !reflect.DeepEqual(got, want) || b.Digest != [32]byte{1} {
			t.Fatalf("legacy sharing settings changed for %q: %+v", tc.flags, got)
		}
		checkBoardFields(t, encoded(b))
	}
}

func TestBoardScenarioDetail(t *testing.T) {
	s, _ := timelineFixture(t, ":memory:")
	cfg := Config{
		Providers:   []Provider{{ID: "p"}},
		Connections: []Connection{{ID: "g", Provider: "p", Protocol: "responses"}},
		Monitors:    []Monitor{{ID: "m", Connection: "g", Model: "model"}},
	}
	opt := BoardOptions{Timeline: true, Details: true, Days: 1, Routes: []BoardRoute{{ID: "m"}}}
	q := candy.Generate(1, 0)
	answer := strconv.Itoa(q.Answer)
	r := insertTimelineRun(t, s, "m", 100, probe.Result{Status: "pass", Text: answer})
	r.GroupID, r.Protocol = "g", "responses"
	storageExec(t, s, `UPDATE runs SET data=? WHERE id=?`, encoded(r), r.ID)
	storageExec(t, s, `UPDATE rounds SET question=? WHERE id=?`, encoded(q), r.Round)
	got, err := boardDetail(s, cfg, opt, 101, 0, 100, 1)
	if err != nil || !reflect.DeepEqual(got, map[string]string{"question": q.Prompt, "expected": answer, "answer": answer}) {
		t.Fatalf("scenario detail: %+v %v", got, err)
	}
	q.Prompt += "private"
	storageExec(t, s, `UPDATE rounds SET question=? WHERE id=?`, encoded(q), r.Round)
	if _, err := boardDetail(s, cfg, opt, 101, 0, 100, 1); err != sql.ErrNoRows {
		t.Fatalf("unverified prompt: %v", err)
	}
}

func TestBoardCrossVersionTimeline(t *testing.T) {
	s, _ := timelineFixture(t, ":memory:")
	cfg := Config{
		Providers:   []Provider{{ID: "p", Enabled: true}},
		Connections: []Connection{{ID: "g", Provider: "p", Protocol: "responses", Enabled: true}},
		Monitors:    []Monitor{{ID: "m", Connection: "g", Model: "model", Enabled: true}},
	}
	opt := BoardOptions{Timeline: true, Details: true, EndToEnd: true, Days: 1, Routes: []BoardRoute{{ID: "m"}}}
	q := candy.Generate(1, 0)
	insert := func(version int, status string) Run {
		t.Helper()
		r := insertTimelineRun(t, s, "m", 100, probe.Result{Status: status, Text: "private", Input: new(123)})
		r.GroupID, r.Protocol = "g", "responses"
		question := q
		question.Version = version
		if version != candy.Version {
			question.Prompt, r.MS = "private", 999
		}
		storageExec(t, s, `UPDATE runs SET data=? WHERE id=?`, encoded(r), r.ID)
		storageExec(t, s, `UPDATE rounds SET question=? WHERE id=?`, encoded(question), r.Round)
		return r
	}
	line := func(window boardWindow) boardLine {
		t.Helper()
		data, err := buildBoard(s, cfg, opt, 101, window)
		if err != nil {
			t.Fatal(err)
		}
		body := encoded(data)
		if strings.Contains(body, "private") || strings.Contains(body, `"input"`) {
			t.Fatalf("unexpected public fields: %s", body)
		}
		return data.(map[string]any)["routes"].([]boardLine)[0]
	}
	old := insert(1, "pass")
	storageExec(t, s, `INSERT INTO changes(at,monitor,cutoff,label,detail) VALUES(100,'m',?,'','[{"field":"接入配置"}]')`, old.ID)
	insert(1, "wrong")
	insert(2, "timeout")
	legacy := line(boardWindow{hours: 1})
	if len(legacy.Points) != 2 || legacy.Total != 0 || legacy.Status != "unknown" || legacy.EndToEnd != nil || legacy.AvgMS != nil {
		t.Fatalf("legacy-only route: %+v", legacy)
	}
	insert(3, "pass")
	insert(2, "error")
	mixed := line(boardWindow{hours: 1, timelineHours: 1})
	if mixed.Total != 1 || mixed.Valid != 1 || mixed.Correct != 1 || mixed.Status != "normal" || mixed.EndToEnd == nil || *mixed.EndToEnd != 1 || mixed.AvgMS == nil || *mixed.AvgMS != 765 {
		t.Fatalf("legacy checks affected metrics: %+v", mixed)
	}
	if len(mixed.Points) != 4 || !reflect.DeepEqual(mixed.Points, mixed.TimelinePoints) {
		t.Fatalf("cross-version windows: %+v", mixed)
	}
	for i, version := range []int{1, 2, 3, 2} {
		pt := mixed.Points[i]
		if pt.Slot != i+1 || pt.Version != version {
			t.Fatalf("unexpected point %d: %+v", i, pt)
		}
		detail, err := boardDetail(s, cfg, opt, 101, 0, pt.At, pt.Slot)
		if version == candy.Version {
			if err != nil || detail.(map[string]string)["question"] != q.Prompt {
				t.Fatalf("current detail: %v %v", detail, err)
			}
		} else if err != sql.ErrNoRows || detail != nil {
			t.Fatalf("legacy detail: %v %v", detail, err)
		}
	}
	limited := line(boardWindow{hours: 1, limit: 2})
	if !reflect.DeepEqual(limited.TimelinePoints, mixed.Points[2:]) {
		t.Fatalf("recent checks: %+v", limited)
	}
	opt.Timeline, opt.Details = false, false
	if hidden := line(boardWindow{hours: 1}); hidden.Total != 1 || len(hidden.Points) != 0 || hidden.TimelinePoints != nil {
		t.Fatalf("timeline disabled: %+v", hidden)
	}
}

func TestBoardContextSharing(t *testing.T) {
	s, _ := timelineFixture(t, ":memory:")
	a := &App{store: s, cfg: Config{
		Providers:   []Provider{{ID: "private-provider"}},
		Connections: []Connection{{ID: "private-group", Provider: "private-provider", Protocol: "responses"}},
		Monitors:    []Monitor{{ID: "private-monitor", Connection: "private-group", Model: "private-model"}},
	}}
	r := insertTimelineRun(t, s, "private-monitor", time.Now().Unix()-60, probe.Result{
		Status: "pass", Input: new(123), Output: new(8), Text: "private answer", Error: "private error",
	})
	r.GroupID, r.Protocol, r.Model = "private-group", "responses", "private-model"
	r.Baseline = new(145.0)
	r.Overhead = &Overhead{Base: 130, Source: "private source", Delta: -7, ExtraCNY: new(0.01)}
	if _, err := s.Exec(`UPDATE runs SET data=? WHERE id=?`, encoded(r), r.ID); err != nil {
		t.Fatal(err)
	}
	if err := a.loadBoard(); err != nil {
		t.Fatal(err)
	}
	if a.board.settings.ContextHeatmap {
		t.Fatal("new board shares deltas by default")
	}
	public := a.publicBoard(http.NotFoundHandler())
	for _, tc := range []struct {
		name string
		opt  BoardOptions
		code int
	}{
		{"both", BoardOptions{Timeline: true, Tokens: true, ContextHeatmap: true}, 200},
		{"delta only", BoardOptions{Timeline: true, ContextHeatmap: true}, 200},
		{"no timeline", BoardOptions{Tokens: true, ContextHeatmap: true}, 400},
		{"patterns without usage", BoardOptions{Timeline: true, ContextHeatmap: true, ContextPatterns: true}, 400},
		{"cost without price", BoardOptions{ContextCost: true, Multiplier: true}, 400},
		{"cost without multiplier", BoardOptions{ContextCost: true, Price: true}, 400},
		{"patterns without delta", BoardOptions{Timeline: true, Tokens: true, ContextPatterns: true}, 200},
		{"neither", BoardOptions{Timeline: true}, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opt := tc.opt
			opt.Enabled, opt.Mode, opt.Title, opt.Days = true, "open", "Board", 1
			opt.Routes = []BoardRoute{{ID: r.Monitor}}
			body := encoded(struct {
				BoardOptions
				Revision string `json:"revision"`
			}{opt, a.board.revision})
			w := httptest.NewRecorder()
			a.boardSettings(w, httptest.NewRequest("PUT", boardBase+"/settings", strings.NewReader(body)))
			if w.Code != tc.code {
				t.Fatalf("settings: %d %s", w.Code, w.Body)
			}
			if tc.code != 200 {
				return
			}
			if err := a.loadBoard(); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(a.board.settings.BoardOptions, opt) {
				t.Fatalf("sharing changed on reload: %+v", a.board.settings.BoardOptions)
			}
			req := httptest.NewRequest("GET", boardBase+"/data?hours=1&timeline=24&revision="+a.board.revision, nil)
			req.Header.Set("X-CandyWatch", "1")
			w = httptest.NewRecorder()
			public.ServeHTTP(w, req)
			var data struct {
				ContextHeatmap bool `json:"contextHeatmap"`
				Routes         []struct {
					Points, TimelinePoints []map[string]any
					ContextPatterns        *boardPatterns
				}
			}
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil || len(data.Routes) != 1 {
				t.Fatalf("data: %d %s", w.Code, w.Body)
			}
			for _, forbidden := range []string{"private", `"id"`, `"baseline"`, `"base"`, `"source"`, `"overhead"`, `"contextCost"`, `"extraCny"`} {
				if strings.Contains(w.Body.String(), forbidden) {
					t.Fatalf("unexpected %s in %s", forbidden, w.Body)
				}
			}
			line := data.Routes[0]
			if data.ContextHeatmap != opt.ContextHeatmap || (line.ContextPatterns != nil) != opt.ContextPatterns {
				t.Fatalf("wrong context permissions: %s", w.Body)
			}
			point := map[string]any{"at": float64(r.At), "slot": 1.0, "version": float64(candy.Version), "status": "ok", "ms": float64(r.MS)}
			if opt.ContextHeatmap {
				point["contextDelta"] = -7.0
			}
			if opt.Tokens {
				point["input"], point["output"] = 123.0, 8.0
			}
			want := []map[string]any{point}
			if !reflect.DeepEqual(line.Points, want) || !reflect.DeepEqual(line.TimelinePoints, want) {
				t.Fatalf("expected only %v in both windows: %s", point, w.Body)
			}
		})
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
