import { useEffect, useState } from "react";
import { t, english } from "./i18n";
import type { Config } from "./types";
import "./incidents.css";

type Props = { config: Config; from: number; to: number; refresh: number };
type Counts = {
  total: number;
  quality: number;
  down: number;
  causes?: Record<string, number>;
};
type Cell = Counts & { monitors?: Record<string, Counts> };
type Outage = {
  monitor: string;
  start: number;
  first: string;
  last: string;
  recovery?: string;
  failures: number;
  seconds: number;
  segments: { cause: string; first: string; count: number }[];
};
type Report = Counts & {
  from: string;
  to: string;
  open: number;
  downtime: number;
  longest: number;
  mttr: number | null;
  mtbf: number | null;
  incidents: Outage[];
  calendar: (Cell & { date: string })[];
  week: Cell[];
  daily: (Counts & { date: string; starts: number })[];
};

const states = {
  normal: t("正常", "Normal"),
  quality: t("质量异常", "Quality issues"),
  partial: t("部分不可用", "Partially unavailable"),
  down: t("全部不可用", "Fully unavailable"),
  empty: t("无数据", "No data"),
};
const causes: Record<string, string> = {
  wrong: t("答错", "Incorrect answer"),
  format: t("格式错误", "Format error"),
  timeout: t("超时", "Timeout"),
  incomplete: t("响应不完整", "Incomplete response"),
  error: t("请求错误", "Request error"),
};
const weekdays = english
  ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
  : ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const pageSize = 12;
const num = (v: number) => v.toLocaleString(t("zh-CN", "en-US"));
const checks = (n: number) =>
  `${num(n)} ${t("次检测", n === 1 ? "check" : "checks")}`;
const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});
// Format only the calendar date so the server's clock and UTC offset stay intact.
const serverDate = (value: string) =>
  english
    ? dateFormat.format(new Date(value.slice(0, 10))) + value.slice(10)
    : value;
const pct = (n: number, d: number) =>
  d ? `${((100 * n) / d).toFixed(1)}%` : "—";
const availability = (c: Counts) => pct(c.total - c.down, c.total);
const causeName = (key: string) =>
  key.replace(/^\w+/, (status) => causes[status]);
const weekLabel = (i: number) =>
  `${weekdays[Math.floor(i / 24)]} ${hours[i % 24]}:00–${hours[i % 24]}:59`;
function duration(value: number | null) {
  if (value === null) return "—";
  const seconds = Math.round(value);
  const parts = [
    Math.floor(seconds / 86400),
    Math.floor(seconds / 3600) % 24,
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ];
  return seconds === 0
    ? t("0 秒", "0s")
    : parts
        .map((v, i) =>
          v
            ? t(
                `${v} ${["天", "时", "分", "秒"][i]}`,
                `${v}${["d", "h", "m", "s"][i]}`,
              )
            : "",
        )
        .filter(Boolean)
        .slice(0, 2)
        .join(" ");
}
function state(c: Counts) {
  if (!c.total) return "empty";
  if (c.down === c.total) return "down";
  if (c.down) return "partial";
  return c.quality ? "quality" : "normal";
}
function summary(c: Counts) {
  return english
    ? `Availability: ${availability(c)} · ${checks(c.total)} · Unavailable: ${num(c.down)} · Quality issues: ${num(c.quality)}`
    : `可用率 ${availability(c)} · ${checks(c.total)} · 不可用 ${num(c.down)} · 质量异常 ${num(c.quality)}`;
}
function reasons(c: Counts) {
  return c.causes ? Object.entries(c.causes).sort((a, b) => b[1] - a[1]) : [];
}
function Breakdown({ counts }: { counts: Counts }) {
  const failures = counts.down + counts.quality;
  return (
    <div className="inc-causes">
      {reasons(counts).map(([cause, n]) => (
        <div key={cause}>
          <span>{causeName(cause)}</span>
          <strong>
            {english ? checks(n) : `${num(n)} 次`} · {pct(n, failures)}
          </strong>
          <div>
            <i
              data-kind={
                cause === "wrong" || cause === "format" ? "quality" : "down"
              }
              style={{ width: `${(100 * n) / failures}%` }}
            />
          </div>
        </div>
      ))}
      {!failures && (
        <p>
          {counts.total
            ? t("所有检测均通过", "All checks passed")
            : t("暂无检测数据", "No check data")}
        </p>
      )}
    </div>
  );
}

