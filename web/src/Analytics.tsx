import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { format, init, use } from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import {
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsOption, SeriesOption } from "echarts";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  ArrowDownToLine,
  BrainCircuit,
  Calculator,
  CalendarDays,
  ChartColumn,
  CircleCheck,
  Coins,
  Grid3x3,
  Layers,
  ListChecks,
  Target,
  Timer,
} from "lucide-react";
import { t, english } from "./i18n";
import { endToEndLabel, endToEndPercent, endToEndTip } from "./endToEnd";
import { useCurrency } from "./pricing";
import { summarizeCost } from "./Cost";
import type { Bucket, Config, Currency, Run, TimeSpan } from "./types";
import "./analytics.css";

use([
  BarChart,
  LineChart,
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  SVGRenderer,
]);

type Props = { buckets: Bucket[]; config: Config; span: TimeSpan };
type Metric = number | null;
const HOUR = 3600;
const DAY = 24;
const DAY_MS = DAY * HOUR * 1000;
const MAX_POINTS = 31 * DAY;
const HEATMAP_DAYS = 14;
const PROJECTION_DAYS = 30;
const slots = Array.from({ length: DAY }, (_, i) => i);
const locale = english ? "en-US" : "zh-CN";
const unknown = t("未知", "Unknown");
const noChecks = t("暂无检测", "No checks");
const allMonitors = t("全部监控", "All monitors");
const count = new Intl.NumberFormat(locale);
const compact = new Intl.NumberFormat(locale, {
  notation: "compact",
  maximumFractionDigits: 3,
});
const symbol = { CNY: "¥", USD: "$" };
const amount = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 8,
});
const number = (v: Metric) => (v === null ? unknown : count.format(v));
function money(v: Metric, currency: Currency) {
  if (v === null) return unknown;
  if (v > 0 && v < 1e-8) return `<${symbol[currency]}0.00000001`;
  return symbol[currency] + amount.format(v);
}
const percent = (v: Metric) => (v === null ? "—" : `${v.toFixed(1)}%`);
const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;

// A sum is known only when every contributing bucket reported the metric.
const add = (a: Metric, b: Metric) => (a === null || b === null ? null : a + b);
function summarize(rows: Bucket[], currency: Currency) {
  let n = 0,
    judged = 0,
    pass = 0,
    compliant = 0,
    ms = 0;
  let streamCount = 0,
    ttftCount = 0,
    ttftSum = 0,
    tpsCount = 0,
    tpsSum = 0;
  let inputCount = 0,
    inputSum = 0,
    cachedCount = 0,
    completeCached = 0,
    completeCount = 0,
    completeInput = 0,
    reasoningCount = 0,
    reasoningSum = 0;
  let input: Metric = 0,
    output: Metric = 0,
    reasoning: Metric = 0;
  const { totalCost, partialCost } = summarizeCost(rows, currency);
  for (const b of rows) {
    const valid = b.pass + b.wrong + b.format;
    judged += valid;
    n += valid + b.error + b.timeout + b.incomplete;
    pass += b.pass;
    compliant += b.pass + b.wrong;
    ms += b.ms;
    streamCount += b.streamCount;
    ttftCount += b.ttftCount;
    ttftSum += b.ttftSum;
    tpsCount += b.tpsCount;
    tpsSum += b.tpsSum;
    inputCount += b.inputCount;
    inputSum += b.inputSum;
    cachedCount += b.cachedCount;
    completeCached += b.completeCached;
    completeCount += b.completeCount;
    completeInput += b.completeInput;
    reasoningCount += b.reasoningCount;
    reasoningSum += b.reasoningSum;
    input = add(input, b.input);
    output = add(output, b.output);
    reasoning = add(reasoning, b.reasoning);
  }
  return {
    n,
    judged,
    pass,
    compliant,
    availability: n ? (100 * judged) / n : null,
    accuracy: judged ? (100 * pass) / judged : null,
    endToEnd: endToEndPercent(pass, n),
    math: compliant ? (100 * pass) / compliant : null,
    adherence: judged ? (100 * compliant) / judged : null,
    cachedCount,
    cached: cachedCount ? completeCached : null,
    // Only compare sums over the same set of requests.
    cacheShare:
      cachedCount === completeCount && completeInput > 0
        ? (100 * completeCached) / completeInput
        : null,
    latency: n ? ms / n : null,
    streamCount,
    ttftCount,
    tpsCount,
    ttft: ttftCount ? ttftSum / ttftCount : null,
    tps: tpsCount ? tpsSum / tpsCount : null,
    inputCount,
    reasoningCount,
    inputAvg: inputCount ? inputSum / inputCount : null,
    reasoningAvg: reasoningCount ? reasoningSum / reasoningCount : null,
    input,
    output,
    reasoning,
    tokens: add(input, output),
    cost: totalCost,
    partialCost,
  };
}
type Stats = ReturnType<typeof summarize>;
type Point = { day: string; hour: number | null; stats: Stats; mark?: string };
type Timeline = { points: Point[]; unit: string };

function group<T, K>(rows: T[], key: (b: T) => K) {
  const map = new Map<K, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = map.get(id);
    if (list) list.push(row);
    else map.set(id, [row]);
  }
  return map;
}

// Number local calendar days independently of daylight-saving transitions.
function localDay(at: number) {
  const d = new Date(at * 1000);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
}

function dayLabel(day: number, year: boolean) {
  const d = new Date(day * DAY_MS);
  const date = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  return year
    ? t(`${d.getUTCFullYear()}/${date}`, `${date}/${d.getUTCFullYear()}`)
    : date;
}

