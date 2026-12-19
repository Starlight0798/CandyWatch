import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { t } from "./i18n";
import type { Config, Monitor } from "./types";
import "./diagnostics.css";

export type Variant = {
  protocol: "responses" | "chat";
  stream: boolean;
  effort: Monitor["effort"];
};
type Result = {
  round: number;
  variant: number;
  status: string;
  http: number;
  ms: number;
  input: number | null;
  cached: number | null;
  output: number | null;
  reasoning: number | null;
  cny: number | null;
  upperCny: number | null;
};
type Job = {
  id: string;
  revision: number;
  model: string;
  created: number;
  baseline: Variant;
  status:
    | "running"
    | "completed"
    | "cancelled"
    | "interrupted"
    | "failed"
    | "changed";
  rounds: number;
  variants: Variant[];
  results: Result[];
};
type History = {
  revision: number;
  jobs: Job[];
  unitCny: number | null;
  sampleCount: number;
  upper: boolean;
};
type Props = {
  monitor: Monitor;
  config: Config;
  close: () => void;
  api: <T = void>(path: string, method?: string, body?: unknown) => Promise<T>;
  apply: (variant: Variant, revision: number) => Promise<void>;
};

const locale = t("zh-CN", "en-US");
const amount = new Intl.NumberFormat(locale, { maximumSignificantDigits: 7 });
const money = (value: number) => `¥${amount.format(value)}`;
const unknown = t("未知", "Unknown");
const jobLabels = {
  running: t("诊断中", "Running"),
  completed: t("已完成", "Completed"),
  cancelled: t("已取消", "Cancelled"),
  interrupted: t("已中断", "Interrupted"),
  failed: t("失败", "Failed"),
  changed: t("配置已变更", "Config changed"),
};
const verdicts = new Map([
  ["pass", t("正确", "Pass")],
  ["wrong", t("错误", "Wrong")],
  ["format", t("格式异常", "Format")],
  ["error", t("请求失败", "Error")],
  ["incomplete", t("输出截断", "Incomplete")],
  ["timeout", t("超时", "Timeout")],
  ["cancelled", jobLabels.cancelled],
]);
const effortLabels = {
  "": t("不指定", "Unset"),
  low: t("低", "Low"),
  medium: t("中", "Medium"),
  high: t("高", "High"),
};
const protocolName = (v: Variant) =>
  v.protocol === "responses" ? "Responses" : "Chat";
const mode = (v: Variant) =>
  v.stream ? t("流式", "Stream") : t("非流式", "Non-stream");
const label = (v: Variant) =>
  `${protocolName(v)} · ${mode(v)} · ${effortLabels[v.effort]}`;
const efforts = ["", "low", "medium", "high"] as const;
const combinations = (["responses", "chat"] as const).flatMap((protocol) =>
  [true, false].map((stream) =>
    efforts.map((effort) => ({ protocol, stream, effort })),
  ),
);
const choices = combinations.flat();
const defaults = choices.map(
  (v) =>
    v.effort === "medium" ||
    (v.protocol === "responses" && v.stream && v.effort === "low"),
);
const roundsList = Array.from({ length: 10 }, (_, i) => i + 1);
const pollMs = 2000;

type Selection = { rounds: number; checked: boolean[]; jobId: string | null };
function restore(key: string): Selection {
  const saved = localStorage.getItem(key);
  if (saved === null) return { rounds: 3, checked: defaults, jobId: null };
  const value = JSON.parse(saved);
  if (
    !roundsList.includes(value?.rounds) ||
    !Array.isArray(value.checked) ||
    value.checked.length !== choices.length ||
    !value.checked.every((x: unknown) => typeof x === "boolean") ||
    !(value.jobId === null || typeof value.jobId === "string")
  )
    throw new Error(
      t("保存的诊断选项无效", "Invalid saved diagnostics options"),
    );
  return value;
}

function cost(rows: Result[]) {
  let sum = 0,
    upper = false;
  for (const r of rows) {
    if (r.cny !== null) sum += r.cny;
    else if (r.upperCny !== null) {
      sum += r.upperCny;
      upper = true;
    } else return { value: null, text: unknown };
  }
  return rows.length
    ? { value: sum, text: (upper ? "≤ " : "") + money(sum) }
    : { value: null, text: "—" };
}

