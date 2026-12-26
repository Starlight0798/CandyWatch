package app

import (
	"database/sql"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"sync"

	"github.com/tiktoken-go/tokenizer"
)

// This is an independent accounting projection. It never feeds the verdict,
// alert thresholds, budget ledger, or the amount charged for the run.
type Overhead struct {
	Version       int      `json:"version"`
	Base          int      `json:"base"`
	Source        string   `json:"source"`
	Delta         int      `json:"delta"`
	ExtraCNY      *float64 `json:"extraCny,omitempty"`
	UpperExtraCNY *float64 `json:"upperExtraCny,omitempty"`
}

const overheadVersion = 1

var (
	modernGPT = regexp.MustCompile(`(?i)^(gpt-4o|chatgpt-4o|gpt-4\.1|gpt-[56]|o[134])([.-]|$)`)
	legacyGPT = regexp.MustCompile(`(?i)^gpt-(3\.5|35|4)(-|$)`)
	o200k     = sync.OnceValues(func() (tokenizer.Codec, error) { return tokenizer.Get(tokenizer.O200kBase) })
	cl100k    = sync.OnceValues(func() (tokenizer.Codec, error) { return tokenizer.Get(tokenizer.Cl100kBase) })
)

func localInput(model, protocol, prompt string) (int, string, error) {
	if prompt == "" || (protocol != "chat" && protocol != "responses") {
		return 0, "", nil
	}
	var codec tokenizer.Codec
	var err error
	switch {
	case modernGPT.MatchString(model):
		codec, err = o200k()
	case legacyGPT.MatchString(model):
		codec, err = cl100k()
	default:
		return 0, "", nil
	}
	if err != nil {
		return 0, "", err
	}
	n, err := codec.Count(prompt)
	if err != nil {
		return 0, "", err
	}
	// Both wire formats send one user turn. Approximate message framing,
	// role and assistant priming; provider-specific wrappers are not visible.
	const framing = 3 + 1 + 3
	return n + framing, codec.GetName(), nil
}

func (r *Run) setReference(base int, source string) {
	o := &Overhead{Version: overheadVersion, Base: base, Source: source, Delta: *r.Input - base}
	r.Overhead = o
	p := r.Pricing
	if p == nil || p.Credits <= 0 || p.Paid <= 0 || r.Output == nil {
		return
	}
	// Keep output (including reasoning), multiplier and conversion identical.
	zero := 0
	ref := Run{}
	ref.Input, ref.Cached, ref.Output = &base, &zero, r.Output
	ref.estimate(p)
	if r.CNY != nil {
		diff := *r.CNY - *ref.CNY
		o.ExtraCNY = &diff
	} else if r.UpperCNY != nil {
		diff := *r.UpperCNY - *ref.CNY
		o.UpperExtraCNY = &diff
	}
}

type referenceDB interface {
	Query(string, ...any) (*sql.Rows, error)
}

