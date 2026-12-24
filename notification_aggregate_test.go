package main

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func aggregateApp(t *testing.T, url string, enabled bool) *App {
	t.Helper()
	a := notificationApp(t, Channel{Kind: "webhook", URL: &url, Aggregate: enabled})
	c := a.cfg.public()
	g := a.cfg.Connections[0]
	g.ID = "g2"
	c.Connections = append(c.Connections, g)
	m := c.Monitors[0]
	m.ID, m.Name, m.Connection = "m2", "second", g.ID
	c.Monitors = append(c.Monitors, m)
	if err := a.update(c); err != nil {
		t.Fatal(err)
	}
	return a
}

func aggregateTransition(t *testing.T, a *App, id, topic string, active bool, at int64) {
	t.Helper()
	m, st := a.cfg.monitor(id), a.states[id]
	if err := a.store.transaction(func(tx *sql.Tx) error {
		item := incident{Title: topic, Reason: "reason " + id}
		if err := a.transition(tx, m, st, topic, item, active, active, "恢复", at); err != nil {
			return err
		}
		return saveState(tx, id, st)
	}); err != nil {
		t.Fatal(err)
	}
}

func pumpAggregate(t *testing.T, a *App, at int64) {
	t.Helper()
	a.Lock()
	err := a.pump(at)
	a.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	a.wg.Wait()
}

func TestAggregateWindowAndScope(t *testing.T) {
	a := aggregateApp(t, "http://127.0.0.1/hook", true)
	c := a.cfg.public()
	p := c.Providers[0]
	p.ID = "p2" // Same display name, different provider.
	c.Providers = append(c.Providers, p)
	g := a.cfg.Connections[0]
	g.ID, g.Provider = "g3", p.ID
	c.Connections = append(c.Connections, g)
	ch := a.cfg.Channels[0]
	ch.ID = "other" // Same target, different channel.
	c.Channels = append(c.Channels, ch)
	for _, id := range []string{"foreign", "late", "private"} {
		m := c.Monitors[0]
		m.ID, m.Name = id, id
		switch id {
		case "foreign":
			m.Connection = g.ID
		case "private":
			m.Channels = []string{ch.ID}
		}
		c.Monitors = append(c.Monitors, m)
	}
	if err := a.update(c); err != nil {
		t.Fatal(err)
	}
	aggregateTransition(t, a, "m", "offline", true, 100)
	aggregateTransition(t, a, "foreign", "offline", true, 100)
	aggregateTransition(t, a, "private", "offline", true, 100)
	aggregateTransition(t, a, "m2", "quality", true, 101)
	aggregateTransition(t, a, "m2", "offline", true, 102)
	aggregateTransition(t, a, "late", "offline", true, 103)
	heads, err := a.deliveryHeads(110)
	if err != nil || len(heads) != 2 {
		t.Fatal(heads, err)
	}
	for _, head := range heads {
		ch := a.cfg.channel(head.channel)
		batch, msg, err := a.deliveryBatch(ch, head, 110)
		if err != nil {
			t.Fatal(err)
		}
		if ch.ID == "other" {
			if len(batch) != 1 || msg.Text != head.Message.Text {
				t.Fatal(batch, msg)
			}
			continue
		}
		if len(batch) != 2 || batch[0].Event.Monitor != "m" || batch[1].Event.Monitor != "m2" || batch[1].topic != "offline" {
			t.Fatal(batch)
		}
	}
}

func TestAggregateRetryAndRecovery(t *testing.T) {
	a := aggregateApp(t, "http://127.0.0.1/hook", true)
	var texts []string
	a.client.Transport = botTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		var payload struct{ Text string }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			return nil, err
		}
		texts = append(texts, payload.Text)
		status := http.StatusOK
		if len(texts) == 1 {
			status = http.StatusServiceUnavailable
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(""))}, nil
	})
	now := time.Now().Unix()
	aggregateTransition(t, a, "m", "offline", true, now)
	pumpAggregate(t, a, now)
	aggregateTransition(t, a, "m2", "offline", true, now+1)
	pumpAggregate(t, a, now+1)
	if len(texts) != 0 {
		t.Fatal("sent before fixed window closed", texts)
	}
	pumpAggregate(t, a, now+2)
	if len(texts) != 1 || !strings.Contains(texts[0], "2 个监控") || !strings.Contains(texts[0], "model <&>") || !strings.Contains(texts[0], "second") || !strings.Contains(texts[0], "site") {
		t.Fatal(texts)
	}
	pending(t, a, 2)
	events, err := a.store.events()
	if err != nil || len(events) != 4 || events[0].Monitor == events[1].Monitor {
		t.Fatal(events, err)
	}
	for _, e := range events[:2] {
		if e.Channel != "alerts" || !strings.Contains(e.Error, "10 秒后重试") {
			t.Fatal(e)
		}
	}
	client := a.client
	a, err = newApp(a.store)
	if err != nil {
		t.Fatal(err)
	}
	a.client = client
	due := events[0].At + 10
	aggregateTransition(t, a, "m", "offline", false, due-1)
	pumpAggregate(t, a, due-1)
	pending(t, a, 1)
	pumpAggregate(t, a, due)
	pending(t, a, 0)
	if len(texts) != 3 || !strings.Contains(texts[1], "恢复 🟢") || !strings.Contains(texts[2], "监控：second") || strings.Contains(texts[2], "model <&>") {
		t.Fatal(texts)
	}
}

func TestAggregateDisabledByDefault(t *testing.T) {
	a := aggregateApp(t, "http://127.0.0.1/hook", false)
	for _, id := range []string{"m", "m2"} {
		aggregateTransition(t, a, id, "quality", true, 100)
	}
	heads, err := a.deliveryHeads(100)
	if err != nil || len(heads) != 1 {
		t.Fatal(heads, err)
	}
	batch, msg, err := a.deliveryBatch(a.cfg.Channels[0], heads[0], 100)
	if err != nil || len(batch) != 1 || msg.Text != heads[0].Message.Text || msg.HTML != heads[0].Message.HTML {
		t.Fatal(batch, msg, err)
	}
	c := a.cfg.public()
	c.Channels[0].Aggregate = true
	if err := a.update(c); err != nil {
		t.Fatal(err)
	}
	calls := 0
	a.client.Transport = botTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		calls++
		return &http.Response{StatusCode: 204, Body: io.NopCloser(strings.NewReader(""))}, nil
	})
	pumpAggregate(t, a, 102)
	pending(t, a, 0)
	events, err := a.store.events()
	if err != nil || calls != 1 || len(events) != 4 || events[0].Monitor == events[1].Monitor {
		t.Fatal(calls, events, err)
	}
	for _, e := range events[:2] {
		if e.Channel != "alerts" || e.Error != "" || !strings.Contains(e.Message, "监控："+e.Name) {
			t.Fatal(e)
		}
	}
}