function useRange(buckets: Bucket[], span: TimeSpan, monitor?: string) {
  const currency = useCurrency();
  return useMemo(() => {
    const { from, to } = span;
    const selected =
      monitor === undefined
        ? buckets
        : buckets.filter((b) => b.monitor === monitor);
    // The two clipped windows may share an hourly timestamp at their boundary.
    const rows = selected.filter((b) => !b.previous);
    const previous = summarize(
      selected.filter((b) => b.previous),
      currency,
    );
    const first = Math.floor(from / HOUR) * HOUR;
    const hourCount = Math.ceil((to - first) / HOUR);
    const startDay = localDay(first);
    const endDay = localDay(first + (hourCount - 1) * HOUR);
    const year =
      new Date(first * 1000).getFullYear() !==
      new Date((to - 1) * 1000).getFullYear();
    const dayCount = endDay - startDay + 1;
    const stride = Math.ceil(dayCount / MAX_POINTS);
    const marks = span.marks.filter(({ at }) => at >= from && at < to);
    const byHour = group(rows, (b) => b.hour);
    const dayIndex = (at: number) =>
      Math.floor((localDay(at) - startDay) / stride);
    const byDay = group(rows, (b) => dayIndex(b.hour));
    const dayMarks = group(marks, (m) =>
      dayIndex(Math.floor(m.at / HOUR) * HOUR),
    );
    const daily: Timeline = {
      unit:
        stride === 1
          ? t("按日", "Daily")
          : t(`每 ${stride} 天`, `Every ${stride} days`),
      points: Array.from({ length: Math.ceil(dayCount / stride) }, (_, i) => ({
        day: dayLabel(startDay + i * stride, year),
        hour: null,
        stats: summarize(byDay.get(i) ?? [], currency),
        mark: dayMarks
          .get(i)
          ?.map((m) => m.label)
          .join(" · "),
      })),
    };
    const hourMarks = group(marks, (m) => Math.floor(m.at / HOUR) * HOUR);
    const trend: Timeline =
      hourCount > MAX_POINTS
        ? daily
        : {
            unit: t("按小时", "Hourly"),
            points: Array.from({ length: hourCount }, (_, i) => {
              const at = first + i * HOUR;
              return {
                day: dayLabel(localDay(at), year),
                hour: new Date(at * 1000).getHours(),
                stats: summarize(byHour.get(at) ?? [], currency),
                mark: hourMarks
                  .get(at)
                  ?.map((m) => m.label)
                  .join(" · "),
              };
            }),
          };
    return {
      rows,
      trend,
      daily,
      previous,
      currency,
      heatmap: { first, to, startDay, endDay, year, byHour, currency },
      total: summarize(rows, currency),
    };
  }, [buckets, monitor, span, currency]);
}

function Period({
  total,
  name,
  span,
}: {
  total: Stats;
  name: string;
  span: TimeSpan;
}) {
  return (
    <div className="ca-period">
      <b className="ca-version">{t("推理题", "Reasoning")} V{span.statsVersion}</b>
      <CalendarDays size={16} />
      {span.label}
      <span>{name}</span>
      <span>
        {number(total.n)} {t("次请求", total.n === 1 ? "request" : "requests")}
      </span>
      <small>{t("按本地时间统计", "Local time")}</small>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="ca-empty">
      <ChartColumn size={25} />
      {text}
    </div>
  );
}

const tokenKeys = ["input", "output", "reasoning", "cached"] as const;
const labels = {
  input: t("输入", "Input"),
  output: t("输出", "Output"),
  reasoning: t("推理", "Reasoning"),
  cached: t("缓存读取（已报）", "Cache reads (reported)"),
  inputAvg: t("输入 Token", "Input tokens"),
  reasoningAvg: t("推理 Token", "Reasoning tokens"),
  tokens: t("Token", "Tokens"),
  n: t("检测次数", "Checks"),
  cost: t("预估费用", "Estimated cost"),
  availability: t("可用率", "Availability"),
  accuracy: t("严格通过率", "Strict pass rate"),
  endToEnd: endToEndLabel,
  math: t("数学正确率", "Math accuracy"),
  adherence: t("格式遵循率", "Format compliance"),
  latency: t("平均延迟", "Avg. latency"),
  ttft: "TTFT",
  tps: "TPS",
};
const colors = {
  input: "var(--ca-blue)",
  output: "var(--ca-sky)",
  reasoning: "var(--ca-violet)",
  cached: "var(--ca-cache)",
};
const avgCounts = {
  inputAvg: "inputCount",
  reasoningAvg: "reasoningCount",
} as const;
type Average = keyof typeof avgCounts;
const streamNames = {
  ttft: t("平均首字延迟", "Avg. time to first token"),
  tps: t("平均端到端吞吐量", "Avg. end-to-end throughput"),
};
const streamKeys = ["ttft", "tps"] as const;
type StreamKey = (typeof streamKeys)[number];
const isStream = (key: string): key is StreamKey =>
  key === "ttft" || key === "tps";
function streamDetail(stats: Stats, key: StreamKey) {
  const samples = stats[`${key}Count`];
  const { streamCount, n } = stats;
  const mode =
    streamCount === 0
      ? t("全部非流式", "All non-streaming")
      : streamCount === n
        ? t(`流式 ${number(n)} 次`, `Streaming: ${number(n)}`)
        : `${t("混合模式 · 流式", "Mixed mode · Streaming")} ${number(streamCount)} / ${number(n)}`;
  return `${number(samples)} ${t("个样本", samples === 1 ? "sample" : "samples")} · ${mode}`;
}
const rateKeys = [
  "availability",
  "accuracy",
  "endToEnd",
  "math",
  "adherence",
] as const;
type RateKey = (typeof rateKeys)[number];
const trends = [
  ...rateKeys,
  "latency",
  ...streamKeys,
  "tokens",
  "cost",
] as const;
const isRate = (key: string): key is RateKey => rateKeys.some((k) => k === key);
function rateDetail(key: RateKey, stats: Stats) {
  const { pass, compliant, judged, n } = stats;
  const valid = `${t("有效", "Valid")} ${number(judged)}`;
  const passed = `${t("通过", "Passed")} ${number(pass)}`;
  const formatted = `${t("合规", "Compliant")} ${number(compliant)}`;
  switch (key) {
    case "availability":
      return `${valid} / ${t("全部", "Total")} ${number(n)}`;
    case "accuracy":
      return `${passed} / ${valid}`;
    case "endToEnd":
      return `${passed} / ${t("全部", "Total")} ${number(n)}`;
    case "math":
      return `${passed} / ${formatted}`;
    case "adherence":
      return `${formatted} / ${valid}`;
  }
}
const qualityNote = t(
  "合规 = 通过 + 答错；有效 = 合规 + 格式错误。格式错误的数值正误未知，不计入数学正确率。",
  "Compliant = passes + wrong answers. Valid = compliant + format errors. Format errors are excluded from math accuracy because the number cannot be verified.",
);
type TrendKey = (typeof trends)[number];
type Kind = TrendKey | Average;
const isAverage = (kind: Kind): kind is Average => kind in avgCounts;
const tips = {
  availability: t(
    "有效回答 ÷ 全部请求，超时、接口错误与不完整响应均不可用",
    "Valid responses ÷ all requests. Timeouts, API errors and incomplete responses count as unavailable",
  ),
  accuracy: t(
    "通过 ÷ 有效回答，数值正确且格式合规才通过",
    "Passes ÷ valid responses. Both the number and the format must be correct",
  ),
  endToEnd: endToEndTip,
  math: t(
    "通过 ÷ 格式合规回答，仅评估能判定数值正误的回答",
    "Passes ÷ format-compliant responses. Only answers with verifiable numbers are scored",
  ),
  adherence: t(
    "格式合规回答 ÷ 有效回答，数值答错也可符合格式要求",
    "Format-compliant ÷ valid responses. Wrong answers can still meet the format requirements",
  ),
  latency: t(
    "总耗时 ÷ 全部检测次数，包含超时与异常",
    "Total elapsed time ÷ all checks, including timeouts and errors",
  ),
  ttft: t(
    "平均首字延迟：从发起请求到收到首段可见文本，含已输出文本后中断的流式请求",
    "Average time to first token: time from request to first visible text, including streams interrupted after text appeared",
  ),
  tps: t(
    "平均端到端吞吐量：每次上报的输出 Token（含推理）÷ 请求总耗时（秒），仅统计成功完成的流式请求，非瞬时生成速度",
    "Average end-to-end throughput: reported output tokens (including reasoning) divided by total request time in seconds for each completed stream. This measures overall throughput, not instantaneous speed",
  ),
  tokens: t(
    "输入与输出 Token 之和，推理与缓存不重复计入；缓存仅统计同时上报输入、输出与缓存的请求",
    "Input plus output tokens, without double-counting reasoning or cache reads. Cache totals include only requests reporting input, output and cache reads",
  ),
  cost: t(
    "包含失败请求。费用不全时仅列已知小计与覆盖次数，不计入次均、环比或预测。历史记录缺少充值比例时按 1:1 折算",
    "Includes failed requests. Incomplete costs show only the known subtotal and coverage, with no averages, period comparisons or forecasts. Historical costs assume 1:1 if the top-up rate is missing",
  ),
  n: t(
    "全部检测次数，包含超时、异常与未完成的请求",
    "All checks, including timeouts, errors and incomplete requests",
  ),
};

