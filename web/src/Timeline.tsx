import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  ChartNoAxesColumn,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { t, english } from "./i18n";
import type { Run } from "./types";
import type { Overhead } from "./overhead";
import {
  PulseControls,
  PulseLegend,
  PulseFill,
  PulsePanels,
  usePulseLayout,
  deltaComparison,
  pairedBounds,
  readMode,
  readView,
  readBuckets,
  savePreference,
  type View,
} from "./PulseTools";
import {
  aggregate,
  type BucketCount,
  counts,
  deltaLabel,
  deltaLegend,
  deltaTone,
  labels,
  periods,
  total,
  valid,
  type Mode,
  type StatusCounts,
} from "./timelineShared";
import { versionMarkers } from "./versionMarkers";
import "./timelineShared.css";
import "./timeline.css";

type Sample = Pick<
  Run,
  | "id"
  | "at"
  | "round"
  | "status"
  | "ms"
  | "http"
  | "ttftMs"
  | "reasoning"
  | "output"
  | "cny"
  | "upperCny"
  | "text"
> & { version: number; answer: number; overhead?: Overhead };
type Group = StatusCounts & {
  from: number;
  to: number;
  versions?: number[];
  latest?: Sample;
};
type Series = { samples: Sample[]; buckets: Group[] };
type Data = { lines: Record<string, Series> };
type Read = <T>(path: string) => Promise<T>;
const locale = t("zh-CN", "en-US");
const signed = new Intl.NumberFormat(locale, { signDisplay: "exceptZero" });
const extraCost = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "CNY",
  signDisplay: "exceptZero",
  maximumSignificantDigits: 7,
});
const checks = (n: number) =>
  english
    ? `${n.toLocaleString(locale)} ${n === 1 ? "check" : "checks"}`
    : `${n} 次检测`;
