import { useState, useEffect, useMemo } from "react";
import { t, english } from "./i18n";
import { CalendarRange, GitCommitHorizontal, ChevronDown } from "lucide-react";
import type { EventRow, TimeSpan } from "./types";
import "./window.css";

const periods = {
  quarter: t("近 15 分钟", "Last 15 minutes"),
  hour: t("近 1 小时", "Last hour"),
  day: t("近 24 小时", "Last 24 hours"),
  today: t("今天", "Today"),
  yesterday: t("昨天", "Yesterday"),
  week: t("近 7 天", "Last 7 days"),
  month: t("近 30 天", "Last 30 days"),
  custom: t("自定义", "Custom"),
};
type Choice = keyof typeof periods;
export type Selection =
  | { kind: Exclude<Choice, "custom"> }
  | { kind: "custom"; from: number; to: number };
function compute(range: Selection, now: number) {
  const label = periods[range.kind];
  if (range.kind === "custom") return { ...range, label };
  const to = now + 1;
  if (range.kind === "today" || range.kind === "yesterday") {
    const d = new Date(now * 1000);
    const start = d.setHours(0, 0, 0, 0) / 1000;
    return range.kind === "today"
      ? { from: start, to, label }
      : { from: d.setDate(d.getDate() - 1) / 1000, to: start, label };
  }
  return {
    from:
      to -
      { quarter: 900, hour: 3600, day: 86400, week: 604800, month: 2592000 }[
        range.kind
      ],
    to,
    label,
  };
}
export function readRange(params: URLSearchParams): Selection {
  const kind = params.get("range");
  if (kind === "custom") {
    const from = Number(params.get("from")),
      to = Number(params.get("to"));
    if (
      Number.isSafeInteger(from) &&
      Number.isSafeInteger(to) &&
      from >= 0 &&
      to > from &&
      to - from <= 366 * 86400 &&
      to <= 253402300799
    )
      return { kind, from, to };
  } else if (kind && Object.hasOwn(periods, kind)) {
    return { kind: kind as Exclude<Choice, "custom"> };
  }
  return { kind: "week" };
}
export function useWindow(version: string, reload: number) {
  const [selection, set] = useState<Selection>(() =>
    readRange(new URLSearchParams(location.search)),
  );
  const [tick, clock] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) clock((n) => n + 1);
    }, 60000);
    return () => clearInterval(timer);
  }, []);
  const bounds = useMemo(
    () => compute(selection, Math.floor(Date.now() / 1000)),
    [selection, version, reload, tick],
  );
  return { selection, set, bounds };
}
const locale = t("zh-CN", "en-US");
const stamp = (at: number) =>
  new Date(at * 1000).toLocaleString(locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
function local(t: number) {
  const d = new Date(t * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export function RangeBar({
  selection,
  set,
  bounds,
  children,
}: ReturnType<typeof useWindow> & { children?: React.ReactNode }) {
  const [editing, edit] = useState(false);
  const [error, fail] = useState("");
  return (
    <div className="cw-range">
      <CalendarRange size={16} />
      <select
        aria-label={t("全局时间范围", "Global time range")}
        data-tip={t(
          "同步筛选统计、图表和记录，实时状态与今日预算不变",
          "Filter statistics, charts, and records together without affecting live status or today’s budget",
        )}
        value={editing ? "custom" : selection.kind}
        onChange={(e) => {
          const kind = e.target.value as Choice;
          fail("");
          edit(kind === "custom");
          if (kind !== "custom") set({ kind });
        }}
      >
        {Object.entries(periods).map(([key, v]) => (
          <option key={key} value={key}>
            {v}
          </option>
        ))}
      </select>
      {children}
      {!editing && (
        <>
          <small
            data-tip={t(
              "按浏览器本地时间筛选，结束时刻不包含在内",
              "Uses your browser’s local time. The end time is excluded.",
            )}
          >
            {stamp(bounds.from)} — {stamp(bounds.to)}
          </small>
          {selection.kind === "custom" && (
            <button
              data-tip={t(
                "修改起止日期和时间",
                "Edit the start and end dates and times",
              )}
              onClick={() => edit(true)}
            >
              {t("修改", "Edit")}
            </button>
          )}
        </>
      )}
      {editing && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const from = Date.parse(String(data.get("start"))) / 1000,
              to = Date.parse(String(data.get("end"))) / 1000;
            if (!(from >= 0 && to > from && to - from <= 366 * 86400)) {
              fail(
                t(
                  "结束时间须晚于开始时间，跨度不超过 366 天",
                  "The end time must be after the start time and no more than 366 days later.",
                ),
              );
              return;
            }
            set({ kind: "custom", from, to });
            edit(false);
            fail("");
          }}
        >
          <input
            name="start"
            type="datetime-local"
            aria-label={t("开始时间", "Start time")}
            defaultValue={local(bounds.from)}
            required
          />
          <input
            name="end"
            type="datetime-local"
            aria-label={t("结束时间（不含）", "End time (exclusive)")}
            defaultValue={local(bounds.to)}
            required
          />
          <button
            className="primary"
            data-tip={t(
              "应用选定时间段，结束时刻不计入",
              "Apply the selected range, excluding the end time",
            )}
          >
            {t("应用", "Apply")}
          </button>
          <button
            type="button"
            data-tip={t("保留原有时段", "Keep the current time range")}
            onClick={() => {
              edit(false);
              fail("");
            }}
          >
            {t("取消", "Cancel")}
          </button>
          {error && (
            <span role="alert" className="wrong">
              {error}
            </span>
          )}
        </form>
      )}
      <small>
        {t(
          "本地时间 · 实时状态与预算不随筛选变化",
          "Local time · Filters don’t affect live status or budgets",
        )}
      </small>
    </div>
  );
}
interface Change {
  id: number;
  at: number;
  monitor: string;
  label: string;
  detail: { field: string; before: string; after: string }[];
}
export interface AuditData {
  changes: Change[];
  version: string;
  events: EventRow[];
}
type Summary = {
  n: number;
  valid: number;
  pass: number;
  after: number;
  ms: number;
  cny: number | null;
};
const changeErrors = new Map([
  ["无效变更编号", "Invalid change ID."],
  ["请求来源无效", "Invalid request origin."],
  ["请求地址无效", "Invalid request URL."],
  ["请登录", "Please sign in."],
  [
    "数据读取失败，请查看服务日志",
    "Could not load data. Check the server logs.",
  ],
]);
function Diff({ id }: { id: number }) {
  const [rows, display] = useState<Summary[]>();
  const [error, fail] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    fetch(`./api/changes/${id}`, {
      headers: { "X-CandyWatch": "1" },
      signal: ctl.signal,
    })
      .then(async (r) => {
        if (!r.ok) {
          const message = await r.text();
          throw Error(
            english ? (changeErrors.get(message.trim()) ?? message) : message,
          );
        }
        display(await r.json());
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(String(e));
      });
    return () => ctl.abort();
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <p>{t("读取中…", "Loading…")}</p>;
  return (
    <>
      <div className="cw-audit-rows">
        {[
          t("变更前 24 小时", "24 hours before"),
          t("变更后 24 小时", "24 hours after"),
        ].map((label, i) => {
          const row = rows.find((x) => x.after === i);
          return (
            <div key={label}>
              <b>{label}</b>
              {row ? (
                <>
                  <span>
                    {t("样本", "Samples")} {row.n}
                  </span>
                  <span>
                    {t("可用", "Availability")}{" "}
                    {((100 * row.valid) / row.n).toFixed(1)}%
                  </span>
                  <span>
                    {t("正确", "Accuracy")}{" "}
                    {row.valid
                      ? ((100 * row.pass) / row.valid).toFixed(1) + "%"
                      : "—"}
                  </span>
                  <span>
                    {t("平均", "Avg. latency")} {row.ms.toFixed(0)} ms
                  </span>
                  <span>
                    {t("单次", "Cost per check:")}{" "}
                    {row.cny === null
                      ? t("费用不全", "incomplete data")
                      : `¥${row.cny.toFixed(6)}`}
                  </span>
                </>
              ) : (
                <span>{t("暂无样本", "No samples")}</span>
              )}
            </div>
          );
        })}
      </div>
      <small>
        {t(
          "按变更提交时已入库的记录分界。只统计现有原始记录，可能包含邻近变更。",
          "The cutoff is the last record stored when the change was saved. Only retained raw records are included, so nearby changes may also affect the comparison.",
        )}
      </small>
    </>
  );
}
const auditFields = new Map([
  ["监控", "Monitor"],
  ["分组", "Group"],
  ["模型", "Model"],
  ["协议", "Protocol"],
  ["流式", "Streaming"],
  ["推理强度", "Reasoning effort"],
  ["输出限制", "Output limit"],
  ["间隔 (秒)", "Interval (s)"],
  [
    "缓存用量缺失时按未缓存估算",
    "Assume uncached input when cache usage is missing",
  ],
  ["分时时段", "Scheduled interval"],
  ["超时 (秒)", "Timeout (s)"],
  ["启用监控", "Monitor enabled"],
  ["启用分组", "Group enabled"],
  ["启用供应商", "Provider enabled"],
  ["倍率", "Multiplier"],
  ["充值人民币", "Amount paid (CNY)"],
  ["到账额度", "Credits received"],
  ["价格引用", "Price reference"],
  ["退避", "Backoff factor"],
  ["次数上限", "Check limit"],
  ["预算", "Budget"],
  ["预算单位", "Budget unit"],
  ["输入阈值", "Input threshold"],
  ["同轮阈值", "Same-round threshold"],
  ["漂移阈值", "Drift threshold"],
  ["连续 / 窗口 / 失败 / 恢复", "Consecutive / Window / Failures / Recovery"],
  ["输入 / 缓存 / 输出单价", "Unit prices: input / cached / output"],
  ["创建监控", "Monitor created"],
  ["删除监控", "Monitor deleted"],
  ["接入配置", "Connection settings"],
  ["运行版本", "Running version"],
]);
const auditField = (field: string) =>
  english ? (auditFields.get(field) ?? field) : field;