function formatValue(
  key: keyof typeof labels,
  value: Metric,
  currency: Currency,
) {
  if (isRate(key)) return percent(value);
  if (key === "cost") return money(value, currency);
  if (isStream(key))
    return value === null
      ? "—"
      : `${number(value)} ${key === "ttft" ? "ms" : "tok/s"}`;
  if (value === null) return unknown;
  if (key === "latency") return `${number(value)} ms`;
  if (key === "inputAvg" || key === "reasoningAvg")
    return `${number(value)} / ${t("次", "call")}`;
  return number(value);
}

function trendOption(
  points: Point[],
  kind: Kind,
  fontFamily: string,
  overview: boolean,
  currency: Currency,
): EChartsOption {
  const line = overview || (kind !== "cost" && kind !== "tokens");
  const keys = kind === "tokens" && !overview ? tokenKeys : ([kind] as const);
  // A rolling day can include two partial hours and 23 full hours.
  const short = line && points.length <= DAY + 1;
  const marks = points.flatMap(({ mark }, xAxis) =>
    mark === undefined ? [] : [{ xAxis, name: mark }],
  );
  const axisLabel = { color: "var(--muted)", fontSize: 11, hideOverlap: true };
  const color = (key: (typeof keys)[number]) =>
    key in colors ? colors[key as keyof typeof colors] : "var(--ca-blue)";
  return {
    animation: false,
    textStyle: { fontFamily },
    grid: {
      top: 15,
      bottom: 5,
      left: 1,
      right: 10,
      outerBoundsMode: "same",
      outerBoundsContain: "axisLabel",
    },
    tooltip: {
      trigger: "axis",
      confine: true,
      transitionDuration: 0,
      backgroundColor: "var(--card)",
      borderColor: "var(--line)",
      padding: 0,
      extraCssText:
        "border-radius:11px;box-shadow:0 4px 20px #10182814,0 2px 5px #1018280a;",
      axisPointer: {
        type: line ? "line" : "shadow",
        lineStyle: { color: "var(--ca-blue)", opacity: 0.5, type: [3, 3] },
        shadowStyle: { color: "var(--ca-tint)" },
      },
      formatter(params) {
        const index = (Array.isArray(params) ? params[0] : params).dataIndex;
        const { day, hour, stats, mark } = points[index];
        const time = hour === null ? day : `${day} · ${clock(hour)}`;
        let detail = t(
          `检测 ${number(stats.n)} 次`,
          `Checks: ${number(stats.n)}`,
        );
        if (isRate(kind)) detail = rateDetail(kind, stats);
        else if (kind === "cost" && stats.partialCost)
          detail = stats.partialCost;
        else if (kind === "tokens" && !overview)
          detail = `${t("缓存上报", "Cache reads reported:")} ${number(stats.cachedCount)} / ${number(stats.n)}${t(" 次", "")}`;
        else if (isStream(kind)) detail = streamDetail(stats, kind);
        else if (isAverage(kind))
          detail = `${t("上报", "Reported:")} ${number(stats[avgCounts[kind]])} / ${number(stats.n)}${t(" 次", "")}`;
        const values = keys
          .map(
            (key) =>
              `<div><i style="background:${color(key)}"></i>${labels[key]}<b>${formatValue(key, stats[key], currency)}</b></div>`,
          )
          .join("");
        const change =
          mark === undefined
            ? ""
            : `<span>${t("配置变更", "Configuration change")} · ${format.encodeHTML(mark)}</span>`;
        return `<div class="ca-tooltip"><span>${time}</span>${change}${stats.n ? values : ""}<footer>${stats.n ? detail : noChecks}</footer></div>`;
      },
    },
    xAxis: {
      type: "category",
      boundaryGap: !line || short,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: "var(--line)" } },
      data: points.map(({ day, hour }) =>
        hour === null ? day : `${day} ${clock(hour)}`,
      ),
      axisLabel: {
        ...axisLabel,
        margin: 12,
        interval:
          !short && points[0].hour !== null
            ? (i) => points[i].hour === 0
            : "auto",
        formatter: (_, i) => {
          const { day, hour } = points[i];
          if (hour === null || !short) return day;
          return overview ? clock(hour) : `${day}\n${clock(hour)}`;
        },
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: isRate(kind) ? 100 : undefined,
      splitNumber: 4,
      minInterval: kind === "tokens" ? 1 : undefined,
      splitLine: { lineStyle: { type: [3, 4], color: "var(--line)" } },
      axisLabel: {
        ...axisLabel,
        margin: 12,
        formatter: (v: number) => {
          if (isRate(kind)) return `${v}%`;
          if (kind === "cost")
            return `${symbol[currency]}${Number(v.toPrecision(3))}`;
          if (kind === "tps") return `${compact.format(v)} tok/s`;
          if (kind === "latency" || kind === "ttft")
            return v >= 1000 ? `${compact.format(v / 1000)}s` : `${v}ms`;
          return compact.format(v);
        },
      },
    },
    series: keys.map((key, index): SeriesOption => {
      const data = points.map(({ stats }) => (stats.n ? stats[key] : null));
      const base = {
        name: labels[key],
        color: color(key),
        data,
        markLine:
          index === 0 && marks.length
            ? {
                symbol: "none",
                lineStyle: { color: "var(--muted)", type: "dashed" as const },
                silent: true,
                label: { show: false },
                data: marks,
              }
            : undefined,
      };
      if (!line)
        return {
          ...base,
          type: "bar",
          barMaxWidth: 34,
          barCategoryGap: "34%",
          barGap: "16%",
          itemStyle: { borderRadius: [4, 4, 1, 1] },
        };
      return {
        ...base,
        type: "line",
        symbol: "circle",
        smooth: 0.17,
        smoothMonotone: "x",
        showAllSymbol: true,
        clip: false,
        data: data.map((value, i) => {
          const isolated = data[i - 1] == null && data[i + 1] == null;
          const show = short || isolated || i === data.length - 1;
          return {
            value,
            symbolSize: short && !isolated ? 6 : 8,
            itemStyle: { opacity: show ? 1 : 0 },
          };
        }),
        itemStyle: { borderColor: "var(--card)", borderWidth: 1.5 },
        emphasis: {
          scale: 1.25,
          itemStyle: {
            opacity: 1,
            borderWidth: 2,
            shadowColor: "rgba(37,99,235,.24)",
            shadowBlur: 8,
          },
        },
        areaStyle: {
          opacity: 1,
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(47,125,255,.19)" },
              { offset: 0.55, color: "rgba(47,125,255,.065)" },
              { offset: 1, color: "rgba(47,125,255,0)" },
            ],
          },
        },
        lineStyle: { width: 2.2, cap: "round", join: "round" },
      };
    }),
  };
}

