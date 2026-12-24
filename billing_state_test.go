package main

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/probe"
)

func TestContextCostSettlesAfterQueuedPeers(t *testing.T) {
	for _, tc := range []struct {
		name        string
		first, last int
		want        int
	}{
		{"earlier peer crosses threshold", 200, 100, 1},
		{"later peer crosses threshold", 100, 200, 1},
		{"history overestimate corrected", 200, 180, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				input := tc.first
				if calls.Add(1) == 2 {
					input = tc.last
				}
				fmt.Fprintf(w, `{"choices":[{"finish_reason":"stop","message":{"content":"0"}}],"usage":{"prompt_tokens":%d,"completion_tokens":1}}`, input)
			}))
			defer server.Close()
			a := notificationApp(t, Channel{Kind: "webhook", URL: &server.URL})
			a.sending["alerts"] = true // Inspect the committed outbox without delivering it.
			cfg := a.cfg.public()
			cfg.Connections[0].BaseURL = server.URL + "/v1"
			cfg.Connections[0].Key = a.cfg.Connections[0].Key
			// Serialize the jobs and exhaust the budget just before the third.
			cfg.Connections[0].DailyBudget = new(float64(tc.first + tc.last))
			m := cfg.Monitors[0]
			m.Enabled, m.InputPrice, m.OutputPrice = true, new(1e6), new(0.)
			m.ContextNotify = &ContextNotifyConfig{Enabled: true, DailyCNY: new(50.)}
			cfg.Monitors = nil
			for _, id := range []string{"first", "last", "skipped"} {
				m.ID, m.Name = id, id
				cfg.Monitors = append(cfg.Monitors, m)
			}
			if err := a.update(cfg); err != nil {
				t.Fatal(err)
			}
			now := time.Now().Unix()
			// Only the false-alarm case starts with a provisional history
			// estimate. In the other cases no cost is known until both return.
			if tc.want == 0 {
				r := Run{Monitor: "first", Model: m.Model, Protocol: "chat", GroupID: m.Connection, Result: probe.Result{Status: "pass", Input: new(10)}}
				for i := range 5 {
					if _, err := a.store.Exec(`INSERT INTO rounds VALUES(?,?)`, i+1, encoded(candy.Question{Version: candy.Version})); err != nil {
						t.Fatal(err)
					}
					if _, err := a.store.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,?,?,?)`, i+1, r.Monitor, now-10+int64(i), encoded(r)); err != nil {
						t.Fatal(err)
					}
				}
			}
			for _, st := range a.states {
				st.Next = now
			}
			if err := a.dispatch(now, ""); err != nil {
				t.Fatal(err)
			}
			a.wg.Wait()
			if calls.Load() != 2 || a.states["skipped"].Last != nil || len(a.pendingCost) != 0 {
				t.Fatalf("calls=%d pending=%v", calls.Load(), a.pendingCost)
			}
			var n int
			var id string
			if err := a.store.QueryRow(`SELECT count(*),coalesce(max(monitor),'') FROM outbox WHERE topic='context:cost'`).Scan(&n, &id); err != nil {
				t.Fatal(err)
			}
			if n != tc.want || n > 0 && *a.states[id].Last.Input != 200 {
				t.Fatalf("cost reminders=%d monitor=%q", n, id)
			}
		})
	}
}

func TestContextCostExcludesOpenRounds(t *testing.T) {
	a := notificationApp(t, Channel{Kind: "webhook", URL: new("https://example.org")})
	m := &a.cfg.Monitors[0]
	m.ContextNotify = &ContextNotifyConfig{Enabled: true, DailyCNY: new(5.)}
	now := time.Now().Unix()
	openRound := &peerRound{pending: 2}
	finish := func(p *peerRound, round int64, extra float64) {
		t.Helper()
		err := a.store.transaction(func(tx *sql.Tx) error {
			if round == 0 {
				return p.finish(a, tx, nil, now)
			}
			if _, err := tx.Exec(`INSERT INTO rounds VALUES(?,?)`, round, encoded(candy.Question{Version: candy.Version})); err != nil {
				return err
			}
			r := Run{At: now, Monitor: m.ID, Round: round, Overhead: &Overhead{ExtraCNY: &extra}}
			res, err := tx.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,?,?,?)`, round, m.ID, now, encoded(r))
			if err != nil {
				return err
			}
			if r.ID, err = res.LastInsertId(); err != nil {
				return err
			}
			if err := a.observeContext(tx, *m, r, now); err != nil {
				return err
			}
			return p.finish(a, tx, &r, now)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	finish(openRound, 1, 6)
	finish(&peerRound{pending: 1}, 2, 1)
	pending(t, a, 0)
	finish(openRound, 0, 0)
	pending(t, a, 1)
	finish(&peerRound{pending: 1}, 3, 10)
	pending(t, a, 1)
}

