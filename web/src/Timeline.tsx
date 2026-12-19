import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, ChartNoAxesColumn, ChevronDown, X } from "lucide-react";
import { toast } from "sonner";
import { t, english } from "./i18n";
import type { Run, Verdict } from "./types";
import type { Overhead } from "./overhead";
import "./timeline.css";

const counts = {
  "24": t("最近 24 次", "Last 24 checks"),
  "48": t("最近 48 次", "Last 48 checks"),
  "100": t("最近 100 次", "Last 100 checks"),
};
const periods = {
  "1h": t("最近 1 小时", "Last hour"),
  "6h": t("最近 6 小时", "Last 6 hours"),
  "24h": t("最近 24 小时", "Last 24 hours"),
  "7d": t("最近 7 天", "Last 7 days"),
  "30d": t("最近 30 天", "Last 30 days"),
};
type Mode = keyof typeof counts | keyof typeof periods;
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
  | "text"
> & { answer: number; overhead?: Overhead };
type Group = Record<Verdict, number> & {
  from: number;
  to: number;
  latest?: Sample;
};
type Series = { samples: Sample[]; buckets: Group[] };
type Data = { lines: Record<string, Series> };
type Read = <T>(path: string) => Promise<T>;
const legend = {
  pass: t("正确", "Correct"),
  wrong: t("答错", "Incorrect"),
  format: t("格式 / 不完整", "Format error / Incomplete"),
  error: t("请求失败", "Request failed"),
  timeout: t("超时", "Timeout"),
  empty: t("无数据", "No data"),
};
const labels = {
  ...legend,
  format: t("格式错误", "Format error"),
  incomplete: t("回答不完整", "Incomplete response"),
};
const locale = t("zh-CN", "en-US");
const deltaLegend = {
  nonpositive: "≤ 0",
  small: "+1–99",
  medium: "+100–999",
  large: "≥ +1,000",
  empty: legend.empty,
};
const deltaLabel = t("上下文差值", "Context delta");
const signed = new Intl.NumberFormat(locale, { signDisplay: "exceptZero" });
const extraCost = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "CNY",
  signDisplay: "exceptZero",
  maximumSignificantDigits: 7,
});
function deltaTone(overhead?: Overhead): keyof typeof deltaLegend {
  if (!overhead) return "empty";
  const { delta } = overhead;
  if (delta <= 0) return "nonpositive";
  if (delta < 100) return "small";
  if (delta < 1000) return "medium";
  return "large";
}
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
function interval(g: Group) {
  const from = new Date(g.from * 1000),
    to = new Date(g.to * 1000);
  const endDate =
    from.toDateString() === to.toDateString() ? "" : `${day.format(to)} `;
  return `${day.format(from)} ${exactClock.format(from)} – ${endDate}${exactClock.format(to)}`;
}
const elapsed = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
const valid = (g: Group) => g.pass + g.wrong + g.format;
const total = (g: Group) => valid(g) + g.incomplete + g.error + g.timeout;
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
  const [list, setList] = useState<Mode>("24");
  const [single, setSingle] = useState<Mode>("100");
  const mode = monitor ? single : list;
  const [context, setContext] = useState(false);
  const [retry, refresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: Data;
    error?: string;
  }>();
  const key = `${monitor}:${mode}`;
  const ticket = useRef(0);
  useEffect(() => {
    if (!active) {
      setResult(undefined);
      return;
    }
    let live = true;
    read<Data>(
      `timeline?mode=${mode}&to=${to}${monitor ? `&monitor=${encodeURIComponent(monitor)}` : ""}`,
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
  }, [read, active, key, monitor, mode, to, version, retry]);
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
    context,
    setContext,
    setMode: monitor ? setSingle : setList,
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
  const { mode, setMode, context, setContext, result, retry } = timeline;
  const lastOnly = t("每格取时段最后一次检测", "Last check in each interval");
  const tip =
    t(
      `截至全局结束时间 ${stamp(to)}，独立回看，按时间从左到右排列。`,
      `This timeline has its own time range ending at the global end time (${stamp(to)}). Checks appear from oldest to newest, left to right. `,
    ) +
    (mode in counts
      ? t("每格一次检测。", "Each cell represents one check.")
      : context
        ? lastOnly
        : t(
            "等分为 24 格，混合时突出最常见的异常，颜色越深异常占比越高。",
            "The range is split into 24 equal intervals. Each cell highlights the most common failure type. Darker colors indicate a higher failure rate.",
          ));
  return (
    <div className="pulse-toolbar">
      <div className="pulse-controls">
        <strong data-tip={tip}>
          <ChartNoAxesColumn size={15} />
          {t("近期检测", "Recent checks")}
        </strong>
        <label>
          <select
            aria-label={t("近期检测显示范围", "Range for recent checks")}
            data-tip={tip}
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
          >
            <optgroup label={t("按检测次数", "By check count")}>
              {Object.entries(counts).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </optgroup>
            <optgroup label={t("按时间聚合 · 24 格", "By time · 24 intervals")}>
              {Object.entries(periods).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </optgroup>
          </select>
          <ChevronDown size={13} />
        </label>
        <label>
          <select
            aria-label={t("时间线指标", "Timeline metric")}
            value={context ? "context" : "status"}
            onChange={(e) => setContext(e.target.value === "context")}
          >
            <option value="status">{t("检测结果", "Check result")}</option>
            <option value="context">{deltaLabel}</option>
          </select>
          <ChevronDown size={13} />
        </label>
      </div>
      <div className="pulse-legend">
        {context && (
          <span>{t("输入 − 基线 (Token)", "Input − baseline (tokens)")}</span>
        )}
        {Object.entries(context ? deltaLegend : legend).map(([k, v]) => (
          <span key={k}>
            <i data-tone={k} />
            {v}
          </span>
        ))}
        {context && !(mode in counts) && <span>{lastOnly}</span>}
      </div>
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
function aggregate(group: Group): Cell {
  const n = total(group);
  if (!n) return { group, tone: "empty" };
  const faults = {
    wrong: group.wrong,
    format: group.format + group.incomplete,
    error: group.error,
    timeout: group.timeout,
  };
  const common = (Object.keys(faults) as (keyof typeof faults)[]).reduce(
    (a, b) => (faults[b] > faults[a] ? b : a),
  );
  return {
    group,
    sample: group.latest,
    tone: n === group.pass ? "pass" : common,
    strength: n === group.pass ? 1 : 0.44 + 0.56 * (1 - group.pass / n),
  };
}
function describe({ sample, group }: Cell) {
  if (group)
    return `${interval(group)} · ${t(`${total(group)} 次，正确 ${group.pass} 次`, `${checks(total(group))}, ${group.pass} correct`)}`;
  return sample
    ? `${t(`第 ${sample.round} 轮`, `Round ${sample.round}`)} · ${stamp(sample.at)} · ${labels[sample.status]} · ${elapsed(sample.ms)}`
    : t("无检测记录", "No checks recorded");
}
function navigate(e: KeyboardEvent<HTMLButtonElement>) {
  const items = Array.from(
    e.currentTarget.parentElement!.querySelectorAll("button"),
  );
  const index = items.indexOf(e.currentTarget);
  const next: Record<string, number> = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    Home: 0,
    End: items.length - 1,
  };
  if (Object.hasOwn(next, e.key)) {
    e.preventDefault();
    items[next[e.key]]?.focus();
  }
}
type Hover = { node: HTMLButtonElement; key: number; pinned: boolean };
const cellKey = (cell: Cell, index: number) =>
  cell.group ? index : cell.sample!.id;
export function Timeline({
  timeline,
  id,
}: {
  timeline: TimelineState;
  id: string;
}) {
  const { mode, context, result, open } = timeline;
  const [hover, setHover] = useState<Hover>();
  const line = result?.data?.lines[id];
  useEffect(() => {
    setHover(undefined);
  }, [mode, context]);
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
  const countMode = mode in counts;
  const { buckets, samples } = line;
  const cells: Cell[] = countMode
    ? samples.map((sample) => ({ sample, tone: sample.status }))
    : buckets.map(aggregate);
  const active =
    hover && cells.find((cell, i) => cellKey(cell, i) === hover.key);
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
  const axis = (t?: number) =>
    t === undefined ? "—" : crossDay ? stamp(t) : clock.format(t * 1000);
  const padding = countMode ? Number(mode) - n : 0;
  const caption = countMode
    ? `${n}/${mode}`
    : english
      ? checks(n)
      : `${n.toLocaleString(locale)} 次`;
  function peek(node: HTMLButtonElement, index: number, pinned: boolean) {
    setHover({ node, key: cellKey(cells[index], index), pinned });
  }
  function inspect(sample: Sample) {
    setHover(undefined);
    void open(sample.id);
  }
  return (
    <div className="pulse-line" data-mode={mode}>
      <div
        className="pulse-cells"
        role="group"
        aria-label={t(
          `近期检测，由旧到新，${caption}，左右键切换`,
          `Recent checks, oldest to newest, ${caption}. Use the left and right arrow keys to navigate.`,
        )}
      >
        {Array.from({ length: padding }, (_, i) => (
          <i key={`blank${i}`} data-tone="empty" />
        ))}
        {cells.map((cell, i) => {
          const { sample, group, tone } = cell;
          return (
            <button
              type="button"
              key={cellKey(cell, i)}
              tabIndex={i === cells.length - 1 ? 0 : -1}
              aria-label={
                describe(cell) +
                (context && sample
                  ? ` · ${group ? t("最后一次", "Last check") + " · " : ""}${deltaLabel}: ${sample.overhead ? signed.format(sample.overhead.delta) : legend.empty}`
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
              data-tone={context ? deltaTone(sample?.overhead) : tone}
              data-active={active === cell}
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse") peek(e.currentTarget, i, false);
              }}
              onPointerLeave={() =>
                setHover((h) => (h?.pinned ? h : undefined))
              }
              onFocus={(e) => {
                if (e.currentTarget.matches(":focus-visible"))
                  peek(e.currentTarget, i, false);
              }}
              onBlur={() => setHover((h) => (h?.pinned ? h : undefined))}
              onKeyDown={navigate}
              onClick={(e) => {
                if (
                  (e.nativeEvent instanceof PointerEvent &&
                    ["touch", "pen"].includes(e.nativeEvent.pointerType)) ||
                  window.matchMedia("(hover: none)").matches ||
                  !sample
                )
                  peek(e.currentTarget, i, true);
                else inspect(sample);
              }}
            >
              <i style={{ opacity: context ? undefined : cell.strength }} />
            </button>
          );
        })}
      </div>
      <div
        className="pulse-axis"
        data-tip={
          n
            ? `${stamp(start!)} — ${stamp(end!)} · ${t("共 ", "")}${checks(n)}`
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
          context={context}
          close={() => setHover(undefined)}
          inspect={inspect}
        />
      )}
    </div>
  );
}

function Preview({
  hover,
  cell,
  context,
  close,
  inspect,
}: {
  hover: Hover;
  cell: Cell;
  context: boolean;
  close: () => void;
  inspect: (s: Sample) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { node, pinned } = hover;
  const { sample: s, group: g, tone } = cell;
  const overhead = s?.overhead;
  useLayoutEffect(() => {
    if (!node.isConnected) {
      close();
      return;
    }
    const box = ref.current!;
    const rect = node.getBoundingClientRect();
    const left = rect.left + rect.width / 2 - box.offsetWidth / 2;
    const above = rect.top - box.offsetHeight - 10;
    box.style.left = `${Math.max(10, Math.min(left, innerWidth - box.offsetWidth - 10))}px`;
    box.style.top = `${Math.max(10, above >= 10 ? above : Math.min(rect.bottom + 10, innerHeight - box.offsetHeight - 10))}px`;
    const outside = (e: Event) => {
      if (!box.contains(e.target as Node) && !node.contains(e.target as Node))
        close();
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", esc);
    };
  }, [node, close]);
  return createPortal(
    <div
      role={pinned ? "dialog" : "tooltip"}
      aria-label={t("近期检测摘要", "Recent check summary")}
      ref={ref}
      className="pulse-preview"
      data-pinned={pinned}
    >
      <header>
        <i data-tone={context ? deltaTone(overhead) : tone} />
        <b>{g ? checks(total(g)) : labels[tone]}</b>
        {s && !g && <span>#{s.round}</span>}
        {pinned && (
          <button
            aria-label={t("关闭摘要", "Close summary")}
            data-tip={t("关闭摘要", "Close summary")}
            onClick={close}
          >
            <X size={16} />
          </button>
        )}
      </header>
      {context && s && (
        <dl className="pulse-delta">
          <dt>
            {g
              ? t("最后一次 · 上下文差值", "Last check · Context delta")
              : deltaLabel}
          </dt>
          <dd>
            {overhead
              ? `${signed.format(overhead.delta)} ${t("Token", Math.abs(overhead.delta) === 1 ? "token" : "tokens")}`
              : legend.empty}
          </dd>
          {overhead && (
            <>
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
      )}
      {g ? (
        <>
          <small>{interval(g)}</small>
          {!!total(g) && (
            <dl>
              <dt>
                {t("可用率 / 严格通过率", "Availability / Strict pass rate")}
              </dt>
              <dd>
                {rate(valid(g), total(g))} / {rate(g.pass, valid(g))}
              </dd>
              <dt>{t("正确 / 答错", "Correct / Incorrect")}</dt>
              <dd>
                {g.pass} / {g.wrong}
              </dd>
              <dt>{t("格式错误 / 不完整", "Format errors / Incomplete")}</dt>
              <dd>
                {g.format} / {g.incomplete}
              </dd>
              <dt>{t("请求失败 / 超时", "Failed requests / Timeouts")}</dt>
              <dd>
                {g.error} / {g.timeout}
              </dd>
            </dl>
          )}
          {s && (
            <small>
              {t("最后一次", "Last check")} · {labels[s.status]} ·{" "}
              {elapsed(s.ms)}
            </small>
          )}
        </>
      ) : (
        s && (
          <>
            <small>
              {new Date(s.at * 1000).toLocaleString(locale, { hour12: false })}
            </small>
            <dl>
              <dt>{t("请求耗时", "Request duration")}</dt>
              <dd>{elapsed(s.ms)}</dd>
              <dt>{t("首 Token", "Time to first token")}</dt>
              <dd>{s.ttftMs === undefined ? "—" : elapsed(s.ttftMs)}</dd>
              <dt>{t("HTTP 状态", "HTTP status")}</dt>
              <dd>{s.http === 0 ? "—" : s.http}</dd>
              <dt>{t("推理 Token", "Reasoning tokens")}</dt>
              <dd>{s.reasoning === null ? "—" : s.reasoning}</dd>
              <dt>{t("标准答案", "Expected answer")}</dt>
              <dd>{s.answer}</dd>
              <dt>{t("模型回答", "Model response")}</dt>
              <dd>{s.text.trim() === "" ? "—" : s.text}</dd>
            </dl>
          </>
        )
      )}
      {s &&
        (pinned ? (
          <button className="pulse-more" onClick={() => inspect(s)}>
            {g
              ? t("查看最后一次完整详情", "View full details of the last check")
              : t("查看完整详情", "View full details")}
            <ArrowUpRight size={14} />
          </button>
        ) : (
          <footer>
            {g
              ? t(
                  "点击色块查看最后一次完整详情",
                  "Click the cell for full details of the last check",
                )
              : t(
                  "点击色块查看完整详情",
                  "Click the cell for full details",
                )}{" "}
            <ArrowUpRight size={13} />
          </footer>
        ))}
    </div>,
    document.body,
  );
}
