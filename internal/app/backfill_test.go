package app

import (
	"errors"
	"math"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMissingCacheUpperBound(t *testing.T) {
	p := &Pricing{Input: 8, Cached: new(.4), Output: 40, Multiplier: .08, Paid: 60, Credits: 100}
	var r Run
	r.Input, r.Output = new(235), new(34)
	r.estimate(p)
	if r.UpperCost == nil || r.UpperCNY == nil || math.Abs(*r.UpperCost-.0002592) > 1e-12 || math.Abs(*r.UpperCNY-.00015552) > 1e-12 || r.Cost != nil || r.CNY != nil || r.Cached != nil {
		t.Fatal(encoded(r))
	}
	var d Daily
	d.charge(r.Cost, r.CNY)
	if !d.Unknown || d.Spent != 0 {
		t.Fatal(d)
	}
	p.Cached = new(10.)
	r.estimate(p)
	if r.UpperCost == nil || math.Abs(*r.UpperCost-.0002968) > 1e-12 {
		t.Fatal(encoded(r))
	}
	p.Cached = new(8.)
	r.estimate(p)
	if r.UpperCost != nil || r.Cost == nil {
		t.Fatal(encoded(r))
	}
	r.Output = nil
	r.estimate(p)
	if r.Cost != nil || r.UpperCost != nil {
		t.Fatal(encoded(r))
	}
}

func TestAssumeUncached(t *testing.T) {
	m := Monitor{InputPrice: new(2.), CachedPrice: new(.1), OutputPrice: new(10.)}
	g := Connection{Multiplier: .09, AssumeUncached: true}
	p := Config{}.pricing(m, g, Provider{Paid: 50, Credits: 100})
	var r Run
	r.Input, r.Output = new(21), new(5)
	r.estimate(p)
	if !r.AssumedUncached || r.Cached != nil || r.UpperCost != nil || r.Cost == nil || math.Abs(*r.Cost-.00000828) > 1e-14 {
		t.Fatal(encoded(r))
	}
	var d Daily
	d.charge(r.Cost, r.CNY)
	if d.Unknown || d.Spent != *r.Cost || d.SpentCNY != *r.Cost/2 {
		t.Fatal(d)
	}
	for _, n := range []int{0, 15} {
		r.Cached = &n
		r.estimate(p)
		want := (float64(21-n)*2 + float64(n)*.1 + 50) * .09 / 1e6
		if r.AssumedUncached || r.Cost == nil || math.Abs(*r.Cost-want) > 1e-14 {
			t.Fatal(encoded(r))
		}
	}
	r.Cached, r.Output = nil, nil
	r.estimate(p)
	if r.AssumedUncached || r.Cost != nil || r.UpperCost != nil {
		t.Fatal(encoded(r))
	}
	r.Output, p.Cached = new(5), new(2.)
	r.estimate(p)
	if r.AssumedUncached || r.Cost == nil {
		t.Fatal(encoded(r))
	}
}

func TestHistoricalFill(t *testing.T) {
	s, _, _ := storageFixture(t)
	a := &App{store: s, states: map[string]*State{"a": {}}, cfg: Config{Prices: presetPrices(),
		Providers:   []Provider{{ID: "p", Name: "P", Paid: 60, Credits: 100}},
		Connections: []Connection{{ID: "g", Name: "G", Provider: "p", Multiplier: .15}},
		Monitors:    []Monitor{{ID: "a", Model: "gpt-6.3-astra", Connection: "g"}}}}
	st := a.states["a"]
	st.Spent, st.SpentCNY, st.Unknown = 7, 4.2, true
	raw := `{"status":"pass","model":"gpt-6.3-astra","provider":"P / G","input":3720,"cached":3328,"output":41,"text":"4","unknownField":"retained","cost":null}`
	insertReportRun(t, a, "a", 100, raw, 1)
	insertReportRun(t, a, "a", 101, strings.Replace(raw, `"cached":3328`, `"pricing":{"input":2,"cached":0.1,"output":10,"multiplier":1,"paid":50,"credits":100,"frozen":true}`, 1), 2)
	insertReportRun(t, a, "a", 102, strings.Replace(raw, `"cost":null`, `"cost":0`, 1), 2)
	insertReportRun(t, a, "a", 103, strings.Replace(raw, "P / G", "P / moved", 1), 2)
	insertReportRun(t, a, "a", 104, strings.Replace(raw, `"output":41`, `"output":null`, 1), 2)
	if err := storageRollup(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	insertReportRun(t, a, "a", 105, raw, 3)
	rows, err := s.history("a", 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	st.Last = &rows[0]
	f := fillFilter{From: 100, To: 106, Provider: "p", Group: "g", Model: "gpt-6.3-astra"}
	out, err := a.fillCosts(t.Context(), f)
	if err != nil || out.Known != 2 || out.Upper != 1 || out.Skipped != 2 || math.Abs(out.Cost-.00183216) > 1e-12 || math.Abs(out.UpperCNY-.003925) > 1e-12 || out.Token == "" {
		t.Fatal(out, err)
	}
	storageCount(t, s, 0, `SELECT count(*) FROM runs WHERE data->>'backfilled'`)
	f.Token = out.Token
	a.cfg.Revision++
	if _, err := a.fillCosts(t.Context(), f); !errors.Is(err, errPreviewChanged) {
		t.Fatal(err)
	}
	a.cfg.Revision--
	f.To = 105
	if _, err := a.fillCosts(t.Context(), f); !errors.Is(err, errPreviewChanged) {
		t.Fatal(err)
	}
	f.To = 106
	storageExec(t, s, `CREATE TRIGGER reject_fill BEFORE UPDATE ON runs WHEN old.at=105 BEGIN SELECT raise(ABORT,'fail'); END`)
	if _, err := a.fillCosts(t.Context(), f); err == nil {
		t.Fatal("failed transaction committed")
	}
	storageCount(t, s, 0, `SELECT count(*) FROM runs WHERE data->>'backfilled'`)
	storageCount(t, s, 0, `SELECT sum(usdCount) FROM storage_rollups WHERE version=1`)
	storageExec(t, s, `DROP TRIGGER reject_fill`)
	applied, err := a.fillCosts(t.Context(), f)
	if err != nil || applied != out {
		t.Fatal(err, applied)
	}
	if st.Spent != 7 || st.SpentCNY != 4.2 || !st.Unknown || !st.Last.Backfilled || st.Last.Cost == nil || st.Last.Text != "4" {
		t.Fatal(encoded(st))
	}
	if _, err := a.fillCosts(t.Context(), f); !errors.Is(err, errPreviewChanged) {
		t.Fatal(err)
	}
	if err := storageRollup(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	storageCount(t, s, 3, `SELECT count(*) FROM runs WHERE data->>'backfilled' AND data->>'unknownField'='retained'`)
	storageCount(t, s, 1, `SELECT count(*) FROM runs WHERE data->>'$.pricing.frozen' AND data->>'upperCost'>0 AND data->>'cost' IS NULL`)
	storageCount(t, s, 2, `SELECT count(*) FROM storage_rollups WHERE version=1 AND usdCount=1 AND abs(usd-.00091608)<1e-12`)
	storageCount(t, s, 2, `SELECT count(*) FROM storage_rollups WHERE version=2 AND usdCount=1 AND cnyCount=1 AND cny=0`)
	storageCount(t, s, 2, `SELECT count(*) FROM storage_rollups WHERE version=3 AND usdCount=1 AND cnyCount=1 AND abs(cny-.000549648)<1e-12`)
}

func TestBackfillAssumedUncached(t *testing.T) {
	s, _, _ := storageFixture(t)
	a := &App{store: s, cfg: Config{
		Providers:   []Provider{{ID: "p", Name: "P", Paid: 1, Credits: 1}},
		Connections: []Connection{{ID: "g", Provider: "p", Name: "G", AssumeUncached: true, Multiplier: 1}},
		Monitors:    []Monitor{{ID: "a", Model: "m", Connection: "g", InputPrice: new(2.), CachedPrice: new(.1), OutputPrice: new(10.)}},
	}}
	insertReportRun(t, a, "a", 100, `{"model":"m","provider":"P / G","input":21,"output":5}`, 3)
	insertReportRun(t, a, "a", 101, `{"model":"m","provider":"P / G","input":21,"output":5,"upperCost":1}`, 3)
	f := fillFilter{From: 100, To: 102}
	out, err := a.fillCosts(t.Context(), f)
	if err != nil || out.Known != 1 || out.Estimated != 1 || out.Upper != 0 {
		t.Fatal(out, err)
	}
	f.Token = out.Token
	if applied, err := a.fillCosts(t.Context(), f); err != nil || applied != out {
		t.Fatal(applied, err)
	}
	rows, err := s.history("a", 0, 2)
	if err != nil || len(rows) != 2 || rows[0].Backfilled || rows[0].UpperCost == nil || !rows[1].Backfilled || !rows[1].AssumedUncached || rows[1].Cached != nil || rows[1].Cost == nil {
		t.Fatal(rows, err)
	}
}

func TestFillRejectInvalidInput(t *testing.T) {
	a := &App{}
	for _, body := range []string{`{}`, `{"from":4,"to":2}`, `{"from":1,"to":2,"group":"missing"}`, `{"from":1,"to":2,"token":"stale"}`, `{"from":1,"to":2,"extra":1}`} {
		w := httptest.NewRecorder()
		a.backfill(false)(w, httptest.NewRequest("POST", "/api/billing/preview", strings.NewReader(body)))
		if w.Code != 400 {
			t.Fatal(body, w.Code)
		}
	}
	w := httptest.NewRecorder()
	a.backfill(true)(w, httptest.NewRequest("POST", "/api/billing/apply", strings.NewReader(`{"from":1,"to":2}`)))
	if w.Code != 400 {
		t.Fatal(w.Code)
	}
}
