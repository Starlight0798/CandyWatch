package main

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/Starlight0798/CandyWatch/internal/notify"
)

func reportApp(t *testing.T) (*App, Channel) {
	t.Helper()
	s, err := open(filepath.Join(t.TempDir(), "reports.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	ch := Channel{ID: "chat", Kind: "telegram", Bot: true}
	cfg := Config{Channels: []Channel{ch}, Monitors: []Monitor{
		{ID: "a", Name: "A<&>", Enabled: true, Channels: []string{"chat", "other"}},
		{ID: "b", Name: "B线路", Channels: []string{"chat"}},
		{ID: "c", Name: "私有线路", Channels: []string{"other"}},
	}}
	return &App{store: s, cfg: cfg, states: map[string]*State{
		"a": {Progress: Progress{Quality: true, Offline: true, InputHigh: true}},
		"b": {}, "c": {Progress: Progress{Quality: true}},
	}}, ch
}

func queryReport(t *testing.T, a *App, ch Channel, cmd string, now time.Time) notify.Message {
	t.Helper()
	a.Lock()
	defer a.Unlock()
	msg, err := a.summary(ch, cmd, now)
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text == "" || strings.Contains(msg.Text+msg.HTML, "私有线路") || strings.Contains(msg.HTML, "A<&>") {
		t.Fatalf("%s: invalid response: %+v", cmd, msg)
	}
	return msg
}

func insertReportRun(t *testing.T, a *App, monitor string, at int64, data string, version int) {
	t.Helper()
	var round int64
	if err := a.store.QueryRow(`INSERT INTO rounds(question) VALUES(json_object('version',?)) RETURNING id`, version).Scan(&round); err != nil {
		t.Fatal(err)
	}
	if _, err := a.store.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,?,?,?)`, round, monitor, at, data); err != nil {
		t.Fatal(err)
	}
}

func TestReportCalendarAndScope(t *testing.T) {
	a, ch := reportApp(t)
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	// Yesterday was 23 hours long. Include both endpoints around local midnight.
	now := time.Date(2026, 3, 9, 12, 0, 0, 0, loc)
	yesterday := time.Date(2026, 3, 8, 0, 0, 0, 0, loc).Unix()
	today := time.Date(2026, 3, 9, 0, 0, 0, 0, loc).Unix()
	price, zero, hidden := 0.125, 0.0, 99.0
	for _, sample := range []struct {
		id, status string
		at, ms     int64
		cost       *float64
	}{
		{"a", "pass", yesterday - 1, 100, &hidden},
		{"a", "pass", yesterday, 100, &price},
		{"a", "wrong", yesterday + 1, 200, &zero},
		{"a", "timeout", yesterday + 2, 300, nil},
		{"b", "format", today - 1, 400, &price},
		{"c", "pass", today - 1, 100, &hidden},
		{"removed", "pass", today - 1, 100, &hidden},
		{"b", "error", today, 600, nil},
		{"a", "pass", today + 1, 200, &price},
		{"a", "pass", midnight(now).AddDate(0, 0, 1).Unix(), 200, &hidden},
	} {
		r := Run{Monitor: sample.id, At: sample.at, MS: sample.ms, Cost: sample.cost, Name: "私有线路"}
		r.Status = sample.status
		insertTelegramRun(t, a, r)
	}
	for _, e := range []Event{
		{Monitor: "a", At: yesterday, Message: "CandyWatch · 糖果测试异常 · 疑似降智\n私有线路"},
		{Monitor: "a", At: yesterday, Message: "CandyWatch · 糖果测试异常 · 疑似降智", Channel: "chat"},
		{Monitor: "a", At: yesterday, Message: "CandyWatch · 🔴 接口异常或响应不完整"},
		{Monitor: "a", At: yesterday, Message: "CandyWatch · 接口恢复"},
		{Monitor: "a", At: today - 1, Message: "CandyWatch · 🟢 糖果测试恢复"},
		{Monitor: "a", At: today, Message: "CandyWatch · 接口恢复"},
		{Monitor: "c", At: yesterday, Message: "CandyWatch · 接口恢复"},
		{Monitor: "removed", At: yesterday, Message: "CandyWatch · 接口恢复"},
	} {
		if _, err := a.store.Exec(`INSERT INTO events(data) VALUES(?)`, encoded(e)); err != nil {
			t.Fatal(err)
		}
	}
	for cmd, want := range map[string][]string{
		"/daily": {"2026-03-08", "V2 检测 4 次 · 可用率 75.0% (3/4) · 严格通过率 33.3% (1/3)", "平均延迟 250ms", "已知费用 $0.250000，未知 1 笔",
			"A<&>：V2 检测 3 次 · 可用率 66.7% (2/3) · 严格通过率 50.0% (1/2)", "平均延迟 200ms",
			"B线路：V2 检测 1 次 · 可用率 100.0% (1/1) · 严格通过率 0.0% (0/1) · 数学正确率 — · 格式遵循率 0.0% (0/1)",
			"质量异常 1 · 接口异常 1 · 恢复 2", "当前持续告警 1 条线路", "输入 Token 超限"},
		"/report": {"2026-03-09", "V2 检测 2 次 · 可用率 50.0% (1/2) · 严格通过率 100.0% (1/1)", "平均延迟 400ms", "质量异常 0 · 接口异常 0 · 恢复 1", "严格通过率 — · 数学正确率 — · 格式遵循率 —"},
		"/cost":   {"2026-03-09", "检测 2 次 · 已知费用 $0.125000，未知 1 笔", "A<&>：检测 1 次 · 费用 $0.125000", "B线路：检测 1 次 · 已知费用 $0.000000，未知 1 笔"},
	} {
		text := queryReport(t, a, ch, cmd, now).Text
		for _, part := range want {
			if !strings.Contains(text, part) {
				t.Errorf("%s missing %q in %q", cmd, part, text)
			}
		}
	}
}

func TestReportDualCosts(t *testing.T) {
	a, ch := reportApp(t)
	day := time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC)
	// Use stored JSON to distinguish legacy rows from explicit nulls and zeroes.
	for _, sample := range []struct{ id, data string }{
		{"a", `{"status":"pass","ms":10,"cost":0.5}`},
		{"a", `{"status":"pass","ms":10,"cost":3.5,"cny":null}`},
		{"a", `{"status":"pass","ms":10,"cost":1,"cny":0}`},
		{"b", `{"status":"pass","ms":10,"cost":0.25,"cny":2}`},
		{"c", `{"status":"pass","ms":10,"cost":99,"cny":999}`},
	} {
		insertReportRun(t, a, sample.id, day.Unix(), sample.data, 2)
	}
	for _, cmd := range []string{"/cost", "/report", "/daily"} {
		now := day
		if cmd == "/daily" {
			now = day.AddDate(0, 0, 1)
		}
		text := queryReport(t, a, ch, cmd, now).Text
		for _, part := range []string{
			"费用 $5.250000（USD 额度） · 已知预估成本 ¥2.500000，未知 1 笔（CNY）",
			"费用 $5.000000（USD 额度） · 已知预估成本 ¥0.500000，未知 1 笔（CNY）",
			"费用 $0.250000（USD 额度） · 预估成本 ¥2.000000（CNY）",
			"旧记录 1 笔缺少 CNY，按美元额度 1:1",
		} {
			if !strings.Contains(text, part) {
				t.Errorf("%s missing %q in %q", cmd, part, text)
			}
		}
		if cmd == "/daily" {
			if !strings.Contains(text, "预计 30 天支出（昨日已知费用 × 30）：CNY ¥75.000000 · USD 额度 $157.500000") ||
				!strings.Contains(text, "已知费用 Top 线路：B线路 ¥2.000000 · A<&> ¥0.500000") ||
				!strings.Contains(text, "费用排行") || !strings.Contains(text, "\n1. B线路：") || !strings.Contains(text, "\n2. A<&>：") {
				t.Error(text)
			}
		} else if strings.Contains(text, "预计") || strings.Contains(text, "排行") {
			t.Error(text)
		}
	}
}

func TestReportUnknownProjection(t *testing.T) {
	a, ch := reportApp(t)
	now := time.Date(2026, 5, 2, 0, 0, 0, 0, time.UTC)
	insertReportRun(t, a, "a", now.Unix()-1, `{"status":"pass","ms":10,"cost":2,"cny":null}`, 2)
	text := queryReport(t, a, ch, "/daily", now).Text
	if !strings.Contains(text, "CNY 未知 · USD 额度 $60.000000") || strings.Contains(text, "1:1") || strings.Contains(text, "1. A<&>") {
		t.Error(text)
	}
}

func TestReportCommands(t *testing.T) {
	a, ch := reportApp(t)
	a.states["a"].Incidents = map[string]incident{
		"auth:chat":  {Channel: ch.ID, Title: "API 鉴权失败"},
		"slow:other": {Channel: "other", Title: "私有线路"},
	}
	now := time.Now()
	commands := []string{"/start", "/help", "/status", "/alerts", "/cost", "/report",
		"/rank", "/best", "/health", "/latency", "/cache", "/incidents", "/compare", "/weekly"}
	for _, cmd := range commands {
		msg := queryReport(t, a, ch, cmd, now)
		var buttons []string
		for _, row := range msg.Buttons {
			for _, b := range row {
				if b.Text == "" || b.URL != "" {
					t.Fatalf("bad menu button: %+v", b)
				}
				buttons = append(buttons, b.Data)
			}
		}
		if len(buttons) != len(commands) || !slices.Contains(buttons, cmd) {
			t.Errorf("%s: menu %v", cmd, buttons)
		}
	}
	alerts := queryReport(t, a, ch, "/alerts", now).Text
	for _, part := range []string{"A<&>", "疑似降智", "接口异常", "输入 Token 超限", "API 鉴权失败"} {
		if !strings.Contains(alerts, part) {
			t.Errorf("missing %q in %q", part, alerts)
		}
	}
	if strings.Contains(alerts, "B线路") {
		t.Error(alerts)
	}
	startup := queryReport(t, a, ch, "/startup", now).Text
	if !strings.Contains(startup, "服务已启动") || !strings.Contains(startup, "B线路") {
		t.Error(startup)
	}
	unbound := queryReport(t, a, Channel{ID: "unbound", Kind: "dingtalk"}, "/report", now)
	if len(unbound.Buttons) != 0 || !strings.Contains(unbound.Text, "未绑定") {
		t.Error(unbound)
	}
	if _, err := a.store.Exec(`DROP TABLE events`); err != nil {
		t.Fatal(err)
	}
	a.Lock()
	defer a.Unlock()
	if _, err := a.summary(ch, "/report", now); err == nil {
		t.Error("missing events table: expected error")
	}
}

func TestReportOmittedRoutes(t *testing.T) {
	msg := reportMessage(Channel{}, strings.Repeat("🍬", 1100), nil)
	if len(msg.Text) > 4000 || !utf8.ValidString(msg.Text) || !strings.HasSuffix(msg.Text, "已截断") {
		t.Fatal("invalid oversized header")
	}
	a, ch := reportApp(t)
	const count = 100
	a.cfg.Monitors = nil
	for i := range count {
		id := fmt.Sprint(i)
		a.cfg.Monitors = append(a.cfg.Monitors, Monitor{ID: id, Name: "线路-" + id + strings.Repeat("🍬", 30), Channels: []string{ch.ID}})
		a.states[id] = &State{}
	}
	for _, cmd := range []string{"/report", "/daily", "/cost", "/rank", "/best", "/compare", "/health", "/cache", "/latency", "/weekly", "/incidents"} {
		text := queryReport(t, a, ch, cmd, time.Now()).Text
		shown := strings.Count(text, "线路-")
		if shown == 0 || shown >= count || len(text) > 4000 || !utf8.ValidString(text) || !strings.HasSuffix(text, fmt.Sprintf("已省略 %d 条线路", count-shown)) {
			t.Errorf("%s: invalid truncation: %q", cmd, text)
		}
	}
}
