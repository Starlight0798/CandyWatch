import { useEffect, useState } from "react";
import type { Config, Currency } from "./types";
import { t, english } from "./i18n";
import { endToEndLabel, endToEndTip } from "./endToEnd";
import "./insights.css";

type Props = {
  config: Config;
  from: number;
  to: number;
  refresh: number;
  currency: Currency;
};
type Value = number | null;
type Totals = {
  n: number;
  valid: number;
  pass: number;
  known: number;
  spend: number;
  wasted: number;
  cacheN: number;
  hits: number;
  input: number;
  cached: number;
  savingN: number;
  saved: number;
  uncached: number;
};
type Distribution = {
  n: number;
  p50: Value;
  p90: Value;
  p95: Value;
  p99: Value;
  sd: Value;
};
type Interval = [number, number] | null;
type Stats = Totals & {
  matched: number;
  rounds: number;
  availability: Interval;
  accuracy: Interval;
  ms: Distribution;
  ttft: Distribution;
  tps: Distribution;
};
type Trend = Record<number, Totals>;
type Row = {
  monitor: string;
  name: string;
  model: string;
  effort: string | null;
  protocol: string;
  stream: boolean | null;
  excluded: string;
  current: Stats;
  previous: Stats;
  trend: Trend;
};
type Report = {
  rows: Row[];
  bins: number;
  monthStart: number;
  monthEnd: number;
  monthSpend: Value;
  monthKnown: number;
  monthN: number;
  current: Totals;
  previous: Totals;
  trend: Trend;
};

const locale = t("zh-CN", "en-US");
const pct = (x: Value) => (x === null ? "—" : `${(100 * x).toFixed(1)}%`);
const num = (x: Value) =>
  x === null ? "—" : x.toLocaleString(locale, { maximumFractionDigits: 2 });
const ratio = (x: number, n: number) => (n ? x / n : null);
const cost = (s: Totals, n: number) =>
  s.known === s.n ? ratio(s.spend, n) : null;
const interval = (v: Interval) => (v ? `${pct(v[0])} – ${pct(v[1])}` : "—");
// Match insightWilson on the server, using all requests instead of valid responses.
function endToEndInterval({ pass, n }: Totals): Interval {
  if (!n) return null;
  const z = 1.959963984540054;
  const p = pass / n;
  const scale = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / scale;
  const radius = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / scale;
  return [Math.max(0, mid - radius), Math.min(1, mid + radius)];
}
const endToEndColumn = `${endToEndLabel} · 95% Wilson${t("", " CI")}`;
const condition = (r: Row) =>
  JSON.stringify([r.model, r.effort, r.protocol, r.stream]);
const label = (r: Row) =>
  [
    r.model || t("未知模型", "Unknown model"),
    r.effort === null
      ? t("强度缺失", "Missing effort")
      : r.effort === ""
        ? t("默认强度", "Default effort")
        : r.effort,
    r.protocol || t("协议缺失", "Missing protocol"),
    r.stream === null
      ? t("模式缺失", "Missing mode")
      : r.stream
        ? t("流式", "Streaming")
        : t("非流式", "Non-streaming"),
  ].join(" · ");
