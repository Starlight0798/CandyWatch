import { useEffect, useMemo, useRef, useState } from "react";
import { init, use } from "echarts/core";
import type { EChartsOption, SeriesOption } from "echarts";
import { LineChart } from "echarts/charts";
import {
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Layers,
  RefreshCw,
} from "lucide-react";
import { t, english } from "./i18n";
import { endToEndLabel, endToEndPercent, endToEndTip } from "./endToEnd";
import { useCurrency } from "./pricing";
import { summarizeCost } from "./Cost";
import type {
  Comparison,
  Config,
  Currency,
  Monitor,
  Run,
  TimeSpan,
} from "./types";
import "./compare.css";

use([
  LineChart,
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  SVGRenderer,
]);

type Props = {
  model?: string;
  onModelChange: (value: string) => void;
  config: Config;
  span: TimeSpan;
  show: (run: Run) => void;
  load: (
    ids: string[],
    hours: number,
    common: boolean,
  ) => Promise<Comparison[]>;
  latest: number;
};

const minutes = { 1: 1, 6: 5, 24: 15, 168: 60 };
const HOUR = 3600;
const MAX_POINTS = 744;
const streamKeys = ["ttft", "tps"] as const;
const rateKeys = [
  "rate",
  "endToEnd",
  "math",
  "adherence",
  "availability",
] as const;
type RateKey = (typeof rateKeys)[number];
const metrics = [
  ...rateKeys,
  "latency",
  ...streamKeys,
  "cost",
  "perPass",
] as const;
type Metric = (typeof metrics)[number];
const titles = {
  rate: t("严格通过率", "Strict pass rate"),
  endToEnd: endToEndLabel,
  math: t("数学正确率", "Math accuracy"),
  adherence: t("格式遵循率", "Format compliance"),
  availability: t("可用率", "Availability"),
  latency: t("平均延迟", "Avg. latency"),
  ttft: "TTFT",
  tps: "TPS",
  cost: t("次均费用", "Cost per call"),
  perPass: t("答对成本", "Cost per pass"),
};
const tips = {
  rate: t(
    "通过 ÷ 有效回答，数值正确且格式合规才通过",
    "Passes ÷ valid responses. Both the number and the format must be correct",
  ),
  endToEnd: endToEndTip,
  math: t(
    "通过 ÷ 格式合规回答，格式错误的数值正误未知，不计入数学正确率",
    "Passes ÷ format-compliant responses. Format errors are excluded because the number cannot be verified",
  ),
  adherence: t(
    "格式合规回答 ÷ 有效回答，格式合规包括通过和答错",
    "Format-compliant ÷ valid responses. Compliant responses include passes and wrong answers",
  ),
  availability: t(
    "有效样本数 ÷ 全部请求数，超时、接口错误和响应不完整均为不可用",
    "Valid responses ÷ all requests. Timeouts, API errors and incomplete responses count as unavailable",
  ),
  latency: t(
    "所有请求的总延迟 ÷ 请求次数，含超时和接口错误",
    "Total latency ÷ all requests, including timeouts and API errors",
  ),
  ttft: t(
    "平均首字延迟：从发起请求到收到首段可见文本，含已输出文本后中断的流式请求，越低越好",
    "Average time to first token: time from request to first visible text, including streams interrupted after text appeared. Lower is better",
  ),
  tps: t(
    "平均端到端吞吐量：每次上报的输出 Token（含推理）÷ 请求总耗时（秒），仅统计成功完成的流式请求，非瞬时生成速度，越高越好",
    "Average end-to-end throughput: reported output tokens (including reasoning) divided by total request time in seconds for each completed stream. This measures overall throughput, not instantaneous speed. Higher is better",
  ),
  cost: t(
    "所选版本预估总费用 ÷ 请求次数。费用不全时次均未知，另列小计与覆盖次数，小计不参与排名",
    "Estimated cost for the selected version ÷ requests. With incomplete pricing, the average is unknown. The subtotal and coverage are shown separately and excluded from rankings",
  ),
  perPass: t(
    "所选版本预估总费用（含失败请求）÷ 严格通过次数，越低越好",
    "Estimated cost for the selected version (including failed requests) ÷ strict passes. Lower is better",
  ),
};
const isPercent = (key: Metric): key is RateKey =>
  rateKeys.some((k) => k === key);
const isStream = (key: Metric) => key === "ttft" || key === "tps";
const locale = english ? "en-US" : "zh-CN";
const requests = (n: number) =>
  `${n} ${t("次请求", n === 1 ? "request" : "requests")}`;
const samples = (n: number) =>
  `${n} ${t("个样本", n === 1 ? "sample" : "samples")}`;
const noSamples = t("无样本", "No samples");
const avgTokens = t("平均输入 / 推理", "Avg. input / reasoning");
const failures = t("异常", "Failures");
const disabled = t(" · 已停用", " · Disabled");
const count = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const streamValue = new Intl.NumberFormat(locale);
const symbol = { CNY: "¥", USD: "$" };
const amount = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 8,
});
const multiplier = new Intl.NumberFormat(locale, {
  maximumSignificantDigits: 6,
});
const isCost = (key: Metric) => key === "cost" || key === "perPass";
const effortName = (value: Monitor["effort"]) =>
  value === "" ? t("不指定", "Unspecified") : value;

