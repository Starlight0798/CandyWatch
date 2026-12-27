package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"runtime/debug"
	"sort"
	"strconv"
)

// The end is exclusive. A single display window is limited to a calendar year.
type period struct{ From, To int64 }

func (p period) valid() bool {
	return p.From >= 0 && p.To > p.From && p.To-p.From <= 366*86400 && p.To <= 253402300799
}
func parsePeriod(w http.ResponseWriter, r *http.Request) (period, bool) {
	q := r.URL.Query()
	if !q.Has("from") && !q.Has("to") {
		return period{}, true
	}
	f, err1 := strconv.ParseInt(q.Get("from"), 10, 64)
	t, err2 := strconv.ParseInt(q.Get("to"), 10, 64)
	p := period{f, t}
	if err1 != nil || err2 != nil || !p.valid() || len(q["from"]) != 1 || len(q["to"]) != 1 {
		http.Error(w, "请选择有效的起止时间（最多 366 天）", 400)
		return period{}, false
	}
	return p, true
}

func buildRevision() string {
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, s := range info.Settings {
			if s.Key == "vcs.revision" {
				return s.Value
			}
		}
	}
	return ""
}
func (s *Store) recordRelease(version string) error {
	if version == "" {
		return nil
	}
	_, err := s.Exec(`INSERT INTO changes(at,monitor,cutoff,label,detail)
 SELECT unixepoch(),'',ifnull((SELECT max(id) FROM runs),0),'系统版本',?
 WHERE (SELECT detail FROM changes WHERE monitor='' ORDER BY id DESC LIMIT 1) IS NOT ?`, version, version)
	return err
}

// Maintain an explicit allowlist. Never persist connection credentials, headers, endpoint URLs or bodies in the audit table.
func facts(c Config, m Monitor) map[string]any {
	g := c.connection(m.Connection)
	s := c.provider(g.Provider)
	p := g.probe(m)
	f := map[string]any{"监控": m.Name, "分组": s.Name + " / " + g.Name, "模型": m.Model, "协议": p.Protocol, "流式": p.Stream, "推理强度": m.Effort, "输出限制": m.MaxTokens, "间隔 (秒)": m.Interval, "超时 (秒)": m.Timeout, "启用监控": m.Enabled, "启用分组": g.Enabled, "启用供应商": s.Enabled, "倍率": g.Multiplier, "充值人民币": s.Paid, "到账额度": s.Credits, "价格引用": m.PriceID, "退避": m.BackoffFactor, "次数上限": m.RunLimit, "预算": m.DailyBudget, "预算单位": m.BudgetUnit, "输入阈值": m.InputThreshold, "同轮阈值": m.PeerRatio, "漂移阈值": m.DriftRatio, "连续 / 窗口 / 失败 / 恢复": []int{m.Consecutive, m.Window, m.Failures, m.Recovery}}
	f["缓存用量缺失时按未缓存估算"] = g.AssumeUncached
	f["分时时段"] = ""
	if v := m.Schedule; v != nil {
		f["分时时段"] = fmt.Sprintf("%s–%s / %ds", v.Start, v.End, v.Interval)
	}
	if price := c.pricing(m, g, s); price != nil {
		f["输入 / 缓存 / 输出单价"] = []any{price.Input, price.Cached, price.Output}
	}
	return f
}

type delta struct {
	Field  string `json:"field"`
	Before string `json:"before"`
	After  string `json:"after"`
}