func TestLastRunAfterTargetChange(t *testing.T) {
	a := notificationApp(t, Channel{Kind: "webhook", URL: new("https://example.org")})
	q := candy.Question{Version: candy.Version, Answer: 24}
	if _, err := a.store.Exec(`INSERT INTO rounds VALUES(1,?)`, encoded(q)); err != nil {
		t.Fatal(err)
	}
	if _, err := a.store.Exec(`INSERT INTO runs VALUES(1,1,'m',unixepoch(),?)`, encoded(Run{Monitor: "m", Model: "foo"})); err != nil {
		t.Fatal(err)
	}
	if _, err := a.store.Exec(`UPDATE states SET data=json_remove(data,'$.lastRunId')`); err != nil {
		t.Fatal(err)
	}
	restart := func() *App {
		t.Helper()
		restored, err := newApp(a.store)
		if err != nil {
			t.Fatal(err)
		}
		return restored
	}
	a = restart()
	if last := a.states["m"].Last; last == nil || last.ID != 1 {
		t.Fatalf("legacy state lost last run: %+v", last)
	}
	cfg := a.cfg.public()
	cfg.Connections[0].Key = new("replacement-key")
	if err := a.update(cfg); err != nil {
		t.Fatal(err)
	}
	a = restart()
	if last := a.states["m"].Last; last != nil {
		t.Fatalf("revived old target: %+v", last)
	}
	if rows, err := a.store.history("m", 0, 1); err != nil || len(rows) != 1 {
		t.Fatalf("history lost: %v %v", rows, err)
	}
}

func TestConfigSaveCancelsOnlyAffectedDiagnostics(t *testing.T) {
	a := notificationApp(t, Channel{Kind: "webhook", URL: new("https://example.org")})
	cfg := a.cfg.public()
	other := cfg.Monitors[0]
	other.ID = "other"
	cfg.Monitors = append(cfg.Monitors, other)
	if err := a.update(cfg); err != nil {
		t.Fatal(err)
	}
	defer a.stopDiagnostics("shutdown")
	start := func(id string) context.Context {
		ctx, cancel := context.WithCancelCause(context.Background())
		a.diagnostics[id] = &activeDiagnostic{id, cancel}
		return ctx
	}
	changed, kept := start("m"), start("other")
	cfg = a.cfg.public()
	cfg.Monitors = append([]Monitor{}, cfg.Monitors...)
	cfg.Monitors[0].Timeout++
	cfg.Monitors[1].Name = "renamed"
	if err := a.update(cfg); err != nil {
		t.Fatal(err)
	}
	if changed.Err() == nil || context.Cause(changed).Error() != "changed" || kept.Err() != nil {
		t.Fatalf("changed=%v kept=%v", context.Cause(changed), context.Cause(kept))
	}
	cfg = a.cfg.public()
	cfg.Connections[0].Enabled = false
	if err := a.update(cfg); err != nil {
		t.Fatal(err)
	}
	if kept.Err() == nil {
		t.Fatal("disabled group kept running")
	}
}
