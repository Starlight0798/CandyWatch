package main

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestCatalogV2Rates(t *testing.T) {
	var c Config
	c.initPricing()
	if c.CatalogVersion != 2 || len(c.Prices) != 25 || c.upgradeCatalog() {
		t.Fatalf("unexpected initial catalog: version %d, %d prices", c.CatalogVersion, len(c.Prices))
	}
	if err := c.validatePrices(); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		model, alias          string
		input, cached, output float64
	}{
		{"gemini-4-hydrogen", "", 1.5, .075, 7.5},
		{"gemini-4-helium", "", 1.5, .075, 7.5},
		{"gemini-4-carbon", "", 4, .2, 20},
		{"gemini-4-neon", "", 3, .15, 15},
		{"claude-opus-5-5", "claude-opus-5.5", 4, .2, 20},
		{"claude-sonnet-5-5", "claude-sonnet-5.5", 2, .1, 10},
		{"claude-haiku-5-5", "claude-haiku-5.5", .1, .01, .5},
		{"claude-fable-5-2", "claude-fable-5.2", 8, .2, 40},
		{"claude-fable-5-1", "claude-fable-5.1", 10, .25, 50},
		{"claude-fable-5", "", 10, 1, 50},
		{"claude-opus-5", "", 5, .5, 25},
		{"claude-sonnet-5", "", 2, .2, 10},
	} {
		p := c.price(Monitor{Model: tt.model})
		if p == nil || p.Model != tt.model || *p.Input != tt.input || p.Cached == nil || *p.Cached != tt.cached || *p.Output != tt.output {
			t.Fatalf("wrong rates for %s: %s", tt.model, encoded(p))
		}
		if tt.alias != "" && c.price(Monitor{Model: tt.alias}) != p {
			t.Errorf("%s did not resolve to %s", tt.alias, tt.model)
		}
		if tt.model != "gemini-4-carbon" && (!strings.HasPrefix(p.Source, "https://mdkj.lol/model-plaza?embedded=1") || p.Updated != "2026-12-19") {
			t.Errorf("wrong provenance for %s: %s %s", tt.model, p.Source, p.Updated)
		}
		if tt.model == "claude-haiku-5-5" && !strings.Contains(p.Source, "≤100K") {
			t.Error("missing Haiku first-tier limit")
		}
	}
	for _, model := range []string{"claude-opus-5.0", "claude-fable-5.10", "claude-sonnet-5.5-latest", "Gemini-4-neon"} {
		if c.price(Monitor{Model: model}) != nil {
			t.Errorf("unexpected match for %s", model)
		}
	}
}

func TestCatalogUpgradePreservesOverrides(t *testing.T) {
	byID := preset("Local", "custom", "local-model", 1, 0, 2, "claude-opus-5.5", "claude-fable-5-2")
	byID.ID = "gemini-4-neon"
	byModel := preset("Local", "custom", "gemini-4-helium", 9, 8, 7)
	byModel.ID = "local-helium"
	c := Config{CatalogVersion: 1, Prices: []Price{byID, byModel, preset("Local", "custom", "claude-sonnet-5.5", 3, 2, 1)}}
	before := encoded(c.Prices)
	if !c.upgradeCatalog() || c.CatalogVersion != 2 || len(c.Prices) != 9 || encoded(c.Prices[:3]) != before {
		t.Fatalf("unexpected migration: %s", encoded(c))
	}
	if err := c.validatePrices(); err != nil {
		t.Fatal(err)
	}
	for _, model := range []string{"gemini-4-carbon", "gemini-4-neon", "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5.2"} {
		if c.price(Monitor{Model: model}) != nil {
			t.Errorf("restored deleted or conflicting model %s", model)
		}
	}
	if c.price(Monitor{Model: "claude-fable-5.1"}) == nil {
		t.Error("missing non-conflicting addition")
	}
}

func TestCatalogUpgradePersistsDeletion(t *testing.T) {
	s, err := open(filepath.Join(t.TempDir(), "catalog.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	fresh, err := s.load()
	if err != nil {
		t.Fatal(err)
	}
	if fresh.CatalogVersion != 2 || len(fresh.Prices) != 25 {
		t.Fatal("new database missing current catalog")
	}
	old := map[string]any{
		"revision": 7, "prices": []Price{preset("Local", "custom", "mine", 1, 0, 2)},
		"providers": []Provider{}, "connections": []Connection{}, "monitors": []Monitor{}, "channels": []Channel{},
	}
	if _, err := s.Exec(`INSERT INTO settings VALUES(1,?)`, s.Seal(nil, nil, []byte(encoded(old)), nil)); err != nil {
		t.Fatal(err)
	}
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	c := a.cfg
	if c.Revision != 8 || c.CatalogVersion != 2 || len(c.Prices) != 12 {
		t.Fatal("unversioned catalog should receive only the 11 new prices")
	}
	edited := c
	edited.CatalogVersion = 0 // client omitted the server-owned version
	edited.Prices = slices.DeleteFunc(slices.Clone(c.Prices), func(p Price) bool { return p.Model == "gemini-4-neon" })
	if err := a.update(edited); err != nil {
		t.Fatal(err)
	}
	loaded, err := s.load()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.CatalogVersion != 2 || loaded.Revision != 9 || len(loaded.Prices) != 11 || loaded.price(Monitor{Model: "gemini-4-neon"}) != nil {
		t.Fatal("deleted price returned after reload")
	}
}

func TestCatalogUpgradeVersionOnly(t *testing.T) {
	c := Config{Prices: []Price{}}
	if !c.upgradeCatalog() || c.CatalogVersion != 2 || len(c.Prices) != 0 || c.upgradeCatalog() {
		t.Fatal("cleared catalog should advance once without adding prices")
	}
	c = Config{Prices: presetPrices()}
	if !c.upgradeCatalog() || c.CatalogVersion != 2 || len(c.Prices) != 25 {
		t.Fatal("fully populated catalog must also persist its version")
	}
	c = Config{CatalogVersion: 3, Prices: c.Prices[:1]}
	if c.upgradeCatalog() || c.CatalogVersion != 3 || len(c.Prices) != 1 {
		t.Fatal("changed a newer catalog")
	}
}