function Trend({
  points,
  kind,
  overview = false,
}: {
  points: Point[];
  kind: Kind;
  overview?: boolean;
}) {
  const currency = useCurrency();
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<ReturnType<typeof init> | null>(null);
  const hasData = points.some(
    ({ stats }) =>
      stats.n &&
      (kind === "tokens" && !overview
        ? tokenKeys.some((key) => stats[key] !== null)
        : stats[kind] !== null),
  );
  useEffect(() => {
    if (!hasData || !host.current) return;
    const chart = init(host.current, undefined, { renderer: "svg" });
    instance.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(host.current);
    return () => {
      observer.disconnect();
      chart.dispose();
      instance.current = null;
    };
  }, [hasData]);
  useEffect(() => {
    if (!host.current || !instance.current) return;
    const { fontFamily } = getComputedStyle(host.current);
    instance.current.setOption(
      trendOption(points, kind, fontFamily, overview, currency),
      { notMerge: true },
    );
  }, [points, kind, overview, currency]);
  if (!points.some(({ stats }) => stats.n))
    return (
      <Empty text={t("所选时段暂无检测数据", "No checks in this period")} />
    );
  if (!hasData)
    return (
      <Empty
        text={
          isAverage(kind) || isStream(kind)
            ? t(
                `暂无有效的${labels[kind]} 样本`,
                `No valid samples for ${isStream(kind) ? labels[kind] : labels[kind].toLowerCase()}`,
              )
            : kind === "math"
              ? t("— 暂无格式合规回答", "— No format-compliant responses")
              : isRate(kind)
                ? t("— 暂无有效回答", "— No valid responses")
                : t(
                    "用量或费用未知，暂无趋势",
                    "No trend available: usage or cost is unknown",
                  )
        }
      />
    );
  return (
    <div
      className="ca-chart"
      role="img"
      aria-label={t(
        `${labels[kind]}趋势${kind === "cost" ? `（${currency}）` : ""}`,
        `${labels[kind]} over time${kind === "cost" ? ` (${currency})` : ""}`,
      )}
      ref={host}
    />
  );
}

const metrics = {
  availability: Activity,
  accuracy: Target,
  endToEnd: CircleCheck,
  math: Calculator,
  adherence: ListChecks,
  latency: Timer,
  cost: Coins,
  n: ChartColumn,
};
type MetricKey = keyof typeof metrics;
const metricKeys = Object.keys(metrics) as MetricKey[];

function Change({
  metric,
  current,
  previous,
}: {
  metric: MetricKey;
  current: Stats;
  previous: Stats;
}) {
  const value = current[metric];
  if (!current.n) return noChecks;
  const missing =
    metric === "math"
      ? t("无合规回答", "No compliant responses")
      : t("无有效回答", "No valid responses");
  if (value === null)
    return isRate(metric) ? missing : t("费用数据不全", "Incomplete cost data");
  if (!previous.n) return t("上周期无检测", "No checks last period");
  const base = previous[metric];
  if (base === null)
    return isRate(metric)
      ? t(`上周期${missing}`, `${missing} last period`)
      : t("上周期费用未知", "Previous cost unknown");
  if (value === base) return t("与上周期持平", "Unchanged from last period");
  if (!isRate(metric) && base === 0) return t("上周期为 0", "Last period: 0");
  const up = value > base;
  const Arrow = up ? ArrowUpRight : ArrowDownRight;
  const diff = Math.abs(value - base);
  const delta = isRate(metric) ? diff : (diff / base) * 100;
  const tone =
    metric === "n" ? "neutral" : up === isRate(metric) ? "good" : "bad";
  return (
    <>
      <span
        className="ca-delta"
        data-tone={tone}
        aria-label={`${up ? t("上升", "Up ") : t("下降", "Down ")}${number(delta)}${isRate(metric) ? t(" 个百分点", delta === 1 ? " percentage point" : " percentage points") : "%"}`}
      >
        <Arrow size={14} />
        {delta < 0.1 ? "<0.1" : number(Number(delta.toFixed(1)))}
        {isRate(metric) ? " pp" : "%"}
      </span>
      {t("较上周期", "vs. last period")}
    </>
  );
}

function headline(key: MetricKey, stats: Stats, currency: Currency) {
  const value = stats[key];
  if (!stats.n) return key === "n" ? "0" : "—";
  if (value === null) return isRate(key) ? "—" : unknown;
  if (key === "latency")
    return value >= 1000 ? (
      <>
        {(value / 1000).toFixed(2)}
        <small>s</small>
      </>
    ) : (
      <>
        {number(Math.round(value))}
        <small>ms</small>
      </>
    );
  if (key === "cost")
    return money(
      value >= 1 ? Number(value.toFixed(2)) : Number(value.toPrecision(4)),
      currency,
    );
  return formatValue(key, value, currency);
}