function format(key: Metric, value: number | null, currency: Currency) {
  if (value === null) return "—";
  if (isPercent(key)) return `${value.toFixed(1)}%`;
  if (isStream(key))
    return `${streamValue.format(value)} ${key === "ttft" ? "ms" : "tok/s"}`;
  if (key === "latency") return `${count.format(value)} ms`;
  if (value > 0 && value < 1e-8) return `<${symbol[currency]}0.00000001`;
  return symbol[currency] + amount.format(value);
}

const palette = [
  "#2563eb",
  "#0d9488",
  "#d97706",
  "#8955da",
  "#db5081",
  "#0891b2",
  "#659329",
  "#c5613e",
];
function routesFor(config: Config, model: string) {
  const providers = new Map(config.providers.map((p) => [p.id, p]));
  const groups = new Map(config.connections.map((c) => [c.id, c]));
  const groupColors = new Map<string, string>();
  return config.monitors
    .filter((m) => m.model === model)
    .map((monitor, i) => {
      const group = groups.get(monitor.connection);
      if (!group)
        throw new Error(
          t(
            `监控「${monitor.name}」缺少分组 ${monitor.connection}`,
            `Monitor “${monitor.name}” references missing group ${monitor.connection}`,
          ),
        );
      const provider = providers.get(group.provider);
      if (!provider)
        throw new Error(
          t(
            `分组「${group.name}」缺少供应商 ${group.provider}`,
            `Group “${group.name}” references missing provider ${group.provider}`,
          ),
        );
      const protocol =
        monitor.protocol === "" ? group.protocol : monitor.protocol;
      const name = `${provider.name} / ${group.name} · ${monitor.name}`;
      const enabled = provider.enabled && group.enabled && monitor.enabled;
      const hue =
        i < palette.length ? palette[i] : `hsl(${i * 137.508} 62% 46%)`;
      const color = `color-mix(in srgb, ${hue}, white var(--cmp-lift))`;
      const groupKey = JSON.stringify([group.id, monitor.effort]);
      if (!groupColors.has(groupKey)) groupColors.set(groupKey, color);
      return {
        monitor,
        provider,
        group,
        protocol,
        name,
        enabled,
        color,
        groupKey,
        groupColor: groupColors.get(groupKey)!,
      };
    });
}

type Route = ReturnType<typeof routesFor>[number];

// Aggregate counts before dividing: bucket sizes and token coverage can differ.
function summarize(rows: Comparison[], currency: Currency) {
  let pass = 0,
    wrong = 0,
    format = 0,
    incomplete = 0,
    timeout = 0,
    error = 0,
    ms = 0;
  let streamCount = 0,
    ttftCount = 0,
    ttftSum = 0,
    tpsCount = 0,
    tpsSum = 0;
  let inputCount = 0,
    inputSum = 0,
    reasoningCount = 0,
    reasoningSum = 0;
  const { totalCost, partialCost } = summarizeCost(rows, currency);
  let failure: Run | null = null;
  for (const b of rows) {
    pass += b.pass;
    wrong += b.wrong;
    format += b.format;
    incomplete += b.incomplete;
    timeout += b.timeout;
    error += b.error;
    ms += b.ms;
    streamCount += b.streamCount;
    ttftCount += b.ttftCount;
    ttftSum += b.ttftSum;
    tpsCount += b.tpsCount;
    tpsSum += b.tpsSum;
    inputCount += b.inputCount;
    inputSum += b.inputSum;
    reasoningCount += b.reasoningCount;
    reasoningSum += b.reasoningSum;
    if (
      b.failure &&
      (!failure ||
        b.failure.at > failure.at ||
        (b.failure.at === failure.at && b.failure.id > failure.id))
    )
      failure = b.failure;
  }
  const compliant = pass + wrong;
  const judged = compliant + format;
  const n = judged + incomplete + timeout + error;
  return {
    n,
    judged,
    pass,
    compliant,
    failure,
    failed: n - pass,
    breakdown: t(
      `答错 ${wrong} · 格式错误 ${format} · 不完整 ${incomplete} · 超时 ${timeout} · 接口错误 ${error}`,
      `Wrong: ${wrong} · Format errors: ${format} · Incomplete: ${incomplete} · Timeouts: ${timeout} · API errors: ${error}`,
    ),
    availability: n ? (100 * judged) / n : null,
    rate: judged ? (100 * pass) / judged : null,
    endToEnd: endToEndPercent(pass, n),
    math: compliant ? (100 * pass) / compliant : null,
    adherence: judged ? (100 * compliant) / judged : null,
    latency: n ? ms / n : null,
    streamCount,
    mode: !n
      ? noSamples
      : !streamCount
        ? t("非流式", "Non-streaming")
        : streamCount === n
          ? t("流式", "Streaming")
          : t("混合模式", "Mixed mode"),
    ttftCount,
    tpsCount,
    ttft: ttftCount ? ttftSum / ttftCount : null,
    tps: tpsCount ? tpsSum / tpsCount : null,
    cost: n && totalCost !== null ? totalCost / n : null,
    perPass: pass && totalCost !== null ? totalCost / pass : null,
    partialCost,
    input: inputCount ? count.format(inputSum / inputCount) : "—",
    reasoning: reasoningCount
      ? count.format(reasoningSum / reasoningCount)
      : "—",
    inputCount,
    reasoningCount,
  };
}

function fraction(key: RateKey, stats: ReturnType<typeof summarize>) {
  const { pass, compliant, judged, n } = stats;
  switch (key) {
    case "rate":
      return `${pass} / ${judged}`;
    case "endToEnd":
      return `${pass} / ${n}`;
    case "math":
      return `${pass} / ${compliant}`;
    case "adherence":
      return `${compliant} / ${judged}`;
    case "availability":
      return `${judged} / ${n}`;
  }
}

