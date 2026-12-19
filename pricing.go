package main

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Prices are standard, short-context text rates per million tokens.
type Price struct {
	ID      string   `json:"id"`
	Vendor  string   `json:"vendor"`
	Model   string   `json:"model"`
	Aliases []string `json:"aliases"`
	Input   *float64 `json:"input"`
	Cached  *float64 `json:"cached"`
	Output  *float64 `json:"output"`
	Source  string   `json:"source"`
	Updated string   `json:"updated"`
}

const currentCatalogVersion = 2

func preset(vendor, source, model string, input, cached, output float64, aliases ...string) Price {
	return Price{
		ID: strings.ReplaceAll(model, ".", "_"), Vendor: vendor, Model: model, Aliases: append([]string{}, aliases...),
		Input: &input, Cached: &cached, Output: &output, Source: source, Updated: "2026-12-19",
	}
}

func presetPrices() []Price {
	const (
		openAI = "https://developers.openai.com/api/docs/pricing"
		claude = "https://platform.claude.com/docs/en/about-claude/pricing"
		gemini = "https://ai.google.dev/gemini-api/docs/pricing"
	)
	prices := []Price{
		preset("OpenAI", openAI, "gpt-6.3-astra", 8, .4, 40),
		preset("OpenAI", openAI, "gpt-6.2-sol", 2, .1, 10),
		preset("OpenAI", openAI, "gpt-6.1-terra", 1, .05, 5),
		preset("OpenAI", openAI, "gpt-6-luna", .1, .01, .5),
		preset("OpenAI", openAI, "gpt-6.2-astra", 8, .4, 40),
		preset("OpenAI", openAI, "gpt-6-astra", 10, 1, 50),
		preset("OpenAI", openAI, "gpt-5.5", 5, .5, 30),
		preset("OpenAI", openAI, "gpt-5.4", 2.5, .25, 15),
		preset("Anthropic", claude, "claude-opus-4-8", 5, .5, 25),
		preset("Anthropic", claude, "claude-opus-4-7", 5, .5, 25),
		preset("Anthropic", claude, "claude-opus-4-6", 5, .5, 25),
		preset("Anthropic", claude, "claude-sonnet-4-6", 3, .3, 15),
		preset("Google", gemini, "gemini-4-carbon", 4, .2, 20),
		preset("Google", gemini, "gemini-3.5-flash-lite", .3, .03, 2.5),
	}
	return append(prices, catalogV2Prices()...)
}

func catalogV2Prices() []Price {
	const mdkj = "https://mdkj.lol/model-plaza?embedded=1"
	return []Price{
		preset("Google", mdkj, "gemini-4-hydrogen", 1.5, .075, 7.5),
		preset("Google", mdkj, "gemini-4-helium", 1.5, .075, 7.5),
		preset("Google", mdkj, "gemini-4-neon", 3, .15, 15),
		preset("Anthropic", mdkj, "claude-opus-5-5", 4, .2, 20, "claude-opus-5.5"),
		preset("Anthropic", mdkj, "claude-sonnet-5-5", 2, .1, 10, "claude-sonnet-5.5"),
		preset("Anthropic", mdkj+"（首档 ≤100K）", "claude-haiku-5-5", .1, .01, .5, "claude-haiku-5.5"),
		preset("Anthropic", mdkj, "claude-fable-5-2", 8, .2, 40, "claude-fable-5.2"),
		preset("Anthropic", mdkj, "claude-fable-5-1", 10, .25, 50, "claude-fable-5.1"),
		preset("Anthropic", mdkj, "claude-fable-5", 10, 1, 50),
		preset("Anthropic", mdkj, "claude-opus-5", 5, .5, 25),
		preset("Anthropic", mdkj, "claude-sonnet-5", 2, .2, 10),
	}
}

// Unversioned catalogs already had the original presets. Never restore removed
// entries or repopulate a cleared catalog. Persist the version even on conflicts.
func (c *Config) upgradeCatalog() bool {
	if c.CatalogVersion < 0 || c.CatalogVersion >= currentCatalogVersion || c.Prices == nil {
		return false
	}
	if len(c.Prices) > 0 {
		hasName := func(name string) bool { return c.price(Monitor{Model: name}) != nil }
		for _, p := range catalogV2Prices() {
			// Keep equivalent names together: a custom binding wins the whole entry.
			if c.price(Monitor{PriceID: p.ID}) != nil || hasName(p.Model) || slices.ContainsFunc(p.Aliases, hasName) {
				continue
			}
			c.Prices = append(c.Prices, p)
		}
	}
	c.CatalogVersion = currentCatalogVersion
	return true
}

// Only invoked when opening a database predating the price catalog.
func (c *Config) initPricing() {
	c.CatalogVersion = currentCatalogVersion
	c.Prices = presetPrices()
	for i := range c.Providers {
		p := &c.Providers[i]
		p.Paid, p.Credits, p.BudgetUnit = 100, 100, "USD"
	}
	for i := range c.Connections {
		c.Connections[i].BudgetUnit = "USD"
	}
	for i := range c.Monitors {
		c.Monitors[i].BudgetUnit = "USD"
	}
}

func validUnit(u string) bool { return u == "CNY" || u == "USD" }

func (c Config) validatePrices() error {
	ids, names := map[string]bool{}, map[string]bool{}
	for _, p := range c.Prices {
		if !identifier.MatchString(p.ID) || ids[p.ID] || strings.TrimSpace(p.Vendor) == "" || strings.TrimSpace(p.Source) == "" || p.Aliases == nil {
			return errors.New("计价模型 ID、厂商、来源或别名列表无效")
		}
		ids[p.ID] = true
		if _, err := time.Parse(time.DateOnly, p.Updated); err != nil {
			return errors.New("价格更新日期应为 YYYY-MM-DD")
		}
		if p.Input == nil || p.Output == nil {
			return errors.New("计价模型必须填写输入和输出单价")
		}
		for _, v := range []*float64{p.Input, p.Output, p.Cached} {
			if v != nil && (*v < 0 || *v > 1e9) {
				return errors.New("模型单价范围为 0–10 亿")
			}
		}
		for _, name := range append([]string{p.Model}, p.Aliases...) {
			if name == "" || strings.TrimSpace(name) != name || names[name] {
				return fmt.Errorf("模型名称或别名为空、含首尾空格或重复：%q", name)
			}
			names[name] = true
		}
	}
	return nil
}

func (c Config) price(m Monitor) *Price {
	if m.InputPrice != nil {
		return nil
	}
	for i, p := range c.Prices {
		if m.PriceID != "" && p.ID == m.PriceID || m.PriceID == "" && (p.Model == m.Model || slices.Contains(p.Aliases, m.Model)) {
			return &c.Prices[i]
		}
	}
	return nil
}

func (c Config) pricing(m Monitor, g Connection, site Provider) *Pricing {
	p := &Pricing{Multiplier: g.Multiplier, Paid: site.Paid, Credits: site.Credits}
	if m.InputPrice != nil {
		p.Input, p.Cached, p.Output = *m.InputPrice, m.CachedPrice, *m.OutputPrice
	} else if price := c.price(m); price != nil {
		p.Model = price.Model
		p.Input, p.Cached, p.Output = *price.Input, price.Cached, *price.Output
	} else {
		return nil
	}
	return p
}
