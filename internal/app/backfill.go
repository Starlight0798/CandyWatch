package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

type fillFilter struct {
	Provider string `json:"provider"`
	Group    string `json:"group"`
	Model    string `json:"model"`
	From     int64  `json:"from"`
	To       int64  `json:"to"`
	Token    string `json:"token"`
}

type fillSummary struct {
	Known     int     `json:"known"`
	Estimated int     `json:"estimated"`
	Upper     int     `json:"upper"`
	Skipped   int     `json:"skipped"`
	Cost      float64 `json:"cost"`
	CNY       float64 `json:"cny"`
	UpperCost float64 `json:"upperCost"`
	UpperCNY  float64 `json:"upperCny"`
	Token     string  `json:"token"`
}

type fillPatch struct {
	ID, At                                   int64
	Monitor                                  string
	Version                                  int
	Pricing                                  *Pricing
	BaseCost, Cost, CNY, UpperCost, UpperCNY *float64
	Overhead                                 *Overhead
	AssumedUncached                          bool
}

var errPreviewChanged = errors.New("配置或待补算记录已变化，请重新预览")

func (a *App) backfill(apply bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var f fillFilter
		if !decode(w, r, &f) {
			return
		}
		a.Lock()
		defer a.Unlock()
		g := a.cfg.connection(f.Group)
		if f.From < 0 || f.To <= f.From || (f.Token != "") != apply ||
			(f.Provider != "" && a.cfg.provider(f.Provider).ID == "") ||
			(f.Group != "" && (g.ID == "" || f.Provider != "" && g.Provider != f.Provider)) {
			http.Error(w, "补算范围、分组或预览凭据无效", 400)
			return
		}
		out, err := a.fillCosts(r.Context(), f)
		if errors.Is(err, errPreviewChanged) {
			http.Error(w, err.Error(), 409)
			return
		}
		reply(w, out, err)
	}
}

// Caller holds the app lock. Price changes and the corresponding rollup deltas
// commit together. Never replay charges against the live budget ledgers.
func (a *App) fillCosts(ctx context.Context, f fillFilter) (fillSummary, error) {
	var out fillSummary
	token := f.Token
	f.Token = ""
	digest := sha256.New()
	fmt.Fprintf(digest, "%d:%s\n", a.cfg.Revision, encoded(f))
	latest := map[string]*Pricing{}
	err := a.store.transaction(func(tx *sql.Tx) error {
		var cursor int64
		if token != "" {
			if err := tx.QueryRow(`SELECT cursor FROM storage_settings WHERE id=1`).Scan(&cursor); err != nil {
				return err
			}
		}
		rows, err := tx.QueryContext(ctx, `SELECT r.id,r.monitor,r.at,r.data,q.question->>'version'
		 FROM runs r JOIN rounds q ON q.id=r.round WHERE r.at>=? AND r.at<?
		 AND r.data->>'cost' IS NULL AND r.data->>'upperCost' IS NULL ORDER BY r.id`, f.From, f.To)
		if err != nil {
			return err
		}
		defer rows.Close()
		var pending []fillPatch
		for rows.Next() {
			var id, at int64
			var monitor string
			var raw []byte
			var version int
			if err := rows.Scan(&id, &monitor, &at, &raw, &version); err != nil {
				return err
			}
			var r Run
			if err := json.Unmarshal(raw, &r); err != nil {
				return err
			}
			if f.Model != "" && r.Model != f.Model {
				continue
			}
			m := a.cfg.monitor(monitor)
			g := a.cfg.connection(m.Connection)
			site := a.cfg.provider(g.Provider)
			if f.Group != "" && f.Group != g.ID || f.Provider != "" && f.Provider != site.ID {
				continue
			}
			fmt.Fprintf(digest, "%d:%s\n", id, raw)
			// Older rows only recorded the display path; do not charge them
			// against a renamed or reassigned route without a verified match.
			if m.ID == "" || m.Model != r.Model || g.ID == "" || site.ID == "" ||
				r.GroupID != "" && r.GroupID != g.ID || r.GroupID == "" && r.Provider != site.Name+" / "+g.Name {
				out.Skipped++
				continue
			}
			p := r.Pricing
			if p == nil {
				p = a.cfg.pricing(m, g, site)
			}
			if p == nil || p.Credits <= 0 || p.Paid <= 0 || p.Multiplier <= 0 || r.Input == nil || r.Output == nil {
				out.Skipped++
				continue
			}
			r.estimate(p)
			if o := r.Overhead; o != nil {
				r.setReference(o.Base, o.Source)
			}
			if r.Cost != nil {
				out.Known++
				if r.AssumedUncached {
					out.Estimated++
				}
				out.Cost += *r.Cost
				out.CNY += *r.CNY
			} else {
				out.Upper++
				out.UpperCost += *r.UpperCost
				out.UpperCNY += *r.UpperCNY
			}
			if token != "" {
				pending = append(pending, fillPatch{id, at, monitor, version, r.Pricing, r.BaseCost, r.Cost, r.CNY, r.UpperCost, r.UpperCNY, r.Overhead, r.AssumedUncached})
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		out.Token = hex.EncodeToString(digest.Sum(nil))
		if token != "" && token != out.Token {
			return errPreviewChanged
		}
		for _, r := range pending {
			if err := writeFill(ctx, tx, r, cursor); err != nil {
				return err
			}
			if st := a.states[r.Monitor]; st != nil && st.Last != nil && st.Last.ID == r.ID {
				latest[r.Monitor] = r.Pricing
			}
		}
		return nil
	})
	if err == nil {
		for id, price := range latest {
			last := *a.states[id].Last
			last.estimate(price)
			if o := last.Overhead; o != nil {
				last.setReference(o.Base, o.Source)
			}
			last.Backfilled = true
			a.states[id].Last = &last
		}
	}
	return out, err
}

func writeFill(ctx context.Context, tx *sql.Tx, r fillPatch, cursor int64) error {
	// Preserve original usage, answers, unknown historical fields and frozen prices.
	res, err := tx.ExecContext(ctx, `UPDATE runs SET data=json_patch(json_set(data,
	 '$.pricing',json(coalesce(data->>'pricing',?)),'$.backfilled',json('true'),'$.cost',?),
	 json_object('cny',?,'baseCost',?,'upperCost',?,'upperCny',?,'assumedUncached',json(CASE WHEN ? THEN 'true' END))) WHERE id=?`,
		encoded(r.Pricing), r.Cost, r.CNY, r.BaseCost, r.UpperCost, r.UpperCNY, r.AssumedUncached, r.ID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return fmt.Errorf("补算记录 %d 不存在", r.ID)
	}
	if r.Overhead != nil {
		if err := saveOverhead(tx, r.ID, r.Overhead); err != nil {
			return err
		}
	}
	if r.ID > cursor || r.Cost == nil {
		return nil
	}
	res, err = tx.ExecContext(ctx, `UPDATE storage_rollups SET usd=usd+?,cny=cny+?,usdCount=usdCount+1,cnyCount=cnyCount+1
	 WHERE monitor=? AND bucket=?/width*width AND version=?`, *r.Cost, *r.CNY, r.Monitor, r.At, r.Version)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n != 2 {
		return fmt.Errorf("记录 %d 缺少小时或每日汇总", r.ID)
	}
	return nil
}
