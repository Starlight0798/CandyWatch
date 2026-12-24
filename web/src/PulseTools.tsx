import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleHelp, Columns2, Rows2 } from "lucide-react";
import { t } from "./i18n";
import type { Verdict } from "./types";
import {
  bucketLabels,
  bucketTitle,
  counts,
  deltaLabel,
  deltaLegend,
  deltaTone,
  legend,
  labels,
  periods,
  type BucketCount,
  type Mode,
} from "./timelineShared";

const views = {
  both: t("全部", "Both"),
  status: t("智商检测", "Checks"),
  context: deltaLabel,
};
export type View = keyof typeof views;
export type Track = Exclude<View, "both">;
export type Layout = "stacked" | "side";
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
export function usePulseLayout(scope: Scope) {
  const key = pref(scope, "layout");
  const [layout, setLayout] = useState<Layout>(() =>
    localStorage.getItem(key) === "side" ? "side" : "stacked",
  );
  return {
    layout,
    onLayout(next: Layout) {
      localStorage.setItem(key, next);
      setLayout(next);
    },
  };
}

export function PulseControls({
  mode,
  buckets,
  view,
  layout,
  onLayout,
  onMode,
  onBuckets,
  onView,
  allowContext = true,
  maxDays = 30,
}: {
  mode: Mode;
  buckets: BucketCount;
  view: View;
  layout: Layout;
  onLayout: (layout: Layout) => void;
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
      {allowContext && view === "both" && (
        <div
          className="pulse-choices pulse-layout"
          role="group"
          aria-label={t("排列方式", "Timeline layout")}
        >
          <button
            type="button"
            aria-pressed={layout === "stacked"}
            onClick={() => onLayout("stacked")}
          >
            <Rows2 size={14} />
            {t("上下分区", "Stacked")}
          </button>
          <button
            type="button"
            aria-pressed={layout === "side"}
            onClick={() => onLayout("side")}
          >
            <Columns2 size={14} />
            {t("左右分区", "Side by side")}
          </button>
        </div>
      )}
    </>
  );
}

const scale = Object.keys(deltaLegend).filter(
  (k) => k !== "empty" && k !== "missing",
);
function swatches(tones: string[]) {
  return (
    <span className="pulse-swatches">
      {tones.map((k) => (
        <i key={k} data-tone={k} />
      ))}
    </span>
  );
}
export function PulseLegend({
  view,
  grouped,
}: {
  view: View;
  grouped: boolean;
}) {
  const [open, setOpen] = useState<"hover" | "pinned" | null>(null);
  const key = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!key.current?.contains(e.target as Node)) setOpen(null);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(null);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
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
      <div className="pulse-legend pulse-brief">
        {view !== "context" && (
          <>
            <span>
              <i data-tone="pass" />
              {legend.pass}
            </span>
            <span>
              <i data-tone="wrong" />
              {legend.wrong}
            </span>
            <span>
              {swatches(["format", "error", "timeout"])}
              {t("其他异常", "Other issues")}
            </span>
          </>
        )}
        {view !== "status" && (
          <span>
            {deltaLabel} · {t("小", "Low")}
            {swatches(scale)}
            {t("大", "High")}
          </span>
        )}
      </div>
      <div
        className="pulse-help"
        ref={key}
        onPointerLeave={() => setOpen((v) => (v === "hover" ? null : v))}
      >
        <button
          type="button"
          aria-expanded={!!open}
          onPointerEnter={(e) => {
            if (e.pointerType === "mouse") setOpen((v) => v ?? "hover");
          }}
          onClick={() => setOpen((v) => (v === "pinned" ? null : "pinned"))}
        >
          <CircleHelp size={14} />
          {t("图例", "Legend")}
        </button>
        {open && (
          <div className="pulse-legend-panel">
            {view !== "context" && row(views.status, legend)}
            {view !== "status" &&
              row(t("差值 · Token", "Delta · tokens"), deltaLegend)}
          </div>
        )}
      </div>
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

// Prefer a position clear of both highlighted cells; in a short viewport
// fall back to protecting the cell the user is interacting with.
export function pairedBounds(
  node: HTMLElement,
  height: number,
  min: number,
  max: number,
) {
  const rect = node.getBoundingClientRect();
  const panels = node.closest(".pulse-panels");
  if (!panels || panels.childElementCount < 2) return rect;
  const partner = Array.from(
    panels.querySelectorAll('[data-active="true"]'),
  ).find((el) => el !== node);
  if (!partner) return rect;
  const other = partner.getBoundingClientRect();
  const top = Math.min(rect.top, other.top);
  const bottom = Math.max(rect.bottom, other.bottom);
  return top - min >= height || max - bottom >= height ? { top, bottom } : rect;
}