export function Overview({ buckets, config, span }: Props) {
  const [kind, setKind] = useState<TrendKey>("availability");
  const { total, previous, trend, currency } = useRange(buckets, span);
  const windowTip = t(
    `本期为${span.label}，上周期为此前等长时段`,
    `Current period: ${span.label}. The previous period immediately precedes it and has the same duration`,
  );
  return (
    <section
      className="ca-view ca-overview"
      aria-label={t(
        `全部监控概览，当前配置 ${config.monitors.length} 项`,
        `Overview of all monitors. Configured: ${config.monitors.length}`,
      )}
    >
      <div className="ca-period">
        <b className="ca-version">{t("推理题", "Reasoning")} V{span.statsVersion}</b>
        <p>{qualityNote}</p>
        <small>
          {t(
            `费用仅含所选时段的 V${span.statsVersion} 检测（含失败请求）`,
            `Costs cover only V${span.statsVersion} checks in this period, including failed requests.`,
          )}
        </small>
      </div>
      <div className="ca-metrics">
        {metricKeys.map((key) => {
          const Icon = metrics[key];
          const value = headline(key, total, currency);
          const prior = previous.n
            ? `${t("上周期", "Last period:")} ${formatValue(key, previous[key], currency)} · `
            : "";
          return (
            <div key={key} className="ca-metric">
              <button
                type="button"
                className="ca-name"
                data-explain
                data-tip={[
                  tips[key],
                  total.n
                    ? `${labels[key]} ${formatValue(key, total[key], currency)}`
                    : t("本期暂无检测", "No checks this period"),
                  previous.n && `${prior}${windowTip}`,
                ]
                  .filter(Boolean)
                  .join("\n")}
              >
                <Icon size={15} />
                {labels[key]}
                {key === "cost" && ` (${currency})`}
              </button>
              <div
                className="ca-headline"
                data-long={typeof value === "string" && value.length > 8}
                data-tip={
                  total.n
                    ? `${labels[key]} ${formatValue(key, total[key], currency)}`
                    : t("本期暂无检测", "No checks this period")
                }
              >
                {value}
              </div>
              {isRate(key) && <small>{rateDetail(key, total)}</small>}
              {key === "cost" && total.partialCost && (
                <small className="ca-partial">{total.partialCost}</small>
              )}
              <div
                className="ca-change"
                data-tip={`${prior}${windowTip}${isRate(key) ? t("。pp 为两期之差（百分点）", ". The difference between periods is in percentage points (pp).") : t("。变化率 =（本期 − 上周期）÷ 上周期", ". Change = (current − previous) ÷ previous.")}`}
              >
                <Change metric={key} current={total} previous={previous} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="ca-toolbar">
        <div
          className="ca-switch"
          role="group"
          aria-label={t("趋势指标", "Trend metric")}
        >
          {trends.map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={kind === key}
              data-tip={`${t(`${trend.unit}查看${labels[key]}`, `${labels[key]} · ${trend.unit}`)} · ${tips[key]}`}
              onClick={() => setKind(key)}
            >
              {key === "latency" ? t("延迟", "Latency") : labels[key]}
            </button>
          ))}
        </div>
        <small data-tip={windowTip}>
          {span.label} · {trend.unit}
        </small>
      </div>
      {isStream(kind) && (
        <div className="ca-stream" data-tip={tips[kind]}>
          <strong>
            {streamNames[kind]} {formatValue(kind, total[kind], currency)}
          </strong>
          <small>
            {total.n ? streamDetail(total, kind) : t("0 个样本", "0 samples")}
          </small>
        </div>
      )}
      {kind === "cost" && total.n > 0 && (
        <Spend span={span} previous={previous} total={total} />
      )}
      <Trend points={trend.points} kind={kind} overview />
    </section>
  );
}

function TokenTrend({
  kind,
  total,
  trend,
}: {
  kind: Average;
  total: Stats;
  trend: Timeline;
}) {
  const Icon = kind === "reasoningAvg" ? BrainCircuit : ArrowDownToLine;
  const valid = total[avgCounts[kind]];
  return (
    <section className="ca-card">
      <h3
        data-tip={t(
          `${trend.unit}统计每次调用的平均${labels[kind]}，仅计入已知样本`,
          `${trend.unit} · Average ${labels[kind].toLowerCase()} per call, using only reported values`,
        )}
      >
        <Icon />
        {labels[kind]} {t("趋势", "over time")}
        <small>{trend.unit}</small>
      </h3>
      <div className="ca-value">
        {number(total[kind])}
        <small>{t("Token / 次", "Tokens / call")}</small>
      </div>
      <p>
        {t(
          `上报 ${number(valid)} / ${number(total.n)} 次调用 · 缺失值不计入平均`,
          `Calls reporting usage: ${number(valid)} / ${number(total.n)} · Missing values are excluded from the average`,
        )}
      </p>
      <Trend points={trend.points} kind={kind} />
    </section>
  );
}

const latencyRanges = ["<1 s", "1–3 s", "3–5 s", "5–10 s", "10–30 s", "≥30 s"];
function LatencyDistribution({ rows, n }: { rows: Bucket[]; n: number }) {
  const bins = latencyRanges.map((_, i) =>
    rows.reduce((sum, row) => sum + row.latency[i], 0),
  );
  const peak = Math.max(...bins);
  return (
    <section className="ca-card ca-distribution">
      <h3>
        <ChartColumn />
        {t("响应时间分布", "Response time distribution")}
        <small>{t("按调用次数", "By call count")}</small>
      </h3>
      <p>
        {t(
          `共 ${number(n)} 次调用，包含超时与异常 · 区间含下限，不含上限`,
          `Total calls: ${number(n)}, including timeouts and errors · Ranges include the lower bound and exclude the upper bound`,
        )}
      </p>
      <ol className="ca-histogram">
        {latencyRanges.map((range, i) => (
          <li
            key={range}
            data-tip={`${range} · ${number(bins[i])} ${t("次", bins[i] === 1 ? "call" : "calls")} · ${percent((100 * bins[i]) / n)}`}
          >
            <span>{range}</span>
            <div
              aria-hidden="true"
              style={{ "--bar": `${(bins[i] / peak) * 100}%` } as CSSProperties}
            />
            <strong>
              {number(bins[i])} {t("次", bins[i] === 1 ? "call" : "calls")}
            </strong>
            <small>{percent((bins[i] / n) * 100)}</small>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Tokens({ total, daily }: { total: Stats; daily: Timeline }) {
  return (
    <section className="ca-card">
      <h3 data-tip={tips.tokens}>
        <Layers />
        {t("Token 用量", "Token usage")}
        <small>
          {daily.unit}
          {t("汇总", "")}
        </small>
      </h3>
      <div className="ca-value">
        {number(total.tokens)}
        <small>{t("输入 + 输出", "Input + output")}</small>
      </div>
      <div className="ca-key">
        {tokenKeys.map((k) => (
          <span key={k}>
            <i style={{ background: colors[k] }} />
            {labels[k]} {number(total[k])}
          </span>
        ))}
      </div>
      <p>
        {t(
          `缓存上报 ${number(total.cachedCount)} / ${number(total.n)} 次 · 仅计输入、输出与缓存均已上报的请求`,
          `Cache reads reported: ${number(total.cachedCount)} / ${number(total.n)} · Only requests reporting input, output and cache reads are included`,
        )}
        {total.cacheShare !== null &&
          t(
            ` · 占这些请求输入的 ${percent(total.cacheShare)}`,
            ` · ${percent(total.cacheShare)} of input tokens for those requests`,
          )}
      </p>
      <Trend points={daily.points} kind="tokens" />
    </section>
  );
}

const bands = [0, 60, 80, 90, 100];
function Heatmap({
  first,
  to,
  startDay,
  endDay,
  byHour,
  year,
  currency,
}: ReturnType<typeof useRange>["heatmap"]) {
  const [page, setPage] = useState(0);
  const last = endDay - page * HEATMAP_DAYS;
  const start = Math.max(startDay, last - HEATMAP_DAYS + 1);
  const days = Array.from({ length: last - start + 1 }, (_, i) =>
    dayLabel(start + i, year),
  );
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const active = hovered ?? selected;
  const cells = useMemo(() => {
    const map = new Map<string, { text: string; band: number } | null>();
    const d = new Date(start * DAY_MS);
    const midnight =
      new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime() /
      1000;
    const pageStart = Math.max(first, Math.ceil(midnight / HOUR) * HOUR);
    const samples = new Map<string, Bucket[]>();
    for (let at = pageStart; at < to && localDay(at) <= last; at += HOUR) {
      const key = `${dayLabel(localDay(at), year)} ${clock(new Date(at * 1000).getHours())}`;
      // A local hour can occur twice when daylight saving ends.
      const rows = samples.get(key) ?? [];
      for (const row of byHour.get(at) ?? []) rows.push(row);
      samples.set(key, rows);
    }
    for (const [key, rows] of samples) {
      const { accuracy, availability, pass, judged, n } = summarize(
        rows,
        currency,
      );
      if (!n) {
        map.set(key, null);
        continue;
      }
      const band =
        accuracy === null ? -1 : bands.filter((v) => accuracy >= v).length - 1;
      const text = `${key} · ${labels.availability} ${percent(availability)}${t("（", " (")}${number(judged)}/${number(n)}${t("）", ")")} · ${labels.accuracy} ${percent(accuracy)}${t("（", " (")}${number(pass)}/${number(judged)}${t("）", ")")}`;
      map.set(key, { text, band });
    }
    return map;
  }, [first, to, start, last, year, byHour, currency]);
  const detail = active === null ? undefined : cells.get(active);
  return (
    <section className="ca-card ca-wide">
      <h3>
        <Grid3x3 />
        {t("严格通过率热力图", "Strict pass rate heatmap")}
        <small>{t("日期 × 小时", "Date × hour")}</small>
      </h3>
      {endDay - startDay >= HEATMAP_DAYS && (
        <div className="ca-pages">
          <button
            type="button"
            data-tip={t("查看更早的日期", "Show earlier dates")}
            disabled={start === startDay}
            onClick={() => setPage(page + 1)}
          >
            {t("更早", "Earlier")}
          </button>
          {days[0]} – {days[days.length - 1]}
          <button
            type="button"
            data-tip={t("查看更近的日期", "Show more recent dates")}
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {t("更近", "Later")}
          </button>
        </div>
      )}
      <div className="ca-scroll">
        <div className="ca-heat" data-year={year}>
          <div>
            <span />
            {slots.map((h) => (
              <span key={h}>{String(h).padStart(2, "0")}</span>
            ))}
          </div>
          {days.map((day) => (
            <div key={day}>
              <span>{day}</span>
              {slots.map((h) => {
                const key = `${day} ${clock(h)}`;
                const cell = cells.get(key);
                if (cell === undefined) return <span key={h} />;
                if (cell === null)
                  return (
                    <span
                      key={h}
                      data-band="empty"
                      data-tip={`${key} · ${t("无请求", "No requests")}`}
                    />
                  );
                const { text, band } = cell;
                return (
                  <button
                    key={h}
                    type="button"
                    aria-label={text}
                    data-tip={text}
                    data-band={band}
                    data-active={active === key}
                    onMouseEnter={() => setHovered(key)}
                    onMouseLeave={() => setHovered(null)}
                    onFocus={() => {
                      setHovered(null);
                      setSelected(key);
                    }}
                    onBlur={() => setSelected(null)}
                    onClick={() => setSelected(key)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="ca-legend">
        <span className="ca-detail">
          {detail
            ? detail.text
            : t(
                "选择时段查看可用率与严格通过率",
                "Select a time slot to see availability and strict pass rate",
              )}
        </span>
        <div className="ca-key">
          <span>
            <i data-band="empty" />
            {t("无请求", "No requests")}
          </span>
          <span>
            <i data-band="-1" />
            {t("无有效回答", "No valid responses")}
          </span>
          {bands.map((v, i) => (
            <span key={v}>
              <i data-band={i} />
              {v}%
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

function Strategies({ rows }: { rows: Bucket[] }) {
  const currency = useCurrency();
  const groups = group(rows, (b) => b.strategy);
  return (
    <section className="ca-card ca-wide">
      <h3>
        <ChartColumn />
        {t("各策略严格通过率", "Strict pass rate by strategy")}
        <small>{t("通过 / 有效回答", "Passes / valid responses")}</small>
      </h3>
      <div className="ca-strategies">
        {[1, 2, 3, 4].map((id) => {
          const { pass, judged, accuracy } = summarize(
            groups.get(id) ?? [],
            currency,
          );
          return (
            <div
              key={id}
              data-tip={`${t("策略", "Strategy")} ${id} · ${t("通过", "Passed")} ${number(pass)} / ${t("有效回答", "Valid responses")} ${number(judged)} · ${percent(accuracy)}`}
            >
              <div className="ca-label">
                {t("策略", "Strategy")} {id}
                <small>
                  {number(pass)} / {number(judged)}
                </small>
                <strong>{percent(accuracy)}</strong>
              </div>
              <div className="ca-track">
                {accuracy !== null && <div style={{ width: `${accuracy}%` }} />}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

type SpendProps = { span: TimeSpan; previous: Stats; total: Stats };
function Spend({ span, previous, total }: SpendProps) {
  const currency = useCurrency();
  const days = (span.to - span.from) / (DAY * HOUR);
  const projection =
    total.cost === null ? null : (total.cost / days) * PROJECTION_DAYS;
  return (
    <div className="ca-spend">
      <dl>
        {(
          [
            [t("本期支出", "Current spend"), total],
            [t("上周期支出", "Previous spend"), previous],
          ] as const
        ).map(([label, stats]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {stats.n
                ? money(stats.cost, currency)
                : t("暂无请求", "No requests")}
            </dd>
            {stats.partialCost && (
              <small className="ca-partial">{stats.partialCost}</small>
            )}
          </div>
        ))}
        <div>
          <dt>
            {PROJECTION_DAYS}
            {t(" 天预估", "-day forecast")}
          </dt>
          <dd>{money(projection, currency)}</dd>
        </div>
      </dl>
      <p>
        {t(
          `费用仅含所选监控的 V${span.statsVersion} 检测（含失败请求）。上周期为此前等长时段 · ${PROJECTION_DAYS} 天预估 = 本期日均支出 × ${PROJECTION_DAYS}`,
          `Costs cover only V${span.statsVersion} checks for the selected monitors, including failed requests. The previous period is the preceding interval of equal length · ${PROJECTION_DAYS}-day forecast = average daily spend this period × ${PROJECTION_DAYS}`,
        )}
      </p>
    </div>
  );
}

function Cost({
  total,
  previous,
  span,
  daily,
}: SpendProps & { daily: Timeline }) {
  const currency = useCurrency();
  return (
    <section className="ca-card">
      <h3 data-tip={tips.cost}>
        <Coins />
        {labels.cost} ·{" "}
        {currency === "CNY"
          ? t("人民币 (CNY)", "Chinese yuan (CNY)")
          : t("美元额度 (USD)", "Credits (USD)")}
        <small>
          {t("次均", "Per call")}{" "}
          {money(total.cost === null ? null : total.cost / total.n, currency)}
        </small>
      </h3>
      <Spend span={span} previous={previous} total={total} />
      <Trend points={daily.points} kind="cost" />
    </section>
  );
}
export function Analytics({
  buckets,
  config,
  span,
  monitor,
  tab,
}: Props & { monitor?: string; tab: "overview" | "tokens" | "cost" }) {
  const { rows, total, previous, trend, daily, heatmap, currency } = useRange(
    buckets,
    span,
    monitor,
  );
  const name =
    monitor === undefined
      ? allMonitors
      : (config.monitors.find((m) => m.id === monitor)?.name ?? monitor);
  if (!total.n)
    return (
      <div className="ca-view">
        <Empty
          text={`${name} · ${span.label} · V${span.statsVersion} · ${t("暂无监控数据", "No monitoring data")}`}
        />
      </div>
    );
  return (
    <div className="ca-view" data-tab={tab}>
      <Period span={span} name={name} total={total} />
      {tab === "overview" && (
        <>
          <p className="ca-quality ca-wide">{qualityNote}</p>
          {rateKeys.map((key) => {
            const Icon = metrics[key];
            return (
              <section key={key} className="ca-card">
                <h3 data-tip={tips[key]}>
                  <Icon />
                  {labels[key]}
                  <small>{trend.unit}</small>
                </h3>
                <div className="ca-value">
                  {percent(total[key])}
                  <small>{rateDetail(key, total)}</small>
                </div>
                <p>{tips[key]}</p>
                <Trend points={trend.points} kind={key} />
              </section>
            );
          })}
          <section className="ca-card">
            <h3 data-tip={tips.latency}>
              <Timer />
              {labels.latency}
              <small>{trend.unit}</small>
            </h3>
            <div className="ca-value">
              {number(Math.round(total.latency!))} ms
              <small>
                {t(
                  `共 ${number(total.n)} 次请求`,
                  `Total requests: ${number(total.n)}`,
                )}
              </small>
            </div>
            <p>
              {t(
                "总耗时 ÷ 全部请求数，包含超时与异常",
                "Total elapsed time ÷ all requests, including timeouts and errors",
              )}
            </p>
            <Trend points={trend.points} kind="latency" />
          </section>
          <LatencyDistribution rows={rows} n={total.n} />
          {total.streamCount > 0 ? (
            streamKeys.map((key) => (
              <section key={key} className="ca-card">
                <h3 data-tip={tips[key]}>
                  {key === "ttft" ? <Timer /> : <Activity />}
                  {labels[key]} · {streamNames[key]}
                  <small>{trend.unit}</small>
                </h3>
                <div className="ca-value">
                  {formatValue(key, total[key], currency)}
                </div>
                <p>{streamDetail(total, key)}</p>
                <Trend points={trend.points} kind={key} />
              </section>
            ))
          ) : (
            <div
              className="ca-stream ca-wide"
              data-tip={t(
                "仅流式请求可统计首字延迟和端到端吞吐量",
                "Time to first token and end-to-end throughput are available only for streaming requests",
              )}
            >
              <strong>TTFT — · TPS —</strong>
              <small>
                {t(
                  "全部为非流式请求 · 0 个样本",
                  "All non-streaming · 0 samples",
                )}
              </small>
            </div>
          )}
          <Strategies rows={rows} />
          <Heatmap
            key={`${monitor}:${heatmap.startDay}:${heatmap.endDay}`}
            {...heatmap}
          />
        </>
      )}
      {tab === "tokens" && (
        <>
          <Tokens total={total} daily={daily} />
          <TokenTrend kind="inputAvg" total={total} trend={trend} />
          <TokenTrend kind="reasoningAvg" total={total} trend={trend} />
        </>
      )}
      {tab === "cost" && (
        <Cost span={span} previous={previous} total={total} daily={daily} />
      )}
    </div>
  );
}

export function Usage({ buckets, config, span }: Props) {
  const { rows, total, previous, daily, currency } = useRange(buckets, span);
  if (!total.n)
    return (
      <div className="ca-view">
        <Empty
          text={`${span.label} · V${span.statsVersion} · ${t("暂无用量数据", "No usage data")}`}
        />
      </div>
    );
  const monitors = new Map(config.monitors.map((m) => [m.id, m]));
  const breakdown = Array.from(
    group(rows, (b) => b.monitor),
    ([id, samples]) => ({ id, ...summarize(samples, currency) }),
  ).sort((a, b) => b.n - a.n);
  return (
    <div className="ca-view">
      <Period span={span} name={allMonitors} total={total} />
      <Cost span={span} previous={previous} total={total} daily={daily} />
      <Tokens total={total} daily={daily} />
      <section className="ca-card ca-wide">
        <h3>
          <ChartColumn />
          {t("监控用量明细", "Usage by monitor")}
          <small>
            {breakdown.length}{" "}
            {t("项监控", breakdown.length === 1 ? "monitor" : "monitors")}
          </small>
        </h3>
        <div className="ca-scroll">
          <table>
            <thead>
              <tr>
                {[
                  t("监控", "Monitor"),
                  t("请求数", "Requests"),
                  ...tokenKeys.map((key) => labels[key]),
                  t("缓存上报次数", "Cache reports"),
                  t("总 Token", "Total tokens"),
                  `${labels.cost} (${currency})`,
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {breakdown.map((row) => {
                const m = monitors.get(row.id);
                return (
                  <tr key={row.id}>
                    <th scope="row">
                      {m ? m.name : row.id}
                      <small>
                        {m
                          ? m.model
                          : t("已不在当前配置中", "No longer configured")}
                      </small>
                    </th>
                    <td>{number(row.n)}</td>
                    {tokenKeys.map((k) => (
                      <td key={k}>{number(row[k])}</td>
                    ))}
                    <td>
                      {number(row.cachedCount)} / {number(row.n)}
                    </td>
                    <td>{number(row.tokens)}</td>
                    <td>
                      {money(row.cost, currency)}
                      {row.partialCost && (
                        <small className="ca-partial">{row.partialCost}</small>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p>
          {t(
            "总 Token = 输入 + 输出。推理和缓存不重复计入。缓存仅汇总同时上报输入、输出与缓存的请求。费用不全时，总额未知，小计仅含费用已知的请求。",
            "Total tokens = input + output. Reasoning and cache reads are not counted twice. Cache totals include only requests reporting input, output and cache reads. When costs are incomplete, the total is unknown and the subtotal includes only requests with known costs.",
          )}
        </p>
      </section>
    </div>
  );
}

const verdicts = {
  pass: t("通过", "Passed"),
  wrong: t("答错", "Wrong answer"),
  format: t("格式错误", "Format error"),
  timeout: t("超时", "Timeout"),
  incomplete: t("不完整", "Incomplete"),
  error: t("接口错误", "API error"),
};

const extremeLabels = {
  equal: t("相同", "Equal"),
  max: t("最大", "Max"),
  min: t("最小", "Min"),
};
function inputExtremes(round: Run[]) {
  const comparable = round.filter(
    (r): r is Run & { input: number } =>
      r.input !== null &&
      r.input > 0 &&
      (r.status === "pass" || r.status === "wrong" || r.status === "format"),
  );
  const peers = group(comparable, (r) => JSON.stringify([r.model, r.effort]));
  const marks = new Map<
    Run,
    { kind: keyof typeof extremeLabels; ratio: string }
  >();
  for (const runs of peers.values()) {
    if (runs.length < 2) continue;
    const inputs = runs.map((r) => r.input);
    const min = Math.min(...inputs),
      max = Math.max(...inputs);
    const ratio =
      max > min && max / min < 1.005 ? "<1.01×" : `${(max / min).toFixed(2)}×`;
    for (const run of runs) {
      if (run.input !== min && run.input !== max) continue;
      const kind = min === max ? "equal" : run.input === max ? "max" : "min";
      marks.set(run, { kind, ratio });
    }
  }
  return marks;
}

export function Matrix({
  rows,
  show,
}: {
  rows: Run[];
  show: (r: Run) => void;
}) {
  const names = new Map(rows.map((r) => [r.monitor, r.name]));
  const rounds = group(rows, (r) => r.round);
  if (!rows.length)
    return (
      <p className="empty">
        {t(
          "同轮监控项共享同一道题。",
          "All monitors in a round share the same question.",
        )}
      </p>
    );
  return (
    <div className="scroll ca-matrix">
      <table>
        <caption>
          {t(
            "输入 Token 最大值 ÷ 最小值 · 仅比较当前已加载的同轮、同模型、同推理强度且输入大于 0 的有效回答（通过、答错、格式错误）",
            "Input tokens: maximum ÷ minimum · Compares only loaded valid responses (passes, wrong answers and format errors) with positive input counts and the same round, model and reasoning effort.",
          )}
        </caption>
        <thead>
          <tr>
            <th>{t("轮次 / 时间", "Round / time")}</th>
            <th>{t("答案", "Answer")}</th>
            {Array.from(names, ([id, name]) => (
              <th key={id}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from(rounds, ([id, list]) => {
            const marks = inputExtremes(list);
            const byMonitor = new Map(list.map((r) => [r.monitor, r]));
            return (
              <tr key={id}>
                <td>
                  #{id}
                  <small>
                    {new Date(list[0].at * 1000).toLocaleString(locale, {
                      hourCycle: "h23",
                    })}
                  </small>
                </td>
                <td>{list[0].question.answer}</td>
                {Array.from(names.keys(), (key) => {
                  const r = byMonitor.get(key);
                  if (!r) return <td key={key}>—</td>;
                  const mark = marks.get(r);
                  const info = `${r.name} ${t(`第 ${id} 轮`, `· Round ${id}`)} · ${r.model} · ${r.effort === "" ? t("默认强度", "Default effort") : r.effort} · ${verdicts[r.status]} · ${labels.input} ${number(r.input)}${r.cached == null ? "" : ` · ${t("缓存读取", "Cache reads")} ${number(r.cached)}`}${mark ? ` · ${extremeLabels[mark.kind]}${t("，最大 / 最小 ", ", max / min ")}${mark.ratio}` : ""}`;
                  return (
                    <td key={key}>
                      <button
                        type="button"
                        data-tip={`${info}${t("，查看回答及判定", ". View response and verdict")}`}
                        aria-label={`${info}${t("，查看详情", ". View details")}`}
                        onClick={() => show(r)}
                      >
                        <span className={`clip ${r.status}`}>
                          {verdicts[r.status]} {r.text}
                        </span>
                        <small>
                          {labels.input} {number(r.input)}
                          {mark && (
                            <b data-extreme={mark.kind}>
                              {extremeLabels[mark.kind]} · {mark.ratio}
                            </b>
                          )}
                        </small>
                      </button>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