const title = (r: Row) => (r.name ? `${r.name} · ${r.monitor}` : r.monitor);
const date = (timestamp: number) =>
  new Date(timestamp * 1000).toLocaleString(locale, {
    month: english ? "short" : "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
const tabs = [
  t("可信度", "Reliability"),
  t("有效成本", "Effective cost"),
  t("缓存", "Cache"),
  t("耗时 MS", "Latency (ms)"),
  t("首字 TTFT", "Time to first token (TTFT)"),
  t("吞吐 TPS", "Throughput (TPS)"),
];
const speedKeys = ["ms", "ttft", "tps"] as const;
const choices = [
  t("最稳定", "Most reliable"),
  t("最经济", "Lowest cost"),
  t("最快", "Fastest"),
  t("最高质量", "Best quality"),
  endToEndLabel,
  t("偏好推荐", "Weighted pick"),
];
const rules = [
  t("可用率 Wilson 下界最高", "Highest Wilson lower bound for availability"),
  t("全部成本 ÷ 答对次数最低", "Lowest total cost per correct answer"),
  t(
    "有效回答端到端 P50 最低",
    "Lowest median end-to-end latency for valid responses",
  ),
  t("准确率 Wilson 下界最高", "Highest Wilson lower bound for accuracy"),
  `${endToEndTip}${t("。按 95% Wilson 下界从高到低推荐", ". Highest 95% Wilson lower bound wins")}`,
  t(
    "五项指标在合格线路内按极差归一化，加权得分最高；相同值计满分",
    "Highest weighted score. Each metric is scaled from worst to best across eligible routes. If all routes tie on a metric, they all get full credit for it.",
  ),
];
const equal = [20, 20, 20, 20, 20];

const serverMessages = new Map([
  ["已停用或移除", "Disabled or removed"],
  ["持续故障", "Ongoing failure"],
  ["条件已变更或缺失", "Conditions changed or missing"],
  ["计价不全", "Incomplete pricing"],
  ["缺少正确或耗时样本", "No correct answers or no latency samples"],
  ["检测次数已用完", "Check limit reached"],
  ["今日费用未知，已拦停", "Blocked: today's spend is unknown"],
  ["已达每日预算", "Daily budget reached"],
  ["分组已暂停", "Group paused"],
  ["分组今日费用未知，已拦停", "Blocked: today's group spend is unknown"],
  ["分组已达每日预算", "Daily group budget reached"],
  ["供应商已暂停", "Provider paused"],
  ["供应商今日费用未知，已拦停", "Blocked: today's provider spend is unknown"],
  ["供应商已达每日预算", "Daily provider budget reached"],
  [
    "请选择有效时间范围（最多 366 天）和币种",
    "Select a valid time range (up to 366 days) and currency.",
  ],
  [
    "数据读取失败，请查看服务日志",
    "Could not load data. Check the server logs.",
  ],
  ["请求来源无效", "Invalid request origin."],
  ["请求地址无效", "Invalid request URL."],
  ["请登录", "Please sign in."],
]);
const serverMessage = (text: string) =>
  english ? (serverMessages.get(text.trim()) ?? text) : text;

function recommendations(rows: Row[], minimum: number, weights: number[]) {
  const reasons = new Map<Row, string>();
  const candidates: { row: Row; values: number[] }[] = [];
  for (const row of rows) {
    const s = row.current,
      price = cost(s, s.pass),
      endToEnd = endToEndInterval(s);
    const reason =
      serverMessage(row.excluded) ||
      (s.n < minimum
        ? t(`样本不足 ${minimum}`, `Sample count below ${minimum}`)
        : "");
    if (
      reason ||
      price === null ||
      s.ms.p50 === null ||
      !s.availability ||
      !s.accuracy ||
      !endToEnd
    ) {
      reasons.set(row, reason || t("缺少评分数据", "Missing data for scoring"));
      continue;
    }
    candidates.push({
      row,
      values: [s.availability[0], -price, -s.ms.p50, s.accuracy[0], endToEnd[0]],
    });
  }
  const ranges = weights.map((_, i) => {
    const vals = candidates.map((c) => c.values[i]);
    return [Math.min(...vals), Math.max(...vals)];
  });
  const total = weights.reduce((a, b) => a + b, 0);
  if (total)
    for (const c of candidates) {
      const score = c.values.reduce((sum, x, i) => {
        const [low, high] = ranges[i];
        return sum + weights[i] * (low === high ? 1 : (x - low) / (high - low));
      }, 0);
      c.values.push((100 * score) / total);
    }
  candidates.sort(
    (a, b) =>
      (total ? b.values[weights.length] - a.values[weights.length] : 0) ||
      a.row.monitor.localeCompare(b.row.monitor),
  );
  const winners = choices.map((_, i) => {
    if (i === weights.length && total === 0) return [];
    const best = Math.max(...candidates.map((c) => c.values[i]));
    return candidates.filter((c) => c.values[i] === best);
  });
  return { candidates, reasons, winners, total };
}

type Metric = {
  name: string;
  tip: string;
  get: (s: Totals, seconds?: number) => Value;
  format: (n: Value) => string;
};
function metrics(money: Metric["format"], width: number): Metric[] {
  return [
    {
      name: t("已知支出", "Known spend"),
      tip: t(
        "仅累计有价格的请求，缺失部分未计入",
        "Total spend on requests with known prices. Unpriced requests are excluded.",
      ),
      get: (s) => (s.known ? s.spend : null),
      format: money,
    },
    {
      name: t("每次请求", "Cost per request"),
      tip: t(
        "全部费用 ÷ 请求数；缺价时不估算单位成本",
        "Total cost ÷ requests. Unit costs are unavailable if any prices are missing.",
      ),
      get: (s) => cost(s, s.n),
      format: money,
    },
    {
      name: t("每次有效", "Cost per valid response"),
      tip: t(
        "全部费用 ÷ 有效回答数（答对、答错、格式错误）",
        "Total cost ÷ valid responses (correct, incorrect or malformed answers).",
      ),
      get: (s) => cost(s, s.valid),
      format: money,
    },
    {
      name: t("每次答对", "Cost per correct answer"),
      tip: t(
        "全部费用 ÷ 答对数，含重试和失败代价",
        "Total cost, including retries and failures, ÷ correct answers.",
      ),
      get: (s) => cost(s, s.pass),
      format: money,
    },
    {
      name: t("已知浪费", "Known waste"),
      tip: t(
        "未答对请求的已知费用，含答错、格式错误、接口失败等",
        "Known cost of requests that yielded no correct answer, including wrong answers, format errors and API failures.",
      ),
      get: (s) => (s.known ? s.wasted : null),
      format: money,
    },
    {
      name: t("计价覆盖", "Pricing coverage"),
      tip: t(
        "费用已知的请求 ÷ 全部请求",
        "Requests with known costs ÷ all requests.",
      ),
      get: (s) => ratio(s.known, s.n),
      format: pct,
    },
    {
      name: t("月度预测", "Monthly forecast"),
      tip: t(
        "窗口内完整费用按 30 天线性外推，含空闲时段",
        "30-day projection based on the average spending rate over the entire window, including idle time. Requires complete pricing.",
      ),
      get: (s, seconds = width) =>
        s.n && s.n === s.known ? (s.spend * 30 * 86400) / seconds : null,
      format: money,
    },
    {
      name: t("请求命中", "Request hit rate"),
      tip: t(
        "缓存读取大于零的次数 ÷ 同时报告输入与缓存的次数",
        "Requests with a cache read ÷ requests reporting both input and cached tokens.",
      ),
      get: (s) => ratio(s.hits, s.cacheN),
      format: pct,
    },
    {
      name: t("Token 命中", "Token hit rate"),
      tip: t(
        "缓存读取 Token ÷ 同批输入 Token",
        "Tokens read from cache ÷ input tokens for the same requests.",
      ),
      get: (s) => ratio(s.cached, s.input),
      format: pct,
    },
    {
      name: t("缓存覆盖", "Cache reporting coverage"),
      tip: t(
        "同时报告输入和缓存的次数 ÷ 总请求数",
        "Requests reporting both input and cached tokens ÷ all requests.",
      ),
      get: (s) => ratio(s.cacheN, s.n),
      format: pct,
    },
    {
      name: t("无缓存成本", "Cost without caching"),
      tip: t(
        "仅限可计算节省的请求；以历史输入原价替代缓存读价",
        "Uses the historical full input price instead of the cache read price. Includes only requests with calculable savings.",
      ),
      get: (s) => (s.savingN ? s.uncached : null),
      format: money,
    },
    {
      name: t("已省费用", "Cache savings"),
      tip: t(
        "读取量 ×（输入单价 − 缓存价）× 历史倍率及币种系数；未定缓存价时未知",
        "Cached tokens × (input price − cache read price) × historical multiplier × currency conversion factor. Unknown if the cache price is missing.",
      ),
      get: (s) => (s.savingN ? s.saved : null),
      format: money,
    },
    {
      name: t("节省比例", "Savings rate"),
      tip: t(
        "节省费用 ÷ 同批无缓存成本",
        "Savings ÷ cost without caching for the same requests.",
      ),
      get: (s) => ratio(s.saved, s.uncached),
      format: pct,
    },
    {
      name: t("可用率", "Availability"),
      tip: t("有效回答 ÷ 全部请求", "Valid responses ÷ all requests."),
      get: (s) => ratio(s.valid, s.n),
      format: pct,
    },
    {
      name: t("准确率", "Accuracy"),
      tip: t("答对 ÷ 有效回答", "Correct answers ÷ valid responses."),
      get: (s) => ratio(s.pass, s.valid),
      format: pct,
    },
    {
      name: endToEndLabel,
      tip: endToEndTip,
      get: (s) => ratio(s.pass, s.n),
      format: pct,
    },
  ];
}

function Overview({
  report,
  rows,
  from,
  to,
  items,
  money,
}: {
  report: Report;
  rows: Row[];
  from: number;
  to: number;
  items: Metric[];
  money: Metric["format"];
}) {
  const [focus, setFocus] = useState(""),
    [index, setIndex] = useState(8);
  const selected = rows.find((r) => r.monitor === focus);
  const scope = selected ?? report;
  const metric = items[index];
  const edge = (i: number) => from + Math.ceil((i * (to - from)) / report.bins);
  const points = Array.from({ length: report.bins }, (_, i) =>
    scope.trend[i] ? metric.get(scope.trend[i], edge(i + 1) - edge(i)) : null,
  );
  const high = Math.max(0, ...points.map((x) => x ?? 0)),
    low = Math.min(0, ...points.map((x) => x ?? 0));
  const span = high - low;
  const stamp = (i: number) => date(edge(i));
  return (
    <section className="ci-panel">
      <div className="ci-heading">
        <h3>{t("支出与缓存", "Spending and caching")}</h3>
        <select
          aria-label={t("趋势范围", "Trend scope")}
          value={selected?.monitor ?? ""}
          onChange={(e) => setFocus(e.target.value)}
        >
          <option value="">
            {t("全局 · 所有条件", "All monitors · All conditions")}
          </option>
          {rows.map((r) => (
            <option key={r.monitor} value={r.monitor}>
              {title(r)}
            </option>
          ))}
        </select>
      </div>
      <div className="ci-cards">
        {[0, 3, 4, 6, 7, 8, 11, 12].map((i) => {
          const m = items[i];
          return (
            <button
              type="button"
              key={i}
              aria-pressed={index === i}
              onClick={() => setIndex(i)}
              data-tip={`${m.tip} · ${t("点击查看走势", "Click to view trend")}`}
            >
              <span>{m.name}</span>
              <strong>{m.format(m.get(scope.current))}</strong>
              <small>
                {t("上期", "Previous:")} {m.format(m.get(scope.previous))}
              </small>
            </button>
          );
        })}
      </div>
      <div className="ci-meta">
        <span>
          {t("计价", "Priced")} {scope.current.known}/{scope.current.n}
        </span>
        <span>
          {t("缓存上报", "Cache data reported")} {scope.current.cacheN}/
          {scope.current.n}
        </span>
        <span>
          {t("节省可算", "Savings measurable")} {scope.current.savingN}/
          {scope.current.n}
        </span>
        <span
          data-tip={t(
            "截至窗口末端，服务端自然月内的已知费用，含所有监控项",
            "Known spend across all monitors from the start of the calendar month through the end of the selected window, in the server's time zone.",
          )}
        >
          {t("全局当月已知实耗", "Known month-to-date spend (all monitors)")}{" "}
          <b>{money(report.monthSpend)}</b> · {report.monthKnown}/
          {report.monthN}
        </span>
      </div>
      <div className="ci-heading">
        <select
          aria-label={t("趋势指标", "Trend metric")}
          value={index}
          onChange={(e) => setIndex(Number(e.target.value))}
        >
          {items.map((m, i) => (
            <option value={i} key={i}>
              {m.name}
              {t("走势", " trend")}
            </option>
          ))}
        </select>
        <small>
          {stamp(0)} — {stamp(report.bins)} ·{" "}
          {t("空白为未知", "Gaps indicate missing data")}
        </small>
      </div>
      <div className="ci-plot" aria-label={metric.name + t("走势", " trend")}>
        {points.map((x, i) => {
          const count = scope.trend[i]?.n ?? 0;
          const text = `${stamp(i)} – ${stamp(i + 1)} · ${metric.name} ${metric.format(x)} · ${count} ${t("次", count === 1 ? "request" : "requests")}`;
          return (
            <div key={i} tabIndex={0} aria-label={text} data-tip={text}>
              {x !== null && (
                <>
                  <span>{metric.format(x)}</span>
                  <i
                    style={{
                      bottom: `${span ? ((Math.min(0, x) - low) * 100) / span : 0}%`,
                      height: `${span ? (Math.abs(x) * 100) / span : 0}%`,
                      background: x < 0 ? "var(--bad)" : undefined,
                    }}
                  />
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function confidence(s: Stats) {
  if (!s.accuracy || !s.availability) return "—";
  const width = Math.max(
    s.accuracy[1] - s.accuracy[0],
    s.availability[1] - s.availability[0],
  );
  return width <= 0.1
    ? t("高", "High")
    : width <= 0.25
      ? t("中", "Medium")
      : t("低", "Low");
}
function Breakdown({ rows, items }: { rows: Row[]; items: Metric[] }) {
  const [tab, setTab] = useState(0);
  const [cacheSort, setCacheSort] = useState(8);
  const key = speedKeys[tab - 3];
  const fields =
    tab === 1 ? items.slice(0, 7) : tab === 2 ? items.slice(7, 13) : [];
  const columns =
    tab === 0
      ? [
          t("请求 / 有效 / 答对", "Requests / Valid / Correct"),
          t("可用率 · 95% Wilson", "Availability · 95% Wilson CI"),
          t("准确率 · 95% Wilson", "Accuracy · 95% Wilson CI"),
          endToEndColumn,
          t("同轮匹配率", "Same-round match rate"),
          t("样本覆盖", "Sample coverage"),
          t("置信度", "Confidence"),
        ]
      : tab === 1
        ? [t("计价数", "Priced / Total"), ...fields.map((m) => m.name)]
        : tab === 2
          ? [
              t("命中 / 上报", "Hits / Reported"),
              t("缓存 / 输入 Token", "Cached / Input tokens"),
              t("节省可算", "Savings measurable"),
              ...fields.map((m) => m.name),
            ]
          : [
              t("样本 / 有效", "Samples / Valid"),
              "P50",
              "P90",
              "P95",
              "P99",
              t("标准差 σ", "Std. dev. σ"),
            ];
  const explain =
    tab === 0
      ? t(
          "同轮匹配率 = 有同条件对手的请求占比；样本覆盖 = 参与轮次 ÷ 条件总轮次。置信度按可用率与准确率的 Wilson 区间中较宽者：≤10 个百分点为高，≤25 为中。",
          "Same-round match rate is the share of requests with another monitor tested under the same conditions in the same round. Sample coverage is the share of rounds under those conditions in which this monitor participated. Confidence uses the wider of the availability and accuracy Wilson intervals: high up to 10 percentage points, medium up to 25, low above 25.",
        )
      : tab === 1
        ? t(
            "计价不全时仅列已知支出与浪费。单位成本计入全部失败开销。",
            "When prices are missing, only known spend and waste are shown. Unit costs include the full cost of failures.",
          )
        : tab === 2
          ? t(
              "命中与节省分开计数。缺少缓存单价或快照时，节省不可算。",
              "Cache hits and savings are counted separately. Savings cannot be calculated without a cache price and a pricing snapshot.",
            )
          : t(
              `仅有效回答 · ${tab === 5 ? "Token/s" : "毫秒"} · P90 / P95 至少 20 个样本，P99 至少 100 个。σ 为总体标准差。`,
              `Valid responses only · ${tab === 5 ? "tokens/s" : "milliseconds"} · P90 and P95 require at least 20 samples, P99 at least 100. σ is the population standard deviation.`,
            );
  const cells = (s: Stats) => {
    if (tab === 0)
      return [
        `${s.n} / ${s.valid} / ${s.pass}`,
        `${pct(ratio(s.valid, s.n))} · ${interval(s.availability)}`,
        `${pct(ratio(s.pass, s.valid))} · ${interval(s.accuracy)}`,
        s.n ? `${pct(s.pass / s.n)} · ${interval(endToEndInterval(s))}` : "—",
        `${pct(ratio(s.matched, s.n))} (${s.matched}/${s.n})`,
        `${pct(ratio(s.n, s.rounds))} (${s.n}/${s.rounds})`,
        confidence(s),
      ];
    if (fields.length)
      return [
        ...(tab === 1
          ? [`${s.known}/${s.n}`]
          : [
              `${s.hits}/${s.cacheN}`,
              s.cacheN ? `${num(s.cached)}/${num(s.input)}` : "—",
              `${s.savingN}/${s.n}`,
            ]),
        ...fields.map((m) => m.format(m.get(s))),
      ];
    const d = s[key];
    return [
      `${d.n}/${s.valid}`,
      ...[d.p50, d.p90, d.p95, d.p99, d.sd].map(num),
    ];
  };
  const rank = (r: Row) => {
    const s = r.current;
    switch (tab) {
      case 0:
        return s.accuracy ? -s.accuracy[0] : Infinity;
      case 1:
        return cost(s, s.pass) ?? Infinity;
      case 2:
        return -(items[cacheSort].get(s) ?? -Infinity);
      default:
        return s[key].p50 === null
          ? Infinity
          : (tab === 5 ? -1 : 1) * s[key].p50!;
    }
  };
  const sorted = [...rows].sort(
    (a, b) => rank(a) - rank(b) || a.monitor.localeCompare(b.monitor),
  );
  return (
    <section className="ci-panel">
      <div className="ci-heading">
        <h3>{t("同条件排行", "Rankings under the same conditions")}</h3>
        <small>
          {t("按", "Sorted by ")}
          {
            [
              t("准确率下界 ↓", "accuracy lower bound ↓"),
              t("每次答对 ↑", "cost per correct answer ↑"),
              `${items[cacheSort].name} ↓`,
              t("耗时中位数 ↑", "median latency ↑"),
              t("首字中位数 ↑", "median TTFT ↑"),
              t("吞吐中位数 ↓", "median throughput ↓"),
            ][tab]
          }{" "}
          ·{" "}
          {t(
            "灰字为等长上期",
            "Gray values show the previous period of equal length",
          )}
        </small>
      </div>
      <div className="ci-tabs">
        {tabs.map((name, i) => (
          <button
            type="button"
            key={name}
            data-tip={t(
              `查看${name}排名与上期对照`,
              `${name}: view rankings and compare with the previous period`,
            )}
            aria-pressed={i === tab}
            onClick={() => setTab(i)}
          >
            {name}
          </button>
        ))}
        {tab === 2 && (
          <select
            aria-label={t("缓存排行指标", "Cache ranking metric")}
            value={cacheSort}
            onChange={(e) => setCacheSort(Number(e.target.value))}
          >
            {[7, 8, 9, 11, 12].map((i) => (
              <option value={i} key={i}>
                {t(`${items[i].name}排行`, `Rank by: ${items[i].name}`)}
              </option>
            ))}
          </select>
        )}
      </div>
      <p>{explain}</p>
      <div className="ci-scroll">
        <table>
          <thead>
            <tr>
              <th>{t("监控项", "Monitor")}</th>
              {columns.map((c) => (
                <th
                  key={c}
                  data-tip={
                    c === endToEndColumn
                      ? endToEndTip
                      : fields.find((m) => m.name === c)?.tip
                  }
                >
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const prev = cells(r.previous);
              return (
                <tr key={r.monitor}>
                  <th data-tip={title(r)}>
                    {r.name || r.monitor}
                    <small>{r.monitor}</small>
                  </th>
                  {cells(r.current).map((v, i) => (
                    <td key={i}>
                      {v}
                      <small>{prev[i]}</small>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Routing({ rows, money }: { rows: Row[]; money: Metric["format"] }) {
  const [minimum, setMinimum] = useState("30"),
    [weights, setWeights] = useState(equal);
  const threshold = Number(minimum),
    valid = Number.isSafeInteger(threshold) && threshold >= 1;
  const { winners, reasons, candidates, total } = recommendations(
    rows,
    valid ? threshold : Infinity,
    weights,
  );
  return (
    <section className="ci-panel ci-routing">
      <div className="ci-heading">
        <h3>{t("智能路由建议", "Smart routing recommendations")}</h3>
        <label>
          {t("最低同条件样本", "Minimum samples under these conditions")}{" "}
          <input
            aria-label={t(
              "最低同条件样本",
              "Minimum samples under these conditions",
            )}
            type="number"
            min="1"
            step="1"
            value={minimum}
            onChange={(e) => setMinimum(e.target.value)}
          />
        </label>
      </div>
      <div className="ci-weights">
        {weights.map((w, i) => (
          <label key={i} data-tip={rules[i]}>
            {choices[i]}{" "}
            <input
              type="range"
              min="0"
              max="100"
              value={w}
              onChange={(e) =>
                setWeights(
                  weights.map((v, j) => (j === i ? Number(e.target.value) : v)),
                )
              }
            />
            <b>{w}</b>
          </label>
        ))}
        <button
          type="button"
          data-tip={t("恢复五项等权", "Reset all five weights to 20")}
          onClick={() => setWeights(equal)}
        >
          {t("等权", "Equal weights")}
        </button>
      </div>
      {!valid ? (
        <p role="alert">
          {t(
            "最低样本需为正整数",
            "Minimum sample size must be a positive integer.",
          )}
        </p>
      ) : (
        <>
          <div className="ci-picks">
            {choices.map((name, i) => {
              const picks = winners[i],
                best = picks[0];
              const value = best?.values[i];
              return (
                <div key={name} data-tip={rules[i]}>
                  <span>{name}</span>
                  <strong>
                    {best
                      ? picks
                          .map((c) => c.row.name || c.row.monitor)
                          .join(t("、", ", "))
                      : "—"}
                  </strong>
                  <small>
                    {!best
                      ? i === weights.length && !total
                        ? t("请设置权重", "Set at least one weight")
                        : t("无合格线路", "No eligible routes")
                      : i === 1
                        ? money(-value)
                        : i === 2
                          ? num(-value) + " ms"
                          : i === weights.length
                            ? num(value) + t(" 分", " / 100")
                            : t("下界 ", "Lower bound: ") + pct(value)}
                  </small>
                </div>
              );
            })}
          </div>
          <div className="ci-meta">
            {candidates.length} / {rows.length}{" "}
            {t(
              "条合格 · 仅供参考，不自动切换",
              "eligible · Recommendations only. Routes never switch automatically.",
            )}
            {candidates.length === 1
              ? t(" · 暂无合格对手", " · No other eligible routes")
              : ""}
          </div>
          <div className="ci-tags">
            {candidates.map((c) => (
              <span key={c.row.monitor} data-tip={title(c.row)}>
                {c.row.name || c.row.monitor} ·{" "}
                {total
                  ? num(c.values[weights.length]) + t(" 分", " / 100")
                  : t("已入选", "Eligible")}
              </span>
            ))}
            {Array.from(reasons, ([r, reason]) => (
              <span className="ci-out" key={r.monitor} data-tip={title(r)}>
                {r.name || r.monitor} · {reason}
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export function Insights({ config, from, to, refresh, currency }: Props) {
  const [loaded, setLoaded] = useState<{ url: string; report: Report } | null>(
    null,
  );
  const [error, setError] = useState(""),
    [group, setGroup] = useState("");
  const url = `./api/insights?from=${from}&to=${to}&currency=${currency}`;
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    async function load() {
      const res = await fetch(url, {
        headers: { "X-CandyWatch": "1" },
        signal: controller.signal,
      });
      if (!res.ok)
        throw new Error(
          `${t("洞察读取失败", "Failed to load insights")} · ${res.status} ${serverMessage(await res.text())}`,
        );
      const report: Report = await res.json();
      if (!controller.signal.aborted) setLoaded({ url, report });
    }
    load().catch((e) => {
      if (!controller.signal.aborted) setError(String(e));
    });
    return () => controller.abort();
  }, [url, refresh, config.revision]);
  if (error)
    return (
      <p className="empty" role="alert">
        {error}
      </p>
    );
  if (!loaded || loaded.url !== url)
    return (
      <p className="empty" role="status">
        {t("正在分析检测记录…", "Analyzing check results…")}
      </p>
    );
  const { report } = loaded;
  if (!report.rows.length)
    return (
      <p className="empty">
        {t(
          "本期与上期均无检测记录",
          "No check results for the current or previous period.",
        )}
      </p>
    );
  const groups = new Map<string, Row[]>();
  for (const row of report.rows) {
    const k = condition(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(row);
  }
  const keys = [...groups.keys()].sort(
    (a, b) =>
      Number(groups.get(b)!.some((r) => r.current.n)) -
        Number(groups.get(a)!.some((r) => r.current.n)) || a.localeCompare(b),
  );
  const active = groups.has(group) ? group : keys[0],
    rows = groups.get(active)!;
  const money = (x: Value) =>
    x === null
      ? "—"
      : (currency === "USD" ? "$" : "¥") +
        x.toLocaleString(locale, {
          maximumSignificantDigits: 5,
          minimumFractionDigits: 2,
        });
  const items = metrics(money, to - from);
  return (
    <div className="cw-insights">
      <div className="ci-heading">
        <h3>{t("比较条件", "Comparison conditions")}</h3>
        <select
          aria-label={t("比较条件", "Comparison conditions")}
          value={active}
          onChange={(e) => setGroup(e.target.value)}
        >
          {keys.map((k) => {
            const g = groups.get(k)!;
            return (
              <option key={k} value={k}>
                {label(g[0])} · {g.length}{" "}
                {t("项", g.length === 1 ? "monitor" : "monitors")}
              </option>
            );
          })}
        </select>
      </div>
      <Routing rows={rows} money={money} />
      <Breakdown rows={rows} items={items} />
      <Overview
        key={active}
        report={report}
        rows={rows}
        from={from}
        to={to}
        items={items}
        money={money}
      />
    </div>
  );
}
