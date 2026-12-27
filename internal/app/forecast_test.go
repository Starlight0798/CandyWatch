package app

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

func TestForecastSamples(t *testing.T) {
	a, _ := reportApp(t)
	a.cfg = Config{
		ForecastSamples: 2,
		Providers:       []Provider{{ID: "p", Paid: 3, Credits: 2, Enabled: true}},
		Connections:     []Connection{{ID: "g", Provider: "p", Multiplier: 2, Enabled: true}},
		Monitors: []Monitor{
			{ID: "a", Connection: "g", InputPrice: new(4.), OutputPrice: new(10.), CachedPrice: new(1.), Enabled: true},
			{ID: "b", Connection: "g", InputPrice: new(1.), OutputPrice: new(2.), Enabled: true},
			{ID: "c", Connection: "g", InputPrice: new(1.), OutputPrice: new(2.), Enabled: true},
		},
	}
	insert := func(id string, at int64, data string) { insertReportRun(t, a, id, at, data, candy.Version) }
	insert("a", 3, `{"status":"wrong","input":30,"cached":10,"output":2,"cost":999}`)
	insert("a", 2, `{"status":"pass","input":999,"cached":0,"output":999}`)
	insert("a", 3, `{"status":"format","input":10,"cached":0,"output":0}`)
	insert("a", 4, `{"status":"pass","input":20,"output":4}`)
	insert("a", 5, `{"status":"pass","input":20,"cached":0}`)
	insert("a", 6, `{"status":"pass","output":20}`)
	for _, status := range []string{"error", "incomplete", "timeout"} {
		insert("a", 7, fmt.Sprintf(`{"status":%q,"input":999,"cached":0,"output":999}`, status))
	}
	insert("b", 10, `{"status":"pass","input":1,"output":2}`)
	for _, id := range []string{"a", "c"} {
		insertReportRun(t, a, id, 11, `{"status":"pass","input":999,"cached":0,"output":999}`, candy.Version-1)
	}
	for _, period := range []string{"today", "30d"} {
		w := httptest.NewRecorder()
		a.billingSummary(w, httptest.NewRequest("GET", "/api/billing?period="+period, nil))
		var report struct {
			Rows                     []billingRow
			Version, ForecastSamples int
		}
		if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil || len(report.Rows) != 3 || report.ForecastSamples != 2 || report.Version != candy.Version {
			t.Fatal(w.Body)
		}
		f := report.Rows[0].Forecast
		// Current price of the two samples: ((30*4 + 10*1 + 2*10) * 2) / 2 / 1e6.
		if report.Rows[0].N != 0 || f == nil || f.Count != 2 || math.Abs(f.USD-0.00015) > 1e-12 || math.Abs(f.CNY-0.000225) > 1e-12 {
			t.Fatalf("empty period, wrong forecast: %s", w.Body)
		}
		if b := report.Rows[1].Forecast; b == nil || b.Count != 1 || b.USD != 0.00001 || report.Rows[2].Forecast != nil {
			t.Fatalf("partial/empty samples: %s", w.Body)
		}
	}
	get := func(split string) usageSample {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/billing/usage/a?split="+split, nil)
		r.SetPathValue("id", "a")
		w := httptest.NewRecorder()
		a.forecastUsage(w, r)
		var body struct {
			Usage          usageSample
			Version, Limit int
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Version != candy.Version || body.Limit != a.cfg.ForecastSamples {
			t.Fatal(w.Body)
		}
		return body.Usage
	}
	if u := get("true"); u.Count != 2 || u.Input != 40 || u.Output != 2 || u.Cached == nil || *u.Cached != 10 {
		t.Fatal(u)
	}
	if u := get("false"); u.Count != 2 || u.Input != 30 || u.Output != 4 || u.Cached != nil {
		t.Fatal(u)
	}
	a.cfg.ForecastSamples = 1
	if u := get("true"); u.Count != 1 || u.Input != 10 || u.Output != 0 {
		t.Fatalf("same timestamp must prefer newest id: %+v", u)
	}
	a.cfg.Connections[0].AssumeUncached = true
	if u := get("true"); u.Estimated != 1 || u.Count != 1 || u.Input != 20 || u.Cached == nil || *u.Cached != 0 {
		t.Fatalf("unreported cache: %+v", u)
	}
	a.cfg.ForecastSamples = 3
	u := get("true")
	if u.Estimated != 1 || u.Count != 3 || u.Input != 60 || u.Output != 6 || u.Cached == nil || *u.Cached != 10 {
		t.Fatalf("mixed samples: %+v", u)
	}
	p := a.cfg.pricing(a.cfg.Monitors[0], a.cfg.Connections[0], a.cfg.Providers[0])
	if f := u.cost(p); f == nil || f.Estimated != 1 || math.Abs(f.USD-.00018) > 1e-12 {
		t.Fatalf("mixed forecast: %+v", f)
	}
}

func TestForecastSetting(t *testing.T) {
	s, err := open(":memory:", make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	a, err := newApp(s)
	if err != nil || a.cfg.ForecastSamples != 20 {
		t.Fatalf("new config: %+v %v", a, err)
	}
	mux := http.NewServeMux()
	a.managementRoutes(mux)
	put := func(value string, want int) {
		t.Helper()
		c := a.cfg.public()
		c.ForecastSamples = 0
		data := encoded(c)
		if value != "" {
			data = `{"forecastSamples":` + value + `,` + data[1:]
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("PUT", "/api/config", strings.NewReader(data)))
		if w.Code != want {
			t.Fatalf("%q: %d %s", value, w.Code, w.Body)
		}
	}
	for _, v := range []string{"0", "-1", "1001", "2.5"} {
		put(v, 400)
	}
	put("7", 204)
	put("", 204) // Older clients must not reset a configured limit.
	if c, err := s.load(); err != nil || c.ForecastSamples != 7 {
		t.Fatalf("persisted: %d %v", c.ForecastSamples, err)
	}
	old := a.cfg
	old.ForecastSamples = 0
	if _, err := s.Exec("UPDATE settings SET data=?", s.Seal(nil, nil, []byte(encoded(old)), nil)); err != nil {
		t.Fatal(err)
	}
	if c, err := s.load(); err != nil || c.ForecastSamples != 20 {
		t.Fatalf("legacy: %d %v", c.ForecastSamples, err)
	}
}