func describeValue(v any) string {
	switch x := v.(type) {
	case string:
		if x == "" {
			return "未指定"
		}
		return x
	case bool:
		if x {
			return "开启"
		}
		return "关闭"
	}
	s := encoded(v)
	if s == "null" {
		return "未设置"
	}
	return s
}
func recordChanges(tx *sql.Tx, old, next Config, now int64) error {
	for _, m := range next.Monitors {
		prev := old.monitor(m.ID)
		var diff []delta
		if prev.ID == "" {
			diff = []delta{{"创建监控", "—", m.Name}}
		} else {
			before, after := facts(old, prev), facts(next, m)
			for k := range before {
				if _, ok := after[k]; !ok {
					after[k] = nil
				}
			}
			for k, v := range after {
				if !reflect.DeepEqual(before[k], v) {
					diff = append(diff, delta{k, describeValue(before[k]), describeValue(v)})
				}
			}
			a, b := old.connection(prev.Connection), next.connection(m.Connection)
			if a.BaseURL != b.BaseURL || !reflect.DeepEqual(a.Key, b.Key) || !reflect.DeepEqual(a.Headers, b.Headers) || !reflect.DeepEqual(a.ExtraBody, b.ExtraBody) {
				diff = append(diff, delta{"接入配置", "已隐藏", "已更新"})
			}
			sort.Slice(diff, func(i, j int) bool { return diff[i].Field < diff[j].Field })
		}
		if len(diff) > 0 {
			if err := saveChange(tx, m, now, diff); err != nil {
				return err
			}
		}
	}
	for _, m := range old.Monitors {
		if next.monitor(m.ID).ID == "" {
			if err := saveChange(tx, m, now, []delta{{"删除监控", m.Name, "—"}}); err != nil {
				return err
			}
		}
	}
	return nil
}
func saveChange(tx *sql.Tx, m Monitor, at int64, diff []delta) error {
	_, err := tx.Exec(`INSERT INTO changes(at,monitor,cutoff,label,detail) VALUES(?,?,ifnull((SELECT max(id) FROM runs),0),?,?)`, at, m.ID, m.Name, encoded(diff))
	return err
}
func (a *App) auditRoutes(api *http.ServeMux) {
	api.HandleFunc("GET /api/changes", func(w http.ResponseWriter, r *http.Request) {
		p, ok := parsePeriod(w, r)
		if !ok {
			return
		}
		if p.To == 0 {
			http.Error(w, "请选择时间段", 400)
			return
		}
		rows, err := a.store.Query(`SELECT json_object('id',id,'at',at,'monitor',monitor,'label',label,'detail',json(CASE WHEN monitor='' THEN json_array(json_object('field','运行版本','before','','after',detail)) ELSE detail END)) FROM changes WHERE at>=? AND at<? ORDER BY id DESC`, p.From, p.To)
		changes, err := collectJSON(rows, err)
		if err != nil {
			reply(w, nil, err)
			return
		}
		events, err := collectJSON(a.store.Query(`SELECT data FROM events WHERE data->>'at'>=? AND data->>'at'<? ORDER BY id DESC LIMIT 200`, p.From, p.To))
		reply(w, map[string]any{"changes": changes, "events": events, "version": buildRevision()}, err)
	})
	api.HandleFunc("GET /api/changes/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id <= 0 {
			http.Error(w, "无效变更编号", 400)
			return
		}
		b, err := a.store.beforeAfter(id)
		if errors.Is(err, sql.ErrNoRows) {
			http.NotFound(w, r)
			return
		}
		reply(w, b, err)
	})
}

// Use committed IDs instead of timestamps to separate runs saved in the second of the change.
func (s *Store) beforeAfter(id int64) ([]json.RawMessage, error) {
	var m string
	var at, cutoff int64
	if err := s.QueryRow(`SELECT monitor,at,cutoff FROM changes WHERE id=?`, id).Scan(&m, &at, &cutoff); err != nil {
		return nil, err
	}
	clause := ""
	args := []any{cutoff, at - 86400, at + 86400}
	if m != "" {
		clause = " AND monitor=?4"
		args = append(args, m)
	}
	return collectJSON(s.Query(fmt.Sprintf(`WITH samples AS (SELECT id>?1 AS later,data->>'status' AS verdict,data->>'ms' AS ms, %s AS cny FROM current_runs WHERE at>=?2 AND at<?3%s)
 SELECT json_object('after',later,'n',count(*),'valid',sum(verdict IN ('pass','wrong','format')),'pass',sum(verdict='pass'),'ms',avg(ms),'cny',CASE WHEN count(cny)=count(*) THEN avg(cny) END) FROM samples GROUP BY later`, cnyValue, clause), args...))
}
