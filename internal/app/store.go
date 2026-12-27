package app

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/probe"
	_ "modernc.org/sqlite"
)

// Keep the effective rates with each estimate so later edits do not rewrite history.
type Pricing struct {
	Input          float64  `json:"input"`
	Output         float64  `json:"output"`
	Cached         *float64 `json:"cached,omitempty"`
	AssumeUncached bool     `json:"assumeUncached,omitempty"`
	Multiplier     float64  `json:"multiplier"`
	Paid           float64  `json:"paid,omitempty"`
	Credits        float64  `json:"credits,omitempty"`
	Model          string   `json:"model,omitempty"`
}

func (r *Run) estimate(p *Pricing) {
	r.Pricing = p
	r.AssumedUncached = false
	r.BaseCost, r.Cost, r.CNY, r.UpperCost, r.UpperCNY = nil, nil, nil, nil, nil
	if p == nil || r.Input == nil || r.Output == nil {
		return
	}
	input := float64(*r.Input) * p.Input
	upper := false
	if p.Cached != nil {
		if r.Cached != nil {
			input = float64(*r.Input-*r.Cached)*p.Input + float64(*r.Cached)*(*p.Cached)
		} else if *r.Input > 0 && *p.Cached != p.Input {
			if p.AssumeUncached {
				// Keep the reported cache count unknown; only pricing assumes zero.
				r.AssumedUncached = true
			} else {
				// A custom cache price may exceed the regular input price.
				input = float64(*r.Input) * max(p.Input, *p.Cached)
				upper = true
			}
		}
	}
	base := (input + float64(*r.Output)*p.Output) / 1e6
	cost := base * p.Multiplier
	cny := cost * (p.Paid / p.Credits)
	if upper {
		r.UpperCost, r.UpperCNY = &cost, &cny
		return
	}
	r.BaseCost, r.Cost, r.CNY = &base, &cost, &cny
}

type Run struct {
	probe.Result
	ID              int64           `json:"id"`
	Round           int64           `json:"round"`
	At              int64           `json:"at"`
	Monitor         string          `json:"monitor"`
	Name            string          `json:"name"`
	Model           string          `json:"model"`
	Effort          string          `json:"effort"`
	Provider        string          `json:"provider"`
	MS              int64           `json:"ms"`
	Protocol        string          `json:"protocol,omitempty"`
	Stream          bool            `json:"stream"`
	TPS             *float64        `json:"tps,omitempty"`
	Cost            *float64        `json:"cost"`
	BaseCost        *float64        `json:"baseCost,omitempty"`
	CNY             *float64        `json:"cny,omitempty"`
	UpperCost       *float64        `json:"upperCost,omitempty"`
	UpperCNY        *float64        `json:"upperCny,omitempty"`
	AssumedUncached bool            `json:"assumedUncached,omitempty"`
	Backfilled      bool            `json:"backfilled,omitempty"`
	GroupID         string          `json:"groupId,omitempty"`
	Pricing         *Pricing        `json:"pricing,omitempty"`
	Baseline        *float64        `json:"baseline,omitempty"`
	Overhead        *Overhead       `json:"overhead,omitempty"`
	Question        *candy.Question `json:"question,omitempty"`
}
type Event struct {
	At      int64  `json:"at"`
	Monitor string `json:"monitor"`
	Name    string `json:"name"`
	Message string `json:"message"`
	Channel string `json:"channel"`
	Error   string `json:"error"`
}

type Store struct {
	*sql.DB
	cipher.AEAD
}

const schema = `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS board_settings(id INTEGER PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS states(id TEXT PRIMARY KEY,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS retired(id TEXT PRIMARY KEY,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY,question TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,round INTEGER NOT NULL,monitor TEXT NOT NULL,at INTEGER NOT NULL,data TEXT NOT NULL, UNIQUE(round,monitor));
CREATE TABLE IF NOT EXISTS diagnostics(id TEXT PRIMARY KEY,monitor TEXT NOT NULL,data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS diagnostic_monitor ON diagnostics(monitor);
CREATE INDEX IF NOT EXISTS per_monitor ON runs(monitor,id);
CREATE INDEX IF NOT EXISTS by_time ON runs(at);
DROP VIEW IF EXISTS current_runs;
CREATE VIEW current_runs AS SELECT r.* FROM runs r JOIN rounds q ON q.id=r.round WHERE q.question->>'version'=%d;
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,channel TEXT NOT NULL,monitor TEXT NOT NULL,topic TEXT NOT NULL,due INTEGER NOT NULL,attempt INTEGER NOT NULL,data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS due_outbox ON outbox(due);
CREATE TABLE IF NOT EXISTS reports(channel TEXT PRIMARY KEY,day TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,monitor TEXT NOT NULL,cutoff INTEGER NOT NULL,label TEXT NOT NULL,detail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS changes_at ON changes(at);
CREATE INDEX IF NOT EXISTS monitor_time ON runs(monitor,at);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,data TEXT NOT NULL);` + contextNotifySchema

