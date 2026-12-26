import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Layers, RefreshCw, X } from "lucide-react";
import { t } from "./i18n";
import { type ContextRow } from "./overhead";
import "./context.css";

type Props = { onClose: () => void; monitor?: string };
type Row = ContextRow;
type Value = number | null | undefined;
const windows = new Map([
  [1, t("近 1 小时", "Last hour")], [24, t("近 24 小时", "Last 24 hours")],
  [168, t("近 7 天", "Last 7 days")], [720, t("近 30 天", "Last 30 days")],
]);
const fields = {
  provider: t("供应商", "Provider"), groupId: t("分组", "Group"), model: t("模型", "Model"),
  protocol: t("协议", "Protocol"), stream: t("传输", "Transport"), effort: t("推理强度", "Effort"),
  monitor: t("监控", "Monitor"),
};
type Field = keyof typeof fields;
type Filters = Partial<Record<Field, string>>;

function validRow(r: Row) {
  if (!r || ![r.id, r.round, r.at, r.ms].every(Number.isFinite)) return false;
  const h = r.overhead;
  return [r.monitor, r.name, r.provider, r.groupId, r.model, r.protocol, r.effort, r.status].every(v => typeof v === "string") &&
    typeof r.stream === "boolean" && [r.input, r.cached, r.cny, r.upperCny].every(v => v === null || Number.isFinite(v)) &&
    (r.pattern === undefined || modes.has(r.pattern)) && (r.change === undefined || typeof r.change === "boolean") &&
    (h === undefined || (h != null && sources.has(h.source) && [h.base, h.delta].every(Number.isFinite) &&
      [h.extraCny, h.upperExtraCny].every(v => v === undefined || Number.isFinite(v))));
}
const keys = Object.keys(fields) as Field[];
const modes = new Map<string, string>([
  ["low", t("低附加量", "Low overhead")], ["fixed", t("固定", "Fixed")],
  ["multi", t("多档", "Multiple levels")], ["shift", t("阶跃变化", "Level shift")],
  ["dynamic", t("动态", "Dynamic")], ["pending", t("样本待积累", "Pending")],
]);
const sources = new Map<string, string>([
  ["o200k_base", "o200k_base"], ["cl100k_base", "cl100k_base"],
  ["peer", t("同轮对照", "Round peers")], ["history", t("历史", "History")],
]);
const statuses = new Map<string, string>([
  ["pass", t("正确", "Pass")], ["wrong", t("答错", "Wrong")], ["format", t("格式错误", "Format error")],
  ["timeout", t("超时", "Timeout")], ["error", t("请求失败", "Request failed")], ["incomplete", t("未完成", "Incomplete")],
]);
const tabs = [t("趋势概览", "Overview"), t("模式与变化", "Patterns"), t("同轮对比", "Rounds"), t("检测明细", "Details")];
const input = t("输入", "Input"), cached = t("已缓存", "Cached"), extra = t("输入差值", "Input Δ");
const baseline = t("基线", "Baseline"), actual = t("实际费用", "Actual cost"), impact = t("费用差值", "Cost Δ");
const upper = t("费用上限", "Cost ceiling"), unknown = t("未知", "Unknown");
const locale = t("zh-CN", "en-US");
const date = new Intl.DateTimeFormat(locale, {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const time = (at: number) => date.format(at * 1000);
function formatter(digits: number, signed = false) {
  const format = new Intl.NumberFormat(locale, {
    maximumFractionDigits: digits, signDisplay: signed ? "exceptZero" : "auto",
  });
  return (v: Value) => v == null ? "—" : format.format(v);
}
const display = formatter(1), diff = formatter(1, true);
const amount = formatter(8), change = formatter(8, true);
const money = (v: Value, signed = false) => v == null ? "—" : `¥${signed ? change(v) : amount(v)}`;
const percent = (n: number | null, d: number | null) => n != null && d ? `${display(n / d * 100)}%` : "—";
const coverage = (n: number, total: number) => `${display(n)} / ${display(total)}`;
const channel = (r: Row) => r.name ? `${r.name} · ${r.monitor}` : r.monitor;
const transport = (stream: boolean) => stream ? t("流式", "Streaming") : t("非流式", "Non-streaming");
function filterValue(key: Field, r: Row) {
  const split = r.provider.lastIndexOf(" / ");
  return key === "provider" && split >= 0 ? r.provider.slice(0, split) : String(r[key]);
}
function option(key: Field, r: Row) {
  if (key === "monitor") return channel(r);
  if (key === "stream") return transport(r.stream);
  if (key === "provider" && r.provider) return filterValue(key, r);
  if (key === "groupId" && r.groupId) return `${r.provider} · ${r.groupId}`;
  if (r[key] !== "") return r[key];
  if (key === "effort") return t("默认强度", "Default effort");
  return key === "groupId" ? t("未分组", "Ungrouped") : unknown;
}
const conditionFields: Field[] = ["groupId", "model", "protocol", "stream", "effort"];
const condition = (r: Row) => conditionFields.map(k => option(k, r)).join(" · ");
const conditionKey = (r: Row) => JSON.stringify([r.monitor, r.overhead?.source, ...conditionFields.map(k => r[k])]);

function group(rows: Row[], key: (r: Row) => string) {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const id = key(r), list = groups.get(id);
    if (list) list.push(r);
    else groups.set(id, [r]);
  }
  return [...groups.values()];
}

function measure(rows: Row[], read: (r: Row) => Value) {
  let sum = 0, n = 0;
  for (const r of rows) {
    const value = read(r);
    if (value != null) { sum += value; n++; }
  }
  return { n, total: n ? sum : null, mean: n ? sum / n : null };
}

function Summary({ rows }: { rows: Row[] }) {
  const total = measure(rows, r => r.input), delta = measure(rows, r => r.overhead?.delta);
  const pairs = rows.filter(r => r.cached != null && r.input != null);
  const cache = measure(rows, r => r.cached);
  const share = percent(measure(pairs, r => r.cached).total, measure(pairs, r => r.input).total);
  const additional = rows.filter(r => r.overhead != null && r.overhead.delta >= 512).length;
  const cards = [
    [t("检测次数 · V3", "Checks · V3"), display(rows.length), `${fields.monitor} · ${display(new Set(rows.map(r => r.monitor)).size)}`],
    [t("输入覆盖率", "Input coverage"), percent(total.n, rows.length), coverage(total.n, rows.length)],
    [t("输入总量", "Total input"), display(total.total), `${t("次均", "Mean")} · ${display(total.mean)}`],
    [t("缓存总量", "Cached tokens"), display(cache.total), `${share} · ${coverage(cache.n, rows.length)}`],
    [t("累计输入差值", "Total input Δ"), diff(delta.total), `${t("次均", "Mean")} ${diff(delta.mean)} · ${coverage(delta.n, rows.length)}`],
    [t("差值 ≥ 512 Token", "Δ ≥ 512 tokens"), percent(additional, delta.n), coverage(additional, delta.n)],
  ];
  return <div className="ctx-metrics">
    {cards.map(([label, value, note]) => <div key={label}><small>{label}</small><strong>{value}</strong><small>{note}</small></div>)}
  </div>;
}

function Costs({ rows }: { rows: Row[] }) {
  const known = rows.filter(r => r.cny != null), capped = rows.filter(r => r.cny == null && r.upperCny != null);
  const lines = [
    { label: actual, set: known, cost: (r: Row) => r.cny, delta: (r: Row) => r.overhead?.extraCny },
    { label: upper, set: capped, cost: (r: Row) => r.upperCny, delta: (r: Row) => r.overhead?.upperExtraCny },
  ];
  return <section>
    <div className="ctx-line"><h2>{t("费用影响", "Cost impact")} · CNY</h2>
      <small>{t("费用未知", "Unpriced")} · {display(rows.length - known.length - capped.length)}</small></div>
    <p>{t("差值 = 实际费用 − 基线输入未缓存时的费用。仅对有差值的记录进行比较；缓存未知时单列上限。",
      "Δ = actual cost − cost with uncached baseline input. Comparisons use matched rows only. Unknown cache usage is shown separately as a ceiling.")}</p>
    <div className="ctx-scroll"><table><thead><tr>
      <th>{t("计费口径", "Pricing")}</th><th>{t("已记录总额", "Recorded total")}</th><th>{t("可比 / 已记录", "Matched / recorded")}</th>
      <th>{t("未缓存基线", "Uncached baseline")}</th><th>{t("可比费用", "Matched cost")}</th><th>{impact}</th>
    </tr></thead><tbody>{lines.map(({ label, set, cost, delta }) => {
      const paired = set.filter(r => delta(r) != null);
      return <tr key={label}><td>{label}</td><td>{money(measure(set, cost).total)}</td><td>{coverage(paired.length, set.length)}</td>
        <td>{money(measure(paired, r => cost(r)! - delta(r)!).total)}</td><td>{money(measure(paired, cost).total)}</td>
        <td className="ctx-blue">{money(measure(paired, delta).total, true)}{label === actual && <small>{percent(measure(paired,delta).total, measure(paired,cost).total)} · {t("占可比费用", "of matched cost")}</small>}</td></tr>;
    })}</tbody></table></div>
  </section>;
}

type WindowData = { rows: Row[]; hours: number; end: number };
function Trends({ rows, hours, end }: WindowData) {
  const count = hours === 720 ? 30 : hours === 168 ? 28 : 24;
  const width = hours * 3600 / count, start = end - width * count;
  const [cursor, setCursor] = useState<number>();
  const { buckets, channels, peak, low, high } = useMemo(() => {
    function bins(list: Row[]) {
      const cells = Array.from({ length: count }, (): Row[] => []);
      for (const r of list) cells[Math.max(0, Math.min(count - 1, Math.floor((r.at - start) / width)))].push(r);
      return cells;
    }
    const buckets = bins(rows).map(cell => ({
      input: measure(cell, r => r.input), cache: measure(cell, r => r.cached), delta: measure(cell, r => r.overhead?.delta), n: cell.length,
    }));
    const channels = group(rows, r => r.monitor).map(list => ({
      row: list[0], cells: bins(list).map(cell => ({ ...measure(cell, r => r.overhead?.delta), size: cell.length })),
    }));
    const peak = Math.max(0, ...buckets.flatMap(b => [b.input.mean, b.cache.mean]).filter(v => v != null));
    let low = 0, high = 0;
    for (const { cells } of channels) for (const { mean } of cells) {
      if (mean != null) { low = Math.min(low, mean); high = Math.max(high, mean); }
    }
    return { buckets, channels, peak, low, high };
  }, [rows, start, width, count]);
  const index = cursor ?? buckets.map(b => b.n > 0).lastIndexOf(true);
  const selected = buckets[index];
  const range = (i: number) => `${time(start + i * width)} – ${time(start + (i + 1) * width)}`;
  const band = (i: number) => ({ onFocus: () => setCursor(i), onMouseEnter: () => setCursor(i), onClick: () => setCursor(i) });
  const limits = buckets.flatMap(b => b.delta.mean == null ? [] : [b.delta.mean]);
  const min = Math.min(0, ...limits), max = Math.max(0, ...limits);
  const scale = (v: number) => max === min ? 0 : 100 * v / (max - min);
  const axis = <div className="ctx-line ctx-axis"><span>{time(start)}</span><span>{time(end)}</span></div>;
  return <>
    <section>
      <div className="ctx-line"><h2>{t("输入趋势", "Input trends")}</h2><small>{range(index)}</small></div>
      <p>{t("差值 = 上报输入 − 估算基线。各时段按已知样本计算次均 Token，空白表示无数据。缓存占比仅使用输入和缓存均已知的检测。",
        "Δ = reported input − estimated baseline. Bars show mean tokens per check with data; gaps indicate missing data. Cache share uses checks reporting both input and cache.")}</p>
      <div className="ctx-charts">
        {[false, true].map(isDelta => <div key={String(isDelta)}>
          <div className="ctx-key">{isDelta ? <b>{extra} {diff(selected.delta.mean)} · {coverage(selected.delta.n, selected.n)}</b> : <>
            <b>{input} {display(selected.input.mean)} · {coverage(selected.input.n, selected.n)}</b>
            <b>{cached} {display(selected.cache.mean)} · {coverage(selected.cache.n, selected.n)}</b></>}</div>
          <div className="ctx-plot">
            <span>{display(isDelta ? max : peak)}</span><span>{display(isDelta ? min : 0)}</span>
            <div className="ctx-bars">
              {isDelta && <i className="ctx-zero" style={{ bottom: `${scale(-min)}%` }} />}
              {buckets.map((b, i) => <button key={i} {...band(i)} aria-pressed={index === i}
                aria-label={`${range(i)} · ${isDelta ? `${extra} ${diff(b.delta.mean)}` : `${input} ${display(b.input.mean)} · ${cached} ${display(b.cache.mean)}`}`}>
                {isDelta ? b.delta.mean != null && <i className="ctx-delta" style={{ bottom: `${scale(Math.min(0, b.delta.mean) - min)}%`, height: `${scale(Math.abs(b.delta.mean))}%` }} /> :
                  [b.input.mean, b.cache.mean].map((v, k) => v != null && <i key={k} className={k === 1 ? "ctx-cached" : ""} style={{ height: `${peak ? v / peak * 100 : 0}%` }} />)}
              </button>)}
            </div>
          </div>{axis}
        </div>)}
      </div>
    </section>
    <section>
      <div className="ctx-line"><h2>{t("各通道输入差值", "Input Δ by channel")}</h2>
        <div className="ctx-key">{diff(low)} <i className="ctx-gradient" /> {diff(high)} <i className="ctx-missing" />{t("缺失", "Missing")}</div></div>
      <p>{range(index)} · {t("次均差值 · 覆盖 / 检测", "Mean Δ · covered / checks")}</p>
      <div className="ctx-scroll"><div className="ctx-heat">
        {channels.map(({ row, cells }) => <div className="ctx-channel" key={row.monitor}>
          <span title={channel(row)}>{channel(row)}</span>
          <div>{cells.map(({ mean, size, n }, i) => {
            const intensity = high === low || mean == null ? 0 : (mean - low) / (high - low);
            return <button key={i} {...band(i)} aria-pressed={index === i} className={mean == null && size ? "ctx-missing" : ""}
              aria-label={`${channel(row)} · ${range(i)} · ${diff(mean)} · ${coverage(n, size)}`}
              style={mean == null ? undefined : { background: `color-mix(in srgb, var(--accent) ${16 + intensity * 84}%, var(--card))` }} />;
          })}</div>
          <code>{diff(cells[index].mean)} · {coverage(cells[index].n, cells[index].size)}</code>
        </div>)}{axis}
      </div></div>
    </section>
  </>;
}

const pageSize = 40;
function Pager({ page, total, set }: { page: number; total: number; set: (page: number) => void }) {
  if (total <= pageSize) return null;
  return <div className="ctx-pager">
    <button aria-label={t("上一页", "Previous page")} disabled={!page} onClick={() => set(page - 1)}><ChevronLeft size={16} /></button>
    {page + 1} / {Math.ceil(total / pageSize)}
    <button aria-label={t("下一页", "Next page")} disabled={(page + 1) * pageSize >= total} onClick={() => set(page + 1)}><ChevronRight size={16} /></button>
  </div>;
}

function Identity({ row }: { row: Row }) {
  return <td className="ctx-identity"><strong>{channel(row)}</strong><small>{condition(row)}</small></td>;
}

function segment(rows: Row[]) {
  const cost = measure(rows, r => r.cny), ms = measure(rows, r => r.ms), delta = measure(rows, r => r.overhead?.delta);
  return <>
    <td>{display(rows.length)}</td><td>{diff(delta.mean)}<small>{coverage(delta.n, rows.length)}</small></td>
    <td>{percent(rows.filter(r => r.status === "pass").length, rows.length)}</td>
    <td>{display(ms.mean)}</td><td>{money(cost.mean)}<small>{coverage(cost.n, rows.length)}</small></td>
  </>;
}

function InputBands({rows}: {rows: Row[]}) {
  const bands = useMemo(() => {
    const result: Row[][] = [];
    for (const samples of group(rows.filter(r => r.overhead != null), conditionKey)) {
      samples.sort((a,b) => a.overhead!.delta - b.overhead!.delta);
      let start = 0;
      while (start < samples.length) {
        let end = start+1;
        while (end < samples.length && samples[end].overhead!.delta - samples[start].overhead!.delta <= 64) end++;
        result.push(samples.slice(start,end));
        start = end;
      }
    }
    return result;
  },[rows]);
  const totals = useMemo(() => new Map(group(rows.filter(r => r.overhead != null),conditionKey).map(list => [conditionKey(list[0]),list.length])),[rows]);
  const [page,setPage] = useState(0);
  return <section><div className="ctx-line"><h2>{t("输入档位", "Input bands")}</h2><Pager page={page} total={bands.length} set={setPage}/></div>
    <p>{t("同条件下按差值从小到大分档，每档跨度最多 64 Token。占比按该条件下有基线的检测次数计算。", "Within each series, deltas are grouped in ascending bands spanning at most 64 tokens. Shares use checks with a reference.")}</p>
    <div className="ctx-scroll"><table><thead><tr><th>{fields.monitor}</th><th>{extra}</th><th>{t("占比", "Share")}</th><th>{t("次数", "Checks")}</th><th>{t("次均差值", "Mean Δ")}</th><th>{t("通过率", "Pass rate")}</th><th>ms</th><th>{t("次均费用", "Mean cost")}</th></tr></thead>
    <tbody>{bands.slice(page*pageSize,(page+1)*pageSize).map(list => {
      const r=list[0], n=totals.get(conditionKey(r))!;
      return <tr key={r.id}><Identity row={r}/><td>{diff(r.overhead!.delta)} … {diff(list[list.length-1].overhead!.delta)}<small>{sources.get(r.overhead!.source)}</small></td><td>{percent(list.length,n)}<small><progress max={n} value={list.length}/></small></td>{segment(list)}</tr>;
    })}</tbody></table></div></section>;
}
function Patterns({ rows }: { rows: Row[] }) {
  const [page, setPage] = useState(0);
  const { latest, changes } = useMemo(() => {
    const latest: Row[] = [], changes: { row: Row; before: Row[]; after: Row[] }[] = [];
    for (const list of group(rows.filter(r => r.overhead != null), conditionKey)) {
      latest.push(list[0]);
      // Newest first: the transition check belongs to the newer segment.
      let end = 0;
      for (let i = 0; i < list.length; i++) {
        if (!list[i].change) continue;
        let next = i + 1;
        while (next < list.length && !list[next].change) next++;
        changes.push({ row: list[i], after: list.slice(end, i + 1), before: list.slice(i + 1, next + 1) });
        end = i + 1;
      }
    }
    return { latest, changes: changes.sort((a, b) => b.row.at - a.row.at) };
  }, [rows]);
  if (!latest.length) return <section><p>{t("暂无可用于模式分析的基线。", "No baseline data available for pattern analysis.")}</p></section>;
  const classified = latest.filter(r => r.pattern != null).length;
  return <>
    <section>
      <div className="ctx-line"><h2>{t("模式分布", "Pattern distribution")}</h2><small>{t("标注覆盖", "Classified")} · {coverage(classified, latest.length)}</small></div>
      <p>{t("每个监控按分组、模型、协议、传输、推理强度和基线来源划分，仅统计各组最新的可比样本。",
        "Latest comparable sample per monitor, group, model, protocol, transport, effort and baseline source.")}</p>
      <div className="ctx-modes">{[...modes].map(([mode, label]) => {
        const n = latest.filter(r => r.pattern === mode).length;
        return <div key={mode}><div className="ctx-line">{label} <b>{display(n)}</b></div><div><i style={{ width: `${100 * n / latest.length}%` }} /></div></div>;
      })}</div>
      <div className="ctx-scroll"><table><thead><tr><th>{fields.monitor}</th><th>{t("最新检测", "Latest check")}</th><th>{t("模式", "Pattern")}</th><th>{t("基线来源", "Source")}</th><th>{baseline}</th><th>{extra}</th></tr></thead>
        <tbody>{latest.map(r => <tr key={r.id}><Identity row={r} /><td>{time(r.at)}</td><td className="ctx-blue">{r.pattern == null ? "—" : modes.get(r.pattern)}</td><td>{sources.get(r.overhead!.source)}</td>
          <td>{display(r.overhead?.base)}</td><td>{diff(r.overhead?.delta)}</td></tr>)}</tbody></table></div>
    </section>
    <InputBands rows={rows} />
    <section>
      <div className="ctx-line"><h2>{t("历史变化", "Historical shifts")} · {display(changes.length)}</h2><Pager page={page} total={changes.length} set={setPage} /></div>
      {!changes.length ? <p>{t("此范围内暂无变化记录。", "No shifts in this selection.")}</p> : <>
        <p>{t("对比同条件下变化点前后两段样本，至相邻变化点或窗口边界。变化当次计入变化后；费用只统计已知实际值。",
          "Adjacent segments under the same conditions, bounded by other shifts or the window. After includes the transition check. Cost averages use known actuals only.")}</p>
        <div className="ctx-scroll"><table><thead><tr><th>{t("变化时间", "Shift time")}</th><th>{fields.monitor}</th><th>{t("阶段", "Period")}</th><th>{t("次数", "Checks")}</th>
          <th>{t("次均差值", "Mean Δ")}</th><th>{t("通过率", "Pass rate")}</th><th>{t("平均耗时", "Mean latency")} · ms</th><th>{t("次均费用", "Mean cost")}</th></tr></thead>
          {changes.slice(page * pageSize, (page + 1) * pageSize).map(({ row, before, after }) => <tbody key={row.id}>
            <tr><td rowSpan={2}>{time(row.at)}<small>#{row.round}</small></td><td rowSpan={2} className="ctx-identity">{channel(row)}<small>{condition(row)} · {sources.get(row.overhead!.source)}</small></td>
              <td>{t("之前", "Before")}</td>{segment(before)}</tr>
            <tr><td className="ctx-blue">{t("之后", "After")}</td>{segment(after)}</tr>
          </tbody>)}
        </table></div>
      </>}
    </section>
  </>;
}

function Records({ rows, focus }: { rows: Row[]; focus?: string }) {
  const [page, setPage] = useState(0);
  return <>
    <div className="ctx-line"><small>{t("检测记录", "Checks")} · {display(rows.length)} · {t("缺失值显示为 —", "Missing values shown as —")}</small>
      <Pager page={page} total={rows.length} set={setPage} /></div>
    <div className="ctx-scroll"><table><thead><tr>
      {[t("时间 / 轮次", "Time / round"), fields.monitor, input, cached, baseline, extra, actual, impact, upper, t("上限差值", "Ceiling Δ"),
        t("结果", "Result"), t("耗时", "Latency") + " · ms", fields.provider, fields.groupId, t("基线来源", "Source"), t("模式", "Pattern"), "ID"].map(label => <th key={label}>{label}</th>)}
    </tr></thead><tbody>{rows.slice(page * pageSize, (page + 1) * pageSize).map(r => <tr key={r.id} className={r.monitor === focus ? "ctx-focus" : ""}>
      <td>{time(r.at)}<small>#{r.round}{r.change && ` · ${t("变化点", "Shift")}`}</small></td><Identity row={r} />
      <td>{display(r.input)}</td><td>{display(r.cached)}</td><td>{display(r.overhead?.base)}</td><td className="ctx-blue">{diff(r.overhead?.delta)}</td>
      <td>{money(r.cny)}</td><td>{money(r.overhead?.extraCny, true)}</td><td>{money(r.upperCny)}</td><td>{money(r.overhead?.upperExtraCny, true)}</td>
      <td>{statuses.get(r.status) ?? r.status}</td><td>{display(r.ms)}</td><td>{option("provider", r)}</td><td>{option("groupId", r)}</td>
      <td>{r.overhead ? sources.get(r.overhead.source) : "—"}</td><td>{r.pattern == null ? "—" : modes.get(r.pattern)}</td><td>{r.id}</td>
    </tr>)}</tbody></table></div>
  </>;
}

function Rounds({ rows, focus }: { rows: Row[]; focus?: string }) {
  const [index, setIndex] = useState(0);
  const rounds = useMemo(() => group(rows.filter(r => r.round > 0 && r.model && r.protocol), r => JSON.stringify([r.round, r.model, r.protocol]))
    .filter(list => list.some(r => r.monitor !== list[0].monitor) && (focus === undefined || list.some(r => r.monitor === focus))), [rows, focus]);
  return <section>
    <h2>{t("同轮通道对比", "Channels in the same round")}</h2>
    <p>{t("仅列出同轮、同模型、同协议且至少有两个通道的检测。选定监控时保留其对照通道，其他筛选仍生效。",
      "Requires at least two channels with the same round, model and protocol. The selected monitor keeps its peers; all other filters apply.")}</p>
    {!rounds.length ? <p>{t("未找到可比轮次。", "No matching rounds.")}</p> : <>
      <select className="ctx-round" aria-label={t("选择轮次", "Select round")} value={index} onChange={e => setIndex(Number(e.target.value))}>
        {rounds.map(([r], i) => <option key={r.id} value={i}>#{r.round} · {time(r.at)} · {r.model} · {r.protocol}</option>)}
      </select>
      <Records key={index} rows={rounds[index]} focus={focus} />
    </>}
  </section>;
}

function Dashboard({ rows, hours, end, filters, setFilters, tab, setTab }: WindowData & {
  filters: Filters; setFilters: (f: Filters) => void; tab: number; setTab: (tab: number) => void;
}) {
  const choices = useMemo(() => keys.map(key => {
    const values = new Map<string, string>();
    for (const row of rows) {
      const value = filterValue(key, row);
      if (!values.has(value)) values.set(value, option(key, row));
    }
    return [...values].sort((a, b) => a[1].localeCompare(b[1], locale));
  }), [rows]);
  const { peers, selected } = useMemo(() => {
    const active = keys.filter(k => k !== "monitor" && filters[k] !== undefined);
    const peers = rows.filter(r => active.every(k => filterValue(k, r) === filters[k]));
    return { peers, selected: filters.monitor === undefined ? peers : peers.filter(r => r.monitor === filters.monitor) };
  }, [rows, filters]);
  return <>
    <div className="ctx-filters">
      {keys.map((key, i) => <label key={key}>{fields[key]}
        <select value={filters[key] === undefined ? "" : `:${filters[key]}`} onChange={e => {
          const next = { ...filters };
          if (!e.target.value) delete next[key];
          else next[key] = e.target.value.slice(1);
          setFilters(next);
        }}>
          <option value="">{t("全部", "All")}</option>
          {filters[key] !== undefined && !choices[i].some(([value]) => value === filters[key]) && <option value={`:${filters[key]}`}>{filters[key]} · {t("无记录", "No data")}</option>}
          {choices[i].map(([value, label]) => <option key={value} value={`:${value}`}>{label}</option>)}
        </select>
      </label>)}
      <button onClick={() => setFilters({})} disabled={!Object.keys(filters).length}>{t("清除筛选", "Clear filters")}</button>
    </div>
    {!selected.length ? <div className="ctx-empty">{rows.length ? t("没有匹配的检测，请调整筛选条件。", "No matching checks. Adjust the filters.") : t("此时间范围内暂无 V3 检测。", "No V3 checks in this window.")}</div> : <>
      <Summary rows={selected} />
      <div className="ctx-tabs">{tabs.map((label, i) => <button key={label} aria-pressed={tab === i} onClick={() => setTab(i)}>{label}</button>)}</div>
      <div className="ctx-panels" key={JSON.stringify(filters)}>
        {tab === 0 && <><Costs rows={selected} /><Trends rows={selected} hours={hours} end={end} /></>}
        {tab === 1 && <Patterns rows={selected} />}
        {tab === 2 && <Rounds rows={peers} focus={filters.monitor} />}
        {tab === 3 && <section><Records rows={selected} /></section>}
      </div>
    </>}
  </>;
}

export default function Context({ onClose, monitor }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [hours, setHours] = useState(24), [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState(0);
  const [filters, setFilters] = useState<Filters>(monitor === undefined ? {} : { monitor });
  const [data, setData] = useState<WindowData>(), [error, setError] = useState("");
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError("");
    async function load() {
      const res = await fetch(`./api/context?hours=${hours}`, { headers: { "X-CandyWatch": "1" }, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (!Number.isInteger(body?.end) || !Array.isArray(body?.rows) || !body.rows.every(validRow)) throw new Error(t("响应格式无效", "Invalid response"));
      if (!controller.signal.aborted) setData({ rows: body.rows, hours, end: body.end });
    }
    load().catch(e => {
      if (!controller.signal.aborted) setError(`${t("读取失败", "Load failed")} · ${e.message}`);
    });
    return () => controller.abort();
  }, [hours, refresh]);
  return <dialog className="ctx-dialog" ref={dialog} onCancel={onClose} aria-labelledby="ctx-title">
    <header>
      <h2 id="ctx-title"><Layers size={19} />{t("上下文分析", "Context analysis")}</h2>
      <select aria-label={t("时间范围", "Time window")} value={hours} onChange={e => setHours(Number(e.target.value))}>
        {[...windows].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button aria-label={t("刷新", "Refresh")} data-tip={t("刷新", "Refresh")} onClick={() => setRefresh(v => v + 1)}><RefreshCw size={16} /></button>
      <button aria-label={t("关闭", "Close")} data-tip={t("关闭", "Close")} onClick={onClose}><X size={18} /></button>
    </header>
    <div className="ctx-body">
      {data ? <Dashboard {...data} tab={tab} setTab={setTab} filters={filters} setFilters={setFilters} /> : <div className="ctx-empty" role="status">
        {error ? <>{error}<button onClick={() => setRefresh(v => v + 1)}>{t("重试", "Retry")}</button></> : t("正在读取检测记录…", "Loading checks…")}
      </div>}
    </div>
  </dialog>;
}
