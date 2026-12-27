import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { t, english } from "./i18n";
import { useCurrency } from "./pricing";
import type { Config, Currency, Monitor } from "./types";
import { dailyRequests } from "./schedule";
import "./billing.css";

const periods = {
  today: t("今天", "Today"),
  yesterday: t("昨天", "Yesterday"),
  week: t("本周", "This week"),
  month: t("本月", "This month"),
  "30d": t("近 30 天", "Last 30 days"),
};
const dimensions = {
  provider: t("供应商", "Provider"),
  group: t("分组", "Group"),
  model: t("模型", "Model"),
  line: t("线路", "Route"),
};
const columns = {
  perCall: t("每次调用", "Per call"),
  perPass: t("每次通过", "Per pass"),
  pass: t("通过 / 调用", "Passes / calls"),
  known: t("已计价 / 总上限", "Priced / upper bound"),
  coverage: t("完整率", "Coverage"),
  multiplier: t("分组倍率", "Group multiplier"),
  input: t("平均输入", "Avg. input"),
  extraInput: t("额外输入 / 样本", "Extra input / sample"),
  extra: t("额外费用 / 样本", "Extra cost / sample"),
};
const sorts = {
  perCall: t("价格 · 每次调用", "Price · Cost per call"),
  perPass: t("性价比 · 每次通过", "Value · Cost per pass"),
  extra: t("额外输入费用 / 样本", "Extra input cost / sample"),
};
type Period = keyof typeof periods;
type Dimension = keyof typeof dimensions;
type Sort = keyof typeof sorts;
type Props = {
  config: Config;
  generation: number;
  save: (config: Config) => Promise<void>;
  refresh: () => void;
};

type Charges = {
  known: number;
  estimated: number;
  upper: number;
  cost: number;
  cny: number;
  upperCost: number;
  upperCny: number;
};
type Row = Totals & {
  id: string;
  name: string;
  provider: string;
  group: string;
  model: string;
  multiplier: number;
  interval: number;
  schedule?: Monitor["schedule"];
  enabled: boolean;
  forecast?: { count: number; estimated: number; USD: number; CNY: number };
};
type Totals = Charges & {
  n: number;
  pass: number;
  backfilled: number;
  saved: number;
  savedCny: number;
  savedN: number;
  input: number;
  inputN: number;
  extra: number;
  extraCny: number;
  extraTokens: number;
  peerN: number;
  extraN: number;
};
type Report = {
  period: string;
  start: number;
  end: number;
  rows: Row[];
  version: number;
  forecastSamples: number;
};
type Filters = {
  provider: string;
  group: string;
  model: string;
  from: number;
  to: number;
};
type Result = Charges & { skipped: number; token: string };

const monthDays = 30;
const locale = english ? "en-US" : "zh-CN";
const count = new Intl.NumberFormat(locale).format;
const amount = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 8,
});
const stamp = (s: number) => new Date(s * 1000).toLocaleString(locale);
const average = (sum: number, n: number) => (n ? sum / n : null);
const percent = (v: number, n: number) =>
  n ? `${((100 * v) / n).toFixed(1)}%` : "—";
const validCount = (v: number) => Number.isSafeInteger(v) && v >= 0;

function useMoney() {
  const currency = useCurrency();
  const symbol = currency === "CNY" ? "¥" : "$";
  function money(v: number | null) {
    if (v === null) return "—";
    if (v > 0 && v < 1e-8) return `<${symbol}0.00000001`;
    return symbol + amount.format(v);
  }
  return { currency, money };
}

async function request(path: string, init: RequestInit) {
  const response = await fetch(`./api/billing${path}`, {
    ...init,
    cache: "no-store",
    headers: { "X-CandyWatch": "1", "Content-Type": "application/json" },
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `${t("费用请求失败", "Billing request failed")} (${response.status}) ${message}`,
    );
  }
  return response.json();
}

