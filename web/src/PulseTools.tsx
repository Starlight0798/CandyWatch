import { t } from "./i18n";
import {
  bucketLabels,
  bucketTitle,
  counts,
  deltaLabel,
  deltaLegend,
  deltaTone,
  legend,
  periods,
  type BucketCount,
  type Mode,
} from "./timelineShared";

const views = {
  both: t("双层", "Both"),
  status: t("智商检测", "Checks"),
  context: deltaLabel,
};
export type View = keyof typeof views;
type Scope = "board" | "list" | "single";
const pref = (scope: Scope, field: string) =>
  `candywatch.timeline.${scope}.${field}`;
export function readMode(scope: Scope): Mode {
  const mode = localStorage.getItem(pref(scope, "mode"));
  return mode && (Object.hasOwn(counts, mode) || Object.hasOwn(periods, mode))
    ? (mode as Mode)
    : "100";
}
export function readBuckets(scope: Scope): BucketCount {
  const value = localStorage.getItem(pref(scope, "buckets"));
  return value && Object.hasOwn(bucketLabels, value)
    ? (value as BucketCount)
    : "24";
}
export function readView(scope: Scope): View {
  const value = localStorage.getItem(pref(scope, "view"));
  return value && Object.hasOwn(views, value) ? (value as View) : "both";
}
export function savePreference(
  scope: Scope,
  field: "mode" | "buckets" | "view",
  value: Mode | View,
) {
  localStorage.setItem(pref(scope, field), value);
}

export function PulseControls({
  mode,
  buckets,
  view,
  onMode,
  onBuckets,
  onView,
  allowContext = true,
  maxDays = 30,
}: {
  mode: Mode;
  buckets: BucketCount;
  view: View;
  onMode: (mode: Mode) => void;
  onBuckets: (count: BucketCount) => void;
  onView: (view: View) => void;
  allowContext?: boolean;
  maxDays?: number;
}) {
  const timed = mode in periods;
  return (
    <>
      <div
        className="pulse-choices"
        role="group"
        aria-label={t("近期检测显示范围", "Range for recent checks")}
      >
        {(Object.keys(counts) as BucketCount[]).map((k) => (
          <button
            key={k}
            type="button"
            aria-label={counts[k]}
            aria-pressed={mode === k}
            onClick={() => onMode(k)}
          >
            {k}
            {t(" 次", "")}
          </button>
        ))}
        <select
          data-testid="board-timeline-mode"
          aria-label={t("按时间聚合", "By time")}
          value={timed ? mode : ""}
          data-selected={timed}
          onChange={(e) => onMode(e.target.value as Mode)}
        >
          <option value="" disabled>
            {t("按时间", "By time")}
          </option>
          {Object.entries(periods)
            .filter(([key]) => !key.endsWith("d") || parseInt(key) <= maxDays)
            .map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
        </select>
      </div>
      {timed && (
        <select
          className="pulse-buckets"
          aria-label={bucketTitle}
          value={buckets}
          onChange={(e) => onBuckets(e.target.value as BucketCount)}
        >
          {Object.entries(bucketLabels).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      )}
      {allowContext && (
        <div
          className="pulse-choices"
          role="group"
          aria-label={t("时间轴指标", "Timeline metric")}
        >
          {(Object.keys(views) as View[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={view === k}
              onClick={() => onView(k)}
            >
              {views[k]}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function PulseLegend({
  view,
  grouped,
}: {
  view: View;
  grouped: boolean;
}) {
  function row(title: string, values: Record<string, string>) {
    return (
      <div className="pulse-legend">
        <b>{title}</b>
        {Object.entries(values).map(([k, v]) => (
          <span key={k}>
            <i data-tone={k} />
            {v}
          </span>
        ))}
      </div>
    );
  }
  return (
    <div className="pulse-key">
      {view !== "context" && row(views.status, legend)}
      {view !== "status" &&
        row(t("差值 · Token", "Delta · tokens"), deltaLegend)}
      {grouped && view !== "status" && (
        <span>
          {t(
            "差值取每格最后一次检测",
            "Delta uses the last check in each interval",
          )}
        </span>
      )}
    </div>
  );
}

// One hit target and tab stop per check, even when both tracks wrap.
export function PulseFill({
  view,
  tone,
  strength,
  delta,
}: {
  view: View;
  tone: string;
  strength?: number;
  delta?: number;
}) {
  return (
    <>
      {view !== "context" && (
        <i
          className="pulse-fill"
          data-tone={tone}
          style={{ opacity: strength }}
        />
      )}
      {view !== "status" && (
        <i
          className="pulse-fill"
          data-tone={tone === "empty" ? "empty" : deltaTone(delta)}
        />
      )}
    </>
  );
}

const signed = new Intl.NumberFormat(t("zh-CN", "en-US"), {
  signDisplay: "exceptZero",
});
export function deltaComparison(current?: number, previous?: number) {
  if (current == null || previous == null) return "";
  const difference = signed.format(current - previous);
  return t(`较上次 ${difference}`, `vs previous ${difference}`);
}

type Observation = { pass: boolean; delta?: number };
export function PulseSummary({
  samples,
  view,
}: {
  samples: Observation[];
  view: View;
}) {
  const n = samples.length;
  if (!n) return null;
  const deltas = samples
    .flatMap((s) => (s.delta == null ? [] : [s.delta]))
    .sort((a, b) => a - b);
  const size = deltas.length;
  const latest = samples.at(-1)?.delta;
  const median = size
    ? (deltas[Math.floor((size - 1) / 2)] + deltas[Math.floor(size / 2)]) / 2
    : undefined;
  const p95 = deltas[Math.ceil(size * 0.95) - 1];
  const fmt = (v?: number) => (v == null ? "—" : signed.format(v));
  const pass = samples.filter((s) => s.pass).length;
  const explanation = [
    t(
      `只统计时间轴上的 ${n} 次实际检测，不含空格。`,
      `Only the ${n} checks on this timeline count. Empty cells are excluded.`,
    ),
    view !== "context" &&
      t(
        "正确：严格通过数 / 实际检测数，含失败和超时。",
        "Correct: strict passes / all checks, including errors and timeouts.",
      ),
    view !== "status" &&
      t(
        "差值取最后一次检测。P50 为中位数，P95 为第 95 百分位数。仅统计有效差值，包含零和负数。",
        "Delta is from the last check. P50 is the median and P95 the 95th percentile of known deltas, including zero and negative values.",
      ),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <button
      type="button"
      className="pulse-summary"
      data-explain
      data-tip={explanation}
    >
      {view !== "context" && (
        <span>
          {t("正确", "Correct")}{" "}
          <b>
            {pass}/{n}
          </b>
        </span>
      )}
      {view !== "status" && (
        <>
          <span>
            {t("差值", "Delta")} <b>{fmt(latest)}</b>
          </span>
          {size > 0 && (
            <>
              <span>
                P50 <b>{fmt(median)}</b>
              </span>
              <span>
                P95 <b>{fmt(p95)}</b>
              </span>
            </>
          )}
          <span>
            {t("有效差值", "With delta")}{" "}
            <b>
              {size}/{n}
            </b>
          </span>
        </>
      )}
    </button>
  );
}