const clock = new Intl.DateTimeFormat(locale, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const day = new Intl.DateTimeFormat(locale, {
  month: english ? "short" : "2-digit",
  day: english ? "numeric" : "2-digit",
});
const stamp = (at: number) =>
  `${day.format(at * 1000)} ${clock.format(at * 1000)}`;
const exactClock = new Intl.DateTimeFormat(locale, {
  timeStyle: "medium",
  hourCycle: "h23",
});
const exactStamp = (at: number) =>
  `${day.format(at * 1000)} ${exactClock.format(at * 1000)}`;
function interval(g: Group) {
  const from = new Date(g.from * 1000),
    to = new Date(g.to * 1000);
  const endDate =
    from.toDateString() === to.toDateString() ? "" : `${day.format(to)} `;
  return `${day.format(from)} ${exactClock.format(from)} – ${endDate}${exactClock.format(to)}`;
}
const elapsed = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
const rate = (n: number, d: number) =>
  d ? `${((100 * n) / d).toFixed(1)}%` : "—";

function timelineError(error: unknown) {
  if (english) {
    const message = error instanceof Error ? error.message : String(error);
    switch (message.trim()) {
      case "请求来源无效":
        return "Invalid request origin.";
      case "请求地址无效":
        return "Invalid request URL.";
      case "请登录":
        return "Please sign in.";
      case "数据读取失败，请查看服务日志":
        return "Could not load data. Check the server logs.";
      case "无效时间线参数":
        return "Invalid timeline parameters";
      case "无效时间线模式":
        return "Invalid timeline mode";
      case "无效监控项":
        return "Invalid monitor";
      case "无效检测记录参数":
        return "Invalid check parameters";
      case "检测记录不存在":
        return "Check not found";
    }
  }
  return String(error);
}

export function useTimeline(
  read: Read,
  show: (r: Run) => void,
  active: boolean,
  monitor: string,
  to: number,
  version: string,
) {
  const [list, setList] = useState(() => readMode("list"));
  const [single, setSingle] = useState(() => readMode("single"));
  const mode = monitor ? single : list;
  const [buckets, setBuckets] = useState(() => readBuckets("list"));
  const range = mode in periods ? `${mode}&buckets=${buckets}` : mode;
  const layout = usePulseLayout("list");
  const [view, setView] = useState(() => readView("list"));
  const [retry, refresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: Data;
    error?: string;
  }>();
  const key = `${monitor}:${range}`;
  const ticket = useRef(0);
  useEffect(() => {
    if (!active) {
      setResult(undefined);
      return;
    }
    let live = true;
    read<Data>(
      `timeline?mode=${range}&to=${to}${monitor ? `&monitor=${encodeURIComponent(monitor)}` : ""}`,
    )
      .then((data) => {
        if (live) setResult({ key, data });
      })
      .catch((e) => {
        if (live) setResult({ key, error: timelineError(e) });
      });
    return () => {
      live = false;
    };
  }, [read, active, key, monitor, range, to, version, retry]);
  useEffect(
    () => () => {
      ticket.current++;
    },
    [active, key],
  );
  async function open(id: number) {
    const request = ++ticket.current;
    try {
      const run = await read<Run>(`run/${id}`);
      if (request === ticket.current) show(run);
    } catch (e) {
      if (request === ticket.current)
        toast.error(
          t("无法读取检测详情：", "Could not load check details: ") +
            timelineError(e),
        );
    }
  }
  return {
    mode,
    buckets,
    view,
    ...layout,
    setBuckets(value: BucketCount) {
      setBuckets(value);
      savePreference("list", "buckets", value);
    },
    setView(value: View) {
      setView(value);
      savePreference("list", "view", value);
    },
    setMode(value: Mode) {
      (monitor ? setSingle : setList)(value);
      savePreference(monitor ? "single" : "list", "mode", value);
    },
    open,
    retry: () => refresh((n) => n + 1),
    result: result?.key === key ? result : undefined,
  };
}
type TimelineState = ReturnType<typeof useTimeline>;
export function TimelineTools({
  timeline,
  to,
}: {
  timeline: TimelineState;
  to: number;
}) {
  const { mode, setMode, buckets, setBuckets, view, setView, result, retry } =
    timeline;
  const tip =
    t(
      `截至全局结束时间 ${stamp(to)}，独立回看，按时间从左到右排列。`,
      `This timeline has its own time range ending at the global end time (${stamp(to)}). Checks appear from oldest to newest, left to right. `,
    ) +
    t(
      "时间轴包含所有题目版本，竖线标出版本切换，不改变质量统计口径。",
      "All question versions are shown. Vertical lines mark version changes. Quality metrics are unaffected. ",
    ) +
    (mode in counts
      ? t("每格一次检测。", "Each cell represents one check.")
      : t(
          `等分为 ${buckets} 格，检测结果突出最常见的异常，差值取最后一次检测。`,
          `Split into ${buckets} intervals. Checks highlight the most common failure; delta uses the last check.`,
        ));
  return (
    <div className="pulse-toolbar">
      <div className="pulse-controls">
        <strong data-tip={tip}>
          <ChartNoAxesColumn size={15} />
          {t("近期检测", "Recent checks")}
        </strong>
        <PulseControls
          mode={mode}
          buckets={buckets}
          view={view}
          onMode={setMode}
          onBuckets={setBuckets}
          onView={setView}
          layout={timeline.layout}
          onLayout={timeline.onLayout}
        />
      </div>
      <PulseLegend view={view} grouped={mode in periods} />
      {result?.error && (
        <div role="alert">
          {t("近期检测加载失败：", "Could not load recent checks: ")}
          {result.error}{" "}
          <button
            data-tip={t("重新读取近期检测", "Reload recent checks")}
            onClick={retry}
          >
            {t("重试", "Retry")}
          </button>
        </div>
      )}
    </div>
  );
}

type Cell = {
  sample?: Sample;
  group?: Group;
  tone: keyof typeof labels;
  strength?: number;
};
const statuses = [
  "pass",
  "wrong",
  "format",
  "incomplete",
  "error",
  "timeout",
] as const;
function summary(g: Group) {
  const n = total(g);
  if (!n) return t("无检测记录", "No checks recorded");
  const faults = n - g.pass;
  return faults
    ? t(`${n} 次检测 · ${faults} 次异常`, `${faults} of ${checks(n)} failed`)
    : t(`${n} 次检测 · 全部正确`, `All correct · ${checks(n)}`);
}
function cellVersions({ sample, group }: Cell) {
  return group ? (group.versions ?? []) : sample ? [sample.version] : [];
}
function versionText(cell: Cell) {
  return cellVersions(cell)
    .map((v) => `V${v}`)
    .join(" → ");
}
function describe(cell: Cell) {
  const { sample, group } = cell;
  if (group)
    return [
      interval(group),
      ...(sample ? [versionText(cell)] : []),
      summary(group),
      ...statuses
        .filter((key) => group[key])
        .map((key) => `${labels[key]} ${group[key]}`),
      ...(sample
        ? [
            `${t("最后一次", "Last check")} V${sample.version} ${exactStamp(sample.at)} ${labels[sample.status]}`,
          ]
        : []),
    ].join(" · ");
  return sample
    ? `V${sample.version} · ${t(`第 ${sample.round} 轮`, `Round ${sample.round}`)} · ${exactStamp(sample.at)} · ${labels[sample.status]} · ${elapsed(sample.ms)}`
    : t("无检测记录", "No checks recorded");
}
function navigate(e: KeyboardEvent<HTMLButtonElement>) {
  if (e.altKey || e.metaKey || e.ctrlKey) return;
  const grid = e.currentTarget.parentElement!;
  const items = Array.from(grid.querySelectorAll("button"));
  const index = items.indexOf(e.currentTarget);
  const columns = Number(getComputedStyle(grid).getPropertyValue("--columns"));
  const next: Record<string, number> = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - columns,
    ArrowDown: index + columns,
    Home: 0,
    End: items.length - 1,
  };
  if (Object.hasOwn(next, e.key)) {
    e.preventDefault();
    items[next[e.key]]?.focus();
  }
}
type Hover = {
  node: HTMLButtonElement;
  key: number;
  source: "mouse" | "keyboard" | "pinned";
};
const cellKey = (cell: Cell, index: number) =>
  cell.group ? index : cell.sample!.id;
