package app

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/Starlight0798/CandyWatch/internal/notify"
	"github.com/Starlight0798/CandyWatch/internal/probe"
	"github.com/Starlight0798/CandyWatch/internal/schedule"
)

type Provider struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Website     string   `json:"website"`
	Notes       string   `json:"notes"`
	BaseURL     string   `json:"baseURL"`
	Enabled     bool     `json:"enabled"`
	DailyBudget *float64 `json:"dailyBudget"`
	Paid        float64  `json:"paid"`
	Credits     float64  `json:"credits"`
	BudgetUnit  string   `json:"budgetUnit"`
}
type Connection struct {
	ID             string            `json:"id"`
	Provider       string            `json:"provider"`
	Name           string            `json:"name"`
	Protocol       string            `json:"protocol"`
	Stream         bool              `json:"stream"`
	BaseURL        string            `json:"baseURL"`
	Key            *string           `json:"key,omitempty"`
	Enabled        bool              `json:"enabled"`
	Multiplier     float64           `json:"multiplier"`
	AssumeUncached bool              `json:"assumeUncached,omitempty"`
	DailyBudget    *float64          `json:"dailyBudget"`
	BudgetUnit     string            `json:"budgetUnit"`
	Headers        map[string]string `json:"headers,omitempty"`
	ExtraBody      map[string]any    `json:"extraBody,omitempty"`
	HasHeaders     bool              `json:"hasHeaders,omitempty"`
	HasExtraBody   bool              `json:"hasExtraBody,omitempty"`
}
type Channel struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Kind            string  `json:"kind"`
	URL             *string `json:"url,omitempty"`
	Secret          *string `json:"secret,omitempty"`
	Bot             bool    `json:"bot,omitempty"`
	ReportTime      string  `json:"reportTime,omitempty"`
	Aggregate       bool    `json:"aggregate,omitempty"`
	Startup         bool    `json:"startup,omitempty"`
	SiteURL         string  `json:"siteURL,omitempty"`
	RemindAfter     int     `json:"remindAfter,omitempty"`
	RemindEvery     int     `json:"remindEvery,omitempty"`
	BudgetWarning   bool    `json:"budgetWarning,omitempty"`
	BudgetExhausted bool    `json:"budgetExhausted,omitempty"`
	RunsExhausted   bool    `json:"runsExhausted,omitempty"`
	AuthFailed      bool    `json:"authFailed,omitempty"`
	LatencyMS       int     `json:"latencyMS,omitempty"`
}
type Monitor struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Connection     string   `json:"connection"`
	Protocol       string   `json:"protocol"`
	Stream         *bool    `json:"stream"`
	Model          string   `json:"model"`
	Effort         string   `json:"effort"`
	MaxTokens      int      `json:"maxTokens"`
	Interval       int      `json:"interval"`
	Timeout        int      `json:"timeout"`
	Enabled        bool     `json:"enabled"`
	Consecutive    int      `json:"consecutive"`
	Window         int      `json:"window"`
	Failures       int      `json:"failures"`
	Recovery       int      `json:"recovery"`
	Channels       []string `json:"channels"`
	InputPrice     *float64 `json:"inputPrice"`
	OutputPrice    *float64 `json:"outputPrice"`
	CachedPrice    *float64 `json:"cachedPrice,omitempty"`
	PeerRatio      *float64 `json:"peerRatio,omitempty"`
	DriftRatio     *float64 `json:"driftRatio,omitempty"`
	BackoffFactor  *int     `json:"backoffFactor,omitempty"`
	RunLimit       *int     `json:"runLimit"`
	DailyBudget    *float64 `json:"dailyBudget"`
	BudgetUnit     string   `json:"budgetUnit"`
	PriceID        string   `json:"priceId,omitempty"`
	InputThreshold *int     `json:"inputThreshold"`

	Schedule      *schedule.Window     `json:"schedule,omitempty"`
	ContextNotify *ContextNotifyConfig `json:"contextNotify,omitempty"`
}

