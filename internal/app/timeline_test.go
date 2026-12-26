package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/probe"
)

func timelineFixture(t *testing.T, path string) (*Store, *http.ServeMux) {
	t.Helper()
	s, err := open(path, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	a := &App{store: s, cfg: Config{Monitors: []Monitor{{ID: "fast"}, {ID: "slow"}, {ID: "empty"}}}}
	mux := http.NewServeMux()
	a.timelineRoutes(mux)
	return s, mux
}

func insertTimelineRun(t *testing.T, s *Store, monitor string, at int64, result probe.Result) Run {
	t.Helper()
	q := candy.Question{Prompt: "完整题目", Answer: 19, Version: candy.Version}
	res, err := s.Exec(`INSERT INTO rounds(question) VALUES(?)`, encoded(q))
	if err != nil {
		t.Fatal(err)
	}
	round, err := res.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	r := Run{Result: result, At: at, Round: round, Monitor: monitor, MS: 765, Model: "model"}
	res, err = s.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,?,?,?)`, round, monitor, at, encoded(r))
	if err != nil {
		t.Fatal(err)
	}
	r.ID, err = res.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	r.Question = &q
	return r
}

func timelineGET(t *testing.T, mux *http.ServeMux, path string, code int) string {
	t.Helper()
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
	if w.Code != code {
		t.Fatalf("%s: got %d, want %d: %s", path, w.Code, code, w.Body.String())
	}
	return w.Body.String()
}

func timelineLines(t *testing.T, body string) map[string]timelineLine {
	t.Helper()
	var response struct {
		Lines map[string]timelineLine `json:"lines"`
	}
	if err := json.Unmarshal([]byte(body), &response); err != nil || response.Lines == nil {
		t.Fatalf("invalid timeline: %v: %s", err, body)
	}
	for id, line := range response.Lines {
		if line.Samples == nil || line.Buckets == nil {
			t.Fatalf("null array for %s", id)
		}
	}
	return response.Lines
}

func TestTimelineRecentPerMonitor(t *testing.T) {
	s, mux := timelineFixture(t, filepath.Join(t.TempDir(), "timeline.db"))
	pass := probe.Result{Status: "pass", Text: "19", HTTP: 200}
	old := insertTimelineRun(t, s, "slow", 1, pass)
	const to = 1700000003
	for i := int64(0); i < 135; i++ {
		insertTimelineRun(t, s, "fast", to-135+i, pass)
	}
	insertTimelineRun(t, s, "fast", to, pass)
	insertTimelineRun(t, s, "fast", 2, pass)
	insertTimelineRun(t, s, "retired", to-1, pass)
	grouped := timelineLines(t, timelineGET(t, mux, "/api/timeline?mode=1h&to=1700000003&monitor=fast", 200))
	if len(grouped) != 1 || len(grouped["fast"].Buckets) != 24 || grouped["fast"].Buckets[23].Pass != 135 {
		t.Fatalf("incomplete aggregation: %+v", grouped)
	}
	for _, n := range []int{24, 48, 100} {
		body := timelineGET(t, mux, "/api/timeline?mode="+strconv.Itoa(n)+"&to=1700000003", 200)
		lines := timelineLines(t, body)
		if len(lines) != 3 || lines["empty"].Samples == nil || len(lines["empty"].Samples) != 0 || len(lines["slow"].Samples) != 1 || lines["slow"].Samples[0].ID != old.ID {
			t.Fatalf("wrong monitor selection for %d", n)
		}
		for _, line := range lines {
			if len(line.Buckets) != 0 {
				t.Fatal("unexpected buckets")
			}
		}
		fast := lines["fast"].Samples
		if len(fast) != n {
			t.Fatalf("got %d samples, want %d", len(fast), n)
		}
		for i, sample := range fast {
			if sample.At != to-int64(n-i) {
				t.Fatalf("sample %d: %+v", i, sample)
			}
		}
	}
}

func TestTimelineBuckets(t *testing.T) {
	s, mux := timelineFixture(t, ":memory:")
	const to = 1700000003
	const start = to - 3600
	for _, at := range []int64{start - 1, to, to + 1} {
		insertTimelineRun(t, s, "fast", at, probe.Result{Status: "error"})
	}
	for i, status := range []string{"pass", "wrong", "format", "error", "incomplete", "timeout", "pass"} {
		insertTimelineRun(t, s, "fast", start+int64(i), probe.Result{Status: status})
	}
	insertTimelineRun(t, s, "slow", start, probe.Result{Status: "wrong"})
	insertTimelineRun(t, s, "fast", start+149, probe.Result{Status: "pass"})
	last := insertTimelineRun(t, s, "fast", start+149, probe.Result{Status: "timeout"})
	legacy := insertTimelineRun(t, s, "fast", start+149, probe.Result{Status: "wrong"})
	legacy.Question.Version = 1
	if _, err := s.Exec(`UPDATE rounds SET question=? WHERE id=?`, encoded(legacy.Question), legacy.Round); err != nil {
		t.Fatal(err)
	}
	var got Run
	body := timelineGET(t, mux, "/api/run/"+strconv.FormatInt(legacy.ID, 10), 200)
	if err := json.Unmarshal([]byte(body), &got); err != nil || !reflect.DeepEqual(got, legacy) {
		t.Fatalf("legacy run: %v: %s", err, body)
	}
	recent := timelineLines(t, timelineGET(t, mux, "/api/timeline?mode=24&to=1700000003&monitor=fast", 200))
	if samples := recent["fast"].Samples; len(samples) < 2 || samples[len(samples)-2].ID != last.ID || samples[len(samples)-1].ID != legacy.ID || samples[len(samples)-1].Version != 1 {
		t.Fatalf("unexpected latest sample: %+v", samples)
	}
	insertTimelineRun(t, s, "fast", start+10, probe.Result{Status: "wrong"})
	insertTimelineRun(t, s, "fast", start+150, probe.Result{Status: "format"})
	insertTimelineRun(t, s, "fast", to-1, probe.Result{Status: "pass"})
	for mode, width := range map[string]int64{"1h": 150, "6h": 900, "24h": 3600, "7d": 25200, "30d": 108000} {
		body := timelineGET(t, mux, "/api/timeline?mode="+mode+"&to=1700000003", 200)
		lines := timelineLines(t, body)
		if len(lines) != 3 || strings.Contains(body, `"latest":null`) {
			t.Fatal(body)
		}
		for id, line := range lines {
			if len(line.Samples) != 0 || len(line.Buckets) != 24 {
				t.Fatalf("invalid %s line for %s", mode, id)
			}
			for i, b := range line.Buckets {
				if b.To != to-int64(23-i)*width || b.From != b.To-width {
					t.Fatalf("%s bucket %d: %+v", mode, i, b)
				}
				if id == "empty" && !reflect.DeepEqual(b, timelineBucket{From: b.From, To: b.To}) {
					t.Fatalf("nonempty bucket: %+v", b)
				}
			}
		}
		if mode == "1h" {
			b := lines["fast"].Buckets
			if b[0].Latest == nil || b[0].Latest.ID != legacy.ID || b[0].Latest.Status != "wrong" || b[0].Latest.Answer != 19 ||
				b[0].Latest.Version != 1 || !reflect.DeepEqual(b[0].Versions, []int{candy.Version, 1}) ||
				b[0].Pass != 3 || b[0].Wrong != 3 || b[0].Format != 1 || b[0].Error != 1 || b[0].Incomplete != 1 || b[0].Timeout != 2 {
				t.Fatalf("first bucket: %+v", b[0])
			}
			if b[1].Format != 1 || b[23].Pass != 1 || b[23].Error != 0 || lines["slow"].Buckets[0].Wrong != 1 {
				t.Fatal(body)
			}
		}
	}
}

func TestTimelineVersionTransitions(t *testing.T) {
	s, mux := timelineFixture(t, ":memory:")
	// Insert out of time order; ties must still follow run ID.
	for _, check := range []struct {
		at      int64
		version int
	}{{10, 1}, {20, 2}, {15, 1}, {20, 3}, {20, 2}, {400, 3}} {
		r := insertTimelineRun(t, s, "fast", check.at, probe.Result{Status: "pass"})
		r.Question.Version = check.version
		if _, err := s.Exec(`UPDATE rounds SET question=? WHERE id=?`, encoded(r.Question), r.Round); err != nil {
			t.Fatal(err)
		}
	}
	get := func(mode string) timelineLine {
		return timelineLines(t, timelineGET(t, mux, "/api/timeline?mode="+mode+"&to=3600&monitor=fast", 200))["fast"]
	}
	var versions []int
	for _, sample := range get("24").Samples {
		versions = append(versions, sample.Version)
	}
	if !reflect.DeepEqual(versions, []int{1, 1, 2, 3, 2, 3}) {
		t.Fatalf("sample versions: %v", versions)
	}
	b := get("1h").Buckets
	if !reflect.DeepEqual(b[0].Versions, []int{1, 2, 3, 2}) || b[0].Pass != 5 || b[0].Latest == nil || b[0].Latest.Version != 2 ||
		len(b[1].Versions) != 0 || !reflect.DeepEqual(b[2].Versions, []int{3}) {
		t.Fatalf("bucket transitions: %+v", b[:3])
	}
	storageCount(t, s, 2, `SELECT count(*) FROM current_runs`)
}

func TestTimelineProjectionAndRun(t *testing.T) {
	s, mux := timelineFixture(t, ":memory:")
	insertTimelineRun(t, s, "fast", 10, probe.Result{Status: "error", Error: "detail only"})
	prefix := strings.Repeat("字🍬", 20)
	r := insertTimelineRun(t, s, "fast", 10, probe.Result{Status: "wrong", Text: prefix + "剩余", HTTP: 200, Reasoning: new(0), TTFTMS: new(int64(0)), RequestID: "detail only"})
	body := timelineGET(t, mux, "/api/timeline?mode=24&to=11&monitor=fast", 200)
	lines := timelineLines(t, body)
	samples := lines["fast"].Samples
	if len(lines) != 1 || len(samples) != 2 || strings.Contains(body, "detail only") || !strings.Contains(body, `"reasoning":null`) || strings.Count(body, `"ttftMs"`) != 1 {
		t.Fatal(body)
	}
	want := timelineSample{ID: r.ID, At: r.At, Round: r.Round, Status: r.Status, MS: r.MS, HTTP: r.HTTP, Reasoning: r.Reasoning, TTFTMS: r.TTFTMS, Version: r.Question.Version, Answer: r.Question.Answer, Text: prefix}
	if samples[0].Reasoning != nil || samples[0].TTFTMS != nil || !reflect.DeepEqual(samples[1], want) {
		t.Fatal(body)
	}
	var got Run
	body = timelineGET(t, mux, "/api/run/"+strconv.FormatInt(r.ID, 10), 200)
	if err := json.Unmarshal([]byte(body), &got); err != nil || !reflect.DeepEqual(got, r) {
		t.Fatalf("run: %v: %s", err, body)
	}
}

func TestTimelineDeltaAndCost(t *testing.T) {
	s, mux := timelineFixture(t, ":memory:")
	for i, delta := range []int{-1, 0, 5062} {
		r := insertTimelineRun(t, s, "fast", int64(4000+i), probe.Result{Status: "pass", Output: new(i)})
		r.Overhead = &Overhead{Delta: delta, Base: 100, Source: "o200k_base"}
		if i == 1 {
			r.CNY = new(0.0)
		} else if i == 2 {
			r.UpperCNY = new(0.15)
		}
		if _, err := s.Exec(`UPDATE runs SET data=? WHERE id=?`, encoded(r), r.ID); err != nil {
			t.Fatal(err)
		}
	}
	get := func(mode string) timelineLine {
		return timelineLines(t, timelineGET(t, mux, "/api/timeline?mode="+mode+"&to=4010&monitor=fast", 200))["fast"]
	}
	checks := get("100").Samples
	for i, want := range []int{-1, 0, 5062} {
		if checks[i].Overhead == nil || checks[i].Overhead.Delta != want || checks[i].Output == nil || *checks[i].Output != i {
			t.Fatalf("wrong check: %+v", checks[i])
		}
	}
	if checks[0].CNY != nil || checks[1].CNY == nil || *checks[1].CNY != 0 || checks[2].CNY != nil || checks[2].UpperCNY == nil || *checks[2].UpperCNY != 0.15 {
		t.Fatalf("unknown, zero or bounded cost lost: %+v", checks)
	}
	if latest := get("1h").Buckets[23].Latest; !reflect.DeepEqual(latest, &checks[2]) {
		t.Fatalf("aggregate did not use last check: %+v", latest)
	}
}

func TestTimelineInvalidParameters(t *testing.T) {
	_, mux := timelineFixture(t, ":memory:")
	for _, q := range []string{
		"", "mode=24", "to=1", "mode=0&to=1", "mode=12h&to=1", "mode=1h&to=0", "mode=24&to=-1",
		"mode=24&to=abc", "mode=24&to=253402300800", "mode=24&to=1&from=0", "mode=24&to=1&to=2",
		"mode=24&mode=48&to=1", "mode=24&to=1&monitor=", "mode=24&to=1&monitor=unknown",
		"mode=24&to=1&monitor=fast&monitor=slow",
	} {
		timelineGET(t, mux, "/api/timeline?"+q, 400)
	}
	for _, id := range []string{"0", "-1", "fast", "1.2", "9223372036854775808"} {
		timelineGET(t, mux, "/api/run/"+id, 400)
	}
	timelineGET(t, mux, "/api/run/1", 404)
	for _, path := range []string{"/api/timeline", "/api/run/1"} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", path, nil))
		if w.Code != 405 {
			t.Fatalf("POST %s: got %d", path, w.Code)
		}
	}
}