export function Timeline({
  timeline,
  id,
}: {
  timeline: TimelineState;
  id: string;
}) {
  const { mode, view, result, open } = timeline;
  const [hover, setHover] = useState<Hover>();
  const [cursor, setCursor] = useState<number>();
  const close = useCallback(() => setHover(undefined), []);
  const line = result?.data?.lines[id];
  const countMode = mode in counts;
  const padding = countMode && line ? Number(mode) - line.samples.length : 0;
  // Keep date formatting and status breakdowns off the pointer-move path.
  const cells = useMemo(() => {
    if (!line) return [];
    const items: Cell[] = countMode
      ? line.samples.map((sample) => ({ sample, tone: sample.status }))
      : line.buckets.map((group) => ({
          group,
          sample: group.latest,
          ...aggregate(group),
        }));
    const markers = versionMarkers(items.map(cellVersions));
    // Stagger nearby labels so even adjacent upgrades stay readable.
    const laneEnds: number[] = [];
    const markerStyles = markers.map(({ label }, i) => {
      if (!label) return;
      let lane = laneEnds.findIndex((end) => end <= i);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = i + 8;
      return {
        "--cell-index": padding + i,
        "--marker-space": `${16 * (lane + 1)}px`,
      } as CSSProperties;
    });
    return items.map((cell, i) => ({
      ...cell,
      marker: markers[i],
      markerStyle: markerStyles[i],
      description: describe(cell),
      comparison: countMode
        ? deltaComparison(
            cell.sample?.overhead?.delta,
            items[i - 1]?.sample?.overhead?.delta,
          )
        : "",
    }));
  }, [line, countMode, padding]);
  useEffect(() => {
    setHover(undefined);
    setCursor(undefined);
  }, [id, mode, timeline.buckets, view, timeline.layout]);
  if (!line)
    return (
      <div className="pulse-load">
        {!result
          ? t("加载中…", "Loading…")
          : result.error
            ? t("加载失败", "Failed to load")
            : t("缺少线路数据", "Missing data for this monitor")}
      </div>
    );
  const { buckets, samples } = line;
  const activeIndex = hover
    ? cells.findIndex((cell, i) => cellKey(cell, i) === hover.key)
    : -1;
  const active = cells[activeIndex];
  const focusIndex = cells.findIndex((cell, i) => cellKey(cell, i) === cursor);
  const n = countMode
    ? samples.length
    : buckets.reduce((sum, g) => sum + total(g), 0);
  const start = countMode ? samples[0]?.at : buckets[0].from;
  const end = countMode ? samples.at(-1)?.at : buckets.at(-1)!.to;
  const crossDay =
    start !== undefined &&
    end !== undefined &&
    new Date(start * 1000).toDateString() !==
      new Date(end * 1000).toDateString();
  const axisClock = countMode && n && end! - start! < 60 ? exactClock : clock;
  const axis = (t?: number) =>
    t === undefined ? "—" : crossDay ? stamp(t) : axisClock.format(t * 1000);
  const caption = countMode
    ? `${n}/${mode}`
    : english
      ? checks(n)
      : `${n.toLocaleString(locale)} 次`;
  function peek(
    node: HTMLButtonElement,
    index: number,
    source: Hover["source"],
  ) {
    setHover({ node, key: cellKey(cells[index], index), source });
  }
  function step(offset: number) {
    const index = activeIndex + offset;
    const node = hover?.node.parentElement?.children[padding + index];
    if (node instanceof HTMLButtonElement) {
      setCursor(cellKey(cells[index], index));
      peek(node, index, "pinned");
    }
  }
  function inspect(sample: Sample) {
    setHover(undefined);
    void open(sample.id);
  }
  return (
    <div
      className="pulse-line"
      data-view={view}
      data-mode={countMode ? mode : timeline.buckets}
    >
      <PulsePanels
        view={view}
        layout={timeline.layout}
        samples={
          countMode
            ? samples.map((s) => ({
                status: s.status,
                delta: s.overhead?.delta,
              }))
            : undefined
        }
      >
        {(track) => (
          <div
            className="pulse-cells"
            role="group"
            aria-label={t(
              `近期检测，由旧到新，${caption}，方向键切换，Home 和 End 跳至首尾，回车查看详情`,
              `Recent checks, oldest to newest, ${caption}. Use arrow keys to navigate, Home or End to jump, Enter for details.`,
            )}
          >
            {Array.from({ length: padding }, (_, i) => (
              <span key={`blank${i}`} aria-hidden="true">
                <PulseFill view={track} tone="empty" />
              </span>
            ))}
            {cells.map((cell, i) => {
              const { sample, group, tone, marker } = cell;
              return (
                <button
                  type="button"
                  key={cellKey(cell, i)}
                  tabIndex={
                    i === (focusIndex < 0 ? cells.length - 1 : focusIndex)
                      ? 0
                      : -1
                  }
                  aria-label={
                    cell.description +
                    (sample
                      ? ` · ${group ? t("最后一次", "Last check") + " · " : ""}${deltaLabel}: ${sample.overhead ? signed.format(sample.overhead.delta) : deltaLegend.missing} ${cell.comparison}`
                      : "") +
                    (sample
                      ? group
                        ? t(
                            "，查看时段最后一次详情",
                            ". View details of the last check in this interval",
                          )
                        : t("，查看详情", ". View check details")
                      : "")
                  }
                  data-active={active === cell}
                  data-timeline-boundary={marker.boundary || undefined}
                  style={cell.markerStyle}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse")
                      peek(e.currentTarget, i, "mouse");
                  }}
                  onPointerLeave={() =>
                    setHover((h) => (h?.source === "mouse" ? undefined : h))
                  }
                  onFocus={(e) => {
                    setCursor(cellKey(cell, i));
                    if (e.currentTarget.matches(":focus-visible"))
                      peek(e.currentTarget, i, "keyboard");
                  }}
                  onBlur={() =>
                    setHover((h) => (h?.source === "keyboard" ? undefined : h))
                  }
                  onKeyDown={navigate}
                  onClick={(e) => {
                    const touch =
                      e.detail !== 0 &&
                      (("pointerType" in e.nativeEvent &&
                        ["touch", "pen"].includes(
                          String(e.nativeEvent.pointerType),
                        )) ||
                        window.matchMedia("(hover: none)").matches);
                    if (sample && !touch) inspect(sample);
                    else if (active === cell && hover?.source === "pinned")
                      close();
                    else peek(e.currentTarget, i, "pinned");
                  }}
                >
                  {marker.label && (
                    <span className="pulse-version" aria-hidden="true">
                      {marker.label}
                    </span>
                  )}
                  <PulseFill
                    view={track}
                    tone={tone}
                    strength={cell.strength}
                    delta={sample?.overhead?.delta}
                  />
                </button>
              );
            })}
          </div>
        )}
      </PulsePanels>
      <div
        className="pulse-axis"
        data-tip={
          n
            ? `${exactStamp(start!)} — ${exactStamp(end!)} · ${t("共 ", "")}${checks(n)}`
            : t("当前范围暂无检测", "No checks in this range")
        }
      >
        <span>{axis(start)}</span>
        <b>{caption}</b>
        <span>{axis(end)}</span>
      </div>
      {hover && active && (
        <Preview
          hover={hover}
          cell={active}
          comparison={active.comparison}
          close={close}
          previous={activeIndex > 0 ? () => step(-1) : undefined}
          next={activeIndex < cells.length - 1 ? () => step(1) : undefined}
          inspect={inspect}
        />
      )}
    </div>
  );
}