function Drill({
  label,
  cell,
  names,
}: {
  label: string;
  cell: Cell;
  names: Map<string, string>;
}) {
  return (
    <div className="inc-drill" aria-live="polite">
      <b>
        {label} · {states[state(cell)]}
      </b>
      <p>{summary(cell)}</p>
      {cell.monitors && (
        <div className="inc-split">
          <Breakdown counts={cell} />
          <div className="inc-lines">
            {Object.entries(cell.monitors)
              .sort(
                (a, b) => b[1].down - a[1].down || b[1].quality - a[1].quality,
              )
              .map(([id, c]) => (
                <div key={id}>
                  <b>{names.get(id)}</b>
                  <p>{summary(c)}</p>
                  <small>
                    {reasons(c)
                      .map(([key, n]) => `${causeName(key)} × ${n}`)
                      .join(" · ")}
                  </small>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Heatmaps({
  report,
  days,
  change,
  names,
}: {
  report: Report;
  days: number;
  change: (v: number) => void;
  names: Map<string, string>;
}) {
  const [selected, select] = useState<string | number | null>(null);
  const day = report.calendar.find((c) => c.date === selected);
  function tile(c: Cell, key: string | number, label: string, text?: string) {
    const kind = state(c);
    const hint = `${label} · ${states[kind]} · ${summary(c)} · ${t("点击查看明细", "Click for details")}`;
    return (
      <button
        key={key}
        type="button"
        data-tip={hint}
        aria-label={hint}
        aria-pressed={selected === key}
        data-kind={kind}
        onClick={() => select(selected === key ? null : key)}
      >
        {text}
      </button>
    );
  }
  return (
    <section className="panel inc-heat">
      <div className="inc-head">
        <h2>{t("可用性日历", "Availability calendar")}</h2>
        <div className="inc-tabs">
          {[30, 90].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={n === days}
              data-tip={t(
                `查看截至区间末日的 ${n} 个自然日`,
                `Show ${n} calendar days ending on the last day of the selected range`,
              )}
              onClick={() => change(n)}
            >
              {t(`${n} 天`, `${n} days`)}
            </button>
          ))}
        </div>
      </div>
      <p>
        {serverDate(report.calendar[0].date)} {t("至", "to")}{" "}
        {serverDate(report.calendar.at(-1)!.date)} ·{" "}
        {t(
          "截至区间终点，点击色块查看各监控项及失败原因",
          "Data through the end of the selected range. Click a cell to see results by monitor and cause of failure.",
        )}
      </p>
      <div className="inc-legend">
        {Object.entries(states).map(([key, name]) => (
          <span key={key}>
            <i data-kind={key} />
            {name}
          </span>
        ))}
      </div>
      <div className="inc-calendar">
        {report.calendar.map((c, i) =>
          tile(
            c,
            c.date,
            serverDate(c.date),
            !i || c.date.endsWith("-01")
              ? c.date.slice(5).replace("-", "/")
              : c.date.slice(-2),
          ),
        )}
      </div>
      {day && <Drill label={serverDate(day.date)} cell={day} names={names} />}
      <h2>{t("星期 × 小时", "Day of week × hour")}</h2>
      <p>
        {t(
          "所选区间内相同时段合并 · 按服务器当地时间",
          "Checks are grouped by weekday and hour across the selected range · Server local time",
        )}
      </p>
      <div className="inc-scroll">
        <div className="inc-week">
          <span />
          {hours.map((h) => (
            <span key={h}>{h}</span>
          ))}
          {weekdays.map((d, i) => (
            <div className="inc-weekrow" key={d}>
              <span>{d}</span>
              {report.week
                .slice(24 * i, 24 * (i + 1))
                .map((c, h) => tile(c, 24 * i + h, weekLabel(24 * i + h)))}
            </div>
          ))}
        </div>
      </div>
      {typeof selected === "number" && (
        <Drill
          label={weekLabel(selected)}
          cell={report.week[selected]}
          names={names}
        />
      )}
    </section>
  );
}

function Analysis({ report: r }: { report: Report }) {
  return (
    <div className="inc-split">
      <section className="panel">
        <h2>{t("失败原因", "Causes of failure")}</h2>
        <p>
          {t(
            `按未通过的 ${num(r.down + r.quality)} 次检测计算占比，含接口与质量异常`,
            `Share of all failed checks (${num(r.down + r.quality)}), including API failures and quality issues.`,
          )}
        </p>
        <Breakdown counts={r} />
      </section>
      <section className="panel">
        <h2>{t("每日统计", "Daily statistics")}</h2>
        <p>
          {t(
            "仅列出有检测的日期，跨日故障只在首日记为新增",
            "Only days with checks are shown. Incidents spanning multiple days count as new only on the day they start.",
          )}
        </p>
        <div className="inc-days">
          <div>
            <span>{t("日期", "Date")}</span>
            <span>{t("检测", "Checks")}</span>
            <span>{t("新增故障", "New incidents")}</span>
            <span>{t("不可用", "Unavailable")}</span>
            <span>{t("质量异常", "Quality issues")}</span>
          </div>
          {r.daily.map((d) => (
            <div key={d.date}>
              <span>{serverDate(d.date)}</span>
              <span>{num(d.total)}</span>
              <b>{num(d.starts)}</b>
              <span>{num(d.down)}</span>
              <span>{num(d.quality)}</span>
            </div>
          ))}
          {!r.daily.length && <p>{t("暂无检测数据", "No check data")}</p>}
        </div>
      </section>
    </div>
  );
}

function Timeline({
  report: r,
  names,
  from,
}: {
  report: Report;
  names: Map<string, string>;
  from: number;
}) {
  const [limit, setLimit] = useState(pageSize);
  const [openOnly, setOpenOnly] = useState(false);
  const rows = openOnly ? r.incidents.filter((o) => !o.recovery) : r.incidents;
  return (
    <section className="panel">
      <div className="inc-head">
        <h2>
          {t("故障时间线", "Incident timeline")} · {num(rows.length)}
        </h2>
        <button
          type="button"
          data-tip={t(
            "筛选截至区间末仍未观察到恢复的故障",
            "Show only incidents with no observed recovery by the end of the range",
          )}
          aria-pressed={openOnly}
          onClick={() => setOpenOnly(!openOnly)}
        >
          {t("仅未恢复", "Unresolved only")}
        </button>
      </div>
      <p>
        {t(
          "接口连续不可用合为一次故障，首次可判定回答即恢复。展开查看原因变化与完整故障内的失败次数。",
          "Consecutive checks with an unavailable API count as one incident. The first response that can be evaluated marks recovery. Expand an incident to see how the cause changed and how many checks failed over its full duration.",
        )}
      </p>
      {!rows.length && (
        <p className="inc-blank">
          {!r.total && !r.incidents.length
            ? t("区间内暂无检测数据", "No checks in this range")
            : t("没有符合条件的故障", "No matching incidents")}
        </p>
      )}
      {rows.slice(0, limit).map((o, i) => (
        <details className="inc-outage" key={`${o.monitor}-${o.start}-${i}`}>
          <summary>
            <span className={o.recovery ? "pass" : "error"}>
              {o.recovery ? t("已恢复", "Resolved") : t("未恢复", "Unresolved")}
            </span>
            <strong>{names.get(o.monitor)}</strong>
            <span>
              {causeName(o.segments[0].cause)}
              {o.segments.length > 1
                ? t(
                    ` 等 ${o.segments.length} 段`,
                    ` (first of ${o.segments.length} segments)`,
                  )
                : ""}{" "}
              ·{" "}
              {t(
                `${o.failures} 次`,
                `${num(o.failures)} ${o.failures === 1 ? "failure" : "failures"}`,
              )}
            </span>
            <b>
              {t("约 ", "≈ ")}
              {duration(o.seconds)}
            </b>
            <small>
              {o.start < from
                ? t("跨区间 · ", "Started before this range · ")
                : ""}
              {serverDate(o.first)} →{" "}
              {o.recovery === undefined
                ? t("截至区间末未恢复", "Unresolved at end of range")
                : serverDate(o.recovery)}
            </small>
          </summary>
          <div>
            {o.segments.map((s, j) => (
              <p key={j}>
                {serverDate(s.first)} · {causeName(s.cause)} × {num(s.count)}
              </p>
            ))}
            <p>
              {t("最后失败", "Last failure")} · {serverDate(o.last)}
            </p>
          </div>
        </details>
      ))}
      {rows.length > limit && (
        <button
          type="button"
          data-tip={t("继续查看更早的故障", "Show earlier incidents")}
          onClick={() => setLimit(limit + pageSize)}
        >
          {t("加载更多", "Load more")}
        </button>
      )}
    </section>
  );
}

const incidentErrors = new Map([
  [
    "请指定有效的起止时间与 30 或 90 天的热图范围",
    "Select valid start and end times and a heatmap range of 30 or 90 days.",
  ],
  ["监控项不存在", "Monitor not found."],
  ["请求来源无效", "Invalid request origin."],
  ["请求地址无效", "Invalid request URL."],
  ["请登录", "Please sign in."],
  ["只读入口无权执行此操作", "This action requires write access."],
  [
    "数据读取失败，请查看服务日志",
    "Could not load data. Check the server logs.",
  ],
]);

export function Incidents({ config, from, to, refresh }: Props) {
  const [monitor, setMonitor] = useState("");
  const [days, setDays] = useState(30);
  const [result, setResult] = useState<{
    url: string;
    report?: Report;
    error?: string;
  }>();
  const params = new URLSearchParams({
    from: String(from),
    to: String(to),
    days: String(days),
  });
  if (monitor) params.set("monitor", monitor);
  const url = `./api/incidents?${params}`;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const response = await fetch(url, {
          headers: { "X-CandyWatch": "1" },
          signal,
        });
        if (!response.ok) {
          const message = await response.text();
          const reason = english
            ? (incidentErrors.get(message.trim()) ?? message)
            : message;
          throw new Error(`${response.status} · ${reason}`);
        }
        const report: Report = await response.json();
        if (!signal.aborted) setResult({ url, report });
      } catch (error) {
        if (!signal.aborted) setResult({ url, error: String(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [url, refresh, config.revision]);
  const names = new Map(config.monitors.map((m) => [m.id, m.name]));
  const current = result?.url === url ? result : undefined;
  const r = result?.report;
  return (
    <div className="incidents">
      <div className="inc-head">
        <h2>{t("故障与可用性", "Incidents and availability")}</h2>
        <select
          value={monitor}
          aria-label={t("筛选监控项", "Filter by monitor")}
          onChange={(e) => setMonitor(e.target.value)}
        >
          <option value="">{t("全部监控项", "All monitors")}</option>
          {monitor && !names.has(monitor) && (
            <option value={monitor}>
              {t("监控项已移除", "Monitor removed")}
            </option>
          )}
          {config.monitors.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.model}
            </option>
          ))}
        </select>
      </div>
      {!current && (
        <p role="status">
          {t("正在汇总故障与检测记录…", "Summarizing incidents and checks…")}
        </p>
      )}
      {current?.error && (
        <p className="error" role="alert">
          {t("读取失败", "Failed to load incidents")} · {current.error}
        </p>
      )}
      {r && (
        <div className="inc-results" hidden={!current}>
          <section className="panel">
            <div className="inc-head">
              <h2>{t("区间概况", "Range overview")}</h2>
              <small>
                {t("服务器时间", "Server time")} · {serverDate(r.from)}{" "}
                {t("至", "to")} {serverDate(r.to)}
                {t("（不含）", " (exclusive)")}
              </small>
            </div>
            <div className="inc-stats">
              {[
                [t("可用率", "Availability"), availability(r), checks(r.total)],
                [
                  t("故障次数", "Incidents"),
                  num(r.incidents.length),
                  `${num(r.open)} ${t("次未恢复", "unresolved")}`,
                ],
                [
                  t("累计停机", "Total downtime"),
                  duration(r.downtime),
                  t("各监控项累加", "Sum across monitors"),
                ],
                [
                  t("最长停机", "Longest outage"),
                  duration(r.longest),
                  t("区间内单次最长", "Within this range"),
                ],
                [
                  t("平均修复 · MTTR", "Mean time to recovery (MTTR)"),
                  duration(r.mttr),
                  t("已恢复故障全程", "Full duration of resolved incidents"),
                ],
                [
                  t("故障间隔 · MTBF", "Mean time between failures (MTBF)"),
                  duration(r.mtbf),
                  t("恢复至下次故障", "Recovery to next failure"),
                ],
              ].map(([title, value, note]) => (
                <div key={title}>
                  <small>{title}</small>
                  <strong>{value}</strong>
                  <small>{note}</small>
                </div>
              ))}
            </div>
            <p>
              {t(
                "时长均为采样估算，含检测间隙；区间前开始的故障计入，停机按区间裁剪。答错与格式错误计入可用。样本不足的均值显示「—」。",
                "Durations are estimates based on sampled checks and include gaps between checks. Incidents that started earlier are included, but only downtime within the selected range counts. Incorrect answers and format errors count as available. A dash (—) indicates too few samples to calculate an average.",
              )}
            </p>
          </section>
          <Timeline report={r} names={names} from={from} />
          <Analysis report={r} />
          <Heatmaps report={r} days={days} change={setDays} names={names} />
        </div>
      )}
    </div>
  );
}