const auditLabel = (change: Change) =>
  !change.monitor && change.label === "系统版本"
    ? t("系统版本", "System version")
    : change.label;
function auditValue(field: string, value: string) {
  if (!english || !auditFields.has(field)) return value;
  // Translate server-generated states only, never monitor names or model IDs.
  switch (field) {
    case "流式":
    case "启用监控":
    case "启用分组":
    case "启用供应商":
      return value === "开启" ? "On" : value === "关闭" ? "Off" : value;
    case "接入配置":
      return value === "已隐藏"
        ? "Hidden"
        : value === "已更新"
          ? "Updated"
          : value;
    case "推理强度":
    case "价格引用":
    case "预算单位":
      return value === "未指定" ? "Unspecified" : value;
    case "监控":
    case "分组":
    case "模型":
    case "协议":
    case "创建监控":
    case "删除监控":
    case "运行版本":
      return value;
    default:
      return value === "未设置" ? "Not set" : value;
  }
}
export function Audit({ data }: { data: AuditData }) {
  const [filter, choose] = useState("");
  const [id, expand] = useState<number>();
  const names = new Map(
    data.changes.filter((x) => x.monitor).map((x) => [x.monitor, x.label]),
  );
  const list = data.changes.filter(
    (x) => !filter || x.monitor === filter || !x.monitor,
  );
  return (
    <section className="panel cw-audit">
      <div className="line">
        <h2>{t("变更时间线", "Change history")}</h2>
        <select
          value={filter}
          data-tip={t(
            "按监控筛选，保留版本变更",
            "Filter by monitor while keeping version changes visible",
          )}
          aria-label={t("筛选变更", "Filter changes")}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{t("全部监控", "All monitors")}</option>
          {[...names].map(([key, v]) => (
            <option key={key} value={key}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <p>
        {t("当前版本", "Current version:")}{" "}
        {data.version
          ? data.version.slice(0, 10)
          : t("未嵌入 Git 版本", "No Git revision embedded")}{" "}
        {t(
          "· 自启用审计后开始记录。展开任意变更查看前后表现。",
          "· History starts when auditing is enabled. Expand a change to compare performance before and after.",
        )}
      </p>
      {list.length === 0 && (
        <p className="empty">
          {t("所选时间段没有变更", "No changes in the selected time range")}
        </p>
      )}
      {list.map((x) => (
        <article key={x.id}>
          <button
            data-tip={t(
              "展开或收起变更前后对比",
              "Show or hide the before-and-after comparison",
            )}
            aria-expanded={id === x.id}
            onClick={() => expand(id === x.id ? undefined : x.id)}
          >
            <GitCommitHorizontal size={18} />
            <b>{auditLabel(x)}</b>
            <small>{new Date(x.at * 1000).toLocaleString(locale)}</small>
            <ChevronDown size={15} />
          </button>
          {x.detail.map((d) => (
            <div key={d.field} className="cw-field">
              <small>{auditField(d.field)}</small>
              <span>
                {d.before && <>{auditValue(d.field, d.before)} → </>}
                <strong>{auditValue(d.field, d.after)}</strong>
              </span>
            </div>
          ))}
          {id === x.id && <Diff id={id} />}
        </article>
      ))}
    </section>
  );
}
export function marks(
  data: AuditData | undefined,
  monitor: string,
): TimeSpan["marks"] {
  return data
    ? data.changes
        .filter((x) => !monitor || !x.monitor || monitor === x.monitor)
        .map((x) => ({
          at: x.at,
          label: `${auditLabel(x)} · ${x.detail.map((d) => auditField(d.field)).join(" / ")}`,
        }))
    : [];
}