function compare(job: Job) {
  const groups = job.variants.map((variant, index) => {
    const rows = job.results
      .filter((r) => r.variant === index)
      .sort((a, b) => a.round - b.round);
    const passed = rows.filter((r) => r.status === "pass").length;
    const measured = rows.filter((r) => r.status !== "cancelled");
    const latency = measured.length
      ? measured.reduce((n, r) => n + r.ms, 0) / measured.length
      : null;
    const reported = rows.filter((r) => r.cached !== null && r.input !== null);
    const input = reported.reduce((n, r) => n + r.input!, 0);
    const cached = reported.reduce((n, r) => n + r.cached!, 0);
    const inputs = rows.flatMap((r) => (r.input === null ? [] : [r.input]));
    const min = Math.min(...inputs),
      max = Math.max(...inputs);
    return {
      variant,
      rows,
      passed,
      latency,
      price: cost(rows),
      cache:
        `${reported.length}/${rows.length}` +
        (input > 0 ? ` · ${((cached / input) * 100).toFixed(1)}%` : ""),
      range: !inputs.length ? "—" : min === max ? String(max) : `${min}–${max}`,
    };
  });
  // Only rank complete, distinct rounds. A partial price is never a cheaper total.
  const eligible = groups.filter(
    ({ rows, passed }) =>
      job.status === "completed" &&
      rows.length === job.rounds &&
      passed === job.rounds &&
      rows.every((r, i) => r.round === i + 1),
  );
  const priced = eligible.filter((g) => g.price.value !== null);
  const best = (priced.length ? priced : eligible).sort((a, b) =>
    a.price.value === b.price.value
      ? a.latency! - b.latency!
      : a.price.value! - b.price.value!,
  )[0];
  return { groups, best };
}