func (m Monitor) plan() schedule.Plan {
	return schedule.Plan{Interval: m.Interval, Override: m.Schedule}
}

const defaultForecastSamples = 20

type Config struct {
	ForecastSamples int          `json:"forecastSamples,omitempty"`
	Revision        int          `json:"revision"`
	CatalogVersion  int          `json:"catalogVersion"`
	Prices          []Price      `json:"prices"`
	Providers       []Provider   `json:"providers"`
	Connections     []Connection `json:"connections"`
	Channels        []Channel    `json:"channels"`
	Monitors        []Monitor    `json:"monitors"`
}

func (c Config) public() Config {
	c.Connections = append([]Connection{}, c.Connections...)
	c.Channels = append([]Channel{}, c.Channels...)
	for i := range c.Connections {
		v := &c.Connections[i]
		v.HasHeaders, v.HasExtraBody = len(v.Headers) > 0, len(v.ExtraBody) > 0
		v.Key, v.Headers, v.ExtraBody = nil, nil, nil
	}
	for i := range c.Channels {
		c.Channels[i].URL = nil
		c.Channels[i].Secret = nil
	}
	return c
}
func (c Config) provider(id string) Provider {
	for _, p := range c.Providers {
		if p.ID == id {
			return p
		}
	}
	return Provider{}
}

func (c Config) resolve(v Connection) Connection {
	if v.BaseURL == "" {
		v.BaseURL = c.provider(v.Provider).BaseURL
	}
	return v
}
func (c Config) connection(id string) Connection {
	for _, v := range c.Connections {
		if v.ID == id {
			return c.resolve(v)
		}
	}
	return Connection{}
}
func (c Config) channel(id string) Channel {
	for _, v := range c.Channels {
		if v.ID == id {
			return v
		}
	}
	return Channel{}
}
func (c Config) monitor(id string) Monitor {
	for _, v := range c.Monitors {
		if v.ID == id {
			return v
		}
	}
	return Monitor{}
}
func (c Connection) probe(m Monitor) probe.Config {
	if m.Protocol != "" {
		c.Protocol = m.Protocol
	}
	if m.Stream != nil {
		c.Stream = *m.Stream
	}
	return probe.Config{Protocol: c.Protocol, Stream: c.Stream, BaseURL: c.BaseURL, Key: *c.Key, Model: m.Model, Effort: m.Effort, MaxTokens: m.MaxTokens, Headers: c.Headers, ExtraBody: c.ExtraBody}
}
func (ch Channel) target() notify.Channel {
	t := notify.Channel{Kind: ch.Kind, URL: *ch.URL}
	if ch.Secret != nil {
		t.Secret = *ch.Secret
	}
	return t
}

var identifier = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)