function estimateNote(n: number) {
  return n > 0 ? (
    <small>
      {t(
        `含 ${count(n)} 次按未缓存估算`,
        `Includes ${count(n)} estimated as uncached`,
      )}
    </small>
  ) : null;
}

function validCharges(c: Charges) {
  return (
    validCount(c.estimated) &&
    c.estimated <= c.known &&
    validCount(c.known) &&
    validCount(c.upper) &&
    [c.cost, c.cny, c.upperCost, c.upperCny].every(Number.isFinite)
  );
}

function validRow(r: Row) {
  return (
    validCharges(r) &&
    [r.id, r.name, r.provider, r.group, r.model].every(
      (v) => typeof v === "string",
    ) &&
    typeof r.enabled === "boolean" &&
    (r.forecast === undefined ||
      (validCount(r.forecast.count) &&
        r.forecast.count > 0 &&
        validCount(r.forecast.estimated) &&
        r.forecast.estimated <= r.forecast.count &&
        Number.isFinite(r.forecast.USD) &&
        Number.isFinite(r.forecast.CNY))) &&
    [r.n, r.pass, r.backfilled, r.savedN, r.inputN, r.peerN, r.extraN].every(
      validCount,
    ) &&
    r.pass <= r.n &&
    r.known + r.upper <= r.n &&
    [
      r.multiplier,
      r.interval,
      r.saved,
      r.savedCny,
      r.input,
      r.extra,
      r.extraCny,
      r.extraTokens,
    ].every(Number.isFinite)
  );
}

async function load(period: Period, signal: AbortSignal) {
  const report: Report = await request(`?period=${period}`, { signal });
  if (
    report.period !== period ||
    !validCount(report.version) ||
    !validCount(report.forecastSamples) ||
    !validCount(report.start) ||
    !validCount(report.end) ||
    report.end <= report.start ||
    !Array.isArray(report.rows) ||
    !report.rows.every(validRow)
  ) {
    throw new Error(
      t(
        "费用数据格式异常，请检查统计时段和线路数据。",
        "Invalid billing data. Check the reporting period and route data.",
      ),
    );
  }
  return report;
}

function summarize(rows: Row[], currency: Currency) {
  const sum = (key: keyof Totals) =>
    rows.reduce((total, r) => total + r[key], 0);
  const cny = currency === "CNY";
  const n = sum("n"),
    pass = sum("pass"),
    known = sum("known"),
    upper = sum("upper");
  const estimated = sum("estimated");
  const unknown = n - known - upper;
  const cost = sum(cny ? "cny" : "cost");
  const complete = n > 0 && known === n;
  const savedN = sum("savedN"),
    peerN = sum("peerN");
  return {
    n,
    pass,
    known,
    upper,
    unknown,
    savedN,
    peerN,
    estimated,
    backfilled: sum("backfilled"),
    cost: known ? cost : null,
    // Cached input can cost more than regular input, so estimates are not bounds.
    ceiling:
      n && !unknown && !estimated
        ? cost + sum(cny ? "upperCny" : "upperCost")
        : null,
    perCall: complete ? cost / n : null,
    perPass: complete ? average(cost, pass) : null,
    saved: savedN ? sum(cny ? "savedCny" : "saved") : null,
    input: average(sum("input"), sum("inputN")),
    extraTokens: average(sum("extraTokens"), peerN),
    extra:
      sum("extraN") === peerN
        ? average(sum(cny ? "extraCny" : "extra"), peerN)
        : null,
  };
}

function ForecastSettings({ config, save }: Pick<Props, "config" | "save">) {
  const [value, setValue] = useState(String(config.forecastSamples));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="bill-controls"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setError("");
        try {
          await save({ ...config, forecastSamples: Number(value) });
        } catch (e) {
          setError(String(e));
        } finally {
          setPending(false);
        }
      }}
    >
      <label className="bill-controls">
        {t("预估样本数（每条线路）", "Forecast samples per route")}
        <input
          type="number"
          min={1}
          max={1000}
          required
          disabled={pending}
          value={value}
          onChange={(e) => setValue(e.currentTarget.value)}
        />
      </label>
      <button disabled={pending || Number(value) === config.forecastSamples}>
        {t("全局保存", "Save globally")}
      </button>
      {error && (
        <small className="error" role="alert">
          {error}
        </small>
      )}
    </form>
  );
}