function positionPreview(box: HTMLElement, node: HTMLElement, pinned: boolean) {
  const view = window.visualViewport;
  const gap = 10;
  const left = (view?.offsetLeft ?? 0) + gap;
  const top = (view?.offsetTop ?? 0) + gap;
  const width = (view?.width ?? document.documentElement.clientWidth) - 2 * gap;
  const height =
    (view?.height ?? document.documentElement.clientHeight) - 2 * gap;
  box.style.maxWidth = `${width}px`;
  box.style.maxHeight = `${height}px`;

  const rect = node.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const bounds = pairedBounds(node, h, top + gap, top + height - gap);
  const above = bounds.top - gap - top;
  const below = top + height - bounds.bottom - gap;
  let x = rect.left + (rect.width - w) / 2;
  let y = bounds.top - gap - h;
  if (pinned) {
    // Keep the step controls still as adjacent summaries change height.
    if (width < 2 * w) x = left + (width - w) / 2;
    const room = Math.min(height, Math.max(above, below));
    if (room >= 200) box.style.maxHeight = `${room}px`;
    y = (above >= below ? bounds.top - gap : top + height) - box.offsetHeight;
  } else if (above < h) {
    if (below >= h) y = bounds.bottom + gap;
    else if (Math.max(rect.left - left, left + width - rect.right) >= w + gap) {
      // Short window: keep the highlighted cell visible beside the summary.
      x = rect.left - left >= w + gap ? rect.left - gap - w : rect.right + gap;
      y = rect.top + (rect.height - h) / 2;
    } else {
      y = above >= below ? top : top + height - h;
    }
  }
  box.style.left = `${Math.max(left, Math.min(x, left + width - w))}px`;
  box.style.top = `${Math.max(top, Math.min(y, top + height - box.offsetHeight))}px`;
}

