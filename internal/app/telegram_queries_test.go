package app

import (
	"strings"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

func insertTelegramRun(t *testing.T, a *App, r Run) {
	t.Helper()
	insertReportRun(t, a, r.Monitor, r.At, encoded(r), candy.Version)
}

func TestTelegramRankingAndEligibility(t *testing.T) {
	a, ch := reportApp(t)
	now := time.Date(2026, 6, 9, 12, 0, 0, 0, time.UTC)
	price, cheap := 1.0, 0.1
	a.cfg.Providers = []Provider{{ID: "site", Enabled: true, Paid: 1, Credits: 1}}
	a.cfg.Connections = []Connection{{ID: "conn", Provider: "site", Protocol: "chat", Enabled: true, Stream: true, Multiplier: 1}}
	for i := range a.cfg.Monitors {
		m := &a.cfg.Monitors[i]
		m.Connection, m.Enabled, m.Model, m.Effort = "conn", true, "model", "low"
		m.InputPrice, m.OutputPrice = &price, &price
	}
	r := Run{Model: "model", Effort: "low", Protocol: "chat", Stream: true, MS: 100, Cost: &price, CNY: &price, Name: "私有线路"}
	r.Status, r.Text, r.Error = "pass", "私有线路", "私有线路"
	for i := range 30 {
		r.At = now.Unix() - int64(i+1)
		r.Monitor, r.CNY = "a", &cheap
		insertTelegramRun(t, a, r)
		r.Monitor, r.CNY = "b", &price
		if i < 29 {
			insertTelegramRun(t, a, r)
		}
	}
	for i, change := range []func(*Run){
		func(s *Run) { s.Model = "other" }, func(s *Run) { s.Effort = "high" },
		func(s *Run) { s.Protocol = "responses" }, func(s *Run) { s.Stream = false },
		func(s *Run) { s.Monitor = "c" },
	} {
		s := r
		change(&s)
		s.At = now.Unix() - 100 - int64(i)
		insertTelegramRun(t, a, s)
	}
	checkBest := func(want string) {
		t.Helper()
		text := queryReport(t, a, ch, "/best", now).Text
		if !strings.Contains(text, want) || strings.Contains(text, "推荐：1. A") {
			t.Fatal(text)
		}
	}
	checkBest("样本不足")
	r.Status = "wrong"
	insertTelegramRun(t, a, r)
	checkBest("推荐：1. B线路")
	limit := 1
	a.cfg.Monitors[1].RunLimit = &limit
	a.states["b"].Used = limit
	checkBest("暂停或拦停")
	a.cfg.Monitors[1].RunLimit = nil
	if text := queryReport(t, a, ch, "/rank", midnight(now)).Text; !strings.Contains(text, "今日") || !strings.Contains(text, "无匹配样本") {
		t.Fatal(text)
	}
	if text := queryReport(t, a, ch, "/daily", now.AddDate(0, 0, 1)).Text; !strings.Contains(text, "最经济 A<&>") || !strings.Contains(text, "最稳定") || !strings.Contains(text, "最快") {
		t.Fatal(text)
	}
	for _, cmd := range []string{"/compare", "/rank"} {
		text := queryReport(t, a, ch, cmd, now).Text
		for _, part := range []string{"1. A<&>", "2. B线路", "(29/30)", "答对成本 ¥1.034483"} {
			if !strings.Contains(text, part) {
				t.Error(text)
			}
		}
	}
	stream := false
	a.cfg.Monitors[1].Stream = &stream
	text := queryReport(t, a, ch, "/compare", now).Text
	if strings.Count(text, "【model · low · chat") != 2 || !strings.Contains(text, "非流式】\n1. B线路") {
		t.Error(text)
	}
	a.cfg.Monitors[1].Stream = nil
	r.At--
	r.Status = "timeout"
	insertTelegramRun(t, a, r)
	checkBest("暂无符合条件")
	r.At--
	r.Status, r.CNY = "pass", nil
	insertTelegramRun(t, a, r)
	checkBest("费用未知")
}

func TestTelegramMixedVersions(t *testing.T) {
	a, ch := reportApp(t)
	now := time.Date(2026, 6, 9, 12, 0, 0, 0, time.UTC)
	for i := range a.cfg.Monitors {
		a.cfg.Monitors[i].Model, a.cfg.Monitors[i].Protocol = "model", "chat"
	}
	price, input, cached := 1.0, 100, 25
	r := Run{Monitor: "a", Model: "model", Protocol: "chat", MS: 100, Cost: &price, CNY: &price}
	r.Input, r.Cached = &input, &cached
	for i, status := range []string{"pass", "wrong", "format", "timeout"} {
		r.At, r.Status = now.Unix()-int64(i+1), status
		insertTelegramRun(t, a, r)
	}
	price, cached = 10, 100
	r.At, r.MS, r.Status = now.Unix(), 9999, "wrong"
	insertReportRun(t, a, "a", r.At, encoded(r), 1)
	r.Question = &candy.Question{Version: 1}
	a.states["a"].Last = &r
	insertReportRun(t, a, "b", r.At, encoded(r), 2)
	insertReportRun(t, a, "a", r.At-86400, encoded(r), 1)

	const quality = "可用率 75.0% (3/4) · 严格通过率 33.3% (1/3) · 数学正确率 50.0% (1/2) · 格式遵循率 66.7% (2/3)"
	const bill = "费用 $24.000000（USD 额度） · 预估成本 ¥24.000000（CNY）（含 V1 1 笔、V2 1 笔）"
	for cmd, parts := range map[string][]string{
		"/status":    {"最近检测为 Candy V1"},
		"/startup":   {"最近检测为 Candy V1"},
		"/report":    {"Candy V3", quality, "平均延迟 100ms", bill, "B线路：V3 检测 0 次", "全版本 1 次 · 费用 $10.000000"},
		"/daily":     {quality, bill, "CNY ¥720.000000", "费用较前日：¥+14.000000", "上期费用含 V1 1 笔", "缓存命中率 25.0%", "已知费用 Top 线路：A<&> ¥14.000000 · B线路 ¥10.000000"},
		"/weekly":    {quality, "预估成本 ¥34.000000", "含 V1 2 笔、V2 1 笔"},
		"/cost":      {"全版本账单", "检测 6 次", bill},
		"/health":    {"Candy V3", quality, "B线路：可用率 — · 严格通过率 — · 数学正确率 — · 格式遵循率 —"},
		"/compare":   {quality, "答对成本 ¥4.000000", "匹配请求合计 ¥4.000000"},
		"/rank":      {quality, "答对成本 ¥4.000000"},
		"/best":      {quality, "无匹配样本"},
		"/incidents": {"Candy V3", "失败 3 次（答错 1 · 格式 1 · 超时 1"},
		"/latency":   {"Candy V3", "平均 100ms", "(n=4)"},
		"/cache":     {"Candy V3", "100/400 Token，覆盖 4/4 次"},
	} {
		when := now
		if cmd == "/daily" || cmd == "/weekly" {
			when = now.AddDate(0, 0, 1)
		}
		text := queryReport(t, a, ch, cmd, when).Text
		if strings.Contains(text, "9999ms") || strings.Contains(text, "NaN") {
			t.Errorf("%s: %s", cmd, text)
		}
		for _, part := range parts {
			if !strings.Contains(text, part) {
				t.Errorf("%s missing %q: %s", cmd, part, text)
			}
		}
	}
	r.Question.Version = candy.Version
	if text := queryReport(t, a, ch, "/status", now).Text; !strings.Contains(text, "Candy V3") || !strings.Contains(text, "最近 wrong · 9999ms") {
		t.Error(text)
	}
}

func TestTelegramAnalyticsWindows(t *testing.T) {
	a, ch := reportApp(t)
	a.cfg.Monitors[0].Interval = 60
	now := time.Date(2026, 6, 9, 0, 0, 0, 0, time.UTC)
	a.states["a"].Incidents = map[string]incident{
		"offline":    {Since: now.Unix() - 120, Reason: "私有线路"},
		"auth:other": {Channel: "other", Title: "私有线路", Since: now.Unix() - 3600},
	}
	price, tps := 1.0, 10.5
	first := int64(5)
	input, cached := 100, 25
	r := Run{Monitor: "a", At: now.Add(-25 * time.Hour).Unix(), Cost: &price, CNY: &price, MS: 120}
	r.Status, r.Input, r.Cached = "pass", &input, &cached
	insertTelegramRun(t, a, r)
	r.At, r.MS, r.Status = now.Unix()-120, 600, "timeout"
	r.Cached = nil
	insertTelegramRun(t, a, r)
	r.At, r.MS, r.Status = now.Unix()-100, 100, "pass"
	r.Cached, r.TTFTMS, r.TPS = &cached, &first, &tps
	cached = 0
	insertTelegramRun(t, a, r)
	r.At, r.MS, input, cached = now.Unix()-10, 200, 300, 300
	insertTelegramRun(t, a, r)
	r.Monitor = "c"
	insertTelegramRun(t, a, r)
	for cmd, parts := range map[string][]string{
		"/daily":     {"费用较前日：¥+2.000000 (+200.0%)", "缓存命中率 75.0%", "+50.0 个百分点", "估算累计 20s"},
		"/weekly":    {"2026-06-02 至 2026-06-08", "检测 4 次", "缺少对比样本"},
		"/health":    {"可用率 66.7% (2/3)", "通过率 100.0% (2/2)", "最长持续 2m0s"},
		"/incidents": {"超时 1", "接口异常 20s", "最长持续 2m0s"},
		"/latency":   {"P50 200ms · P95 样本不足 (n=3)", "TTFT P50 5ms", "平均 TPS 10.50 (n=2)"},
		"/cache":     {"300/400 Token，覆盖 2/3 次", "+50.0 个百分点"},
	} {
		text := queryReport(t, a, ch, cmd, now).Text
		for _, part := range parts {
			if !strings.Contains(text, part) {
				t.Errorf("%s missing %s: %s", cmd, part, text)
			}
		}
	}
}