function Overview({
  report,
  config,
  save,
}: { report: Report } & Pick<Props, "config" | "save">) {
  const { currency, money } = useMoney();
  const s = summarize(report.rows, currency);
  const active = report.rows
    .filter((r) => r.enabled)
    .map((r) => {
      const calls =
        r.interval > 0 ? dailyRequests(r.interval, r.schedule) : null;
      const unit = r.forecast?.[currency] ?? null;
      return {
        ...r,
        unit,
        daily: calls === null || unit === null ? null : calls * unit,
      };
    });
  const daily = active.length
    ? active.reduce<number | null>(
        (sum, r) => (sum === null || r.daily === null ? null : sum + r.daily),
        0,
      )
    : null;
  return (
    <section className="panel">
      <div className="bill-head">
        <h2>
          {t("费用概览", "Cost overview")} · {currency}
        </h2>
        <small>
          {stamp(report.start)} {t("至", "to")} {stamp(report.end)}
          {t("（不含）", " (exclusive)")}
        </small>
      </div>
      <dl className="bill-metrics">
        <div>
          <dt>{t("已计价费用", "Priced cost")}</dt>
          <dd>{money(s.cost)}</dd>
          <small>
            {t("总费用上限", "Total upper bound")} {money(s.ceiling)}
          </small>
        </div>
        <div>
          <dt>{t("计价完整率", "Pricing coverage")}</dt>
          <dd>{percent(s.known, s.n)}</dd>
          <small>
            {t(
              `${count(s.known)} / ${count(s.n)} 次 · 回填 ${count(s.backfilled)} 次`,
              `${count(s.known)} / ${count(s.n)} ${s.n === 1 ? "call" : "calls"} · ${count(s.backfilled)} backfilled`,
            )}
          </small>
        </div>
        <div>
          <dt>{columns.perCall}</dt>
          <dd>{money(s.perCall)}</dd>
          <small>
            {columns.perPass} {money(s.perPass)}
          </small>
        </div>
        <div>
          <dt>{t("每日预估", "Daily estimate")}</dt>
          <dd>{money(daily)}</dd>
          <small>
            {t(`每月（${monthDays} 天）`, `Monthly (${monthDays} days) `)}
            {money(daily === null ? null : daily * monthDays)}
          </small>
        </div>
      </dl>
      {s.n === 0 ? (
        <p>
          {t(
            `所选时段暂无 V${report.version} 检测记录`,
            `No V${report.version} checks in this period`,
          )}
        </p>
      ) : (
        <>
          <div className="bill-bar" aria-hidden="true">
            <i style={{ flex: s.known }} />
            <i style={{ flex: s.upper }} />
            <i style={{ flex: s.unknown }} />
          </div>
          <div className="bill-legend">
            <span>
              {t("已计价", "Priced")} {count(s.known)}{" "}
              {estimateNote(s.estimated)}
            </span>
            <span>
              {t("仅上限", "Upper bound only")} {count(s.upper)}
            </span>
            <span>
              {t("未知", "Unknown")} {count(s.unknown)}
            </span>
            <span>
              {t(`通过 ${count(s.pass)} 次`, `${count(s.pass)} passed`)} ·{" "}
              {percent(s.pass, s.n)}
            </span>
          </div>
          <p>
            {t(
              "按服务器时区划分自然日，按当前监控归类。已计价费用含失败调用；存在未知费用或按未缓存估算的记录时不显示总上限。",
              "Days follow the server time zone. Calls are grouped by current monitor settings. Priced calls include failures. The total upper bound is hidden for unknown costs or uncached estimates.",
            )}
          </p>
        </>
      )}
      <ForecastSettings
        key={config.forecastSamples}
        config={config}
        save={save}
      />
      <p>
        {t(
          `每条启用线路取 V${report.version} 最近 ${report.forecastSamples} 次正常返回且计费用量完整的检测（含答错、格式错误），不足时用实际次数。按当前单价、倍率、充值比例和分时计划推算，与所选账期无关，不考虑限次、退避或预算拦停。`,
          `Each enabled route uses up to ${report.forecastSamples} recent V${report.version} responses with complete billable usage, including wrong and misformatted answers. Estimates use current prices, multipliers, top-up rates and schedules, independent of the period, limits, backoff and budget stops.`,
        )}
      </p>
      {active.length > 0 && (
        <details>
          <summary>
            {t("各线路费用预估", "Forecast by route")} ·{" "}
            {daily === null
              ? t(
                  "有线路缺少样本或单价，合计未知",
                  "Missing usage or pricing; total unknown",
                )
              : `${active.length} ${t("条启用线路", "enabled routes")}`}
          </summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{dimensions.line}</th>
                  <th>{t("样本数", "Samples")}</th>
                  <th>{columns.perCall}</th>
                  <th>{t("每天", "Daily")}</th>
                  <th>{t("30 天", "30 days")}</th>
                </tr>
              </thead>
              <tbody>
                {active.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <b>{r.name}</b>
                      <small>
                        {r.provider} · {r.group}
                      </small>
                    </td>
                    <td data-label={t("样本数", "Samples")}>
                      {r.forecast?.count ?? "—"}
                      {r.forecast && estimateNote(r.forecast.estimated)}
                    </td>
                    <td data-label={columns.perCall}>{money(r.unit)}</td>
                    <td data-label={t("每天", "Daily")}>{money(r.daily)}</td>
                    <td data-label={t("30 天", "30 days")}>
                      {money(r.daily === null ? null : r.daily * monthDays)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

function groupRows(rows: Row[], dimension: Dimension, currency: Currency) {
  const buckets = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.n) continue;
    const key =
      dimension === "group"
        ? JSON.stringify([r.provider, r.group])
        : dimension === "line"
          ? r.id
          : r[dimension];
    const bucket = buckets.get(key);
    if (bucket) bucket.push(r);
    else buckets.set(key, [r]);
  }
  return Array.from(buckets, ([key, members]) => {
    const r = members[0];
    const { provider, group } = r;
    const name = dimension === "line" ? r.name : r[dimension];
    const detail =
      dimension === "line"
        ? `${provider} / ${group} · ${r.model}${r.enabled ? "" : t(" · 已停用", " · Disabled")}`
        : dimension === "group"
          ? provider
          : t(
              `${members.length} 条线路`,
              `${members.length} ${members.length === 1 ? "route" : "routes"}`,
            );
    const rates = members.map((m) => m.multiplier);
    const low = Math.min(...rates),
      high = Math.max(...rates);
    return {
      key,
      name,
      detail,
      multiplier: low === high ? `×${low}` : `×${low} – ×${high}`,
      ...summarize(members, currency),
    };
  });
}

function Rankings({ report }: { report: Report | null }) {
  const [dimension, setDimension] = useState<Dimension>("provider");
  const [sort, setSort] = useState<Sort>("perCall");
  const { currency, money } = useMoney();
  if (!report) return null;
  const total = summarize(report.rows, currency);
  const ranked = groupRows(report.rows, dimension, currency).sort((a, b) => {
    const x = a[sort],
      y = b[sort];
    if (x === null) return y === null ? 0 : 1;
    if (y === null) return -1;
    return sort === "extra" ? y - x : x - y;
  });
  if (!ranked.length) return null;
  return (
    <section className="panel">
      <div className="bill-head">
        <h2>{t("价格与性价比", "Pricing and value")}</h2>
        <div className="bill-controls">
          <select
            aria-label={t("排名维度", "Rank by")}
            value={dimension}
            onChange={(e) => setDimension(e.target.value as Dimension)}
          >
            {Object.entries(dimensions).map(([key, name]) => (
              <option key={key} value={key}>
                {t(`按${name}`, `By ${name.toLowerCase()}`)}
              </option>
            ))}
          </select>
          <select
            aria-label={t("排序指标", "Sort by")}
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
          >
            {Object.entries(sorts).map(([key, name]) => (
              <option key={key} value={key}>
                {name} {key === "extra" ? "↓" : "↑"}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p>
        {t(
          "仅计价完整时计算单次费用。每次通过费用 = 总费用 ÷ 通过次数。缺少可比数据的项目不排名。",
          "Unit costs require complete pricing. Cost per pass = total cost ÷ passes. Entries without comparable data are not ranked.",
        )}
      </p>
      <div className="scroll">
        <table
          aria-label={`${dimensions[dimension]}${t("费用排名", " cost rankings")}`}
        >
          <thead>
            <tr>
              <th>{dimensions[dimension]}</th>
              {Object.entries(columns).map(([key, label]) => (
                <th key={key}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ranked.map((r, i) => (
              <tr key={r.key}>
                <td>
                  <div className="bill-name">
                    <span>{r[sort] === null ? "—" : i + 1}</span>
                    <div>
                      <b>{r.name}</b>
                      <small>{r.detail}</small>
                    </div>
                  </div>
                </td>
                <td
                  data-label={columns.perCall}
                  className={sort === "perCall" ? "bill-focus" : undefined}
                >
                  {money(r.perCall)}
                </td>
                <td
                  data-label={columns.perPass}
                  className={sort === "perPass" ? "bill-focus" : undefined}
                >
                  {money(r.perPass)}
                </td>
                <td data-label={columns.pass}>
                  {count(r.pass)} / {count(r.n)}
                  <small>{percent(r.pass, r.n)}</small>
                </td>
                <td data-label={columns.known}>
                  {money(r.cost)}
                  {estimateNote(r.estimated)}
                  <small>{money(r.ceiling)}</small>
                </td>
                <td data-label={columns.coverage}>
                  {percent(r.known, r.n)}
                  <small>
                    {t("未知", "Unknown")} {count(r.unknown)}
                  </small>
                </td>
                <td data-label={columns.multiplier}>{r.multiplier}</td>
                <td data-label={columns.input}>
                  {r.input === null ? "—" : count(r.input)}
                </td>
                <td data-label={columns.extraInput}>
                  {r.extraTokens === null ? "—" : count(r.extraTokens)}
                  <small>
                    {count(r.peerN)}{" "}
                    {t("个样本", r.peerN === 1 ? "sample" : "samples")}
                  </small>
                </td>
                <td
                  data-label={columns.extra}
                  className={sort === "extra" ? "bill-focus" : undefined}
                >
                  {money(r.extra)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="bill-notes">
        <div>
          <b>
            {t("缓存节省", "Cache savings")} {money(total.saved)}
          </b>
          <p>
            {t(
              `仅统计可计算节省的 ${count(total.savedN)} 次调用。倍率显示分组倍率或其范围。`,
              `Calls with measurable savings: ${count(total.savedN)}. The multiplier column shows the group rate or range of rates.`,
            )}
          </p>
        </div>
        <div>
          <b>
            {t("额外输入", "Extra input")}{" "}
            {total.extraTokens === null ? "—" : count(total.extraTokens)}{" "}
            {t("Token", total.extraTokens === 1 ? "token" : "tokens")} ·{" "}
            {money(total.extra)} / {t("样本", "sample")}
          </b>
          <p>
            {t(
              `共 ${count(total.peerN)} 个匹配样本。与同轮、同模型、同推理强度的最小输入相比，优先将多出的 Token 视作缓存，缺少价格快照时不显示均价。`,
              `Matched samples: ${count(total.peerN)}. Extra tokens are measured against the smallest input for the same round, model and reasoning effort. Cached tokens count toward the excess first. Average cost is hidden if pricing snapshots are missing.`,
            )}
          </p>
        </div>
      </div>
    </section>
  );
}

function Backfill({ config, refresh }: Pick<Props, "config" | "refresh">) {
  const { currency, money } = useMoney();
  const [provider, setProvider] = useState("");
  const [preview, setPreview] = useState<{
    filters: Filters;
    result: Result;
  } | null>(null);
  const [applied, setApplied] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const result = applied ?? preview?.result;
  const cny = currency === "CNY";

  function reset() {
    setPreview(null);
    setApplied(null);
    setError("");
  }

  async function submit(filters: Filters, token: string) {
    reset();
    if (!(
      validCount(filters.from) &&
      validCount(filters.to) &&
      filters.from < filters.to
    )) {
      setError(
        t(
          "请填写有效时间，结束时间须晚于开始时间。",
          "Enter valid times. The end must be later than the start.",
        ),
      );
      return;
    }
    setBusy(true);
    try {
      const data: Result = await request(token ? "/apply" : "/preview", {
        method: "POST",
        body: JSON.stringify({ ...filters, token }),
      });
      if (
        !validCharges(data) ||
        !validCount(data.skipped) ||
        typeof data.token !== "string"
      )
        throw new Error(t("回填结果格式异常", "Invalid backfill response"));
      if (!token) {
        if (data.known + data.upper && !data.token.trim())
          throw new Error(
            t("缺少回填确认令牌", "Missing backfill confirmation token"),
          );
        setPreview({ filters, result: data });
        return;
      }
      setApplied(data);
    } catch (err) {
      setError(
        `${token ? t("无法确认回填结果，请重新预览：", "Could not confirm the backfill result. Preview again: ") : t("预览失败：", "Preview failed: ")}${String(err)}`,
      );
      return;
    } finally {
      setBusy(false);
    }
    refresh();
  }

  return (
    <details className="panel bill-backfill">
      <summary
        data-tip={t(
          "选择历史范围，先预览再确认补算",
          "Choose a date range and preview costs before confirming",
        )}
      >
        {t("历史费用回填", "Backfill historical costs")}
      </summary>
      <p>
        {t(
          "覆盖 V1、V2 和 V3。优先使用原计价快照，缺少快照时按当前价格、倍率和充值比例补算。不改已有金额及预算账本。时间按浏览器本地时区填写。",
          "Covers V1, V2 and V3. Backfill uses the original pricing snapshot when available, otherwise current prices, multipliers and top-up rates. Existing amounts and the budget ledger stay unchanged. Enter times in your browser’s local time zone.",
        )}
      </p>
      <form
        onChange={reset}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          void submit(
            {
              provider,
              group: String(data.get("group")),
              model: String(data.get("model")),
              from: Date.parse(String(data.get("from"))) / 1000,
              to: Date.parse(String(data.get("to"))) / 1000,
            },
            "",
          );
        }}
      >
        <fieldset disabled={busy}>
          <label>
            {dimensions.provider}
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              <option value="">{t("全部供应商", "All providers")}</option>
              {config.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {dimensions.group}
            <select name="group" key={provider}>
              <option value="">{t("全部分组", "All groups")}</option>
              {config.connections
                .filter((g) => !provider || g.provider === provider)
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {provider
                      ? g.name
                      : `${config.providers.find((p) => p.id === g.provider)!.name} / ${g.name}`}
                  </option>
                ))}
            </select>
          </label>
          <label>
            {dimensions.model}
            <input
              name="model"
              placeholder={t("全部模型", "All models")}
              list="bill-models"
            />
            <datalist id="bill-models">
              {Array.from(
                new Set(config.monitors.map((m) => m.model)),
                (model) => (
                  <option key={model} value={model} />
                ),
              )}
            </datalist>
          </label>
          <label>
            {t("开始时间（含）", "Start (inclusive)")}
            <input name="from" type="datetime-local" step="1" required />
          </label>
          <label>
            {t("结束时间（不含）", "End (exclusive)")}
            <input name="to" type="datetime-local" step="1" required />
          </label>
          <button
            type="submit"
            data-tip={t(
              "只统计可补算的记录，不写入数据库",
              "Count eligible records without writing to the database",
            )}
          >
            {busy
              ? t("处理中…", "Processing…")
              : t("预览回填", "Preview backfill")}
          </button>
        </fieldset>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {result && (
        <div className="bill-result" role="status">
          <b>
            {applied
              ? t("已完成回填", "Backfill complete")
              : t("回填预览", "Backfill preview")}{" "}
            · {count(result.known + result.upper)}{" "}
            {t("条", result.known + result.upper === 1 ? "record" : "records")}
          </b>
          <p>
            {t(
              `已计价 ${count(result.known)} 条`,
              `Priced: ${count(result.known)}`,
            )}{" "}
            · {money(result.known ? (cny ? result.cny : result.cost) : null)}
            {estimateNote(result.estimated)}
            {" / "}
            {t(
              `仅上限 ${count(result.upper)} 条`,
              `Upper bound only: ${count(result.upper)}`,
            )}{" "}
            ·{" "}
            {money(
              result.upper ? (cny ? result.upperCny : result.upperCost) : null,
            )}
          </p>
          <p>
            {t(
              `用量、价格或历史线路信息不足，跳过 ${count(result.skipped)} 条`,
              `Skipped due to missing usage, pricing or route history: ${count(result.skipped)}`,
            )}
          </p>
          {preview && result.known + result.upper > 0 && (
            <div className="bill-controls">
              <button
                className="primary"
                data-tip={t(
                  "写入预览中的费用，保留原预算账本",
                  "Save the previewed costs without changing the budget ledger",
                )}
                onClick={() =>
                  void submit(preview.filters, preview.result.token)
                }
              >
                {t("确认回填", "Confirm backfill")}
              </button>
              <button
                data-tip={t(
                  "取消本次预览，不写入历史记录",
                  "Discard the preview without changing historical records",
                )}
                onClick={reset}
              >
                {t("取消", "Cancel")}
              </button>
            </div>
          )}
        </div>
      )}
    </details>
  );
}

export default function Billing({ config, generation, save, refresh }: Props) {
  const [period, setPeriod] = useState<Period>("today");
  const [revision, setRevision] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const reload = () => setRevision((v) => v + 1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // Background polls must not unmount the sample input or close route details.
    setError("");
    load(period, signal).then(
      (data) => {
        if (!signal.aborted) setReport(data);
      },
      (err) => {
        if (!signal.aborted) {
          setReport(null);
          setError(String(err));
        }
      },
    );
    return () => controller.abort();
  }, [period, revision, config.revision, generation]);

  return (
    <div className="billing">
      <div className="bill-head">
        <div
          className="bill-period"
          role="group"
          aria-label={t("统计时段", "Reporting period")}
        >
          {Object.entries(periods).map(([key, name]) => (
            <button
              key={key}
              data-tip={t(
                `查看${name}的费用与排名`,
                `View costs and rankings: ${name}`,
              )}
              aria-pressed={period === key}
              onClick={() => setPeriod(key as Period)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="bill-controls">
          {report && (
            <small>
              {t(`仅 V${report.version}`, `V${report.version} only`)}
            </small>
          )}
          <button
            aria-label={t("刷新费用", "Refresh costs")}
            data-tip={t(
              "重新读取当前时段的费用",
              "Reload costs for this period",
            )}
            onClick={reload}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>
      {error ? (
        <p className="panel error" role="alert">
          {error}
        </p>
      ) : report?.period === period ? (
        <Overview report={report} config={config} save={save} />
      ) : (
        <p className="panel empty" role="status">
          {t("正在读取费用…", "Loading costs…")}
        </p>
      )}
      <Rankings report={report?.period === period ? report : null} />
      <Backfill key={config.revision} config={config} refresh={refresh} />
    </div>
  );
}