function Comparison({
  job,
  config,
  monitor,
  disabled,
  onApply,
}: {
  job: Job;
  config: Config;
  monitor: Monitor;
  disabled: boolean;
  onApply: (v: Variant) => void;
}) {
  const { groups, best } = compare(job);
  const connection = config.connections.find(
    (c) => c.id === monitor.connection,
  )!;
  const stale = job.revision !== config.revision || job.model !== monitor.model;
  const identical =
    best &&
    (monitor.protocol === "" ? connection.protocol : monitor.protocol) ===
      best.variant.protocol &&
    (monitor.stream ?? connection.stream) === best.variant.stream &&
    monitor.effort === best.variant.effort;
  const threshold = monitor.inputThreshold;
  const high = (r: Result) =>
    threshold !== null && r.input !== null && r.input > threshold;
  const spreads = roundsList.slice(0, job.rounds).map((round) => {
    const inputs = job.results.flatMap((r) =>
      r.round === round && r.input !== null && r.input > 0 ? [r.input] : [],
    );
    const min = Math.min(...inputs),
      max = Math.max(...inputs);
    return max > min ? { max, ratio: (max / min).toFixed(2) } : null;
  });
  return (
    <section
      className="dg-stack"
      aria-label={t("诊断结果", "Diagnostic results")}
    >
      <div>
        <div className="dg-line">
          <h3>
            {jobLabels[job.status]} · {job.model}
          </h3>
          <strong>
            {t("合计", "Total")} {cost(job.results).text}
          </strong>
        </div>
        <p>
          {t("诊断时配置", "Baseline")} · {label(job.baseline)} · {job.rounds}{" "}
          {t("轮", "rounds")} · r{job.revision}
        </p>
      </div>
      {best ? (
        <div className="dg-pick dg-line">
          <div>
            <strong>
              <CheckCircle2 size={16} /> {t("推荐", "Recommended")} ·{" "}
              {label(best.variant)}
            </strong>
            <p>
              {best.price.value === null
                ? t(
                    "全对组合均缺少完整价格，按平均延迟最低推荐。",
                    "No fully correct option has complete pricing. Lowest mean latency wins.",
                  )
                : t(
                    "仅比较全对且费用完整的组合。总费用最低（含上限），同价选平均延迟更低的。",
                    "Among fully correct, fully priced options, lowest total wins (including upper bounds). Mean latency breaks ties.",
                  )}
            </p>
            {stale && !identical ? (
              <small>
                {t(
                  "监控、模型或配置已变更，请重新诊断。",
                  "Monitor, model or config changed. Run again to apply.",
                )}
              </small>
            ) : (
              identical && <small>{t("已是当前配置", "Already in use")}</small>
            )}
          </div>
          {!stale && !identical && (
            <button
              disabled={disabled}
              onClick={() => {
                if (
                  window.confirm(
                    t(
                      `确认更改「${monitor.name}」的协议、流式与推理强度？保存后会中止其他正在运行的诊断。`,
                      `Change protocol, streaming and reasoning effort for “${monitor.name}”? Saving stops other active diagnostics.`,
                    ) +
                      `\n${job.model}\n${label(job.baseline)} → ${label(best.variant)}`,
                  )
                )
                  onApply(best.variant);
              }}
            >
              {t("应用推荐", "Apply recommendation")}
            </button>
          )}
        </div>
      ) : (
        job.status !== "running" && (
          <p>
            {t(
              "仅推荐已完成且每轮均正确的组合。本次无符合条件的组合。",
              "No recommendation. A completed job and a pass in every round are required.",
            )}
          </p>
        )
      )}
      <div className="dg-results">
        {groups.map((g, index) => (
          <details key={index} data-best={g === best}>
            <summary>
              <span className="dg-name">
                <ChevronDown size={16} />
                {label(g.variant)}
              </span>
              <span className="dg-stats">
                <span>
                  <small>{t("正确 / 轮次", "Pass / rounds")}</small>
                  {g.passed}/{job.rounds}
                </span>
                <span>
                  <small>{t("平均延迟", "Mean latency")}</small>
                  {g.latency === null ? "—" : `${Math.round(g.latency)} ms`}
                </span>
                <span>
                  <small>{t("缓存上报 · 占比", "Cache reports · share")}</small>
                  {g.rows.length ? g.cache : "—"}
                </span>
                <span className={g.rows.some(high) ? "dg-warn" : ""}>
                  <small>{t("输入范围", "Input range")}</small>
                  {g.range}
                  {g.rows.some(high) && " ↑"}
                </span>
                <span>
                  <small>{t("费用", "Cost")}</small>
                  {g.price.text}
                </span>
              </span>
            </summary>
            {g.rows.length ? (
              <div
                className="dg-table"
                tabIndex={0}
                role="region"
                aria-label={label(g.variant)}
              >
                <table aria-label={t("逐轮详情", "Round details")}>
                  <thead>
                    <tr>
                      {[
                        t("轮", "Round"),
                        t("结果", "Result"),
                        "HTTP",
                        "ms",
                        t("输入", "Input"),
                        t("缓存", "Cached"),
                        t("输出", "Output"),
                        t("推理", "Reasoning"),
                        t("费用", "Cost"),
                      ].map((h) => (
                        <th scope="col" key={h}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map((r) => {
                      const spread = spreads[r.round - 1];
                      return (
                        <tr key={r.round}>
                          <th scope="row">{r.round}</th>
                          <td
                            className={
                              r.status === "pass" ? "dg-pass" : "dg-warn"
                            }
                          >
                            {verdicts.get(r.status) ?? r.status}
                          </td>
                          <td>{r.http === 0 ? "—" : r.http}</td>
                          <td>{r.ms}</td>
                          <td className={high(r) ? "dg-warn" : ""}>
                            {r.input ?? "—"}
                            {high(r) && " ↑"}
                            {spread && r.input === spread.max && (
                              <b className="dg-warn"> · {spread.ratio}×</b>
                            )}
                          </td>
                          <td>{r.cached ?? "—"}</td>
                          <td>{r.output ?? "—"}</td>
                          <td>{r.reasoning ?? "—"}</td>
                          <td>{cost([r]).text}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>{t("暂无结果", "No results yet")}</p>
            )}
          </details>
        ))}
      </div>
      <small>
        {t(
          "展开查看逐轮详情。≤ 为费用上限。缓存显示上报次数 / 结果数及已上报输入中的缓存占比。× 标记同轮最大输入相对最小正值的倍数。",
          "Expand for each round. ≤ means upper bound. Cache shows reports/results and cached share of reported input. × compares the largest input to the smallest positive input in that round.",
        )}
        {threshold !== null &&
          t(
            ` ↑ 超过当前输入阈值 ${threshold}。`,
            ` ↑ Above the current input threshold of ${threshold}.`,
          )}
      </small>
    </section>
  );
}

export function Diagnostics(props: Props) {
  return <DiagnosticsDialog key={props.monitor.id} {...props} />;
}

function DiagnosticsDialog({ monitor, config, close, api, apply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const path = "diagnostics/" + monitor.id;
  const storageKey = `candywatch.diagnostics.${monitor.id}`;
  const [selection, select] = useState(() => restore(storageKey));
  const { rounds, checked, jobId } = selection;
  const variants = choices.filter((_, i) => checked[i]);
  const count = rounds * variants.length;
  const [data, setData] = useState<History>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [refresh, reload] = useState(0);
  const [applied, setApplied] = useState<Job>();
  const running = data?.jobs.find((j) => j.status === "running");
  const job =
    jobId === "" && !running
      ? undefined
      : (data?.jobs.find((j) => j.id === jobId) ?? running ?? data?.jobs[0]);
  const blocked =
    busy || !!loadError || !!running || data?.revision !== config.revision;

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(selection));
  }, [storageKey, selection]);
  useEffect(() => {
    if (busy) return;
    let stopped = false;
    let polling = !!running;
    let timer: number;
    async function load() {
      try {
        const history: History = await api(path);
        if (stopped) return;
        polling = history.jobs.some((j) => j.status === "running");
        setData(history);
        setLoadError("");
      } catch (e) {
        if (stopped) return;
        setLoadError(String(e));
      }
      if (polling) timer = window.setTimeout(load, pollMs);
    }
    load();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [api, path, config.revision, busy, refresh]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      reload((n) => n + 1);
    }
  }
  function start() {
    if (blocked || !count || !data) return;
    act(async () => {
      const created: Job = await api(path, "POST", {
        revision: config.revision,
        rounds,
        variants,
      });
      setData({ ...data, jobs: [created, ...data.jobs] });
      select({ ...selection, jobId: created.id });
    });
  }
  return (
    <dialog
      ref={dialog}
      className="dg-dialog"
      aria-labelledby="dg-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="dg-line">
        <span className="dg-icon">
          <FlaskConical size={19} />
        </span>
        <div>
          <h2 id="dg-title">{t("渠道诊断", "Channel diagnostics")}</h2>
          <small>
            {monitor.name} · {monitor.model}
          </small>
        </div>
        <button aria-label={t("关闭", "Close")} onClick={close}>
          <X size={19} />
        </button>
      </header>
      <div className="dg-body dg-stack">
        {(loadError || error) && (
          <div className="dg-error dg-line" role="alert">
            <div>
              {error && <div>{error}</div>}
              {loadError && (
                <div>
                  {t("读取失败", "Load failed")} · {loadError}
                </div>
              )}
            </div>
            {loadError && (
              <button onClick={() => reload(refresh + 1)}>
                {t("重试", "Retry")}
              </button>
            )}
          </div>
        )}
        {!data && !loadError && (
          <p role="status">{t("读取诊断记录…", "Loading diagnostics…")}</p>
        )}
        {running && (
          <div className="dg-progress dg-line">
            <div>
              <strong role="status">
                {jobLabels.running} · {running.results.length} /{" "}
                {running.rounds * running.variants.length}
              </strong>
              <progress
                aria-label={t("诊断进度", "Diagnostic progress")}
                value={running.results.length}
                max={running.rounds * running.variants.length}
              />
              <small>
                {t(
                  "关闭窗口后诊断仍会继续。",
                  "Diagnostics continue after closing this window.",
                )}
              </small>
            </div>
            <button
              disabled={busy}
              onClick={() =>
                act(() => api(path + "/cancel", "POST", { id: running.id }))
              }
            >
              {t("取消诊断", "Cancel run")}
            </button>
          </div>
        )}
        {data && data.jobs.length > 0 && (
          <div className="dg-line dg-history">
            <label>
              {t("历史记录", "History")}
              <select
                value={job ? job.id : ""}
                disabled={busy}
                onChange={(e) => {
                  select({ ...selection, jobId: e.target.value });
                  setError("");
                }}
              >
                {!job && (
                  <option value="" disabled>
                    {t("选择诊断记录", "Select a run")}
                  </option>
                )}
                {data.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {new Date(j.created * 1000).toLocaleString(locale)} ·{" "}
                    {jobLabels[j.status]} · {j.model}
                  </option>
                ))}
              </select>
            </label>
            {job && !running && (
              <button
                disabled={busy}
                onClick={() => {
                  select({ ...selection, jobId: "" });
                  setError("");
                }}
              >
                {t("新建诊断", "New run")}
              </button>
            )}
          </div>
        )}
        {job && applied?.id === job.id && (
          <strong role="status" className="dg-pass">
            {t("推荐配置已应用", "Recommendation applied")}
          </strong>
        )}
        {job ? (
          <Comparison
            key={job.id}
            job={job}
            monitor={monitor}
            config={config}
            disabled={blocked || applied?.revision === job.revision}
            onApply={(variant) =>
              act(async () => {
                await apply(variant, job.revision);
                setApplied(job);
              })
            }
          />
        ) : (
          data && (
            <>
              <div className="dg-line">
                <h3>
                  {t("选择组合", "Combinations")} · {variants.length}/
                  {choices.length}
                </h3>
                <button
                  disabled={busy}
                  onClick={() =>
                    select({ ...selection, checked: defaults, rounds: 3 })
                  }
                >
                  <RotateCcw size={14} />
                  {t("恢复默认", "Reset")}
                </button>
                <label>
                  {t("轮次", "Rounds")}
                  <select
                    value={rounds}
                    disabled={busy}
                    onChange={(e) =>
                      select({ ...selection, rounds: Number(e.target.value) })
                    }
                  >
                    {roundsList.map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </div>
              <fieldset
                className="dg-matrix"
                disabled={busy}
                aria-label={t(
                  "协议、流式与推理强度",
                  "Protocol, streaming and reasoning effort",
                )}
              >
                <div className="dg-row">
                  <span>{t("推理强度", "Effort")}</span>
                  {efforts.map((e) => (
                    <span key={e}>{effortLabels[e]}</span>
                  ))}
                </div>
                {combinations.map((row, i) => (
                  <div className="dg-row" key={i}>
                    <div>
                      <strong>{protocolName(row[0])}</strong>{" "}
                      <small>{mode(row[0])}</small>
                    </div>
                    {row.map((v, j) => {
                      const index = i * efforts.length + j;
                      return (
                        <label key={v.effort}>
                          <input
                            type="checkbox"
                            aria-label={label(v)}
                            checked={checked[index]}
                            onChange={() =>
                              select({
                                ...selection,
                                checked: checked.map((on, k) =>
                                  k === index ? !on : on,
                                ),
                              })
                            }
                          />
                        </label>
                      );
                    })}
                  </div>
                ))}
              </fieldset>
              <div className="dg-preflight dg-stack">
                <div role="status">
                  <h3>
                    {t(`${count} 次付费请求`, `${count} paid requests`)} ·{" "}
                    {data.unitCny === null
                      ? t("暂无估价", "Estimate unavailable")
                      : t(
                          `预计 ${money(count * data.unitCny)}`,
                          `Est. ${money(count * data.unitCny)}`,
                        )}
                  </h3>
                  {data.unitCny !== null && (
                    <p>
                      {t(
                        `按当前监控 ${data.sampleCount} 个样本均价 ${money(data.unitCny)} 估算`,
                        `Based on ${data.sampleCount} monitor samples averaging ${money(data.unitCny)}`,
                      )}
                      {data.upper &&
                        t("（含费用上限）", " (includes upper bounds)")}
                    </p>
                  )}
                </div>
                <div className="dg-line">
                  <p>
                    {t(
                      "诊断单独计费，不受监控预算和次数上限约束。关闭窗口不会停止诊断。",
                      "Diagnostics incur separate charges outside monitor budgets and run limits. Closing this window won’t stop the run.",
                    )}
                  </p>
                  <button
                    className="primary"
                    disabled={blocked || !count}
                    onClick={start}
                  >
                    <Play size={15} />
                    {t("开始付费诊断", "Start paid run")}
                  </button>
                </div>
              </div>
            </>
          )
        )}
      </div>
    </dialog>
  );
}