func open(path string, key []byte) (*Store, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	a, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(fmt.Sprintf(schema, candy.Version)); err != nil {
		return nil, errors.Join(err, db.Close())
	}
	return &Store{db, a}, nil
}
func encoded(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}
func (s *Store) load() (Config, error) {
	var b []byte
	var c Config
	err := s.QueryRow(`SELECT data FROM settings WHERE id=1`).Scan(&b)
	if errors.Is(err, sql.ErrNoRows) {
		return Config{ForecastSamples: defaultForecastSamples, CatalogVersion: currentCatalogVersion, Prices: presetPrices(), Providers: []Provider{}, Connections: []Connection{}, Channels: []Channel{}, Monitors: []Monitor{}}, nil
	}
	if err != nil {
		return c, err
	}
	raw, err := s.Open(nil, nil, b, nil)
	if err != nil {
		return c, fmt.Errorf("无法解密配置，请检查 CANDY_KEY: %w", err)
	}
	if err = json.Unmarshal(raw, &c); err != nil {
		return c, err
	}
	// The original format stored the provider name directly on each connection.
	var fields map[string]json.RawMessage
	if err = json.Unmarshal(raw, &fields); err != nil {
		return c, err
	}
	_, hasProviders := fields["providers"]
	_, hasPrices := fields["prices"]
	if !hasProviders {
		c.Providers = []Provider{}
		ids := map[string]string{}
		for i := range c.Connections {
			v := &c.Connections[i]
			if v.BaseURL == "" {
				return c, errors.New("旧版分组地址缺失")
			}
			if _, found := ids[v.Provider]; !found {
				id := rand.Text()
				ids[v.Provider] = id
				c.Providers = append(c.Providers, Provider{ID: id, Name: v.Provider, BaseURL: v.BaseURL, Enabled: true})
			}
			v.Provider = ids[v.Provider]
			v.Multiplier = 1
			v.Enabled = true
		}
	}
	if !hasPrices {
		c.initPricing()
	}
	upgraded := c.upgradeCatalog()
	if !hasProviders || !hasPrices || upgraded {
		if err = c.prepare(Config{}); err != nil {
			return c, err
		}
		c.Revision++
		err = s.transaction(func(tx *sql.Tx) error {
			if !hasPrices {
				for _, table := range []string{"states", "retired"} {
					if _, e := tx.Exec(`UPDATE ` + table + ` SET data=json_set(data,'$.spentCny',data->>'spent','$.correctionCny',data->>'correction') WHERE json_type(data,'$.spent') IS NOT NULL AND json_type(data,'$.spentCny') IS NULL`); e != nil {
						return e
					}
				}
			}
			_, e := tx.Exec(`UPDATE settings SET data=? WHERE id=1`, s.Seal(nil, nil, []byte(encoded(c)), nil))
			return e
		})
		return c, err
	}
	return c, c.prepare(Config{})
}
func (s *Store) transaction(fn func(*sql.Tx) error) error {
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	if err = fn(tx); err != nil {
		return errors.Join(err, tx.Rollback())
	}
	return tx.Commit()
}

// Missing LastRunID is a legacy state; zero explicitly clears the pointer
// without deleting history when the probe target changes.
type persistedProgress struct {
	Progress
	LastRunID *int64 `json:"lastRunId"`
}

func saveState(tx *sql.Tx, id string, st *State) error {
	p := persistedProgress{Progress: st.Progress, LastRunID: new(int64)}
	if st.Last != nil {
		*p.LastRunID = st.Last.ID
	}
	// A config save during a probe must also preserve the interrupted-call guard.
	if st.Running && !st.Queued {
		p.Unknown = true
	}
	_, err := tx.Exec(`INSERT OR REPLACE INTO states VALUES(?,?)`, id, encoded(p))
	return err
}
func (s *Store) history(monitor string, before int64, limit int) ([]Run, error) {
	return s.historyWindow(monitor, before, limit, period{})
}
func (s *Store) historyWindow(monitor string, before int64, limit int, span period) ([]Run, error) {
	return s.versionHistory(monitor, before, limit, span, candy.Version)
}
func (s *Store) versionHistory(monitor string, before int64, limit int, span period, version int) ([]Run, error) {
	return s.historyPage(monitor, before, 0, limit, span, version, "")
}

