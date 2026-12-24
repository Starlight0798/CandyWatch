import { t } from "./i18n";
import type { Verdict } from "./types";

export const counts = {
  "24": t("最近 24 次", "Last 24 checks"),
  "48": t("最近 48 次", "Last 48 checks"),
  "100": t("最近 100 次", "Last 100 checks"),
};
export const bucketLabels = {
  "24": t("24 格", "24 intervals"),
  "48": t("48 格", "48 intervals"),
  "100": t("100 格", "100 intervals"),
};
export type BucketCount = keyof typeof bucketLabels;
export const bucketTitle = t("时间聚合格数", "Time intervals");
export const periods = {
  "1h": t("最近 1 小时", "Last hour"),
  "6h": t("最近 6 小时", "Last 6 hours"),
  "24h": t("最近 24 小时", "Last 24 hours"),
  "7d": t("最近 7 天", "Last 7 days"),
  "30d": t("最近 30 天", "Last 30 days"),
};
export type Mode = keyof typeof counts | keyof typeof periods;

export const legend = {
  pass: t("正确", "Correct"),
  wrong: t("答错", "Incorrect"),
  format: t("格式 / 不完整", "Format error / Incomplete"),
  error: t("请求失败", "Request failed"),
  timeout: t("超时", "Timeout"),
  empty: t("无数据", "No data"),
};
export const labels = {
  ...legend,
  format: t("格式错误", "Format error"),
  incomplete: t("回答不完整", "Incomplete response"),
};
export function statusTone(status: Verdict | "ok"): Verdict {
  return status === "ok" ? "pass" : status;
}

export const deltaLabel = t("上下文差值", "Context delta");
// Stable across routes and refreshes. In particular, separate the ~3.47k,
// ~3.55k, ~5k, ~7.6k and ~10.8k plateaus rather than saturating at 1k.
const bands = [
  [-1, "negative", "< 0"],
  [0, "zero", "0"],
  [256, "small", "1–256"],
  [1024, "medium", "257–1,024"],
  [3500, "high", "1,025–3,500"],
  [4500, "large", "3,501–4,500"],
  [6000, "larger", "4,501–6,000"],
  [9000, "huge", "6,001–9,000"],
  [16000, "veryHigh", "9,001–16,000"],
  [Infinity, "extreme", "> 16,000"],
] as const;
export const deltaLegend = {
  ...Object.fromEntries(bands.map(([, tone, label]) => [tone, label])),
  missing: t("无差值", "No delta"),
  empty: t("无检测", "No checks"),
};
export function deltaTone(delta?: number) {
  if (delta == null) return "missing";
  return bands.find(([limit]) => delta <= limit)![1];
}

export type StatusCounts = Record<Verdict, number>;
export const valid = (g: StatusCounts) => g.pass + g.wrong + g.format;
export const total = (g: StatusCounts) =>
  valid(g) + g.incomplete + g.error + g.timeout;

export function aggregate(group: StatusCounts): {
  tone: keyof typeof legend;
  strength?: number;
} {
  const n = total(group);
  if (!n) return { tone: "empty" };
  if (n === group.pass) return { tone: "pass", strength: 1 };
  // Earlier entries win ties.
  const faults = {
    wrong: group.wrong,
    format: group.format + group.incomplete,
    error: group.error,
    timeout: group.timeout,
  };
  const common = (Object.keys(faults) as (keyof typeof faults)[]).reduce(
    (a, b) => (faults[b] > faults[a] ? b : a),
  );
  return { tone: common, strength: 0.44 + 0.56 * (1 - group.pass / n) };
}
