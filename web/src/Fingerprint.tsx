import { useEffect, useState } from "react";
import { t, english } from "./i18n";
import type { Config, Run, Verdict } from "./types";
import "./fingerprint.css";

type Settings = {
  history: number;
  recent: number;
  consecutive: number;
  external: boolean;
};
type Metric = {
  name: string;
  unit: string;
  base: number | string | null;
  now: number | string | null;
  baseN: number;
  nowN: number;
  change: string;
};
type Page = {
  settings: Settings;
  comparison: {
    samples: number;
    metrics: Metric[] | null;
    clusters: { low: number; high: number; count: number }[] | null;
    multi: boolean;
    streaks: Record<string, number> | null;
  };
  changes: { id: number; at: number; message: string }[];
  rows: Run[];
  more: boolean;
};
type Props = {
  config: Config;
  from: number;
  to: number;
  refresh: number;
  readOnly: boolean;
};
const labels: Record<Verdict, string> = {
  pass: t("正确", "Correct"),
  wrong: t("错误", "Incorrect"),
  format: t("格式错误", "Format error"),
  timeout: t("超时", "Timeout"),
  error: t("请求失败", "Request failed"),
  incomplete: t("未完成", "Incomplete"),
};
const metrics = new Map([
  ["输入", "Input"],
  ["输出", "Output"],
  ["推理", "Reasoning"],
  ["首字延迟", "Time to first token"],
  ["吞吐量", "Throughput"],
  ["缓存命中率", "Cache hit rate"],
  ["严格通过率", "Strict pass rate"],
  ["格式错误率", "Format error rate"],
  ["返回模型", "Returned model"],
  ["系统指纹", "System fingerprint"],
  ["模型版本", "Model version"],
  ["服务等级", "Service tier"],
]);
const directions = new Map([
  ["升高", "increased"],
  ["降低", "decreased"],
  ["变更", "changed"],
]);
const metric = (name: string) => (english ? (metrics.get(name) ?? name) : name);
const multiRoute = t("疑似多路由", "Possible multiple routes");
// Streak keys and timeline entries use the same metric + direction format.
function signals(message: string) {
  if (!english) return message;
  return message
    .split("、")
    .map((signal) => {
      if (signal === "疑似多路由") return multiRoute;
      const direction = directions.get(signal.slice(-2));
      const name = metrics.get(signal.slice(0, -2));
      return name && direction ? `${name} ${direction}` : signal;
    })
    .join(", ");
}
const errors = new Map([
  ["请求来源无效", "Invalid request origin."],
  ["请求地址无效", "Invalid request URL."],
  ["请登录", "Please sign in."],
  ["只读入口无权执行此操作", "This action requires write access."],
  ["请求格式错误", "Invalid request format."],
  [
    "数据读取失败，请查看服务日志",
    "Could not load data. Check the server logs.",
  ],
  [
    "请设置历史 3–300 次、近期 2–100 次、连续异常 1–20 次及通知开关",
    "Set the historical window to 3–300 checks, the recent window to 2–100, and the consecutive threshold to 1–20. Choose whether to send notifications.",
  ],
  ["请选择监控项和时间范围", "Select a monitor and a time range."],
  [
    "请选择有效的起止时间（最多 366 天）",
    "Select a valid time range of up to 366 days.",
  ],
  ["无效游标", "Invalid page cursor."],
]);
const errorText = (text: string) =>
  english ? (errors.get(text.trim()) ?? text) : text;
const locale = t("zh-CN", "en-US");
const time = (at: number) =>
  new Date(at * 1000).toLocaleString(locale, { hour12: false });
const pretty = (v: Metric["base"], unit = "") =>
  typeof v === "number"
    ? v.toLocaleString(locale, { maximumFractionDigits: 2 }) +
      (unit === "%" ? "%" : "")
    : (v ?? "—");
const headers = { "X-CandyWatch": "1" };

