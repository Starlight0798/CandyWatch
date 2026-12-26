import { useEffect, useState } from "react";
import { t, english } from "./i18n";
import { currentVersion, questionVersions } from "./question";
import "./storage.css";

type Policy = { auto: boolean; clock: string; keep: number; days: number };
type Bucket = {
  at: number;
  samples: number;
  passed: number;
  wrong: number;
  format: number;
  error: number;
  timeout: number;
  incomplete: number;
  ms: number;
  msCount: number;
  usd: number;
  usdCount: number;
  cny: number;
  cnyCount: number;
  input: number;
  inputCount: number;
  output: number;
  outputCount: number;
  ttft: number;
  ttftCount: number;
  tps: number;
  tpsCount: number;
};
type Snapshot = {
  bytes: number;
  wal: number;
  local: string;
  pending: boolean;
  monitors: { id: string; name: string }[];
  trend: Bucket[];
  copies: { name: string; at: number; bytes: number; auto: boolean }[];
  state: {
    policy: Policy;
    removed: number;
    lastClean: string;
    lastAuto: string;
    failed: boolean;
  };
};

const locale = english ? "en-US" : "zh-CN";
const utcDate = new Intl.DateTimeFormat(locale, {
  dateStyle: "medium",
  timeZone: "UTC",
});
const storageErrors = new Map([
  ["请求来源无效", "Invalid request origin."],
  ["请求地址无效", "Invalid request URL."],
  ["请求格式错误", "Invalid request format."],
  ["查询参数无效", "Invalid query parameters."],
  ["无效的题目版本", "Invalid question version."],
  ["汇总周期无效", "Invalid aggregation interval."],
  ["时间无效", "Invalid time."],
  [
    "请检查时间、份数及原始记录保留天数",
    "Check the maintenance time, number of backups and retention period for raw records.",
  ],
  ["正在维护，请稍后再试", "Maintenance is in progress. Try again later."],
  [
    "数据读取失败，请查看服务日志",
    "Could not read the data. Check the service logs.",
  ],
]);