const allVersions = 0

func (s *Store) historyPage(monitor string, before, after int64, limit int, span period, version int, status string) ([]Run, error) {
	query := `SELECT r.id,r.data,q.question FROM runs r JOIN rounds q ON q.id=r.round WHERE 1=1`
	var args []any
	if version != allVersions {
		query += ` AND q.question->>'version'=?`
		args = append(args, version)
	}
	if span.To != 0 {
		query += ` AND r.at>=? AND r.at<?`
		args = append(args, span.From, span.To)
	}
	if monitor != "" {
		query += ` AND r.monitor=?`
		args = append(args, monitor)
	}
	if before > 0 {
		query += ` AND r.id<?`
		args = append(args, before)
	}
	if after > 0 {
		query += ` AND r.id>?`
		args = append(args, after)
	}
	if status == "abnormal" {
		query += ` AND r.data->>'status'<>'pass'`
	} else if status != "" {
		query += ` AND r.data->>'status'=?`
		args = append(args, status)
	}
	rows, err := s.Query(query+` ORDER BY r.id DESC LIMIT ?`, append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Run{}
	for rows.Next() {
		var r Run
		var id int64
		var data, q []byte
		if err = rows.Scan(&id, &data, &q); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(data, &r); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(q, &r.Question); err != nil {
			return nil, err
		}
		r.ID = id
		list = append(list, r)
	}
	return list, rows.Err()
}
func (s *Store) events() ([]Event, error) {
	rows, err := s.Query(`SELECT data FROM events ORDER BY id DESC LIMIT 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Event{}
	for rows.Next() {
		var e Event
		var b []byte
		if err = rows.Scan(&b); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(b, &e); err != nil {
			return nil, err
		}
		list = append(list, e)
	}
	return list, rows.Err()
}

// Runs before the catalog tracked only credits. A missing historical rate means 1:1.
const cnyValue = `CASE WHEN json_type(data,'$.cny') IS NULL THEN data->>'cost' ELSE data->>'cny' END`

// Runs written before streaming support were all non-streaming.
const streamFields = `data->>'stream' AS stream,data->>'ttftMs' AS ttft,data->>'tps' AS tps`

// Filter by the model and effort recorded at execution, not just the mutable monitor ID.
// UNIQUE(round,monitor) makes a full round count equivalent to an intersection.
func (s *Store) compare(selection map[string]string, model string, since int64, width int, common bool) ([]json.RawMessage, error) {
	return s.compareWindow(selection, model, period{since, time.Now().Unix() + 1}, width, common, candy.Version)
}
func (s *Store) compareWindow(selection map[string]string, model string, span period, width int, common bool, version int) ([]json.RawMessage, error) {
	rows, err := s.Query(`WITH samples AS (
 SELECT r.id,r.round,r.monitor,r.at/?1*?1 AS bucket,r.data->>'status' AS verdict,r.data->>'ms' AS ms,
 r.data->>'input' AS inp,r.data->>'reasoning' AS reasoning,r.data->>'cost' AS cost
 ,`+cnyValue+` AS cny
 ,`+streamFields+`
 FROM runs r JOIN rounds q ON q.id=r.round JOIN json_each(?2) sel ON r.monitor=sel.key AND r.data->>'effort'=sel.value
 WHERE r.at>=?3 AND r.at<?7 AND r.data->>'model'=?4 AND q.question->>'version'=?8),
 grouped AS (SELECT monitor,bucket,sum(verdict='pass') AS passed,sum(verdict='wrong') AS wrong,
 sum(verdict='format') AS fmt,sum(verdict='timeout') AS timeout,sum(verdict='error') AS errors,sum(verdict='incomplete') AS incomplete,
 sum(ms) AS ms,count(inp) AS ic,total(inp) AS isum,count(reasoning) AS rc,total(reasoning) AS rsum,
 count(*) FILTER(WHERE stream) AS sc,count(ttft) AS tc,total(ttft) AS ts,count(tps) AS pc,total(tps) AS ps,
 sum(cost) AS knownCost,sum(cny) AS knownCny,count(cost) AS costCount,count(cny) AS cnyCount,
 CASE WHEN count(cny)=count(*) THEN sum(cny) END AS cny,
 CASE WHEN count(cost)=count(*) THEN sum(cost) END AS cost,max(id) FILTER(WHERE verdict!='pass') AS failure
 FROM samples WHERE NOT ?5 OR round IN (SELECT round FROM samples GROUP BY round HAVING count(*)=?6)
 GROUP BY monitor,bucket)
 SELECT json_object('monitor',g.monitor,'at',g.bucket,'pass',g.passed,'wrong',g.wrong,'format',g.fmt,'timeout',g.timeout,
 'error',g.errors,'incomplete',g.incomplete,'ms',g.ms,'inputCount',g.ic,'inputSum',g.isum,'reasoningCount',g.rc,'reasoningSum',g.rsum,
 'streamCount',g.sc,'ttftCount',g.tc,'ttftSum',g.ts,'tpsCount',g.pc,'tpsSum',g.ps,
 'knownCost',g.knownCost,'knownCny',g.knownCny,'costCount',g.costCount,'cnyCount',g.cnyCount,
 'cost',g.cost,'cny',g.cny,'failure',json_set(r.data,'$.id',r.id,'$.question',json(q.question)))
 FROM grouped g LEFT JOIN runs r ON r.id=g.failure LEFT JOIN rounds q ON q.id=r.round ORDER BY g.bucket,g.monitor`, width, encoded(selection), span.From, model, common, len(selection), span.To, version)
	return collectJSON(rows, err)
}
func (s *Store) stats() ([]json.RawMessage, error) {
	return s.statsWindow(period{}, false)
}
func (s *Store) statsWindow(span period, previous bool) ([]json.RawMessage, error) {
	return s.versionStats(span, previous, candy.Version)
}
func (s *Store) versionStats(span period, previous bool, version int) ([]json.RawMessage, error) {
	if span.To == 0 {
		now := time.Now().Unix()
		span = period{now - 7*86400, now + 1}
	}
	start := span.From
	if previous {
		start -= span.To - span.From
	}
	rows, err := s.Query(`WITH samples AS (
 SELECT at<? AS prior,at/3600*3600 AS h,monitor,question->>'strategy' AS strategy,data->>'status' AS verdict,data->>'ms' AS ms,
 data->>'cached' AS cached,data->>'input' AS inp,data->>'output' AS outp,data->>'reasoning' AS reasoning,data->>'cost' AS cost
 ,`+cnyValue+` AS cny
 ,`+streamFields+`
 FROM runs JOIN rounds ON runs.round=rounds.id WHERE at>=? AND at<? AND question->>'version'=?)
 SELECT json_object('previous',json(CASE WHEN prior THEN 'true' ELSE 'false' END),'hour',h,'monitor',monitor,'strategy',strategy,'pass',sum(verdict='pass'),'wrong',sum(verdict='wrong'),
 'format',sum(verdict='format'),'timeout',sum(verdict='timeout'),'error',sum(verdict='error'),'incomplete',sum(verdict='incomplete'),
 'ms',sum(ms),'input',CASE WHEN count(inp)=count(*) THEN sum(inp) END,'output',CASE WHEN count(outp)=count(*) THEN sum(outp) END,
 'inputCount',count(inp),'inputSum',total(inp),'reasoningCount',count(reasoning),'reasoningSum',total(reasoning),
 'streamCount',count(*) FILTER(WHERE stream),'ttftCount',count(ttft),'ttftSum',total(ttft),'tpsCount',count(tps),'tpsSum',total(tps),
 'completeCount',count(*) FILTER (WHERE inp IS NOT NULL AND outp IS NOT NULL),
 'completeInput',total(inp) FILTER (WHERE outp IS NOT NULL),'completeOutput',total(outp) FILTER (WHERE inp IS NOT NULL),
 'cachedCount',count(cached) FILTER (WHERE inp IS NOT NULL AND outp IS NOT NULL),
 'completeCached',total(cached) FILTER (WHERE inp IS NOT NULL AND outp IS NOT NULL),
 'latency',json_array(sum(ms<1000),sum(ms>=1000 AND ms<3000),sum(ms>=3000 AND ms<5000),
                      sum(ms>=5000 AND ms<10000),sum(ms>=10000 AND ms<30000),sum(ms>=30000)),
 'knownCost',sum(cost),'knownCny',sum(cny),
 'costCount',count(cost),'cnyCount',count(cny),
 'cny',CASE WHEN count(cny)=count(*) THEN sum(cny) END,
 'reasoning',CASE WHEN count(reasoning)=count(*) THEN sum(reasoning) END,'cost',CASE WHEN count(cost)=count(*) THEN sum(cost) END)
 FROM samples GROUP BY prior,h,monitor,strategy ORDER BY h`, span.From, start, span.To, version)
	return collectJSON(rows, err)
}
func collectJSON(rows *sql.Rows, err error) ([]json.RawMessage, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []json.RawMessage{}
	for rows.Next() {
		var b []byte
		if err = rows.Scan(&b); err != nil {
			return nil, err
		}
		list = append(list, b)
	}
	return list, rows.Err()
}