function Preview({
  hover,
  cell,
  comparison,
  close,
  previous,
  next,
  inspect,
}: {
  hover: Hover;
  cell: Cell;
  comparison: string;
  close: () => void;
  previous?: () => void;
  next?: () => void;
  inspect: (s: Sample) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { node, source } = hover;
  const pinned = source === "pinned";
  const { sample: s, group: g, tone } = cell;
  useLayoutEffect(() => {
    if (!node.isConnected) {
      close();
      return;
    }
    const box = ref.current!;
    const place = () => positionPreview(box, node, pinned);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box);
    const outside = (e: Event) => {
      if (
        !(e.target instanceof Node) ||
        (!box.contains(e.target) && !node.contains(e.target))
      )
        close();
    };
    const scroll = (e: Event) => {
      if (source === "keyboard" && node.matches(":focus-visible")) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom > 0 && rect.top < window.innerHeight) {
          place();
          return;
        }
      }
      outside(e);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (box.contains(document.activeElement))
        node.focus({ preventScroll: true });
      close();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", close);
    window.visualViewport?.addEventListener("resize", close);
    window.visualViewport?.addEventListener("scroll", close);
    window.addEventListener("keydown", esc);
    return () => {
      observer.disconnect();
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", close);
      window.visualViewport?.removeEventListener("resize", close);
      window.visualViewport?.removeEventListener("scroll", close);
      window.removeEventListener("keydown", esc);
    };
  }, [node, pinned, source, close]);
  return createPortal(
    <div
      role={pinned ? "dialog" : "tooltip"}
      aria-label={t("近期检测摘要", "Recent check summary")}
      ref={ref}
      className="pulse-preview"
      data-pinned={pinned}
    >
      <header aria-live={pinned ? "polite" : undefined}>
        <i data-tone={tone} />
        <b data-fault={tone !== "empty" && tone !== "pass"}>
          {g ? summary(g) : labels[tone]}
        </b>
        {s && !g && <span>#{s.round}</span>}
        {pinned && (
          <button
            type="button"
            aria-label={t("关闭摘要", "Close summary")}
            onClick={close}
          >
            <X size={17} />
          </button>
        )}
      </header>
      <div className="pulse-body" key={hover.key}>
        <small>
          {s && <strong>{versionText(cell)} · </strong>}
          {g
            ? interval(g)
            : s &&
              new Date(s.at * 1000).toLocaleString(locale, {
                hourCycle: "h23",
              })}
        </small>
        {s && <Delta sample={s} grouped={!!g} comparison={comparison} />}
        {g && !!total(g) && (
          <>
            <dl className="pulse-rates">
              <div>
                <dt>{t("可用率", "Availability")}</dt>
                <dd>{rate(valid(g), total(g))}</dd>
              </div>
              <div>
                <dt>{t("严格通过率", "Strict pass rate")}</dt>
                <dd>{rate(g.pass, valid(g))}</dd>
              </div>
            </dl>
            <dl className="pulse-counts">
              {statuses.map((key) => (
                <div key={key} data-fault={key !== "pass" && g[key] > 0}>
                  <dt>
                    {key === "incomplete"
                      ? t("不完整", "Incomplete")
                      : labels[key]}
                  </dt>
                  <dd>{g[key].toLocaleString(locale)}</dd>
                </div>
              ))}
            </dl>
            {s && (
              <div className="pulse-latest">
                <small>
                  {t("最后一次", "Last check")} · V{s.version} · {exactStamp(s.at)}
                </small>
                <b data-fault={s.status !== "pass"}>{labels[s.status]}</b>
                <span>{elapsed(s.ms)}</span>
              </div>
            )}
          </>
        )}
        {!g && s && (
          <dl>
            <dt>{t("请求耗时", "Request duration")}</dt>
            <dd>{elapsed(s.ms)}</dd>
            <dt>{t("首 Token", "Time to first token")}</dt>
            <dd>{s.ttftMs === undefined ? "—" : elapsed(s.ttftMs)}</dd>
            <dt>{t("HTTP 状态", "HTTP status")}</dt>
            <dd data-fault={s.http >= 400}>{s.http || "—"}</dd>
            <dt>{t("输出 / 其中推理", "Output / incl. reasoning")}</dt>
            <dd>
              {s.output?.toLocaleString(locale) ?? "—"} /{" "}
              {s.reasoning?.toLocaleString(locale) ?? "—"}
            </dd>
            <dt>{t("本次费用", "Check cost")}</dt>
            <dd>
              {s.cny != null
                ? cost.format(s.cny)
                : s.upperCny != null
                  ? `≤ ${cost.format(s.upperCny)}`
                  : "—"}
            </dd>
            <dt>{t("标准答案", "Expected answer")}</dt>
            <dd>{s.answer}</dd>
            <dt>{t("模型回答", "Model response")}</dt>
            <dd data-fault={s.status !== "pass"}>
              {s.text.trim() ? s.text : "—"}
            </dd>
          </dl>
        )}
      </div>
      {pinned ? (
        <footer>
          <button
            type="button"
            aria-label={t("上一格", "Previous cell")}
            disabled={!previous}
            onClick={previous}
          >
            <ChevronLeft size={17} />
          </button>
          {s ? (
            <button
              type="button"
              className="pulse-more"
              onClick={() => inspect(s)}
            >
              {g
                ? t("最后一次详情", "Last check details")
                : t("查看完整详情", "View full details")}
              <ArrowUpRight size={14} />
            </button>
          ) : (
            <span>{t("无详情", "No details")}</span>
          )}
          <button
            type="button"
            aria-label={t("下一格", "Next cell")}
            disabled={!next}
            onClick={next}
          >
            <ChevronRight size={17} />
          </button>
        </footer>
      ) : (
        s && (
          <footer>
            {source === "keyboard"
              ? g
                ? t("按回车查看最后一次详情", "Enter for last check details")
                : t("按回车查看完整详情", "Enter for full details")
              : g
                ? t("点击色块查看最后一次详情", "Click for last check details")
                : t("点击色块查看完整详情", "Click for full details")}
            <ArrowUpRight size={13} />
          </footer>
        )
      )}
    </div>,
    document.body,
  );
}