type Observation = { status: Verdict; delta?: number };
export function PulsePanels({
  view,
  layout,
  samples,
  children,
}: {
  view: View;
  layout: Layout;
  samples?: Observation[];
  children: (track: Track) => ReactNode;
}) {
  const tracks: Track[] = view === "both" ? ["status", "context"] : [view];
  return (
    <div
      className="pulse-panels"
      data-layout={view === "both" ? layout : "single"}
    >
      {tracks.map((track) => (
        <div
          key={track}
          className="pulse-panel"
          data-track={track}
          role="group"
          aria-label={views[track]}
        >
          <div className="pulse-heading">
            <strong>{views[track]}</strong>
            {!!samples?.length && (
              <PulseSummary samples={samples} track={track} />
            )}
          </div>
          {children(track)}
        </div>
      ))}
    </div>
  );
}
export function PulseFill({
  view,
  tone,
  strength,
  delta,
}: {
  view: Track;
  tone: string;
  strength?: number;
  delta?: number;
}) {
  const color = view === "status" || tone === "empty" ? tone : deltaTone(delta);
  return (
    <i
      className="pulse-fill"
      data-tone={color}
      style={{ opacity: view === "status" ? strength : undefined }}
    />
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
function PulseSummary({
  samples,
  track,
}: {
  samples: Observation[];
  track: Track;
}) {
  const n = samples.length;
  const base = t(
    `仅统计当前时间轴内的 ${n} 次检测，不含空格。`,
    `Only the ${n} checks on this timeline count. Empty cells are excluded.`,
  );
  if (track === "status") {
    const totals = {
      pass: 0,
      wrong: 0,
      format: 0,
      incomplete: 0,
      error: 0,
      timeout: 0,
    };
    let streak = 0;
    for (const { status } of samples) {
      totals[status]++;
      streak = status === "wrong" ? streak + 1 : 0;
    }
    const details = (Object.keys(totals) as Verdict[])
      .filter((k) => k !== "pass" && totals[k])
      .map((k) => `${labels[k]} ${totals[k]}`)
      .join(" · ");
    const explanation = [
      base,
      t(
        "正确：严格通过数 / 实际检测数，含失败和超时。连续答错从最后一次检测向前统计。",
        "Correct: strict passes / all checks, including errors and timeouts. The incorrect streak ends at the latest check.",
      ),
      details,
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
        <span>
          {legend.pass}{" "}
          <b>
            {totals.pass}/{n}
          </b>
        </span>
        {totals.wrong > 0 && (
          <span>
            {legend.wrong} <b>{totals.wrong}</b>
          </span>
        )}
        {totals.format + totals.incomplete > 0 && (
          <span>
            {legend.format} <b>{totals.format + totals.incomplete}</b>
          </span>
        )}
        {totals.error + totals.timeout > 0 && (
          <span>
            {t("失败 / 超时", "Failed / timed out")}{" "}
            <b>{totals.error + totals.timeout}</b>
          </span>
        )}
        {streak > 1 && (
          <span className="pulse-streak">
            {t(`连续答错 ${streak} 次`, `${streak} incorrect in a row`)}
          </span>
        )}
      </button>
    );
  }
  const deltas = samples
    .flatMap((s) => (s.delta == null ? [] : [s.delta]))
    .sort((a, b) => a - b);
  const size = deltas.length;
  const latest = samples.at(-1)?.delta;
  const change = deltaComparison(latest, samples.at(-2)?.delta);
  const median = size
    ? (deltas[Math.floor((size - 1) / 2)] + deltas[Math.floor(size / 2)]) / 2
    : undefined;
  const p95 = deltas[Math.ceil(size * 0.95) - 1];
  const fmt = (v?: number) => (v == null ? "—" : signed.format(v));
  const explanation = [
    base,
    t(
      "差值取最后一次检测。P50 为中位数，P95 为第 95 百分位数。仅统计有效差值，包含零和负数。",
      "Delta is from the last check. P50 is the median and P95 the 95th percentile of known deltas, including zero and negative values.",
    ),
  ].join("\n");
  return (
    <button
      type="button"
      className="pulse-summary"
      data-explain
      data-tip={explanation}
    >
      <span>
        {t("最新", "Latest")} <b>{fmt(latest)}</b>
      </span>
      {change && <span>{change}</span>}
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
    </button>
  );
}
