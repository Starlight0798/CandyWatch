package app

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func TestBillingPeriod(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, time.March, 9, 12, 34, 56, 0, loc)
	day := midnight(now)
	end := now.Unix() + 1
	for name, want := range map[string]period{
		"today":     {day.Unix(), end},
		"yesterday": {day.Unix() - 23*3600, day.Unix()},
		"week":      {day.Unix(), end},
		"month":     {time.Date(2026, time.March, 1, 0, 0, 0, 0, loc).Unix(), end},
		"30d":       {end - 30*86400, end},
	} {
		if got, ok := billingPeriod(name, now); !ok || got != want {
			t.Errorf("%s: got %+v, want %+v", name, got, want)
		}
	}
	sunday := now.AddDate(0, 0, -1)
	if got, ok := billingPeriod("week", sunday); !ok || got.From != day.AddDate(0, 0, -7).Unix() {
		t.Errorf("Sunday: %+v", got)
	}
}

func TestBillingSummary(t *testing.T) {
	a, _ := reportApp(t)
	a.cfg = Config{
		Providers:   []Provider{{ID: "site", Name: "供应商", Enabled: true, BaseURL: "private", Notes: "private"}},
		Connections: []Connection{{ID: "line", Provider: "site", Name: "分组", Multiplier: 3, Enabled: true, Key: new("private")}},
		Monitors: []Monitor{
			{ID: "b", Name: "当前名称", Model: "current", Connection: "line", Interval: 60, Enabled: true},
			{ID: "a", Name: "暂停", Model: "m", Connection: "line", Interval: 120},
		},
	}
	at := time.Now().Unix()
	insertReportRun(t, a, "b", at, `{"cost":90,"status":"pass"}`, 1)
	insertReportRun(t, a, "b", at, `{"cost":91,"status":"pass"}`, 2)
	insertReportRun(t, a, "b", at, `{"cost":2,"cny":1,"status":"pass","name":"private","text":"private","input":100,"cached":20,"pricing":{"input":10000,"cached":5000,"multiplier":2,"paid":1,"credits":2}}`, 3)
	insertReportRun(t, a, "b", at, `{"cost":0,"cny":0,"status":"wrong","input":0}`, 3)
	insertReportRun(t, a, "b", at, `{"cost":null,"upperCost":7,"upperCny":3.5,"status":"error"}`, 3)
	insertReportRun(t, a, "b", at, `{"cost":null,"status":"timeout"}`, 3)
	insertReportRun(t, a, "removed", at, `{"cost":100}`, 3)

	get := func() []map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		a.billingSummary(w, httptest.NewRequest(http.MethodGet, "/api/billing?period=30d", nil))
		if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%d: %s", w.Code, w.Body)
		}
		var body struct {
			Period     string
			Start, End int64
			Rows       []map[string]any
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Period != "30d" || body.Start > at || body.End <= at || len(body.Rows) != 2 {
			t.Fatal(w.Body)
		}
		return body.Rows
	}
	rows := get()
	want := map[string]any{
		"id": "b", "name": "当前名称", "provider": "供应商", "group": "分组", "model": "current",
		"multiplier": 3., "interval": 60., "enabled": true,
		"n": 4., "pass": 1., "known": 2., "estimated": 0., "upper": 1., "backfilled": 0.,
		"cost": 2., "cny": 1., "upperCost": 7., "upperCny": 3.5,
		"saved": 0.2, "savedCny": 0.1, "savedN": 1., "input": 100., "inputN": 2.,
		"extra": 0., "extraCny": 0., "extraTokens": 0., "peerN": 0., "extraN": 0.,
	}
	if !reflect.DeepEqual(rows[0], want) || rows[1]["id"] != "a" || rows[1]["enabled"] != false || rows[1]["n"] != 0. {
		t.Fatalf("unexpected billing rows: %v", rows)
	}
	if _, err := a.store.Exec(`UPDATE runs SET data=json_set(data,'$.cost',4,'$.cny',2,'$.backfilled',json('true'),'$.assumedUncached',json('true'))
 WHERE data->>'cost' IS NULL AND data->>'upperCost' IS NULL`); err != nil {
		t.Fatal(err)
	}
	want["estimated"] = 1.
	want["known"], want["cost"], want["cny"], want["backfilled"] = 3., 6., 3., 1.
	if got := get()[0]; !reflect.DeepEqual(got, want) {
		t.Fatalf("after backfill: %v", got)
	}
}

