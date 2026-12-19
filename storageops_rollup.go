package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

const storageBatch = 1000
const storageHour = 3600
const storageDay = 86400

// Additive measures only. Store denominators alongside nullable metrics so
// missing usage, prices and streaming data never turn into zero observations.
var storageMetrics = []struct{ name, expr string }{
	{"samples", "count(*)"},
	{"passed", "count(*) FILTER(WHERE status='pass')"},
	{"wrong", "count(*) FILTER(WHERE status='wrong')"},
	{"format", "count(*) FILTER(WHERE status='format')"},
	{"timeout", "count(*) FILTER(WHERE status='timeout')"},
	{"error", "count(*) FILTER(WHERE status='error')"},
	{"incomplete", "count(*) FILTER(WHERE status='incomplete')"},
	{"ms", "total(ms)"}, {"msCount", "count(ms)"},
	{"usd", "total(usd)"}, {"usdCount", "count(usd)"},
	{"cny", "total(cny)"}, {"cnyCount", "count(cny)"},
	{"input", "total(inp)"}, {"inputCount", "count(inp)"},
	{"output", "total(outp)"}, {"outputCount", "count(outp)"},
	{"cached", "total(cached)"}, {"cachedCount", "count(cached)"},
	{"reasoning", "total(reasoning)"}, {"reasoningCount", "count(reasoning)"},
	{"streams", "count(*) FILTER(WHERE stream)"},
	{"ttft", "total(ttft)"}, {"ttftCount", "count(ttft)"},
	{"tps", "total(tps)"}, {"tpsCount", "count(tps)"},
}

func storageColumns(suffix string) string {
	cols := make([]string, len(storageMetrics))
	for i, m := range storageMetrics {
		cols[i] = m.name + suffix
	}
	return strings.Join(cols, ",")
}

func storageAggregateSQL() string {
	sums, updates := []string{}, []string{}
	for _, m := range storageMetrics {
		sums = append(sums, m.expr)
		updates = append(updates, m.name+"="+m.name+"+excluded."+m.name)
	}
	// Keep missing rounds in the batch: invalid versions must fail the table
	// constraints rather than let the watermark advance past an uncounted run.
	return `WITH raw AS (
 SELECT at,monitor,data->>'status' AS status,data->>'ms' AS ms,data->>'cost' AS usd,` + cnyValue + ` AS cny,
 CASE WHEN json_type(question,'$.version')='integer' THEN question->>'version' END AS version,
 data->>'input' AS inp,data->>'output' AS outp,data->>'cached' AS cached,data->>'reasoning' AS reasoning,` + streamFields + `
 FROM runs r LEFT JOIN rounds q ON q.id=r.round WHERE r.id>?1 AND r.id<=?2), widths(width) AS (VALUES(3600),(86400))
 INSERT INTO storage_rollups(width,version,bucket,monitor,` + storageColumns("") + `)
 SELECT width,version,at/width*width,monitor,` + strings.Join(sums, ",") + ` FROM raw CROSS JOIN widths WHERE true
 GROUP BY width,version,at/width,monitor
 ON CONFLICT(width,version,bucket,monitor) DO UPDATE SET ` + strings.Join(updates, ",")
}

// Runs are append-only. Commit the two resolutions and their ID watermark
// together, including late arrivals for buckets whose raw rows are already gone.
func storageRollup(ctx context.Context, s *Store) error {
	query := storageAggregateSQL()
	var stop int64
	if err := s.QueryRowContext(ctx, `SELECT coalesce(max(id),0) FROM runs`).Scan(&stop); err != nil {
		return err
	}
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		done := false
		err := s.transaction(func(tx *sql.Tx) error {
			var cursor, end int64
			if err := tx.QueryRow(`SELECT cursor FROM storage_settings WHERE id=1`).Scan(&cursor); err != nil {
				return err
			}
			if cursor >= stop {
				done = true
				return nil
			}
			if err := tx.QueryRow(`SELECT max(id) FROM (SELECT id FROM runs WHERE id>? AND id<=? ORDER BY id LIMIT ?)`, cursor, stop, storageBatch).Scan(&end); err != nil {
				return err
			}
			if _, err := tx.Exec(query, cursor, end); err != nil {
				return err
			}
			if _, err := tx.Exec(`UPDATE storage_settings SET cursor=? WHERE id=1`, end); err != nil {
				return err
			}
			done = end == stop
			return nil
		})
		if err != nil || done {
			return err
		}
	}
}

// Keep each monitor's latest sample (reloaded by newApp), which also pins
// max(runs.id). Only remove questions of deleted samples, never empty rounds
// awaiting results, shared questions with remaining samples, or max(rounds.id).
func storagePrune(tx *sql.Tx, cutoff int64, live []int64) (int, error) {
	rows, err := tx.Query(`DELETE FROM runs WHERE id IN (
 SELECT r.id FROM runs AS r JOIN rounds q ON q.id=r.round WHERE at<? AND r.id<=(SELECT cursor FROM storage_settings WHERE id=1)
 AND json_type(q.question,'$.version')='integer'
 AND r.round NOT IN (SELECT value FROM json_each(?))
 AND EXISTS(SELECT 1 FROM runs n WHERE n.monitor=r.monitor AND n.id>r.id)
 AND EXISTS(SELECT 1 FROM storage_rollups h WHERE width=3600 AND bucket=r.at/3600*3600 AND h.monitor=r.monitor AND version=q.question->>'version')
 AND EXISTS(SELECT 1 FROM storage_rollups d WHERE width=86400 AND bucket=r.at/86400*86400 AND d.monitor=r.monitor AND version=q.question->>'version')
 ORDER BY at LIMIT ?) RETURNING round`, cutoff, encoded(live), storageBatch)
	if err != nil {
		return 0, err
	}
	rounds := []int64{}
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			return 0, errors.Join(err, rows.Close())
		}
		rounds = append(rounds, id)
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return 0, err
	}
	if len(rounds) == 0 {
		return 0, nil
	}
	if _, err = tx.Exec(`DELETE FROM rounds WHERE id IN (SELECT value FROM json_each(?)) AND id<(SELECT max(id) FROM rounds)
 AND NOT EXISTS(SELECT 1 FROM runs WHERE round=rounds.id)`, encoded(rounds)); err != nil {
		return 0, err
	}
	_, err = tx.Exec(`UPDATE storage_settings SET removed=removed+? WHERE id=1`, len(rounds))
	return len(rounds), err
}

func storageTrend(s *Store, width, version int, monitor string, before int64) ([]json.RawMessage, error) {
	fields := []string{"'at',bucket"}
	for _, m := range storageMetrics {
		fields = append(fields, "'"+m.name+"',sum("+m.name+")")
	}
	return collectJSON(s.Query(`SELECT json_object(`+strings.Join(fields, ",")+`) FROM storage_rollups
 WHERE width=? AND version=? AND (?='' OR monitor=?) AND (?=0 OR bucket<?)
 GROUP BY bucket ORDER BY bucket DESC LIMIT 120`, width, version, monitor, monitor, before, before))
}