function Controls({ s, saved }: { s: Settings; saved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <details className="fp-controls">
      <summary>
        {t(
          `全局检测设置 · 历史 ${s.history} / 近期 ${s.recent} / 连续 ${s.consecutive} · 外部通知${s.external ? "已开启" : "已关闭"}`,
          `Global detection settings · Historical: ${s.history} / Recent: ${s.recent} / Consecutive: ${s.consecutive} · External notifications: ${s.external ? "on" : "off"}`,
        )}
      </summary>
      <form
        onChange={() => setMessage("")}
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          setBusy(true);
          setMessage("");
          try {
            const res = await fetch("./api/fingerprint/settings", {
              method: "PUT",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify({
                history: Number(data.get("history")),
                recent: Number(data.get("recent")),
                consecutive: Number(data.get("consecutive")),
                external: data.has("external"),
              }),
            });
            if (!res.ok) throw Error(errorText(await res.text()));
            setMessage(t("已保存", "Saved"));
            saved();
          } catch (e) {
            setMessage(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {(
          [
            ["history", t("历史窗口", "Historical window"), 3, 300],
            ["recent", t("近期窗口", "Recent window"), 2, 100],
            ["consecutive", t("连续异常", "Consecutive anomalies"), 1, 20],
          ] as const
        ).map(([id, label, min, max]) => (
          <label key={id}>
            {label}
            {t("（次）", " (checks)")}
            <input
              required
              name={id}
              type="number"
              min={min}
              max={max}
              defaultValue={s[id]}
            />
          </label>
        ))}
        <label className="fp-toggle">
          <input name="external" type="checkbox" defaultChecked={s.external} />
          {t(
            "通知各监控项绑定的渠道",
            "Notify each monitor’s configured channels",
          )}
        </label>
        <button
          className="primary"
          disabled={busy}
          data-tip={t(
            "保存全局规则，按新窗口重新计算页面",
            "Save the global rules and recalculate this page using the new windows",
          )}
        >
          {busy ? t("保存中…", "Saving…") : t("保存设置", "Save settings")}
        </button>
        <span role="status">{message}</span>
      </form>
      <p>
        {t(
          "仅在同一变化连续达到阈值时发送一次。通知使用全部保留记录，页面只分析所选时间，修改设置不会补发历史通知。",
          "A notification is sent once when the same change reaches the consecutive threshold. Notifications use all retained records, while this page analyzes only the selected range. Changing settings won’t trigger notifications for past changes.",
        )}
      </p>
    </details>
  );
}

function Metadata({ r }: { r: Run }) {
  const fields: [string, string | number | null | undefined][] = [
    [t("请求模型", "Requested model"), r.model],
    [metric("返回模型"), r.returnedModel],
    [metric("模型版本"), r.modelVersion],
    [metric("系统指纹"), r.systemFingerprint],
    [metric("服务等级"), r.serviceTier],
    [t("结束原因", "Finish reason"), r.finishReason],
    [t("请求 ID", "Request ID"), r.requestId],
    [t("响应 ID", "Response ID"), r.responseId],
    [metric("输入"), r.input],
    [metric("输出"), r.output],
    [metric("推理"), r.reasoning],
    [t("缓存读取", "Cache read"), r.cached],
    [t("缓存写入", "Cache write"), r.cacheWrite],
    [`${metric("首字延迟")} (ms)`, r.ttftMs],
    [`${metric("吞吐量")} (TPS)`, r.tps],
    ["HTTP", r.http],
  ];
  return (
    <details className="fp-run">
      <summary>
        <time>{time(r.at)}</time>
        <strong>{labels[r.status]}</strong>
        <span>
          {r.protocol} ·{" "}
          {r.stream ? t("流式", "Streaming") : t("非流式", "Non-streaming")}
        </span>
        <span>
          {metric("输入")} {pretty(r.input)}
        </span>
        <code>{r.returnedModel || t("未返回模型", "No model returned")}</code>
      </summary>
      <dl>
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value == null || value === "" ? "—" : pretty(value)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Comparison({ page }: { page: Page }) {
  const { comparison: c, settings: s } = page;
  const total = s.history + s.recent;
  const confirmed = Object.entries(c.streaks ?? {}).filter(
    ([, n]) => n >= s.consecutive,
  );
  return (
    <>
      <div className="fp-block">
        <div className="fp-head">
          <h3>{t("滚动基线", "Rolling baseline")}</h3>
          <b className={confirmed.length ? "fp-hot" : ""}>
            {c.samples < total
              ? `${t("积累样本", "Collecting samples")} ${c.samples} / ${total}`
              : confirmed.length
                ? signals(confirmed.map(([name]) => name).join("、"))
                : t("暂无持续变化", "No sustained changes")}
          </b>
        </div>
        <p>
          {t(
            "按本页最新记录回看，仅统计可判分结果。请求模型、推理强度、来源、协议或流式设置变化后重新积累。",
            "The baseline looks back from the latest check on this page and includes only scorable results. Collection restarts when the requested model, reasoning effort, source, protocol, or streaming setting changes.",
          )}
        </p>
        {!c.metrics ? (
          <progress max={total} value={c.samples} />
        ) : (
          <>
            <div className="fp-grid">
              {c.metrics.map((m) => {
                const n = c.streaks?.[m.name + m.change];
                return (
                  <article key={m.name}>
                    <div className="fp-head">
                      <strong>
                        {metric(m.name)}{" "}
                        {m.unit !== "%" &&
                          (english && m.unit === "Token" ? "tokens" : m.unit)}
                      </strong>
                      {n && (
                        <b className={n >= s.consecutive ? "fp-hot" : ""}>
                          {english
                            ? (directions.get(m.change) ?? m.change)
                            : m.change}{" "}
                          {n}/{s.consecutive}
                        </b>
                      )}
                    </div>
                    <div className="fp-values">
                      <span>{pretty(m.base, m.unit)}</span>
                      <span>→</span>
                      <strong>{pretty(m.now, m.unit)}</strong>
                    </div>
                    <small>
                      {t(
                        `历史 ${m.baseN} 次 · 近期 ${m.nowN} 次`,
                        `Historical: ${m.baseN} · Recent: ${m.nowN}`,
                      )}
                    </small>
                  </article>
                );
              })}
            </div>
            <p>
              {t(
                "历史 → 近期 · 数值取中位数，严格通过率与格式错误率按次数计算，标识取过半值。缺失或无多数显示「—」。",
                "Historical → Recent · Numbers show medians. Strict pass and format error rates are based on counts. Identifiers show the majority value. A dash (—) indicates missing data or no majority.",
              )}
            </p>
          </>
        )}
      </div>
      <div className="fp-pair">
        <div className="fp-block">
          <div className="fp-head">
            <h3>{t("输入分布", "Input token distribution")}</h3>
            <b className={c.multi ? "fp-hot" : ""}>
              {c.multi
                ? `${multiRoute} ${c.streaks?.["疑似多路由"] ?? 0}/${s.consecutive}`
                : t("未发现交替簇", "No alternating clusters detected")}
            </b>
          </div>
          <p>
            {t(
              "相近的输入 Token 归为一簇。多个稳定簇在时间上交替出现，可能来自不同上游，也可能与题目长度有关。",
              "Similar input token counts form a cluster. Alternating stable clusters may indicate different upstream providers or differences in question length.",
            )}
          </p>
          {c.clusters?.map((g) => (
            <div className="fp-band" key={g.low}>
              <code>
                {g.low}
                {g.high !== g.low && `–${g.high}`}
              </code>
              <meter min={0} max={c.samples} value={g.count} />
              <span>
                {g.count} {t("次", g.count === 1 ? "check" : "checks")}
              </span>
            </div>
          )) ?? (
            <small>
              {t(
                "稳定簇至少需要 3 次相近的输入。",
                "A stable cluster requires at least 3 similar input token counts.",
              )}
            </small>
          )}
        </div>
        <div className="fp-block">
          <h3>{t("变化时间线", "Change timeline")}</h3>
          <p>
            {t(
              "本页达到连续阈值的变化，按最新时间排列。",
              "Changes on this page that reached the consecutive threshold, newest first.",
            )}
          </p>
          {page.changes.length === 0 ? (
            <small>
              {t("本页暂无已确认的变化", "No confirmed changes on this page")}
            </small>
          ) : (
            <ol>
              {page.changes.map((e) => (
                <li key={e.id}>
                  <time>{time(e.at)}</time>
                  <div>{signals(e.message)}</div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </>
  );
}

export function Fingerprint({ config, from, to, refresh, readOnly }: Props) {
  const [selected, select] = useState("");
  const monitor =
    config.monitors.find((m) => m.id === selected) ?? config.monitors[0];
  const [cursors, setCursors] = useState<number[]>([]);
  const [result, setResult] = useState<{ url: string; page: Page }>();
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  const before = cursors.at(-1);
  const url = monitor
    ? `./api/fingerprint?monitor=${encodeURIComponent(monitor.id)}&from=${from}&to=${to}${before === undefined ? "" : `&before=${before}`}`
    : "";
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const res = await fetch(url, { headers, signal });
        if (!res.ok) throw Error(errorText(await res.text()));
        const page: Page = await res.json();
        if (!signal.aborted) {
          setResult({ url, page });
          setError("");
        }
      } catch (e) {
        if (!signal.aborted) setError(String(e));
      }
    }
    void load();
    return () => controller.abort();
  }, [url, refresh, revision]);
  const page = result?.url === url ? result.page : undefined;
  if (!monitor)
    return (
      <div className="fp-block">
        {readOnly
          ? t("暂无监控项。", "No monitors yet.")
          : t(
              "请先添加监控项，再查看行为指纹。",
              "Add a monitor to view behavioral fingerprints.",
            )}
      </div>
    );
  return (
    <section className="fp">
      <div className="fp-head">
        <h2>{t("行为指纹", "Behavioral fingerprints")}</h2>
        <select
          aria-label={t("监控项", "Monitor")}
          value={monitor.id}
          onChange={(e) => {
            select(e.target.value);
            setCursors([]);
          }}
        >
          {config.monitors.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.model}
            </option>
          ))}
        </select>
      </div>
      {readOnly === false && result && (
        <Controls
          key={JSON.stringify(result.page.settings)}
          s={result.page.settings}
          saved={() => reload((n) => n + 1)}
        />
      )}
      {error ? (
        <div role="alert">
          {error}
          <button
            data-tip={t("重新请求本页数据", "Reload data for this page")}
            onClick={() => reload((n) => n + 1)}
          >
            {t("重试", "Retry")}
          </button>
        </div>
      ) : !page ? (
        <p role="status">
          {t("正在分析检测记录…", "Analyzing check history…")}
        </p>
      ) : (
        <>
          {page.rows.length > 0 ? (
            <Comparison page={page} />
          ) : (
            <p>
              {t(
                "此时间段内没有更多检测记录。",
                "No more checks in this time range.",
              )}
            </p>
          )}
          <div className="fp-block">
            <div className="fp-head">
              <h3>
                {t(
                  `逐次元数据 · 第 ${cursors.length + 1} 页`,
                  `Check metadata · Page ${cursors.length + 1}`,
                )}
              </h3>
              <div className="fp-pages">
                <button
                  data-tip={t(
                    "查看较新的检测和变化",
                    "View newer checks and changes",
                  )}
                  disabled={!before}
                  onClick={() => setCursors(cursors.slice(0, -1))}
                >
                  {t("上一页", "Previous")}
                </button>
                <button
                  data-tip={t(
                    "查看更早的检测和变化",
                    "View older checks and changes",
                  )}
                  disabled={!page.more}
                  onClick={() =>
                    setCursors([...cursors, page.rows[page.rows.length - 1].id])
                  }
                >
                  {t("下一页", "Next")}
                </button>
              </div>
            </div>
            <p>
              {t(
                "展开查看上游返回的公开字段。翻页时，基线与分布同步回到该页末次检测。",
                "Expand a check to see the public fields returned by the upstream provider. Each page shows the baseline and distribution as of its latest check.",
              )}
            </p>
            {page.rows.map((r) => (
              <Metadata key={r.id} r={r} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
