package main

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestInsightDistribution(t *testing.T) {
	for _, n := range []int{0, 1, 19, 20, 99, 100} {
		var d insightDistribution
		d.observe(nil)
		for i := n; i > 0; i-- {
			x := float64(i)
			d.observe(&x)
		}
		d.finish()
		if d.N != n || (d.P50 != nil) != (n > 0) || (d.SD != nil) != (n > 0) || (d.P90 != nil) != (n >= 20) || (d.P95 != nil) != (n >= 20) || (d.P99 != nil) != (n >= 100) {
			t.Fatalf("n=%d: %+v", n, d)
		}
		if n == 100 && (*d.P50 != 50 || *d.P90 != 90 || *d.P95 != 95 || *d.P99 != 99 || math.Abs(*d.SD-math.Sqrt(9999.0/12)) > 1e-10) {
			t.Fatal("incorrect distribution")
		}
	}
	w := insightWilson(10, 10)
	if insightWilson(0, 0) != nil || math.Abs(w[0]-.7224672) > 1e-6 || math.Abs(w[1]-1) > 1e-10 {
		t.Fatalf("Wilson: %v", w)
	}
}

func TestInsightMissingAndZero(t *testing.T) {
	zero, one := 0.0, 1.0
	input, cached := int64(100), int64(0)
	r := insightRun{status: "format", cost: &zero, input: &input, unit: &one, multiplier: &one}
	var s insightTotals
	s.add(r, r.saving(false))
	r.cached = &cached
	s.add(r, r.saving(false))
	r.read = &zero
	s.add(r, r.saving(false))
	if s.CacheN != 2 || s.Hits != 0 || s.Input != 200 || s.SavingN != 1 || s.Saved != 0 || s.Known != 3 || s.Valid != 3 || s.Pass != 0 {
		t.Fatalf("missing or zero telemetry: %+v", s)
	}
	r.paid, r.credits = &one, &zero
	if r.saving(true) != nil {
		t.Fatal("invalid conversion must not count toward savings coverage")
	}
}

func TestInsightAPI(t *testing.T) {
	s, err := open(filepath.Join(t.TempDir(), "insights.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	base := time.Date(2026, 6, 10, 12, 0, 0, 0, time.Local).Unix()
	for round := 1; round <= 13; round++ {
		if _, err := s.Exec(`INSERT INTO rounds(id,question) VALUES(?, '{"version":2}')`, round); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Exec(`INSERT INTO rounds(id,question) VALUES(14,'{"version":1}'),(15,'{}')`); err != nil {
		t.Fatal(err)
	}
	add := func(offset, round int, id, data string) {
		t.Helper()
		if _, err := s.Exec(`INSERT INTO runs(at,round,monitor,data) VALUES(?,?,?,?)`, base+int64(offset), round, id, data); err != nil {
			t.Fatal(err)
		}
	}
	const good = `{"model":"m","effort":"low","protocol":"chat","stream":true,"status":"pass","ms":40,"ttftMs":0,"tps":8.5,"cost":1,"cny":2,"pricing":{"input":4,"cached":1,"multiplier":2,"paid":20,"credits":10},"input":1000,"cached":500,"text":"sensitive"}`
	add(-121, 1, "a", good)
	add(-120, 2, "a", good)
	add(-1, 3, "a", good)
	for _, id := range []string{"a", "b", "c"} {
		add(0, 4, id, good)
	}
	add(1, 5, "a", strings.Replace(good, `"pass"`, `"wrong"`, 1))
	add(2, 6, "a", `{"model":"m","effort":"low","protocol":"chat","stream":true,"status":"timeout","ms":3000,"cost":null,"input":null,"cached":null}`)
	add(3, 7, "b", good)
	add(4, 8, "a", strings.Replace(good, "chat", "responses", 1))
	add(5, 9, "a", strings.Replace(good, "low", "high", 1))
	add(6, 10, "a", strings.Replace(good, "true", "false", 1))
	add(7, 11, "a", strings.Replace(good, `"m"`, `"other"`, 1))
	add(119, 12, "legacy", `{"cost":3,"status":"pass"}`)
	add(120, 13, "a", good)
	add(-1, 14, "a", good)
	add(1, 15, "a", good)
	price := 1.0
	a := &App{store: s, states: map[string]*State{"a": {}, "b": {}, "c": {}}}
	a.cfg.Providers = []Provider{{ID: "site", Enabled: true}}
	a.cfg.Connections = []Connection{{ID: "conn", Provider: "site", Enabled: true, Protocol: "chat", Stream: true}}
	for _, id := range []string{"a", "b", "c"} {
		a.cfg.Monitors = append(a.cfg.Monitors, Monitor{ID: id, Connection: "conn", Enabled: true, Model: "m", Effort: "low", InputPrice: &price, OutputPrice: &price})
	}
	a.states["c"].Offline = true
	api := http.NewServeMux()
	a.insightRoutes(api)
	get := func(query string, code int) *insightReport {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/api/insights?"+query, nil)
		r.Header.Set("X-CandyWatch", "1")
		api.ServeHTTP(w, r)
		if w.Code != code || strings.Contains(w.Body.String(), "sensitive") {
			t.Fatalf("response: %d %.200s", w.Code, w.Body.String())
		}
		var report insightReport
		if code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
				t.Fatal(err)
			}
		}
		return &report
	}
	for _, q := range []string{"from=0&to=0&currency=USD", "from=1&to=2&currency=EUR", "from=1&from=2&to=3&currency=USD", "to=2&currency=CNY"} {
		get(q, 400)
	}
	q := "from=" + strconv.FormatInt(base, 10) + "&to=" + strconv.FormatInt(base+120, 10) + "&currency="
	out := get(q+"CNY", 200)
	if len(out.Rows) != 8 || out.Current.N != 11 || out.Previous.N != 2 || out.MonthN != 16 || out.MonthKnown != 15 || *out.MonthSpend != 31 || out.Trend[11].Spend != 3 {
		t.Fatalf("window totals: %+v", out)
	}
	row := out.Rows[0]
	w := row.Current
	if row.Previous.N != 2 || w.N != 3 || w.Valid != 2 || w.Pass != 1 || w.Known != 2 || w.Spend != 4 || w.Wasted != 2 || w.CacheN != 2 || w.Hits != 2 || w.Input != 2000 || w.Cached != 1000 || w.SavingN != 2 || math.Abs(w.Saved-.012) > 1e-9 || math.Abs(w.Uncached-4.012) > 1e-9 {
		t.Fatalf("totals: %+v", w)
	}
	if w.Rounds != 4 || w.Matched != 1 || w.MS.N != 2 || w.TTFT.N != 2 || *w.TTFT.P50 != 0 || *w.TPS.P50 != 8.5 || out.Rows[5].Current.TPS.N != 0 {
		t.Fatalf("samples: %+v", w)
	}
	if row.Excluded != "计价不全" || out.Rows[1].Excluded != "" || out.Rows[2].Excluded != "持续故障" || out.Rows[3].Excluded == "" {
		t.Fatal("eligibility gates failed")
	}
	limit := 1
	a.cfg.Monitors[1].RunLimit = &limit
	a.states["b"].Used = limit
	if get(q+"USD", 200).Rows[1].Excluded == "" {
		t.Fatal("exhausted monitor remained eligible")
	}
	usd := get(q+"USD", 200).Rows[0].Current
	if usd.Spend != 2 || usd.Wasted != 1 || math.Abs(usd.Saved-.006) > 1e-9 {
		t.Fatalf("USD: %+v", usd)
	}
}