const cost = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "CNY",
  maximumSignificantDigits: 7,
});
function Delta({
  sample,
  grouped,
  comparison,
}: {
  sample: Sample;
  grouped: boolean;
  comparison: string;
}) {
  const { overhead } = sample;
  return (
    <dl className="pulse-delta">
      <dt>
        <i data-tone={deltaTone(overhead?.delta)} />
        {grouped
          ? t("最后一次 · 上下文差值", "Last check · Context delta")
          : deltaLabel}
      </dt>
      <dd>
        {overhead
          ? `${signed.format(overhead.delta)} ${t("Token", Math.abs(overhead.delta) === 1 ? "token" : "tokens")}`
          : deltaLegend.missing}
      </dd>
      {overhead && (
        <>
          {comparison && (
            <small className="pulse-comparison">{comparison}</small>
          )}
          <dt>{t("输入 / 基线", "Input / Baseline")}</dt>
          <dd>
            {(overhead.base + overhead.delta).toLocaleString(locale)} /{" "}
            {overhead.base.toLocaleString(locale)}
          </dd>
          <dt>{t("基线来源", "Baseline source")}</dt>
          <dd>
            {overhead.source === "peer"
              ? t("同轮对照", "Round peers")
              : overhead.source === "history"
                ? t("历史", "History")
                : overhead.source}
          </dd>
          <dt>
            {t("相对未缓存基线的费用差值", "Cost Δ vs. uncached baseline")}
          </dt>
          <dd>
            {overhead.extraCny !== undefined
              ? extraCost.format(overhead.extraCny)
              : overhead.upperExtraCny !== undefined
                ? `≤ ${extraCost.format(overhead.upperExtraCny)}`
                : "—"}
          </dd>
        </>
      )}
    </dl>
  );
}