func TestBillingMatchedSamples(t *testing.T) {
	s, err := open(":memory:", make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	if _, err := s.Exec(`INSERT INTO rounds(id,question) VALUES(1,'{"version":3}'),(2,'{"version":3}'),(3,'{"version":3}');
 INSERT INTO runs(round,monitor,at,data) VALUES
 (1,'a',10,'{"model":"m","effort":"high","input":150,"cached":20,"cost":3,"pricing":{"input":10000,"cached":5000,"multiplier":2,"paid":1,"credits":2}}'),
 (1,'b',10,'{"model":"m","effort":"high","input":100}'),
 (1,'c',10,'{"model":"m","effort":"high","input":120,"cost":1,"pricing":{"input":10000,"multiplier":1,"paid":2,"credits":1}}'),
 (1,'d',10,'{"model":"m","effort":"low","input":5}'),
 (1,'e',10,'{"model":"other","effort":"high","input":10}'),
 (1,'f',10,'{"model":"m","effort":"high","input":150,"upperCost":3,"upperCny":1.5,"pricing":{"input":10000,"cached":5000,"multiplier":2,"paid":1,"credits":2}}'),
 (1,'removed',10,'{"model":"m","effort":"high","input":1}'),
 (2,'a',15,'{"model":"m","effort":"high","input":80,"cached":60,"cost":1,"pricing":{"input":10000,"cached":2500,"multiplier":1,"paid":2,"credits":1}}'),
 (2,'b',15,'{"model":"m","effort":"high","input":60}'),
 (3,'a',19,'{"model":"m","effort":"high","input":200}'),
 (3,'b',19,'{"model":"m","effort":"high"}'),
 (3,'c',20,'{"model":"m","effort":"high","input":20}'),
 (3,'d',9,'{"model":"m","effort":"high","input":5}')`); err != nil {
		t.Fatal(err)
	}
	rows := []billingRow{{ID: "a"}, {ID: "b"}, {ID: "c"}, {ID: "d"}, {ID: "e"}, {ID: "f"}}
	if err := s.loadBilling(t.Context(), period{10, 20}, rows, defaultForecastSamples); err != nil {
		t.Fatal(err)
	}
	// First round: 20 cached + 30 regular. Second: all 20 extra tokens cached.
	if a := rows[0]; a.N != 3 || a.PeerN != 2 || a.ExtraN != 2 || a.ExtraTokens != 70 || math.Abs(a.Extra-0.85) > 1e-12 || a.ExtraCNY != 0.5 {
		t.Fatalf("per-sample pricing: %+v", a)
	}
	if b := rows[1]; b.PeerN != 2 || b.ExtraTokens != 0 || b.InputN != 2 {
		t.Fatalf("minimum: %+v", b)
	}
	if c := rows[2]; c.PeerN != 1 || c.ExtraTokens != 20 || c.Extra != 0.2 || c.ExtraCNY != 0.4 {
		t.Fatalf("unsplit pricing: %+v", c)
	}
	if rows[3].PeerN != 0 || rows[4].PeerN != 0 {
		t.Fatalf("mismatched peers: %+v", rows)
	}
	if f := rows[5]; f.PeerN != 1 || f.Extra != 0.5 || f.ExtraCNY != 0.25 || f.Known != 0 || f.SavedN != 0 {
		t.Fatalf("unreported cache count: %+v", f)
	}
}

func TestBillingQueryValidation(t *testing.T) {
	a := &App{}
	for _, query := range []string{"", "period=", "period=year", "period=today&period=week", "period=month&version=1", "period=today&bad=%zz"} {
		w := httptest.NewRecorder()
		a.billingSummary(w, httptest.NewRequest(http.MethodGet, "/api/billing?"+query, nil))
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", query, w.Code)
		}
	}
}