// Only completed, earlier current-version samples of this exact route and request shape.
func (r *Run) reference(db referenceDB, prompt string) error {
	if r.Input == nil || r.Protocol == "" || r.Model == "" {
		return nil
	}
	base, source, err := localInput(r.Model, r.Protocol, prompt)
	if err != nil {
		return err
	}
	if base > 0 {
		r.setReference(base, source)
		return nil
	}
	const historyLimit, minHistory = 20, 5
	rows, err := db.Query(`SELECT data->>'input' FROM current_runs WHERE monitor=? AND at<?
	 AND data->>'model'=? AND data->>'protocol'=? AND data->>'stream'=? AND data->>'effort'=?
	 AND data->>'groupId'=? AND data->>'status' IN ('pass','wrong','format') AND data->>'input'>0 ORDER BY at DESC,id DESC LIMIT ?`, r.Monitor, r.At, r.Model, r.Protocol, r.Stream, r.Effort, r.GroupID, historyLimit)
	if err != nil {
		return err
	}
	defer rows.Close()
	var values []int
	for rows.Next() {
		var n int
		if err := rows.Scan(&n); err != nil {
			return err
		}
		values = append(values, n)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if n := len(values); n >= minHistory {
		slices.Sort(values)
		r.setReference(int(math.Round((float64(values[(n-1)/2])+float64(values[n/2]))/2)), "history")
	}
	return nil
}

func saveOverhead(tx *sql.Tx, id int64, o *Overhead) error {
	_, err := tx.Exec(`UPDATE runs SET data=json_set(data,'$.overhead',json(?)) WHERE id=?`, encoded(o), id)
	return err
}

// Revisit every peer when another result arrives so completion order cannot
// determine the common reference. Do not rewrite local tokenizer estimates.
func peerReferences(tx *sql.Tx, r *Run, states map[string]*State) error {
	if !r.comparableInput() || r.Model == "" || r.Protocol == "" || r.Overhead != nil && r.Overhead.Source != "history" {
		return nil
	}
	rows, err := tx.Query(`SELECT id,data FROM runs WHERE round=? AND data->>'model'=? AND data->>'protocol'=? AND data->>'status' IN ('pass','wrong','format') AND data->>'input'>0`, r.Round, r.Model, r.Protocol)
	if err != nil {
		return err
	}
	defer rows.Close()
	var peers []Run
	base := *r.Input
	for rows.Next() {
		var raw []byte
		var id int64
		var p Run
		if err := rows.Scan(&id, &raw); err != nil {
			return err
		}
		if err := json.Unmarshal(raw, &p); err != nil {
			return err
		}
		p.ID = id
		base = min(base, *p.Input)
		peers = append(peers, p)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(peers) < 2 {
		return nil
	}
	for _, p := range peers {
		if p.Overhead != nil && p.Overhead.Source == "peer" && p.Overhead.Base == base {
			if p.ID == r.ID {
				r.Overhead = p.Overhead
			}
			continue
		}
		p.setReference(base, "peer")
		if err := saveOverhead(tx, p.ID, p.Overhead); err != nil {
			return err
		}
		if p.ID == r.ID {
			r.Overhead = p.Overhead
		}
		if st := states[p.Monitor]; st != nil && st.Last != nil && st.Last.ID == p.ID {
			last := *st.Last
			last.Overhead = p.Overhead
			st.Last = &last
		}
	}
	return nil
}

// Bounded startup migration. JSON patches preserve raw replies, frozen costs
// and any fields written by other versions. Never submit a historical prompt.
func (s *Store) restoreOverhead() error {
	const batchSize = 256
	var cursor int64
	for {
		rows, err := s.Query(`SELECT r.id,r.data,q.question->>'prompt' FROM current_runs r JOIN rounds q ON q.id=r.round
		 WHERE r.id>? AND r.data->>'input' IS NOT NULL AND r.data->'overhead' IS NULL AND q.question->>'prompt' IS NOT NULL ORDER BY r.id LIMIT ?`, cursor, batchSize)
		if err != nil {
			return err
		}
		type item struct {
			id     int64
			raw    []byte
			prompt string
		}
		var batch []item
		for rows.Next() {
			var x item
			if err := rows.Scan(&x.id, &x.raw, &x.prompt); err != nil {
				rows.Close()
				return err
			}
			batch = append(batch, x)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(batch) == 0 {
			return nil
		}
		err = s.transaction(func(tx *sql.Tx) error {
			for _, x := range batch {
				var r Run
				if err := json.Unmarshal(x.raw, &r); err != nil {
					return err
				}
				cursor, r.ID = x.id, x.id
				if err := r.reference(tx, x.prompt); err != nil {
					return err
				}
				if r.Overhead != nil && r.Overhead.Source != "history" {
					if err := saveOverhead(tx, x.id, r.Overhead); err != nil {
						return err
					}
					continue
				}
				if err := peerReferences(tx, &r, nil); err != nil {
					return err
				}
				if r.Overhead != nil && r.Overhead.Source == "history" {
					if err := saveOverhead(tx, x.id, r.Overhead); err != nil {
						return err
					}
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
		if len(batch) < batchSize {
			return nil
		}
	}
}