async function request<T>(suffix: string, init: RequestInit): Promise<T> {
  const res = await fetch("./api/storage" + suffix, {
    ...init,
    cache: "no-store",
    headers: { "X-CandyWatch": "1", "Content-Type": "application/json" },
  });
  if (res.status === 401)
    throw new Error(
      t("登录已过期，请重新登录", "Your session has expired. Sign in again."),
    );
  if (!res.ok) {
    const message = await res.text();
    const translated = storageErrors.get(message.trim());
    throw new Error(english && translated !== undefined ? translated : message);
  }
  return res.json();
}
function size(n: number) {
  return n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KiB`
      : `${(n / 1048576).toFixed(2)} MiB`;
}
function maintenanceDate(day: string) {
  if (day === "") return t("尚未执行", "Never");
  return english ? utcDate.format(new Date(day)) : day;
}
function stamp(b: Bucket, hour: boolean) {
  const date = new Date(b.at * 1000);
  const iso = date.toISOString();
  const day = english ? utcDate.format(date) : iso.slice(0, 10);
  return hour ? `${day} ${iso.slice(11, 16)}` : day;
}
function rate(b: Bucket) {
  return ((100 * b.passed) / b.samples).toFixed(1) + "%";
}
function average(n: number, count: number) {
  return count ? (n / count).toFixed(1) : "—";
}
function total(n: number, count: number, b: Bucket, money = false) {
  return count
    ? (money ? n.toFixed(5) : n.toLocaleString(locale)) +
        (count < b.samples ? " *" : "")
    : "—";
}

function PolicyForm({
  policy,
  busy,
  save,
}: {
  policy: Policy;
  busy: boolean;
  save: (p: Policy) => void;
}) {
  const [auto, setAuto] = useState(policy.auto),
    [clock, setClock] = useState(policy.clock),
    [keep, setKeep] = useState(String(policy.keep)),
    [clean, setClean] = useState(policy.days > 0),
    [days, setDays] = useState(String(policy.days === 0 ? 90 : policy.days));
  return (
    <form
      className="st-policy"
      onSubmit={(e) => {
        e.preventDefault();
        if (
          clean &&
          (policy.days === 0 || Number(days) < policy.days) &&
          !confirm(
            t(
              `确认永久清理超过 ${days} 天且已汇总的原始检测记录？清理后无法查看对应题目及回答。建议先手动备份。`,
              `Permanently delete raw check records older than ${days} days that have already been aggregated? You’ll lose access to the corresponding questions and answers. We recommend making a manual backup first.`,
            ),
          )
        )
          return;
        save({
          auto,
          clock,
          keep: Number(keep),
          days: clean ? Number(days) : 0,
        });
      }}
    >
      <label className="st-check">
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => setAuto(e.target.checked)}
        />
        {t("每日自动备份", "Daily automatic backups")}
      </label>
      <label>
        {t("保留自动备份（份）", "Automatic backups to keep")}
        <input
          type="number"
          min={1}
          max={365}
          required
          value={keep}
          onChange={(e) => setKeep(e.target.value)}
        />
      </label>
      <label className="st-check">
        <input
          type="checkbox"
          checked={clean}
          onChange={(e) => setClean(e.target.checked)}
        />
        {t("清理原始记录", "Delete old raw records")}
      </label>
      <label>
        {t("保留天数（至少 90 天）", "Days to keep (min. 90)")}
        <input
          type="number"
          min={90}
          max={36500}
          disabled={!clean}
          required
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
      </label>
      <label>
        {t("每日维护时间（服务器）", "Daily maintenance (server time)")}
        <input
          type="time"
          required
          value={clock}
          onChange={(e) => setClock(e.target.value)}
        />
      </label>
      <button
        type="submit"
        className="primary"
        data-tip={t(
          "保存备份与原始记录清理策略",
          "Save backup and raw record cleanup settings",
        )}
        disabled={busy}
      >
        {t("保存策略", "Save policy")}
      </button>
      <p>
        {t(
          "两项可单独启用。超过设定时间会补执行，当天先备份再清理。关闭清理将永久保留原始记录。小时、日汇总和各监控最新记录长期保留。",
          "You can enable backups and cleanup independently. Missed tasks run later, with backups before cleanup. With cleanup off, raw records are kept indefinitely. Hourly and daily summaries and the latest record for each monitor are always retained.",
        )}
      </p>
    </form>
  );
}

export function Storage() {
  const [data, setData] = useState<Snapshot>(),
    [hour, setHour] = useState(false),
    [version, setVersion] = useState(currentVersion),
    [monitor, setMonitor] = useState(""),
    [pages, setPages] = useState<number[]>([]),
    [revision, reload] = useState(0),
    [writing, setWriting] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const before = pages.at(-1);
  useEffect(() => {
    const control = new AbortController();
    const q = new URLSearchParams({
      width: hour ? "hour" : "day",
      version,
      monitor,
    });
    if (before !== undefined) q.set("before", String(before));
    setLoading(true);
    setError("");
    request<Snapshot>("?" + q, { signal: control.signal })
      .then((v) => {
        if (!control.signal.aborted) setData(v);
      })
      .catch((e) => {
        if (!control.signal.aborted) setError(String(e));
      })
      .finally(() => {
        if (!control.signal.aborted) setLoading(false);
      });
    return () => control.abort();
  }, [revision, hour, version, monitor, before]);
  async function write(p?: Policy) {
    setWriting(true);
    setMessage("");
    setError("");
    try {
      if (p) await request("", { method: "PUT", body: JSON.stringify(p) });
      else await request("/backup", { method: "POST" });
      setMessage(
        p
          ? t("策略已保存", "Policy saved.")
          : t(
              "本地备份已完成并通过完整性检查",
              "Local backup completed and passed the integrity check.",
            ),
      );
      reload((i) => i + 1);
    } catch (e) {
      setError(String(e));
    } finally {
      setWriting(false);
    }
  }
  const busy = writing || loading;
  return (
    <div className="st-root">
      <div className="st-row">
        <h2>{t("存储管理", "Storage management")}</h2>
        <button
          data-tip={t(
            "重新读取存储状态与汇总数据",
            "Reload storage status and summaries",
          )}
          disabled={busy}
          onClick={() => reload((i) => i + 1)}
        >
          {t("刷新", "Refresh")}
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      {message && <div role="status">{message}</div>}
      {loading && !data && (
        <p>{t("正在读取存储状态…", "Loading storage status…")}</p>
      )}
      {data && (
        <>
          {data.state.failed && (
            <div role="alert">
              {t(
                "最近一次存储维护失败，请检查服务日志和磁盘空间。",
                "The last storage maintenance run failed. Check the service logs and available disk space.",
              )}
            </div>
          )}
          <div className="st-summary">
            <div>
              {t("数据库 + WAL", "Database + WAL")}
              <strong>{size(data.bytes + data.wal)}</strong>
              <small>
                {t("主文件", "Main file")} {size(data.bytes)} · WAL{" "}
                {size(data.wal)}
              </small>
            </div>
            <div>
              {t("本地备份", "Local backups")}
              <strong>
                {data.copies.length}{" "}
                {t("份", data.copies.length === 1 ? "copy" : "copies")} ·{" "}
                {size(data.copies.reduce((sum, c) => sum + c.bytes, 0))}
              </strong>
              <small>
                {t("上次自动备份：", "Last automatic backup: ")}
                {maintenanceDate(data.state.lastAuto)}
              </small>
            </div>
            <div>
              {t("累计清理原始记录", "Total raw records deleted")}
              <strong>
                {data.state.removed.toLocaleString(locale)}
                {t(" 条", "")}
              </strong>
              <small>
                {t("上次清理：", "Last cleanup: ")}
                {maintenanceDate(data.state.lastClean)}
              </small>
            </div>
          </div>
          <div className="st-grid">
            <div className="st-card">
              <div className="st-row">
                <h3>{t("维护策略", "Maintenance policy")}</h3>
                <small>
                  {t("服务器", "Server time:")} {data.local}
                </small>
              </div>
              <PolicyForm
                key={JSON.stringify(data.state.policy)}
                policy={data.state.policy}
                busy={busy}
                save={write}
              />
            </div>
            <div className="st-card">
              <div className="st-row">
                <h3>{t("本地备份", "Local backups")}</h3>
                <button
                  className="primary"
                  data-tip={t(
                    "立即生成一致性快照，手动副本不参与自动轮换",
                    "Create a consistent snapshot now. Manual backups are excluded from automatic rotation.",
                  )}
                  disabled={busy}
                  onClick={() => write()}
                >
                  {t("立即备份", "Back up now")}
                </button>
              </div>
              <p>
                {t(
                  "保存在数据库旁的 .backups 目录。手动副本永久保留。恢复需停服并使用原密钥，详见 docs/STORAGE.md。",
                  "Backups are stored in the .backups directory next to the database. Manual backups are kept indefinitely. To restore, stop the service and use the original key. See docs/STORAGE.md for details.",
                )}
              </p>
              <div className="st-files">
                {data.copies.map((c) => (
                  <div key={c.name}>
                    <div className="st-row">
                      <span>
                        {c.auto ? t("自动", "Automatic") : t("手动", "Manual")}{" "}
                        · {new Date(c.at * 1000).toLocaleString(locale)}
                      </span>
                      <span>{size(c.bytes)}</span>
                    </div>
                    <small>{c.name}</small>
                  </div>
                ))}
                {!data.copies.length && (
                  <p>{t("暂无本地备份", "No local backups yet.")}</p>
                )}
              </div>
            </div>
          </div>
          <div className="st-card">
            <div className="st-row">
              <h3>{t("历史趋势 · UTC", "Historical trends · UTC")}</h3>
              <div className="st-tools">
                <select
                  aria-label={t("题目版本", "Question version")}
                  data-tip={t(
                    "按题目版本查看汇总趋势：V3 为当前版本，V1、V2 为历史版本",
                    "View trends by question version: V3 is current, V1 and V2 are legacy versions",
                  )}
                  value={version}
                  disabled={busy}
                  onChange={(e) => {
                    setVersion(e.target.value);
                    setMonitor("");
                    setPages([]);
                  }}
                >
                  {questionVersions.map((v) => (
                    <option key={v} value={v}>V{v}</option>
                  ))}
                </select>
                <select
                  aria-label={t("监控", "Monitor")}
                  value={monitor}
                  disabled={busy}
                  onChange={(e) => {
                    setMonitor(e.target.value);
                    setPages([]);
                  }}
                >
                  <option value="">{t("全部监控", "All monitors")}</option>
                  {data.monitors.map((m) => (
                    <option value={m.id} key={m.id}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t("汇总周期", "Aggregation interval")}
                  value={hour ? "hour" : "day"}
                  disabled={busy}
                  onChange={(e) => {
                    setHour(e.target.value === "hour");
                    setPages([]);
                  }}
                >
                  <option value="day">{t("按天", "Daily")}</option>
                  <option value="hour">{t("按小时", "Hourly")}</option>
                </select>
              </div>
            </div>
            <p>
              {data.pending
                ? t(
                    "有待汇总记录，请稍后刷新。",
                    "Some records are still awaiting aggregation. Refresh shortly. ",
                  )
                : t("每分钟增量汇总。", "Summaries update every minute. ")}
              {t(
                "仅展示有检测的时段。柱高为通过率，左旧右新。* 表示仅部分样本有数据，— 表示无数据。",
                "Only intervals with checks are shown. Bars show the pass rate, from oldest on the left to newest on the right. An asterisk (*) indicates partial data; a dash (—) means no data.",
              )}
            </p>
            {!loading && !error && data.trend.length > 0 && (
              <>
                <div className="st-chart">
                  {data.trend
                    .slice()
                    .reverse()
                    .map((b) => (
                      <div
                        key={b.at}
                        data-tip={`${stamp(b, hour)} UTC · ${b.passed}/${b.samples} ${t("通过", "passed")} · ${rate(b)}`}
                      >
                        <i style={{ height: rate(b) }} />
                      </div>
                    ))}
                </div>
                <div className="st-row">
                  <small>
                    {stamp(data.trend[data.trend.length - 1], hour)}
                  </small>
                  <small>{stamp(data.trend[0], hour)}</small>
                </div>
                <div className="st-table">
                  <table>
                    <thead>
                      <tr>
                        {[
                          t("时间", "Time"),
                          t("通过率", "Pass rate"),
                          t("通过 / 总数", "Passed / Total"),
                          t("答错", "Wrong answers"),
                          t("格式", "Format errors"),
                          t("超时", "Timeouts"),
                          t("错误", "Errors"),
                          t("未完成", "Incomplete"),
                          t("均耗时 ms", "Avg. latency (ms)"),
                          t("首字 ms", "Avg. TTFT (ms)"),
                          t("均 TPS", "Avg. TPS"),
                          t("输入", "Input tokens"),
                          t("输出", "Output tokens"),
                          t("美元", "USD"),
                          t("人民币", "CNY"),
                        ].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.trend.map((b) => (
                        <tr key={b.at}>
                          <td>{stamp(b, hour)}</td>
                          <td>{rate(b)}</td>
                          <td>
                            {b.passed} / {b.samples}
                          </td>
                          <td>{b.wrong}</td>
                          <td>{b.format}</td>
                          <td>{b.timeout}</td>
                          <td>{b.error}</td>
                          <td>{b.incomplete}</td>
                          <td>{average(b.ms, b.msCount)}</td>
                          <td>{average(b.ttft, b.ttftCount)}</td>
                          <td>{average(b.tps, b.tpsCount)}</td>
                          <td>{total(b.input, b.inputCount, b)}</td>
                          <td>{total(b.output, b.outputCount, b)}</td>
                          <td>{total(b.usd, b.usdCount, b, true)}</td>
                          <td>{total(b.cny, b.cnyCount, b, true)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {!loading && !error && !data.trend.length && (
              <p>
                {t("此时间段暂无汇总数据", "No summary data for this period.")}
              </p>
            )}
            <div className="st-tools">
              <button
                data-tip={t("查看更早的汇总时段", "View older summaries")}
                disabled={busy || data.trend.length < 120 || !!error}
                onClick={() =>
                  setPages([...pages, data.trend[data.trend.length - 1].at])
                }
              >
                {t("更早", "Older")}
              </button>
              <button
                data-tip={t("返回较新的汇总时段", "Return to newer summaries")}
                disabled={busy || !pages.length}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                {t("较新", "Newer")}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