function groupBy<T, K>(rows: T[], key: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = groups.get(id);
    if (list) list.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

function collect(
  routes: Route[],
  rows: Comparison[],
  currency: Currency,
  grouped: boolean,
  step: number,
) {
  const groups = new Map(
    routes.map((r) => [r.monitor.id, new Map<number, Comparison>()]),
  );
  for (const row of rows) {
    const buckets = groups.get(row.monitor);
    if (!buckets || buckets.has(row.at))
      throw new Error(
        `${t("异常的比较数据：", "Invalid comparison data: ")}${row.monitor} @ ${row.at}`,
      );
    buckets.set(row.at, row);
  }
  const lines = groupBy(routes, (r) => (grouped ? r.groupKey : r.monitor.id));
  return Array.from(lines, ([id, members]) => {
    const route = members[0];
    const { provider, group, monitor } = route;
    const samples = members.flatMap((m) => [
      ...groups.get(m.monitor.id)!.values(),
    ]);
    const intervals = groupBy(samples, (b) => Math.floor(b.at / step) * step);
    const points = new Map(
      [...intervals].map(([at, buckets]) => [at, summarize(buckets, currency)]),
    );
    return {
      id,
      provider,
      group,
      effort: monitor.effort,
      name: grouped
        ? `${provider.name} / ${group.name} · ${effortName(monitor.effort)}`
        : route.name,
      description: members
        .map(
          (m) =>
            `${m.monitor.name} · ${m.protocol}${m.enabled ? "" : disabled}`,
        )
        .join(t("、", ", ")),
      color: grouped ? route.groupColor : route.color,
      points,
      ...summarize(samples, currency),
    };
  });
}
type Result = ReturnType<typeof collect>[number];

function trendTip(
  results: Result[],
  metric: Metric,
  at: number,
  time: string,
  currency: Currency,
) {
  // ECharts accepts a DOM node, so route names stay plain text.
  const tip = document.createElement("div");
  tip.className = "cmp-tip";
  const header = document.createElement("div");
  header.textContent = time;
  const title = document.createElement("span");
  title.textContent = isCost(metric)
    ? `${titles[metric]} (${currency})`
    : titles[metric];
  header.append(title);
  tip.append(header);
  for (const r of results) {
    const p = r.points.get(at);
    const row = document.createElement("div");
    const dot = document.createElement("i");
    dot.style.background = r.color;
    const name = document.createElement("span");
    name.textContent = r.name;
    const value = document.createElement("strong");
    value.textContent = p ? format(metric, p[metric], currency) : "—";
    const detail = document.createElement("small");
    if (!p) detail.textContent = noSamples;
    else if (isCost(metric) && p.partialCost)
      detail.textContent = p.partialCost;
    else if (isPercent(metric))
      detail.textContent = `${fraction(metric, p)} · ${requests(p.n)}`;
    else if (isStream(metric)) {
      const coverage =
        p.streamCount > 0 && p.streamCount < p.n
          ? `${t("流式", "Streaming")} ${p.streamCount} / ${p.n}`
          : requests(p.n);
      detail.textContent = `${samples(p[`${metric}Count`])} · ${p.mode} · ${coverage}`;
    } else
      detail.textContent = `${p.pass} ${t("次答对", "passed")} · ${p.judged} ${t("次有效", "valid")} · ${requests(p.n)}`;
    if (p?.failed) {
      const failed = document.createElement("span");
      failed.textContent = ` · ${p.failed} ${t("异常", "failed")}`;
      detail.append(failed);
    }
    row.append(dot, name, value, detail);
    tip.append(row);
  }
  return tip;
}

function Trend({
  results,
  span,
  step,
  metric,
  show,
}: {
  results: Result[];
  span: TimeSpan;
  step: number;
  metric: Metric;
  show: Props["show"];
}) {
  const currency = useCurrency();
  const host = useRef<HTMLDivElement>(null);
  const hasData = results.some((r) =>
    [...r.points.values()].some((p) => p[metric] !== null),
  );
  useEffect(() => {
    if (!host.current) return;
    const chart = init(host.current, undefined, { renderer: "svg" });
    const first = Math.floor(span.from / step) * step;
    const axis = Array.from(
      { length: Math.ceil((span.to - first) / step) },
      (_, i) => first + i * step,
    );
    const marks = groupBy(
      span.marks.filter(({ at }) => at >= span.from && at < span.to),
      ({ at }) => Math.floor((at - first) / step),
    );
    const date = new Intl.DateTimeFormat(locale, {
      year:
        new Date(span.from * 1000).getFullYear() !==
        new Date((span.to - 1) * 1000).getFullYear()
          ? "numeric"
          : undefined,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const labels = axis.map((at) => date.format(at * 1000));
    const label = {
      color: "var(--muted)",
      fontSize: 11,
      hideOverlap: true,
      margin: 12,
    };
    const options: EChartsOption = {
      animation: false,
      textStyle: { fontFamily: getComputedStyle(host.current).fontFamily },
      grid: { top: 14, left: 2, right: 8, bottom: 5, outerBoundsMode: "same" },
      tooltip: {
        trigger: "axis",
        // Leave the hovered failure marker clickable even on narrow charts.
        position: ([x, y], _params, _dom, _rect, { contentSize, viewSize }) => {
          const [width, height] = contentSize;
          const [w, h] = viewSize;
          const gap = 12;
          const top = Math.max(0, Math.min(y - height / 2, h - height));
          if (x + gap + width <= w) return [x + gap, top];
          if (x >= width + gap) return [x - width - gap, top];
          return [(w - width) / 2, y < h / 2 ? y + gap : y - height - gap];
        },
        enterable: true,
        transitionDuration: 0,
        axisPointer: {
          type: "line",
          lineStyle: {
            color: "var(--muted)",
            opacity: 0.5,
            type: "dashed",
            width: 1,
          },
        },
        backgroundColor: "var(--card)",
        borderColor: "var(--line)",
        borderWidth: 1,
        padding: 0,
        textStyle: { color: "var(--text)", fontSize: 12 },
        extraCssText:
          "border-radius:9px;box-shadow:0 4px 20px #0002;width:min(320px,94%);max-height:90%;overflow:auto;white-space:normal;z-index:10;",
        formatter: (params) => {
          const { dataIndex } = Array.isArray(params) ? params[0] : params;
          const changes = marks.get(dataIndex);
          const tip = trendTip(
            results,
            metric,
            axis[dataIndex],
            labels[dataIndex],
            currency,
          );
          if (changes) {
            const note = document.createElement("small");
            note.textContent = `${t("配置变更", "Configuration change")} · ${changes.map((m) => m.label).join(" · ")}`;
            tip.append(note);
          }
          return tip;
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: axis.length === 1,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "var(--line)" } },
        axisLabel: {
          ...label,
          formatter: (v) => (step >= HOUR ? v : v.slice(-5)),
        },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: isPercent(metric) ? 100 : undefined,
        splitNumber: 4,
        splitLine: { lineStyle: { color: "var(--line)", type: [3, 4] } },
        axisLabel: {
          ...label,
          formatter: (v: number) =>
            isPercent(metric)
              ? `${v}%`
              : isCost(metric)
                ? `${symbol[currency]}${Number(v.toPrecision(3))}`
                : format(metric, v, currency),
        },
      },
      series: results.map((r, index): SeriesOption => {
        const points = axis.map((at) => r.points.get(at));
        return {
          type: "line",
          name: r.name,
          color: r.color,
          markLine:
            index === 0 && marks.size
              ? {
                  symbol: "none",
                  lineStyle: { color: "var(--muted)", type: "dashed" },
                  silent: true,
                  label: { show: false },
                  data: Array.from(marks, ([xAxis, items]) => ({
                    xAxis,
                    name: items.map((m) => m.label).join(" · "),
                  })),
                }
              : undefined,
          symbol: "circle",
          showAllSymbol: true,
          clip: false,
          lineStyle: { width: 2, join: "round", cap: "round" },
          emphasis: { focus: "series", scale: 1.5, lineStyle: { width: 2.5 } },
          data: points.map((p, i) => {
            if (!p || p[metric] === null) return null;
            const isolated =
              points[i - 1]?.[metric] == null &&
              points[i + 1]?.[metric] == null;
            return {
              value: p[metric],
              symbolSize: p.failure ? 8 : isolated ? 6 : 2,
              cursor: p.failure ? "pointer" : "default",
              itemStyle: p.failure
                ? { borderColor: "var(--bad)", borderWidth: 2 }
                : undefined,
            };
          }),
        };
      }),
    };
    chart.setOption(options);
    chart.on("click", (event) => {
      if (event.componentType !== "series" || event.seriesIndex === undefined)
        return;
      const failure = results[event.seriesIndex].points.get(
        axis[event.dataIndex],
      )?.failure;
      if (failure) show(failure);
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(host.current);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [results, span, step, metric, show, currency]);
  if (!hasData)
    return (
      <div className="cmp-chart empty" role="status">
        {isStream(metric)
          ? t(
              `暂无有效的 ${titles[metric]} 样本`,
              `No valid ${titles[metric]} samples`,
            )
          : metric === "math"
            ? t("— 暂无格式合规回答", "— No format-compliant responses")
            : isPercent(metric)
              ? t("— 暂无有效回答", "— No valid responses")
              : metric === "perPass"
                ? t(
                    "暂无费用完整且有严格通过记录的时段",
                    "No intervals with complete pricing and a strict pass",
                  )
                : t("暂无完整费用数据", "No complete cost data")}
      </div>
    );
  return (
    <div
      ref={host}
      className="cmp-chart"
      role="img"
      aria-label={t(
        `各线路${titles[metric]}趋势${isCost(metric) ? `（${currency}）` : ""}`,
        `${titles[metric]} by route over time${isCost(metric) ? ` (${currency})` : ""}`,
      )}
    />
  );
}

function rankRoutes(routes: Result[], sort: Metric, desc: boolean) {
  // The value rank stays attached to the route when another column is sorted.
  const costs = routes
    .flatMap((r) => (r.perPass === null ? [] : [r.perPass]))
    .sort((a, b) => a - b);
  const ranks = new Map<number, number>();
  costs.forEach((cost, i) => {
    if (!ranks.has(cost)) ranks.set(cost, i + 1);
  });
  return routes
    .map((r) => ({
      r,
      rank: r.perPass === null ? null : ranks.get(r.perPass)!,
    }))
    .sort(({ r: a }, { r: b }) => {
      const x = a[sort],
        y = b[sort];
      if (x === null || y === null)
        return Number(x === null) - Number(y === null);
      return desc ? y - x : x - y;
    });
}

function Ranking({
  results,
  show,
}: {
  results: Result[];
  show: Props["show"];
}) {
  const currency = useCurrency();
  const [sort, setSort] = useState<Metric>("perPass");
  const [desc, setDesc] = useState(false);
  const efforts = [...new Set(results.map((r) => r.effort))];
  function sortHeader(key: Metric) {
    const active = sort === key;
    const Arrow = !active ? ArrowUpDown : desc ? ArrowDown : ArrowUp;
    return (
      <th
        key={key}
        scope="col"
        className={`cmp-sort cmp-${key}`}
        aria-sort={active ? (desc ? "descending" : "ascending") : undefined}
      >
        <button
          data-tip={t(
            `${tips[key]}。点击按${titles[key]}排序，再次点击反向`,
            `${tips[key]}. Click to sort by ${isStream(key) ? titles[key] : titles[key].toLowerCase()}. Click again to reverse the order.`,
          )}
          onClick={() => {
            setDesc(active ? !desc : isPercent(key) || key === "tps");
            setSort(key);
          }}
        >
          {titles[key]}
          <Arrow size={13} />
        </button>
      </th>
    );
  }
  return (
    <section className="cmp-ranking">
      <div className="cmp-heading">
        <h2>{t("线路性价比排名", "Route rankings by value")}</h2>
        <p>
          {t(
            "同一模型、同一推理强度内，按答对成本从低到高排名。费用不全或无严格通过记录的线路不参与排名。",
            "Routes with the same model and reasoning effort are ranked by cost per pass, lowest first. Routes with incomplete pricing or no strict passes are excluded.",
          )}
        </p>
        <p className="cmp-formulas">
          <span>
            {t(
              `答对成本 = 所选版本请求的预估总费用（含失败请求，${currency === "CNY" ? "人民币 CNY" : "美元额度 USD"}）÷ 严格通过次数`,
              `Cost per pass = estimated cost of requests for the selected version (including failures, in ${currency === "CNY" ? "CNY" : "USD credits"}) ÷ strict passes`,
            )}
          </span>
          <span>
            {t(
              "可用率 = 有效 / 全部请求",
              "Availability = valid / all requests",
            )}
          </span>
          <span>
            {t("严格通过率 = 通过 / 有效", "Strict pass rate = passes / valid")}
          </span>
          <span>
            {endToEndLabel} = {t("严格通过 / 全部请求", "strict passes / all requests")}
          </span>
          <span>
            {t(
              "数学正确率 = 通过 / 合规",
              "Math accuracy = passes / compliant",
            )}
          </span>
          <span>
            {t(
              "格式遵循率 = 合规 / 有效",
              "Format compliance = compliant / valid",
            )}
          </span>
        </p>
      </div>
      <table aria-label={t("线路排名", "Route rankings")}>
        <thead>
          <tr>
            <th scope="col">
              {t("名次 · 供应商 / 分组", "Rank · Provider / group")}
            </th>
            {sortHeader("perPass")}
            {rateKeys.map((key) =>
              key === "rate" || key === "endToEnd" || key === "availability" ? (
                sortHeader(key)
              ) : (
                <th
                  key={key}
                  scope="col"
                  className="cmp-diagnostic"
                  data-tip={tips[key]}
                >
                  {titles[key]}
                </th>
              ),
            )}
            {sortHeader("latency")}
            {sortHeader("ttft")}
            {sortHeader("tps")}
            {sortHeader("cost")}
            <th
              scope="col"
              className="cmp-tokens"
              data-tip={t(
                "平均输入和推理 Token 数，仅统计有用量记录的请求",
                "Average input and reasoning tokens for requests with reported usage",
              )}
            >
              {avgTokens}
            </th>
            <th scope="col" className="cmp-errors">
              {failures}
            </th>
          </tr>
        </thead>
        {efforts.map((effort) => (
          <tbody key={effort}>
            {efforts.length > 1 && (
              <tr className="cmp-effort">
                <th scope="rowgroup" colSpan={8 + rateKeys.length}>
                  {t("推理强度", "Reasoning effort")} · {effortName(effort)}
                </th>
              </tr>
            )}
            {rankRoutes(
              results.filter((r) => r.effort === effort),
              sort,
              desc,
            ).map(({ r, rank }) => (
              <RankingRow key={r.id} r={r} rank={rank} show={show} />
            ))}
          </tbody>
        ))}
      </table>
    </section>
  );
}

function RankingRow({
  r,
  rank,
  show,
}: {
  r: Result;
  rank: number | null;
  show: Props["show"];
}) {
  const currency = useCurrency();
  const effective = (r.group.multiplier * r.provider.paid) / r.provider.credits;
  const failure = r.failure;
  return (
    <tr>
      <th scope="row">
        <div
          className="cmp-id"
          data-tip={`${r.provider.name} / ${r.group.name} · ${r.description} · ${effortName(r.effort)}`}
        >
          <span
            className="cmp-index"
            data-rank={rank}
            aria-label={
              rank === null
                ? t("未排名", "Unranked")
                : t(`第 ${rank} 名`, `Rank ${rank}`)
            }
          >
            {rank === null ? "—" : rank}
          </span>
          <i style={{ background: r.color }} />
          <div>
            <b>
              {r.provider.name} <span>/</span> {r.group.name}
            </b>
            <small>
              {r.description} · {effortName(r.effort)}
            </small>
            <small
              className="cmp-multipliers"
              data-tip={t(
                `当前等效倍率 = 分组倍率 × 实付 ${r.provider.paid} CNY ÷ 额度 ${r.provider.credits} USD。历史费用按检测时的费率统计，缺少充值比例时按 1:1 折算`,
                `Current effective multiplier = group multiplier × ${r.provider.paid} CNY paid ÷ ${r.provider.credits} USD in credits. Historical costs use rates at check time, assuming 1:1 if the top-up rate is missing.`,
              )}
            >
              <span>
                {t("分组倍率", "Group multiplier")} ×{r.group.multiplier}
              </span>
              <span>
                {t("等效倍率", "Effective multiplier")} ×
                {multiplier.format(effective)}
              </span>
            </small>
          </div>
        </div>
      </th>
      <td data-label={titles.perPass} data-tip={tips.perPass}>
        {r.perPass !== null ? (
          <strong className="cmp-value">
            {format("perPass", r.perPass, currency)}
          </strong>
        ) : (
          <span>
            {!r.n ? noSamples : !r.pass ? "—" : t("费用未知", "Unknown cost")}
          </span>
        )}
      </td>
      {rateKeys.map((key) => (
        <td key={key} data-label={titles[key]} data-tip={tips[key]}>
          <strong>{format(key, r[key], currency)}</strong>
          <small>{fraction(key, r)}</small>
          {r[key] !== null && (
            <div className="cmp-bar">
              <div style={{ width: `${r[key]}%`, background: r.color }} />
            </div>
          )}
        </td>
      ))}
      <td data-label={titles.latency} data-tip={tips.latency}>
        {format("latency", r.latency, currency)}
        {r.n > 0 && (
          <small
            data-tip={t(
              `流式 ${r.streamCount} / 全部 ${r.n} 次请求`,
              `Streaming: ${r.streamCount} / ${requests(r.n)}`,
            )}
          >
            {r.mode}
          </small>
        )}
      </td>
      {streamKeys.map((key) => (
        <td key={key} data-label={titles[key]} data-tip={tips[key]}>
          {format(key, r[key], currency)}
          <small>{samples(r[`${key}Count`])}</small>
        </td>
      ))}
      <td data-label={titles.cost} data-tip={tips.cost}>
        {r.n && r.cost === null
          ? t("未知", "Unknown")
          : format("cost", r.cost, currency)}
        {r.partialCost && (
          <small className="cmp-partial">{r.partialCost}</small>
        )}
      </td>
      <td
        data-label={avgTokens}
        data-tip={t(
          `仅统计有用量记录的请求：输入 ${r.inputCount} 次，推理 ${r.reasoningCount} 次（Tokens）`,
          `Requests reporting token usage: ${r.inputCount} for input, ${r.reasoningCount} for reasoning`,
        )}
      >
        {r.input} <span>/</span> {r.reasoning}
      </td>
      <td data-label={failures}>
        {failure ? (
          <button
            className="cmp-failure"
            data-tip={`${r.breakdown}${t(`，查看最近异常（第 ${failure.round} 轮）`, `. View latest failure (round ${failure.round})`)}`}
            aria-label={t(
              `查看${r.name}最近异常`,
              `View latest failure for ${r.name}`,
            )}
            onClick={() => show(failure)}
          >
            {r.failed}
            <ChevronRight size={14} />
          </button>
        ) : r.n ? (
          r.failed
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

function ComparisonData({
  routes,
  hours,
  span,
  common,
  grouped,
  load,
  latest,
  show,
  metric,
}: Omit<Props, "config" | "onModelChange" | "model"> & {
  routes: Route[];
  hours: keyof typeof minutes;
  common: boolean;
  grouped: boolean;
  metric: Metric;
}) {
  const currency = useCurrency();
  const [rows, setRows] = useState<Comparison[]>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(true);
  // Keep the same selection across polling snapshots until the query or config revision changes.
  const [selection] = useState(routes);
  useEffect(() => {
    let active = true;
    setError(undefined);
    setPending(true);
    load(
      selection.map((r) => r.monitor.id),
      hours,
      common,
    ).then(
      (data) => {
        if (active) {
          setRows(data);
          setPending(false);
        }
      },
      (reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : String(reason));
          setPending(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [load, selection, hours, common, latest, retry]);
  const interval = minutes[hours] * 60;
  // Fold whole server buckets before computing rates so long ranges stay bounded.
  const step =
    interval * Math.ceil((span.to - span.from) / (interval * MAX_POINTS));
  const results = useMemo(
    () => rows && collect(selection, rows, currency, grouped, step),
    [selection, rows, currency, grouped, step],
  );
  if (error !== undefined)
    return (
      <div className="empty" role="alert">
        <h2>{t("比较数据加载失败", "Could not load comparison data")}</h2>
        <p>{error}</p>
        <button
          onClick={() => setRetry(retry + 1)}
          data-tip={t(
            "重新加载当前线路的比较数据",
            "Reload comparison data for the selected routes",
          )}
        >
          <RefreshCw size={15} />
          {t("重试", "Retry")}
        </button>
      </div>
    );
  if (!results)
    return (
      <div className="empty" role="status">
        {t("正在加载比较数据…", "Loading comparison data…")}
      </div>
    );
  const sampled = results.filter((r) => r.n > 0).length;
  if (!sampled)
    return (
      <div className="empty" role="status">
        <h2>
          {common
            ? t("暂无共同轮次", "No shared rounds")
            : t("此范围内没有检测记录", "No checks in this range")}
        </h2>
        <p>
          {common
            ? t(
                "仅保留所有所选线路都参与的轮次。试试关闭开关、减少线路或扩大范围。",
                "Only rounds shared by all selected routes are shown. Turn off this filter, select fewer routes or extend the time range.",
              )
            : t(
                "请选择其他线路或扩大时间范围。",
                "Select other routes or extend the time range.",
              )}
        </p>
      </div>
    );
  const reportCoverage = isStream(metric) || isPercent(metric);
  const covered = reportCoverage
    ? results.filter((r) => r[metric] !== null).length
    : sampled;
  const mixed =
    results.some((r) => r.streamCount > 0) &&
    results.some((r) => r.streamCount < r.n);
  return (
    <>
      <Trend
        results={results}
        span={span}
        step={step}
        metric={metric}
        show={show}
      />
      <div className="cmp-note" role="status">
        <span>
          {pending && t("刷新中 · ", "Refreshing · ")}
          {t(
            `${covered} / ${results.length} ${grouped ? "组" : "项监控"}有${reportCoverage ? ` ${titles[metric]} ` : ""}样本 · 每 ${step > HOUR ? `${step / HOUR} 小时` : `${step / 60} 分钟`}汇总`,
            `${grouped ? "Groups" : "Monitors"} with samples${reportCoverage ? ` (${titles[metric]})` : ""}: ${covered} / ${results.length} · ${step > HOUR ? `${step / HOUR}-hour` : `${step / 60}-minute`} intervals`,
          )}
        </span>
        {mixed && (
          <span
            data-tip={t(
              "所选请求含流式与非流式两种模式，TTFT 和 TPS 仅统计各自有数据的流式请求",
              "Selection includes streaming and non-streaming requests. TTFT and TPS each use only streams reporting that metric.",
            )}
          >
            {t(
              "混合模式 · TTFT 和 TPS 仅计流式请求",
              "Mixed mode · TTFT and TPS use streaming requests only",
            )}
          </span>
        )}
        {covered === 1 ? (
          <span>
            {t(
              `至少需要${grouped ? "两组" : "两项监控"}有样本才能横向比较`,
              `Comparison requires samples from at least two ${grouped ? "groups" : "monitors"}`,
            )}
          </span>
        ) : (
          !common && (
            <span>
              {t(
                "各线路样本可能来自不同轮次",
                "Route samples may come from different rounds",
              )}
            </span>
          )
        )}
        {results.some((r) =>
          [...r.points.values()].some((p) => p.failure && p[metric] !== null),
        ) && (
          <span className="cmp-hint">
            {t(
              "点击红圈查看该时段最近异常",
              "Click a red circle to see the latest failure in that interval",
            )}
          </span>
        )}
      </div>
      <Ranking results={results} show={show} />
    </>
  );
}

export function Compare({ config, show, load, latest, span, model: chosen, onModelChange }: Props) {
  const currency = useCurrency();
  const models = [...new Set(config.monitors.map((m) => m.model))];
  const model =
    chosen !== undefined && models.includes(chosen)
      ? chosen
      : (models.find(
          (value) =>
            config.monitors.filter((m) => m.model === value).length > 1,
        ) ?? models[0]);
  const [provider, setProvider] = useState("");
  const [group, setGroup] = useState("");
  const [effort, setEffort] = useState("all");
  const duration = (span.to - span.from) / HOUR;
  const hours =
    duration <= 1 ? 1 : duration <= 6 ? 6 : duration <= 24 ? 24 : 168;
  const [common, setCommon] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [metric, setMetric] = useState<Metric>("rate");
  const routes = useMemo(() => routesFor(config, model), [config, model]);
  const providers = new Map(
    routes.map((r) => [r.provider.id, r.provider.name]),
  );
  const groups = new Map(
    routes
      .filter((r) => provider === "" || provider === r.provider.id)
      .map((r) => [
        r.group.id,
        provider === "" ? `${r.provider.name} / ${r.group.name}` : r.group.name,
      ]),
  );
  const efforts = new Set(routes.map((r) => r.monitor.effort));
  const matches = routes.filter(
    (r) =>
      groups.has(r.group.id) &&
      (!group || r.group.id === group) &&
      (effort === "all" || effort === r.monitor.effort),
  );
  const selected = matches.filter((r) => !excluded.includes(r.monitor.id));
  function reset() {
    setProvider("");
    setGroup("");
    setEffort("all");
    setExcluded([]);
  }
  if (!models.length)
    return (
      <div className="panel empty">
        <Layers size={28} />
        <h2>{t("暂无可比较的模型", "No models to compare")}</h2>
        <p>
          {t(
            "为同一模型在不同供应商或分组下建立监控，即可比较线路。",
            "To compare routes, create monitors for the same model across different providers or groups.",
          )}
        </p>
      </div>
    );
  return (
    <div className="cmp-view">
      <div
        className="cmp-filters"
        role="group"
        aria-label={t("线路筛选", "Route filters")}
      >
        <label>
          {t("模型", "Model")}
          <select
            value={model}
            data-tip={t(
              "只比较模型 ID 完全相同的监控",
              "Compare only monitors with identical model IDs",
            )}
            onChange={(e) => {
              onModelChange(e.target.value);
              reset();
            }}
          >
            {models.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
        <label>
          {t("供应商", "Provider")}
          <select
            value={provider}
            data-tip={t("按供应商筛选线路", "Filter routes by provider")}
            onChange={(e) => {
              setProvider(e.target.value);
              setGroup("");
              setExcluded([]);
            }}
          >
            <option value="">{t("全部供应商", "All providers")}</option>
            {[...providers].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
        <label>
          {t("分组", "Group")}
          <select
            value={group}
            data-tip={t(
              "按供应商下的连接分组筛选",
              "Filter by a provider’s connection group",
            )}
            onChange={(e) => {
              setGroup(e.target.value);
              setExcluded([]);
            }}
          >
            <option value="">{t("全部分组", "All groups")}</option>
            {[...groups].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
        <label>
          {t("推理强度", "Reasoning effort")}
          <select
            value={effort}
            data-tip={t(
              "按请求的 effort 筛选，不指定表示未发送推理强度",
              "Filter by reasoning effort. Unspecified means the request omitted the effort parameter.",
            )}
            onChange={(e) => {
              setEffort(e.target.value);
              setExcluded([]);
            }}
          >
            <option value="all">{t("全部强度", "All levels")}</option>
            {[...efforts].map((v) => (
              <option key={v} value={v}>
                {effortName(v)}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
        <label
          className="cmp-switch"
          data-tip={t(
            "默认按监控比较。开启后按分组汇总已选监控的请求，不同推理强度分别统计",
            "Compare individual monitors by default. Enable to combine requests from selected monitors by group, keeping reasoning effort levels separate.",
          )}
        >
          <input
            type="checkbox"
            role="switch"
            checked={grouped}
            onChange={(e) => setGrouped(e.target.checked)}
          />
          {t("按分组汇总", "Aggregate by group")}
        </label>
        <label
          className="cmp-switch"
          data-tip={t(
            "仅比较每条已选线路都参与的同题轮次",
            "Compare only rounds where every selected route received the same question",
          )}
        >
          <input
            type="checkbox"
            role="switch"
            checked={common}
            onChange={(e) => setCommon(e.target.checked)}
          />
          {t("仅共同轮次", "Shared rounds only")}
        </label>
      </div>
      <section className="cmp-sheet">
        <div className="cmp-heading">
          <h2>
            {grouped
              ? t("分组趋势", "Group trends")
              : t("线路趋势", "Route trends")}
            {isCost(metric) && ` · ${currency}`}
          </h2>
          <div
            className="cmp-metrics"
            role="group"
            aria-label={t("趋势指标", "Trend metric")}
          >
            {metrics.map((key) => (
              <button
                key={key}
                aria-pressed={key === metric}
                data-tip={tips[key]}
                onClick={() => setMetric(key)}
              >
                {titles[key]}
              </button>
            ))}
          </div>
          <small className="cmp-range">{span.label}</small>
        </div>
        <div className="cmp-scope">
          <b>{t("推理题", "Reasoning")} V{span.statsVersion}</b>
          <span>
            {t(
              "合规 = 通过 + 答错；有效 = 合规 + 格式错误。格式错误的数值正误未知，不计入数学正确率。",
              "Compliant = passes + wrong answers. Valid = compliant + format errors. Format errors are excluded from math accuracy because the number cannot be verified.",
            )}
          </span>
          <span>
            {t(
              `费用仅含所选范围内的 V${span.statsVersion} 检测（含失败请求）`,
              `Costs cover only V${span.statsVersion} checks in the selected range, including failed requests.`,
            )}
          </span>
        </div>
        <div
          className="cmp-legend"
          role="group"
          aria-label={t("选择对比线路", "Select routes to compare")}
        >
          {matches.map((r) => {
            const id = r.monitor.id;
            const active = !excluded.includes(id);
            return (
              <button
                key={id}
                aria-pressed={active}
                data-tip={`${active ? t("取消选择", "Deselect") : t("选择", "Select")} ${r.name} · ${r.protocol} · ${effortName(r.monitor.effort)}`}
                onClick={() =>
                  setExcluded(
                    active
                      ? [...excluded, id]
                      : excluded.filter((v) => v !== id),
                  )
                }
              >
                <i
                  style={{
                    background: active
                      ? grouped
                        ? r.groupColor
                        : r.color
                      : undefined,
                  }}
                >
                  {active && <Check size={12} />}
                </i>
                <span>
                  {r.name} · {effortName(r.monitor.effort)}
                  {!r.enabled && disabled}
                </span>
              </button>
            );
          })}
          {matches.length > 0 && (
            <div className="cmp-selection">
              {t("已选", "Selected")} {selected.length} / {matches.length}
              <button
                data-tip={
                  selected.length === matches.length
                    ? t(
                        "取消选择所有匹配的线路",
                        "Deselect all matching routes",
                      )
                    : t("选择所有匹配的线路", "Select all matching routes")
                }
                onClick={() =>
                  setExcluded(
                    selected.length === matches.length
                      ? matches.map((r) => r.monitor.id)
                      : [],
                  )
                }
              >
                {selected.length === matches.length
                  ? t("取消全选", "Deselect all")
                  : t("全选", "Select all")}
              </button>
            </div>
          )}
        </div>
        {selected.length ? (
          <ComparisonData
            key={JSON.stringify([
              span.statsVersion,
              config.revision,
              span.from,
              span.to,
              common,
              ...selected.map((r) => r.monitor.id),
            ])}
            metric={metric}
            routes={selected}
            span={span}
            hours={hours}
            common={common}
            grouped={grouped}
            load={load}
            latest={latest}
            show={show}
          />
        ) : (
          <div className="empty">
            {matches.length ? (
              t("请至少选择一条线路", "Select at least one route")
            ) : (
              <>
                {t("没有匹配的线路", "No matching routes")}
                <br />
                <button
                  data-tip={t(
                    "清除供应商、分组和推理强度筛选",
                    "Clear provider, group and reasoning effort filters",
                  )}
                  onClick={reset}
                >
                  {t("重置筛选", "Reset filters")}
                </button>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