func (c *Config) prepare(old Config) error {
	if c.Prices == nil || c.Providers == nil || c.Connections == nil || c.Monitors == nil || c.Channels == nil {
		return errors.New("配置列表缺失")
	}
	if c.ForecastSamples == 0 {
		c.ForecastSamples = old.ForecastSamples
		if c.ForecastSamples == 0 {
			c.ForecastSamples = defaultForecastSamples
		}
	}
	if c.ForecastSamples < 1 || c.ForecastSamples > 1000 {
		return errors.New("费用预估样本数须为 1–1000 的整数")
	}
	// Only database migrations advance the catalog, never client edits.
	if old.Prices != nil {
		c.CatalogVersion = old.CatalogVersion
	}
	if c.CatalogVersion < 0 {
		return errors.New("价格库版本无效")
	}
	if err := c.validatePrices(); err != nil {
		return err
	}
	seen := map[string]bool{}
	valid := func(id, name string) bool {
		if !identifier.MatchString(id) || seen[id] || strings.TrimSpace(name) == "" || len(name) > 180 {
			return false
		}
		seen[id] = true
		return true
	}
	for _, p := range c.Providers {
		if !validUnit(p.BudgetUnit) || p.Paid <= 0 || p.Credits <= 0 || p.Paid > 1e9 || p.Credits > 1e9 || p.Paid/p.Credits > 1e9 || p.Paid/p.Credits < 1e-9 {
			return errors.New("供应商预算单位或充值比例无效，请填写正数金额和额度（不超过 10 亿）")
		}
		if !valid(p.ID, p.Name) || p.DailyBudget != nil && *p.DailyBudget <= 0 {
			return errors.New("供应商名称、ID 或预算无效")
		}
		for _, addr := range []string{p.BaseURL, p.Website} {
			if addr == "" {
				continue
			}
			u, err := url.Parse(addr)
			if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || strings.ContainsAny(addr, "?# ") {
				return errors.New("供应商地址须为不含凭据、查询或片段的 HTTP(S) 地址")
			}
			if addr == p.BaseURL {
				path := strings.TrimSuffix(u.EscapedPath(), "/")
				if !strings.HasSuffix(path, "/v1") && !strings.HasSuffix(path, "/v1beta") {
					return errors.New("供应商默认地址须以 /v1 或 /v1beta 结尾")
				}
			}
		}
		if prev := old.provider(p.ID); prev.ID != "" && prev.BaseURL != p.BaseURL {
			for _, v := range c.Connections {
				if v.Provider == p.ID && v.BaseURL == "" && v.Key == nil {
					return fmt.Errorf("请先为继承地址的分组「%s」单独设置原地址，再修改供应商默认地址", v.Name)
				}
			}
		}
	}
	for i, v := range c.Connections {
		if !valid(v.ID, v.Name) || c.provider(v.Provider).ID == "" {
			return errors.New("分组名称、ID 或所属供应商无效，请先移除下属分组")
		}
		if !validUnit(v.BudgetUnit) {
			return errors.New("分组预算单位无效")
		}
		if v.Multiplier <= 0 || v.Multiplier > 1e9 || v.DailyBudget != nil && *v.DailyBudget <= 0 {
			return errors.New("分组倍率须为正且不超过 10 亿，预算须为正")
		}
		prior := old.connection(v.ID)
		if prior.ID != "" && prior.Provider != v.Provider {
			return errors.New("已有分组不能更换供应商")
		}
		v.HasHeaders, v.HasExtraBody = false, false
		if v.Protocol == prior.Protocol && c.resolve(v).BaseURL == prior.BaseURL {
			if v.Key == nil {
				v.Key = prior.Key
			}
			if v.Headers == nil {
				v.Headers = prior.Headers
			}
			if v.ExtraBody == nil {
				v.ExtraBody = prior.ExtraBody
			}
		} else if len(prior.Headers) > 0 && v.Headers == nil || len(prior.ExtraBody) > 0 && v.ExtraBody == nil {
			return errors.New("更改地址或协议后须重填自定义头和参数，或使用 {} 清除")
		}
		if v.Key == nil || strings.TrimSpace(*v.Key) == "" {
			return errors.New("请填写 API Key，更改地址或协议后需重新输入")
		}
		if len(v.Headers) == 0 {
			v.Headers = nil
		}
		if len(v.ExtraBody) == 0 {
			v.ExtraBody = nil
		}
		if err := probe.Validate(c.resolve(v).probe(Monitor{Model: "check", MaxTokens: 1024})); err != nil {
			return fmt.Errorf("%s: %w", v.Name, err)
		}
		c.Connections[i] = v
	}
	bots := map[string]bool{}
	for i, v := range c.Channels {
		if !valid(v.ID, v.Name) {
			return errors.New("通知名称或 ID 无效")
		}
		prior := old.channel(v.ID)
		if prior.Kind == v.Kind {
			if v.URL == nil {
				v.URL = prior.URL
			}
			if v.Secret == nil {
				v.Secret = prior.Secret
			}
		}
		if v.URL == nil {
			return errors.New("请填写通知地址或会话 ID")
		}
		if err := notify.Validate(v.target()); err != nil {
			return fmt.Errorf("%s: %w", v.Name, err)
		}
		if err := v.validateNotifications(bots); err != nil {
			return fmt.Errorf("%s: %w", v.Name, err)
		}
		c.Channels[i] = v
	}
	for _, m := range c.Monitors {
		conn := c.connection(m.Connection)
		if prev := old.monitor(m.ID); prev.ID != "" && prev.Connection != m.Connection {
			return errors.New("已有监控不能更换分组，请复制监控")
		}
		price := c.price(m)
		if !validUnit(m.BudgetUnit) {
			return errors.New("监控预算单位无效")
		}
		if m.PriceID != "" && price == nil {
			return fmt.Errorf("%s：关联价格不存在或与自定义单价冲突", m.Name)
		}
		if conn.ID != "" && (conn.DailyBudget != nil || c.provider(conn.Provider).DailyBudget != nil) && m.InputPrice == nil && price == nil {
			return fmt.Errorf("%s：上级已设置预算，请先填写输入和输出单价", m.Name)
		}
		if !valid(m.ID, m.Name) || conn.ID == "" || m.Channels == nil {
			return errors.New("监控名称、ID、关联连接或通知列表无效")
		}
		if m.Interval < 10 || m.Interval > 86400 || m.Timeout < 1 || m.Timeout > 300 || m.Timeout > m.Interval {
			return errors.New("间隔须为 10–86400 秒，超时须为 1–300 秒且不超过间隔")
		}
		if err := m.Schedule.Validate(m.Timeout); err != nil {
			return fmt.Errorf("%s: %w", m.Name, err)
		}
		if m.Consecutive < 1 || m.Consecutive > 100 || m.Window < 1 || m.Window > 100 || m.Failures < 1 || m.Failures > m.Window || m.Recovery < 1 || m.Recovery > 100 {
			return errors.New("告警或恢复阈值无效")
		}
		if m.RunLimit != nil && *m.RunLimit <= 0 || m.InputThreshold != nil && *m.InputThreshold <= 0 {
			return errors.New("检测次数上限和输入 Token 阈值须为正整数")
		}
		if err := m.ContextNotify.validate(); err != nil {
			return err
		}
		if m.ContextNotify != nil && m.ContextNotify.Enabled && len(m.Channels) == 0 {
			return errors.New("启用上下文提醒需绑定通知渠道 / Context reminders require a notification channel")
		}
		if m.DailyBudget != nil && (*m.DailyBudget <= 0 || m.InputPrice == nil && price == nil) {
			return errors.New("每日预算须大于 0，并同时设置输入和输出单价")
		}
		if (m.InputPrice == nil) != (m.OutputPrice == nil) || m.InputPrice != nil && (*m.InputPrice < 0 || *m.OutputPrice < 0 || *m.InputPrice > 1e9 || *m.OutputPrice > 1e9) {
			return errors.New("输入、输出价格需同时设置，范围 0–10 亿")
		}
		if m.CachedPrice != nil && (m.InputPrice == nil || *m.CachedPrice < 0 || *m.CachedPrice > 1e9) {
			return errors.New("缓存读取单价需同时设置输入和输出单价，范围 0–10 亿")
		}
		for _, ratio := range []*float64{m.PeerRatio, m.DriftRatio} {
			if ratio != nil && (*ratio <= 1 || *ratio > 1000) {
				return errors.New("输入 Token 差异倍数须大于 1 且不超过 1000")
			}
		}
		if m.BackoffFactor != nil && (*m.BackoffFactor < 2 || *m.BackoffFactor > 30) {
			return errors.New("自动降频倍数须为 2–30 的整数")
		}
		if err := probe.Validate(conn.probe(m)); err != nil {
			return fmt.Errorf("%s: %w", m.Name, err)
		}
		used := map[string]bool{}
		for _, id := range m.Channels {
			if c.channel(id).ID == "" || used[id] {
				return errors.New("通知渠道不存在或重复")
			}
			used[id] = true
		}
	}
	return nil
}
