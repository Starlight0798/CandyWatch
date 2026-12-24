import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Activity,
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChartNoAxesColumn,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  GitCompareArrows,
  History,
  Languages,
  LockKeyhole,
  LogOut,
  Moon,
  Pause,
  RefreshCw,
  Sun,
  Target,
  Trophy,
  X,
} from "lucide-react";
import { changeLanguage, english, t } from "./i18n";
import {
  bucketLabels,
  bucketTitle,
  type BucketCount,
  counts,
  periods,
  type Mode,
  legend,
  labels as timelineLabels,
  deltaLabel,
  deltaLegend,
  deltaTone,
  statusTone,
  aggregate,
  type StatusCounts,
} from "./timelineShared";
import "./timelineShared.css";
import candyMark from "./candy.svg";
import "./style.css";
import "./board.css";

type Config = {
  mode: "open" | "password" | "link";
  days: number;
  order: ("summary" | "routes" | "ranking" | "events" | "method")[];
  summary: boolean;
  method: boolean;
  filters: boolean;
  timeline: boolean;
  details: boolean;
  ranking: boolean;
  events: boolean;
  endToEnd: boolean;
  revision: string;
};
type Point = {
  at: number;
  slot: number;
  status: "ok" | "format" | "wrong" | "error" | "timeout" | "incomplete";
  ms: number;
  input?: number;
  output?: number;
  contextDelta?: number;
};
type Counts = { total: number; valid: number; correct: number };
type Route = Counts & {
  name: string;
  provider: string;
  group: string;
  model: string;
  enabled: boolean;
  status:
    "paused" | "unknown" | "normal" | "wrong" | "quality" | "down" | "drift";
  avgMs: number | null;
  endToEnd?: number;
  multiplier?: number;
  price?: { input: number; output: number };
  contextPatterns?: { samples: number; pattern: keyof typeof patternLabels };
  contextCost?: {
    known: number;
    extraCny?: number;
    upper: number;
    upperExtraCny?: number;
    missing: number;
  };
  points: Point[];
  timelinePoints?: Point[];
};
type Data = {
  contextHeatmap?: boolean;
  updated: number;
  title: string;
  description: string;
  hours: number;
  days: number;
  minSamples: number;
  routes: Route[];
  events: {
    at: number;
    route: number;
    kind: "down" | "quality" | "recovered" | "drift";
  }[];
};
type Detail = { question: string; expected: string; answer: string };
type View =
  | { state: "loading" | "disabled" | "error" }
  | { state: "login"; rejected: boolean }
  | { state: "ready"; config: Config; data: Data };
type TimelineSettings = { mode: Mode; buckets: BucketCount };
const initialTimeline: TimelineSettings = { mode: "24", buckets: "24" };
type Selection = { index: number; at: number; slot: number };
const checkKey = (p: Point) => `${p.at}:${p.slot}`;

const day = 24;
const refreshMs = 60_000;
const ranges = [1, day, 7 * day, 30 * day];
const locale = english ? "en-US" : "zh-CN";
const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  .format;
const dateTime = new Intl.DateTimeFormat(locale, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const stamp = (at: number) => dateTime.format(at * 1000);
const latency = (ms: number | null) => (ms === null ? "—" : `${number(ms)} ms`);
const percent = (ratio: number | null) =>
  ratio === null ? "—" : `${number(100 * ratio)}%`;
const accuracy = (r: Counts) => (r.valid ? r.correct / r.valid : null);
const endToEnd = (r: Counts) => (r.total ? r.correct / r.total : null);
const availability = (r: Counts) => (r.total ? r.valid / r.total : null);
const labels = {
  accuracy: t("正确率", "Accuracy"),
  endToEnd: t("端到端答对率", "End-to-end accuracy"),
  availability: t("可用率", "Availability"),
  speed: t("平均耗时", "Avg latency"),
  route: t("线路", "Route"),
  valid: t("有效样本", "Valid samples"),
  loading: t("正在加载…", "Loading…"),
  close: t("关闭", "Close"),
  refresh: t("立即刷新", "Refresh now"),
};
const states = {
  paused: t("已暂停", "Paused"),
  unknown: t("待检测", "Unknown"),
  normal: t("正常", "Healthy"),
  wrong: t("答错", "Incorrect"),
  quality: t("质量下降", "Quality drop"),
  down: t("不可用", "Unavailable"),
  drift: t("漂移", "Drift"),
  recovered: t("已恢复", "Recovered"),
  ok: timelineLabels.pass,
  format: timelineLabels.format,
  error: timelineLabels.error,
  timeout: timelineLabels.timeout,
  incomplete: timelineLabels.incomplete,
  gap: t("无检测", "No checks"),
};
const periodHours: Record<keyof typeof periods, number> = {
  "1h": 1,
  "6h": 6,
  "24h": 24,
  "7d": 168,
  "30d": 720,
};
const signed = new Intl.NumberFormat(locale, { signDisplay: "exceptZero" })
  .format;
const signedCNY = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "CNY",
  signDisplay: "exceptZero",
  maximumSignificantDigits: 7,
}).format;

async function request(
  url: string,
  signal: AbortSignal,
  post?: { code?: string },
) {
  const res = await fetch(url, {
    signal,
    cache: "no-store",
    redirect: "error",
    method: post ? "POST" : "GET",
    headers: {
      "X-CandyWatch": "1",
      ...(post?.code !== undefined && { "Content-Type": "application/json" }),
    },
    body: post?.code !== undefined ? JSON.stringify(post) : undefined,
  });
  if (!res.ok) throw res;
  return res;
}

function failure(error: unknown, rejected = false): View {
  if (error instanceof Response) {
    if (error.status === 401) return { state: "login", rejected };
    if (error.status === 404) return { state: "disabled" };
  }
  return { state: "error" };
}

export default function Board({ preview }: { preview: boolean }) {
  const base = preview ? "./api/board/preview" : "./api/board";
  return <PublicPage key={base} base={base} preview={preview} />;
}

function PublicPage({ base, preview }: { base: string; preview: boolean }) {
  const [dark, setDark] = useState(localStorage.theme === "dark");
  const [view, setView] = useState<View>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(true);
  const requestedTimeline = useRef(initialTimeline);
  const [settings, setSettings] = useState(initialTimeline);
  const active = useRef<AbortController | null>(null);
  const hours = view.state === "ready" ? view.data.hours : day;
  const themeLabel = dark
    ? t("浅色主题", "Light theme")
    : t("深色主题", "Dark theme");
  const logout = t("退出登录", "Sign out");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const load = useCallback(
    async (range: number, action?: { code: string } | "logout") => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const { signal } = controller;
      setBusy(true);
      if (action) setView({ state: "loading" });
      try {
        if (action === "logout") {
          await request(`${base}/logout`, signal, {});
          if (!signal.aborted) setView({ state: "login", rejected: false });
          return;
        }
        if (action) await request(`${base}/login`, signal, action);
        // A revision change invalidates both the visible data and its route indices.
        for (let attempt = 0; ; attempt++) {
          try {
            const config: Config = await (await request(base, signal)).json();
            const allowed = ranges.filter((h) => h <= config.days * day);
            if (!allowed.length) throw new Error("Invalid board retention");
            const selected = Math.min(range, Math.max(...allowed));
            const { mode, buckets } = requestedTimeline.current;
            const allowedMode: Mode =
              mode in periods &&
              periodHours[mode as keyof typeof periods] > config.days * day
                ? "24"
                : mode;
            const query = new URLSearchParams({
              hours: String(selected),
              revision: config.revision,
            });
            if (config.timeline) {
              query.set("timeline", allowedMode);
              if (allowedMode in periods) query.set("buckets", buckets);
            }
            const data: Data = await (
              await request(`${base}/data?${query}`, signal)
            ).json();
            if (!signal.aborted) {
              requestedTimeline.current = { mode: allowedMode, buckets };
              setSettings(requestedTimeline.current);
              setView({ state: "ready", config, data });
            }
            return;
          } catch (error) {
            if (
              signal.aborted ||
              attempt ||
              !(error instanceof Response && error.status === 409)
            )
              throw error;
            setView({ state: "loading" });
          }
        }
      } catch (error) {
        if (!signal.aborted)
          setView(failure(error, !!action && action !== "logout"));
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [base],
  );

  useEffect(() => {
    function open() {
      if (!location.hash.startsWith("#share=")) return void load(day);
      const hash = location.hash;
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
      void load(day, {
        code: new URLSearchParams(hash.slice(1)).get("share")!,
      });
    }
    // Consume a one-use fragment only after React's mount cleanup has settled.
    const initial = window.setTimeout(open, 0);
    window.addEventListener("hashchange", open);
    return () => {
      clearTimeout(initial);
      window.removeEventListener("hashchange", open);
      active.current?.abort();
    };
  }, [load]);

  useEffect(() => {
    if (!auto || busy || view.state !== "ready") return;
    const timer = window.setTimeout(() => void load(hours), refreshMs);
    return () => clearTimeout(timer);
  }, [auto, busy, hours, load, view]);

  const detailError = useCallback(
    (error: unknown) => {
      active.current?.abort();
      if (
        error instanceof Response &&
        (error.status === 409 || error.status === 404)
      ) {
        setView({ state: "loading" });
        void load(hours);
      } else {
        setBusy(false);
        setView(failure(error));
      }
    },
    [hours, load],
  );

  return (
    <div className="board">
      <header className="bd-bar">
        <div className="bd-wrap bd-between">
          <div className="bd-brand">
            <strong className="brand">
              <img src={candyMark} alt="" width="38" height="38" />
              CandyWatch
            </strong>
            <span>{t("服务状态", "Service status")}</span>
          </div>
          <div className="bd-actions">
            <button
              onClick={changeLanguage}
              aria-label={t("切换到英语", "Switch to Chinese")}
            >
              <Languages size={17} />
              <span>{english ? "中文" : "English"}</span>
            </button>
            <button
              title={themeLabel}
              aria-label={themeLabel}
              onClick={() => {
                localStorage.theme = dark ? "light" : "dark";
                setDark(!dark);
              }}
            >
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            {!preview &&
              view.state === "ready" &&
              view.config.mode !== "open" && (
                <button
                  title={logout}
                  aria-label={logout}
                  onClick={() => void load(day, "logout")}
                >
                  <LogOut size={17} />
                </button>
              )}
          </div>
        </div>
      </header>
      <div className="bd-wrap bd-body" role="main" aria-busy={busy}>
        {preview && (
          <div className="bd-preview">{t("预览模式", "Preview mode")}</div>
        )}
        {view.state === "ready" ? (
          <Dashboard
            key={view.config.revision}
            base={base}
            data={view.data}
            config={view.config}
            busy={busy}
            auto={auto}
            setAuto={setAuto}
            load={load}
            detailError={detailError}
            settings={settings}
            setSettings={(next) => {
              requestedTimeline.current = next;
              void load(hours);
            }}
          />
        ) : (
          <div className="bd-gate bd-panel">
            {view.state === "login" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const code = new FormData(e.currentTarget).get("code");
                  if (typeof code !== "string")
                    throw new Error("Missing access code");
                  void load(day, { code });
                }}
              >
                <LockKeyhole size={26} />
                <h1>{t("访问状态页", "Access the status page")}</h1>
                <label htmlFor="bd-code">{t("访问码", "Access code")}</label>
                <input
                  id="bd-code"
                  name="code"
                  required
                  type="password"
                  autoComplete="off"
                  autoFocus
                />
                {view.rejected && (
                  <p role="alert">
                    {t("访问码无效或已过期", "Invalid or expired access code")}
                  </p>
                )}
                <button className="primary">
                  {t("查看状态", "View status")}
                </button>
              </form>
            ) : view.state === "loading" ? (
              <p role="status">
                <RefreshCw className="bd-spin" size={18} />
                {labels.loading}
              </p>
            ) : (
              <>
                <h1 role="alert">
                  {view.state === "disabled"
                    ? t("状态页未开放", "Status page disabled")
                    : t("无法加载状态页", "Could not load the status page")}
                </h1>
                <button onClick={() => void load(day)}>
                  <RefreshCw size={15} />
                  {t("重试", "Retry")}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <footer className="bd-wrap bd-between">
        <span>
          <img src={candyMark} width="24" height="24" alt="" />
          {t("由 CandyWatch 提供支持", "Powered by CandyWatch")}
        </span>
        <a
          href="https://github.com/Starlight0798/CandyWatch"
          target="_blank"
          rel="noreferrer"
        >
          GitHub <ArrowUpRight size={14} />
        </a>
      </footer>
    </div>
  );
}

// Equal time slots keep checks aligned across routes, including gaps in coverage.
function slotCount() {
  return window.innerWidth <= 700 ? 12 : window.innerWidth <= 1100 ? 24 : 36;
}
type Row = { route: Route; index: number; bins: Point[][] };
function rowsFor(data: Data, timeline: boolean, maxSlots: number) {
  const requestedStart = data.updated - data.hours * 3600;
  let first = data.updated;
  let cadence = 0;
  if (timeline) {
    for (const { points } of data.routes) {
      if (!points.length) continue;
      first = Math.min(first, points[0].at);
      // Estimate each route's normal cadence without publishing its settings.
      // A single skipped check or manual run shouldn't change the entire scale.
      const gaps: number[] = [];
      for (let i = 1; i < points.length; i++) {
        const gap = points[i].at - points[i - 1].at;
        if (gap > 0) gaps.push(gap);
      }
      if (gaps.length) {
        gaps.sort((a, b) => a - b);
        cadence = Math.max(cadence, gaps[Math.floor((gaps.length - 1) / 2)]);
      }
    }
  }
  const start = first - requestedStart > cadence ? first : requestedStart;
  const duration = data.updated - start;
  const slots = cadence
    ? Math.max(1, Math.min(maxSlots, Math.floor(duration / cadence)))
    : 1;
  const rows = data.routes.map((route, index) => {
    const bins = Array.from({ length: slots }, (): Point[] => []);
    if (timeline) {
      for (const point of route.points) {
        const slot =
          slots === 1
            ? 0
            : slots - Math.ceil(((data.updated - point.at) * slots) / duration);
        bins[Math.max(0, Math.min(slots - 1, slot))].push(point);
      }
    }
    return { route, index, bins };
  });
  return { rows, start };
}
function timelineRows(data: Data, { mode, buckets }: TimelineSettings): Row[] {
  const count = Number(mode in counts ? mode : buckets);
  const duration =
    mode in periods ? periodHours[mode as keyof typeof periods] * 3600 : 0;
  return data.routes.map((route, index) => {
    const bins = Array.from({ length: count }, (): Point[] => []);
    const points =
      route.timelinePoints === undefined ? [] : route.timelinePoints;
    if (duration) {
      for (const point of points) {
        if (point.at < data.updated - duration || point.at > data.updated)
          continue;
        const bin = Math.max(
          0,
          Math.min(
            count - 1,
            count - Math.ceil(((data.updated - point.at) * count) / duration),
          ),
        );
        bins[bin].push(point);
      }
    } else {
      const recent = points.slice(-count);
      recent.forEach((point, i) => bins[count - recent.length + i].push(point));
    }
    return { route, index, bins };
  });
}

function allPoints(route: Route): Point[] {
  const points = new Map(route.points.map((point) => [checkKey(point), point]));
  if (route.timelinePoints !== undefined) {
    for (const point of route.timelinePoints)
      points.set(checkKey(point), point);
  }
  return [...points.values()].sort((a, b) => a.at - b.at || a.slot - b.slot);
}

function Trend({ values }: { values: (number | null)[] }) {
  const fill = useId();
  // Keep gaps in coverage and center each observation on its timeline bin.
  const runs: { x: number; y: number }[][] = [];
  values.forEach((v, i) => {
    if (v === null) return;
    if (!i || values[i - 1] === null) runs.push([]);
    runs[runs.length - 1].push({
      x: ((i + 0.5) * 200) / values.length,
      y: 38 - v * 34,
    });
  });
  if (!runs.length) return null;
  return (
    <svg
      className="bd-trend"
      viewBox="0 0 200 44"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={fill} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {runs.map((run) => {
        const line = `M${run.map(({ x, y }) => `${x},${y}`).join(" L")}`;
        const end = run[run.length - 1];
        return (
          <g key={end.x}>
            <path fill={`url(#${fill})`} d={`${line} V44 H${run[0].x} Z`} />
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              d={line}
            />
            <circle cx={end.x} cy={end.y} r="2.5" fill="currentColor" />
          </g>
        );
      })}
    </svg>
  );
}

function Summary({
  rows,
  timeline,
  showEndToEnd,
}: {
  rows: Row[];
  timeline: boolean;
  showEndToEnd: boolean;
}) {
  const totals = { total: 0, correct: 0, valid: 0 };
  const history = Array.from(
    { length: rows.length ? rows[0].bins.length : 0 },
    () => ({ total: 0, correct: 0, valid: 0 }),
  );
  let healthy = 0,
    pending = 0,
    paused = 0;
  for (const { route, bins } of rows) {
    if (!route.enabled) paused++;
    else if (route.status === "unknown") pending++;
    else if (route.status === "normal") healthy++;
    totals.total += route.total;
    totals.valid += route.valid;
    totals.correct += route.correct;
    if (timeline)
      bins.forEach((bin, i) => {
        for (const p of bin) {
          history[i].total++;
          if (
            p.status === "ok" ||
            p.status === "wrong" ||
            p.status === "format"
          )
            history[i].valid++;
          if (p.status === "ok") history[i].correct++;
        }
      });
  }
  const enabled = rows.length - paused;
  const issues = enabled - healthy - pending;
  const peak = Math.max(0, ...history.map((h) => h.total));
  const headline = !rows.length
    ? t("没有匹配的线路", "No matching routes")
    : !enabled
      ? t("所有线路已暂停", "All routes paused")
      : issues
        ? t(
            `${issues} 条线路异常`,
            issues === 1
              ? "1 route has issues"
              : `${issues} routes have issues`,
          )
        : pending
          ? t("等待检测结果", "Awaiting check results")
          : t("所有启用线路正常", "All enabled routes healthy");
  const Icon = !enabled
    ? Pause
    : issues
      ? CircleAlert
      : pending
        ? Clock
        : Check;
  return (
    <section
      className="bd-panel bd-summary"
      aria-label={t("状态概览", "Status overview")}
    >
      <div
        className="bd-health bd-between"
        data-tone={issues ? "down" : pending || !enabled ? "unknown" : "normal"}
      >
        <div className="bd-signal">
          <Icon />
          <div>
            <h2>{headline}</h2>
            <small>
              {t(
                `已启用 ${enabled} 条线路`,
                `${enabled} enabled ${enabled === 1 ? "route" : "routes"}`,
              )}
            </small>
          </div>
        </div>
        <div className="bd-counts">
          <span data-tone="normal">
            <b>{healthy}</b>
            {states.normal}
          </span>
          <span data-tone="down">
            <b>{issues}</b>
            {t("异常", "Issues")}
          </span>
          <span>
            <b>{pending}</b>
            {states.unknown}
          </span>
          <span>
            <b>{paused}</b>
            {states.paused}
          </span>
        </div>
      </div>
      <div className="bd-kpis">
        <div data-tone="accuracy">
          <div>
            <span>
              <Target />
              {labels.accuracy}
            </span>
            <strong>{percent(accuracy(totals))}</strong>
            <small>
              {number(totals.correct)} / {number(totals.valid)}
            </small>
          </div>
          {timeline && <Trend values={history.map(accuracy)} />}
        </div>
        <div data-tone="availability">
          <div>
            <span>
              <Activity />
              {labels.availability}
            </span>
            <strong>{percent(availability(totals))}</strong>
            <small>
              {number(totals.valid)} / {number(totals.total)}
            </small>
          </div>
          {timeline && <Trend values={history.map(availability)} />}
        </div>
        {showEndToEnd && (
          <div data-tone="endToEnd">
            <div>
              <span>
                <Check />
                {labels.endToEnd}
              </span>
              <strong>{percent(endToEnd(totals))}</strong>
              <small>
                {number(totals.correct)} / {number(totals.total)}
              </small>
            </div>
            {timeline && <Trend values={history.map(endToEnd)} />}
          </div>
        )}
        <div data-tone="checks">
          <div>
            <span>
              <ChartNoAxesColumn />
              {t("检测次数", "Checks")}
            </span>
            <strong>{number(totals.total)}</strong>
            <small>
              {labels.valid} · {number(totals.valid)}
            </small>
          </div>
          {timeline && peak > 0 && (
            <div className="bd-trend bd-bars" aria-hidden="true">
              {history.map((h, i) => (
                <i key={i} style={{ height: `${(100 * h.total) / peak}%` }} />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Identity({ route, rates }: { route: Route; rates?: boolean }) {
  const { multiplier, price } = route;
  const source = [route.provider, route.group].filter(Boolean).join(" · ");
  const subtitle = [source, route.model]
    .filter((v) => v && v !== route.name)
    .join(" · ");
  return (
    <div className="bd-identity">
      <strong>{route.name}</strong>
      {subtitle && <small>{subtitle}</small>}
      {rates && (multiplier !== undefined || price !== undefined) && (
        <small>
          {multiplier !== undefined &&
            `${t("分组倍率", "Group rate")} ${multiplier}×`}
          {multiplier !== undefined && price !== undefined && " · "}
          {price !== undefined &&
            t(
              `输入 $${price.input} / 输出 $${price.output}（每百万词元）`,
              `In $${price.input} / out $${price.output} per 1M tokens`,
            )}
        </small>
      )}
    </div>
  );
}

function Badge({ status }: { status: keyof typeof states }) {
  return (
    <span className="bd-badge" data-tone={status}>
      {states[status]}
    </span>
  );
}

function Timeline({
  row,
  select,
  context,
  mode,
  updated,
}: {
  row: Row;
  select: (point: Selection) => void;
  context: boolean;
  mode: Mode;
  updated: number;
}) {
  const [active, setActive] = useState<number | null>(null);
  const { bins, index, route } = row;
  const last = bins.map((bin) => bin.length > 0).lastIndexOf(true);
  return (
    <div className="bd-track-wrap">
      <div
        className="bd-track pulse-track"
        data-testid="board-timeline"
        data-route-index={index}
        role="group"
        aria-label={`${route.name} · ${t("检测历史", "Check history")}`}
      >
        {bins.map((bin, i) => {
          if (!bin.length)
            return (
              <i
                key={i}
                className="bd-gap"
                data-tone="empty"
                data-testid="board-timeline-gap"
              >
                <i className="pulse-fill" />
              </i>
            );
          const point = bin[bin.length - 1];
          const totals: StatusCounts = {
            pass: 0,
            wrong: 0,
            format: 0,
            incomplete: 0,
            error: 0,
            timeout: 0,
          };
          bin.forEach((p) => totals[statusTone(p.status)]++);
          const result = aggregate(totals);
          const tone = context
            ? deltaTone(point.contextDelta)
            : mode in counts
              ? statusTone(point.status)
              : result.tone;
          const summary = context
            ? `${deltaLabel} · ${point.contextDelta === undefined ? deltaLegend.missing : signed(point.contextDelta)}`
            : mode in counts
              ? `${states[point.status]} · ${latency(point.ms)}`
              : `${legend[result.tone]} · ${t(`正确 ${totals.pass}/${bin.length} 次`, `${totals.pass}/${bin.length} correct`)} · ${t("点击查看时段最后一次检测", "Open the last check in this interval")}`;
          const duration =
            mode in periods
              ? periodHours[mode as keyof typeof periods] * 3600
              : 0;
          const time = duration
            ? `${stamp(updated - duration + (i * duration) / bins.length)} – ${stamp(updated - duration + ((i + 1) * duration) / bins.length)} · ${t("最后检测", "Last check")} ${stamp(point.at)}`
            : stamp(point.at);
          const offset = bins.length === 1 ? 50 : (100 * i) / (bins.length - 1);
          return (
            <button
              key={i}
              data-tone={tone}
              data-testid="board-timeline-cell"
              data-at={point.at}
              data-slot={point.slot}
              aria-label={`${time} · ${summary}`}
              aria-haspopup="dialog"
              tabIndex={i === last ? 0 : -1}
              onMouseEnter={() => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setActive(null);
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                  return;
                e.preventDefault();
                const items = Array.from(
                  e.currentTarget.parentElement!.querySelectorAll("button"),
                );
                const position = items.indexOf(e.currentTarget);
                const next =
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? items.length - 1
                      : position + (e.key === "ArrowLeft" ? -1 : 1);
                items[next]?.focus();
              }}
              onClick={() => {
                setActive(null);
                select({ index, at: point.at, slot: point.slot });
              }}
            >
              <i
                className="pulse-fill"
                style={{ opacity: context ? undefined : result.strength }}
              />
              {active === i && (
                <span
                  aria-hidden="true"
                  style={{
                    left: `${offset}%`,
                    transform: `translateX(-${offset}%)`,
                  }}
                >
                  <b>{summary}</b>
                  {time}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type DashboardProps = {
  settings: TimelineSettings;
  setSettings: (next: TimelineSettings) => void;
  base: string;
  config: Config;
  data: Data;
  auto: boolean;
  busy: boolean;
  setAuto: (enabled: boolean) => void;
  load: (hours: number) => void;
  detailError: (error: unknown) => void;
};

function Dashboard({
  base,
  config,
  data,
  auto,
  busy,
  setAuto,
  load,
  detailError,
  settings,
  setSettings,
}: DashboardProps) {
  const [model, setModel] = useState("");
  const [provider, setProvider] = useState("");
  const [selection, select] = useState<Selection | null>(null);
  const [slots, setSlots] = useState(slotCount);
  useEffect(() => {
    const resize = () => setSlots(slotCount());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const { rows, start } = useMemo(
    () => rowsFor(data, config.timeline, slots),
    [data, config.timeline, slots],
  );
  const recentRows = useMemo(
    () => timelineRows(data, settings),
    [data, settings],
  );
  const timelineMode = settings.mode;
  const timelineStart =
    timelineMode in periods
      ? data.updated - periodHours[timelineMode as keyof typeof periods] * 3600
      : start;
  const visible = config.filters
    ? rows.filter(
        ({ route }) =>
          (!model || route.model === model) &&
          (!provider || route.provider === provider),
      )
    : rows;
  const options = (field: "provider" | "model") =>
    [...new Set(data.routes.map((route) => route[field]))]
      .filter(Boolean)
      .sort()
      .map((name) => <option key={name}>{name}</option>);
  const models = config.filters ? options("model") : [];
  const providers = config.filters ? options("provider") : [];
  const autoLabel = t("每分钟自动刷新", "Auto-refresh every minute");
  return (
    <>
      <div className="bd-hero bd-between">
        <div>
          <h1>{data.title}</h1>
          {data.description && <p>{data.description}</p>}
        </div>
        <div className="bd-refresh">
          <div className="bd-actions">
            <button
              role="switch"
              aria-checked={auto}
              aria-label={autoLabel}
              title={autoLabel}
              onClick={() => setAuto(!auto)}
            >
              <i />
              {t("自动刷新", "Auto-refresh")} · 1{t("分钟", "m")}
            </button>
            <button
              aria-label={labels.refresh}
              title={labels.refresh}
              disabled={busy}
              onClick={() => load(data.hours)}
            >
              <RefreshCw className={busy ? "bd-spin" : ""} size={15} />
            </button>
          </div>
          <small>
            {t("更新于", "Updated")} {stamp(data.updated)}
          </small>
        </div>
      </div>
      <div className="bd-filters bd-between">
        <div
          className="bd-ranges"
          role="group"
          aria-label={t("时间范围", "Time range")}
        >
          {ranges
            .filter((h) => h <= config.days * day)
            .map((h) => (
              <button
                key={h}
                aria-pressed={h === data.hours}
                onClick={() => load(h)}
              >
                {h <= day
                  ? `${h}${t("小时", "h")}`
                  : `${h / day}${t("天", "d")}`}
              </button>
            ))}
        </div>
        {(models.length > 0 || providers.length > 0) && (
          <div className="bd-actions">
            {models.length > 0 && (
              <select
                aria-label={t("模型", "Model")}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              >
                <option value="">{t("全部模型", "All models")}</option>
                {models}
              </select>
            )}
            {providers.length > 0 && (
              <select
                aria-label={t("服务商", "Provider")}
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                <option value="">{t("全部服务商", "All providers")}</option>
                {providers}
              </select>
            )}
          </div>
        )}
      </div>
      {config.order.map((section) => {
        switch (section) {
          case "summary":
            return (
              config.summary && (
                <Summary
                  key={section}
                  rows={visible}
                  timeline={config.timeline}
                  showEndToEnd={config.endToEnd}
                />
              )
            );
          case "routes":
            return (
              <Routes
                key={section}
                visible={visible.map(({ index }) => recentRows[index])}
                timeline={config.timeline}
                showEndToEnd={config.endToEnd}
                heatmap={data.contextHeatmap}
                start={timelineStart}
                updated={data.updated}
                select={select}
                settings={settings}
                setSettings={setSettings}
                days={config.days}
                busy={busy}
              />
            );
          case "ranking":
            return (
              config.ranking && (
                <Ranking
                  key={section}
                  rows={visible}
                  min={data.minSamples}
                  showEndToEnd={config.endToEnd}
                />
              )
            );
          case "events":
            return (
              config.events && (
                <Events
                  key={JSON.stringify([section, model, provider, data.hours])}
                  data={data}
                  rows={visible}
                  select={config.timeline ? select : undefined}
                />
              )
            );
          case "method":
            return config.method && <Method key={section} config={config} />;
        }
      })}
      {config.timeline && selection && (
        <Drawer
          bins={recentRows[selection.index].bins}
          base={base}
          data={data}
          config={config}
          selection={selection}
          select={select}
          detailError={detailError}
        />
      )}
    </>
  );
}

function Routes({
  visible,
  timeline,
  showEndToEnd,
  heatmap,
  start,
  updated,
  select,
  settings: { mode, buckets },
  setSettings,
  days,
  busy,
}: {
  settings: TimelineSettings;
  setSettings: (next: TimelineSettings) => void;
  days: number;
  busy: boolean;
  visible: Row[];
  timeline: boolean;
  showEndToEnd: boolean;
  heatmap?: boolean;
  start: number;
  updated: number;
  select: (point: Selection) => void;
}) {
  const [showContext, setShowContext] = useState(false);
  const context = !!heatmap && showContext;
  const history = timeline && mode in periods;
  return (
    <section className="bd-panel">
      <div className="bd-heading bd-between">
        <h2>
          <Activity />
          {t("线路状态", "Route status")} <small>{visible.length}</small>
        </h2>
        {timeline && (
          <div className="bd-legend">
            <select
              data-testid="board-timeline-mode"
              aria-label={t("近期检测显示范围", "Range for recent checks")}
              value={mode}
              disabled={busy}
              onChange={(e) => setSettings({ mode: e.target.value as Mode, buckets })}
            >
              <optgroup label={t("按检测次数", "By check count")}>
                {Object.entries(counts).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t("按时间聚合", "By time")}>
                {Object.entries(periods)
                  .filter(
                    ([key]) =>
                      periodHours[key as keyof typeof periods] <= days * day,
                  )
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
              </optgroup>
            </select>
            {history && (
              <select
                aria-label={bucketTitle}
                value={buckets}
                disabled={busy}
                onChange={(e) => setSettings({ mode, buckets: e.target.value as BucketCount })}
              >
                {Object.entries(bucketLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            {heatmap && (
              <select
                data-testid="board-timeline-metric"
                aria-label={t("时间轴指标", "Timeline metric")}
                value={context ? "context" : "status"}
                onChange={(e) => setShowContext(e.target.value === "context")}
              >
                <option value="status">{t("检测结果", "Check result")}</option>
                <option value="context">{deltaLabel}</option>
              </select>
            )}
            <div className="pulse-legend" data-testid="board-timeline-legend">
              {Object.entries(context ? deltaLegend : legend).map(
                ([tone, label]) => (
                  <span key={tone}>
                    <i data-tone={tone} />
                    {label}
                  </span>
                ),
              )}
            </div>
          </div>
        )}
      </div>
      {visible.some(({ route }) => route.contextPatterns) && (
        <Patterns rows={visible} />
      )}
      {history && (
        <div className="bd-axis bd-between">
          <span>{stamp(start)}</span>
          <i />
          <span>{stamp(updated)}</span>
        </div>
      )}
      {visible.length === 0 && (
        <p className="bd-empty">{t("没有匹配的线路", "No matching routes")}</p>
      )}
      {visible.map((row) => {
        const r = row.route;
        return (
          <div className="bd-row" key={row.index}>
            <div className="bd-between">
              <div className="bd-name">
                <Identity route={r} rates />
                <Badge status={r.status} />
              </div>
              <div className="bd-stats">
                <span>
                  {labels.accuracy}
                  <b>{percent(accuracy(r))}</b>
                </span>
                <span>
                  {labels.availability}
                  <b>{percent(availability(r))}</b>
                </span>
                {showEndToEnd && (
                  <span>
                    {labels.endToEnd}
                    <b>{percent(r.endToEnd ?? null)}</b>
                  </span>
                )}
                <span>
                  {labels.speed}
                  <b>{latency(r.avgMs)}</b>
                </span>
              </div>
            </div>
            {timeline && (
              <Timeline
                row={row}
                select={select}
                context={context}
                mode={mode}
                updated={updated}
              />
            )}
            {r.contextPatterns && (
              <div className="bd-context">
                <strong>{t("上下文模式", "Context pattern")}</strong>
                <span>{patternLabels[r.contextPatterns.pattern]}</span>
                <span>
                  {t("可比样本", "Matched checks")}{" "}
                  {number(r.contextPatterns.samples)} / {number(r.total)}
                </span>
              </div>
            )}
            {r.contextCost && <CostImpact cost={r.contextCost} />}
          </div>
        );
      })}
      {history && (
        <p className="bd-note">
          {context
            ? t(
                "每格取时段内最后一次检测的输入 Token 数减去估算基线。蓝色越深，差值越大。",
                "Each block shows the last check’s input tokens minus the estimated baseline. Darker blue means a larger difference.",
              )
            : t(
                `时间范围等分为 ${buckets} 格，突出最常见的异常，颜色越深异常占比越高。`,
                `The range uses ${buckets} equal intervals highlighting the most common failure type. Darker colors indicate a higher failure rate.`,
              )}
          {t(
            "点击色块查看详情，或用左右方向键选择后按回车。",
            " Click a block or use ← → and Enter for details.",
          )}
        </p>
      )}
      {visible.some(({ route }) => route.contextCost) && (
        <p className="bd-note">
          {t(
            "费用差额 = 实际费用 − 基线输入未缓存时的费用。按线路汇总，只有上限的记录单列，缺失记录不计入金额。",
            "Cost impact = actual cost − cost with uncached baseline input. Each route totals known differences and upper bounds separately, excluding missing values.",
          )}
        </p>
      )}
    </section>
  );
}

const patternLabels = {
  low: t("低附加量", "Low overhead"),
  fixed: t("固定", "Fixed"),
  multi: t("多档", "Multiple levels"),
  shift: t("阶跃变化", "Level shift"),
  dynamic: t("动态", "Dynamic"),
  pending: t("样本待积累", "Pending"),
};
function Patterns({ rows }: { rows: Row[] }) {
  return (
    <div className="bd-context bd-distribution">
      <strong>{t("上下文模式分布", "Context pattern distribution")}</strong>
      {Object.entries(patternLabels).map(([pattern, label]) => {
        const count = rows.filter(
          ({ route }) => route.contextPatterns?.pattern === pattern,
        ).length;
        return (
          <span key={pattern} className="bd-pattern">
            {label}
            <span className="bd-meter">
              <i style={{ width: `${(100 * count) / rows.length}%` }} />
            </span>
            <b>{number(count)}</b>
          </span>
        );
      })}
      <small>
        {t(
          "每条可见线路计一次，按所选时段内与最近一次可比检测基线来源相同的输入差值分类。",
          "Each visible route counts once. Patterns use input differences in this window with the same baseline source as the latest matched check.",
        )}
      </small>
    </div>
  );
}

function CostImpact({ cost }: { cost: NonNullable<Route["contextCost"]> }) {
  return (
    <div className="bd-context">
      <strong>{t("费用差额", "Cost impact")} · CNY</strong>
      <span>
        {t("已知", "Known")} ({number(cost.known)}){" "}
        <b>{cost.extraCny !== undefined ? signedCNY(cost.extraCny) : "—"}</b>
      </span>
      <span>
        {t("仅上限", "Upper bound only")} ({number(cost.upper)}){" "}
        <b>
          {cost.upperExtraCny !== undefined
            ? signedCNY(cost.upperExtraCny)
            : "—"}
        </b>
      </span>
      <span>
        {t("缺失", "Missing")} {number(cost.missing)}
      </span>
    </div>
  );
}

const metrics = {
  accuracy,
  availability,
  endToEnd: (r: Route) => r.endToEnd ?? null,
  speed: (r: Route) => r.avgMs,
};
type Metric = keyof typeof metrics;

function Ranking({
  rows,
  min,
  showEndToEnd,
}: {
  rows: Row[];
  min: number;
  showEndToEnd: boolean;
}) {
  const columns = (Object.keys(metrics) as Metric[]).filter(
    (key) => key !== "endToEnd" || showEndToEnd,
  );
  const [sort, setSort] = useState<{ key: Metric; asc: boolean }>({
    key: "accuracy",
    asc: false,
  });
  const ranked = rows
    .filter(({ route }) => route.valid >= min)
    .sort((a, b) => {
      const left = metrics[sort.key](a.route),
        right = metrics[sort.key](b.route);
      if (left === null || right === null)
        return Number(left === null) - Number(right === null);
      return sort.asc ? left - right : right - left;
    });
  return (
    <section className="bd-panel">
      <div className="bd-heading bd-between">
        <h2>
          <Trophy />
          {t("线路排行", "Leaderboard")}
        </h2>
        <small>
          {t(`至少 ${min} 次有效检测`, `Minimum ${min} valid samples`)}
        </small>
      </div>
      {!ranked.length ? (
        <p className="bd-empty">
          {t("暂无达到样本门槛的线路", "No routes meet the sample threshold")}
        </p>
      ) : (
        <div className="bd-scroll">
          <table aria-label={t("线路排行", "Leaderboard")}>
            <thead>
              <tr>
                <th>#</th>
                <th>{labels.route}</th>
                <th>{labels.valid}</th>
                {columns.map((key) => (
                  <th
                    key={key}
                    aria-sort={
                      sort.key === key
                        ? sort.asc
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      onClick={() =>
                        setSort({
                          key,
                          asc: key === sort.key ? !sort.asc : key === "speed",
                        })
                      }
                    >
                      {labels[key]}
                      {sort.key !== key ? (
                        <ArrowDownUp size={14} />
                      ) : sort.asc ? (
                        <ArrowUp size={14} />
                      ) : (
                        <ArrowDown size={14} />
                      )}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ranked.map(({ route, index }, rank) => (
                <tr key={index}>
                  <td>
                    <span className="bd-rank">{rank + 1}</span>
                  </td>
                  <td>
                    <Identity route={route} />
                  </td>
                  <td>
                    <small>{labels.valid}</small>
                    {number(route.valid)}
                  </td>
                  {columns.map((key) => {
                    const value = metrics[key](route);
                    return (
                      <td
                        key={key}
                        data-tone={key}
                        className={sort.key === key ? "bd-sorted" : undefined}
                      >
                        <small>{labels[key]}</small>
                        {key === "speed" ? latency(value) : percent(value)}
                        {key !== "speed" && value !== null && (
                          <div className="bd-meter">
                            <i style={{ width: `${100 * value}%` }} />
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const eventPage = 8;
function Events({
  data,
  rows,
  select,
}: {
  data: Data;
  rows: Row[];
  select?: (point: Selection) => void;
}) {
  const [limit, setLimit] = useState(eventPage);
  const indices = new Set(rows.map((r) => r.index));
  const events = data.events.filter((event) => indices.has(event.route));
  return (
    <section className="bd-panel">
      <div className="bd-heading">
        <h2>
          <History />
          {t("状态事件", "Status events")} <small>{events.length}</small>
        </h2>
      </div>
      {!events.length && (
        <p className="bd-empty">
          {t("此时段暂无事件", "No events in this window")}
        </p>
      )}
      {events.slice(0, limit).map(({ at, route, kind }, i) => {
        const matches = allPoints(data.routes[route]).filter(
          (point) => point.at === at,
        );
        return (
          <div className="bd-event" key={i} data-tone={kind}>
            <Badge status={kind} />
            <Identity route={data.routes[route]} />
            {select && matches.length === 1 ? (
              <button
                data-testid="board-event-check"
                aria-label={`${stamp(at)} · ${t("检测详情", "Check details")}`}
                onClick={() =>
                  select({ index: route, at, slot: matches[0].slot })
                }
              >
                <time dateTime={new Date(at * 1000).toISOString()}>
                  {stamp(at)}
                </time>
              </button>
            ) : (
              <time dateTime={new Date(at * 1000).toISOString()}>
                {stamp(at)}
              </time>
            )}
          </div>
        );
      })}
      {events.length > limit && (
        <div className="bd-note">
          <button onClick={() => setLimit(limit + eventPage)}>
            {t("加载更多", "Show more")}
          </button>
        </div>
      )}
    </section>
  );
}

function Method({ config }: { config: Config }) {
  return (
    <details className="bd-panel bd-method">
      <summary>
        <BookOpen size={17} />
        {t("统计方法与局限", "Method & limitations")}
        <ChevronRight size={16} />
      </summary>
      <p>
        {t(
          "当前状态取自监控服务，正常线路数以启用线路为基数。历史指标按所选时段和筛选条件汇总每次检测，含现已暂停线路的历史样本。",
          "Current states come from the monitor. Healthy routes are counted against enabled routes. Historical metrics pool individual checks in the selected window and filters, including earlier checks on paused routes.",
        )}
      </p>
      <p>
        {t(
          "可用率 = 有效检测 / 全部检测。正确率 = 正确 / 有效检测。答错和格式错误计为有效但不正确，请求失败计入总数。平均耗时越短越快。无数据时显示 —。",
          "Availability = valid checks / all checks. Accuracy = correct / valid checks. Wrong answers and format errors are valid but not correct. Failed requests count toward the total. Lower average latency is faster. A dash means no measurement.",
        )}
      </p>
      {config.endToEnd && (
        <p>
          {t(
            "端到端答对率 = 数值和格式均正确的请求数 / 全部请求数。错误、超时和不完整响应均计入分母。无请求时显示 —。",
            "End-to-end accuracy = strict passes / all requests. Both the answer and format must be correct. Errors, timeouts and incomplete responses count toward the total. A dash indicates no requests.",
          )}
        </p>
      )}
      {config.timeline && (
        <p>
          {t(
            "近期检测独立于全局统计时段。次数模式每格一次检测，时间模式按所选格数等分并保留空档，突出最常见异常，深浅表示异常占比。上下文模式取每格最后一次检测。同轮对比只展示同一轮收到同一道题的线路。",
            "Recent checks have an independent range. Count mode shows one check per cell. Time mode splits the range into the selected number of equal intervals, preserving gaps and highlighting the most common failure type with intensity indicating the overall failure rate. Context mode uses the last check in each cell. Comparisons include routes given the same question in the same round.",
          )}
        </p>
      )}
      <p>
        {t(
          "时间为浏览器本地时间。定时抽样可能遗漏短暂故障；题目、网络和样本量会影响结果，数据仅反映探测表现，不能作为服务承诺或模型身份凭证。",
          "Times are local to your browser. Periodic checks can miss brief outages. Questions, network conditions and sample size affect results. These measurements do not establish an SLA or verify model identity.",
        )}
      </p>
    </details>
  );
}

type DrawerProps = Pick<
  DashboardProps,
  "data" | "config" | "base" | "detailError"
> & {
  bins: Point[][];
  selection: Selection;
  select: (selection: Selection | null) => void;
};

function Drawer({
  base,
  bins,
  config,
  data,
  selection,
  select,
  detailError,
}: DrawerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const { index, at, slot } = selection;
  const route = data.routes[index];
  const points = allPoints(route);
  const position = points.findIndex((p) => p.at === at && p.slot === slot);
  const point = points[position];
  const interval = bins.find((bin) =>
    bin.some((p) => p.at === at && p.slot === slot),
  );
  const intervalPoints = interval === undefined && point ? [point] : interval;
  const comparisons = data.routes.flatMap((other, i) => {
    const match = allPoints(other).find((p) => p.at === at && p.slot === slot);
    return match ? [{ other, i, match }] : [];
  });
  const longest = Math.max(0, ...comparisons.map(({ match }) => match.ms));
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (!point) select(null);
  }, [point, select]);
  const query = new URLSearchParams({
    route: String(index),
    at: String(at),
    slot: String(slot),
    revision: config.revision,
    hours: String(config.days * day),
  });
  return (
    <dialog
      className="bd-drawer"
      data-testid="board-check-drawer"
      ref={ref}
      aria-labelledby="bd-check-title"
      onCancel={() => select(null)}
      onClick={(e) => {
        if (e.target === e.currentTarget) select(null);
      }}
    >
      <div>
        <div className="bd-heading bd-between">
          <h2 id="bd-check-title">
            <Activity />
            {t("检测详情", "Check details")}
          </h2>
          <button onClick={() => select(null)} aria-label={labels.close}>
            <X size={17} />
          </button>
        </div>
        {point && (
          <div className="bd-content">
            <div className="bd-between">
              <Identity route={route} />
              <Badge status={point.status} />
            </div>
            <div className="bd-round bd-between">
              <button
                aria-label={t("上一次检测", "Previous check")}
                disabled={position === 0}
                onClick={() => select({ index, ...points[position - 1] })}
              >
                <ChevronLeft size={16} />
              </button>
              <select
                aria-label={t("时段内的检测", "Checks in this interval")}
                value={checkKey(point)}
                onChange={(e) =>
                  select({ index, ...intervalPoints![e.target.selectedIndex] })
                }
              >
                {intervalPoints?.map((p) => (
                  <option key={checkKey(p)} value={checkKey(p)}>
                    {stamp(p.at)} · {states[p.status]}
                  </option>
                ))}
              </select>
              <button
                aria-label={t("下一次检测", "Next check")}
                disabled={position === points.length - 1}
                onClick={() => select({ index, ...points[position + 1] })}
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="bd-stats">
              <span>
                {t("耗时", "Latency")}
                <b>{latency(point.ms)}</b>
              </span>
              {point.input !== undefined && (
                <span>
                  {t("输入词元", "Input tokens")}
                  <b>{number(point.input)}</b>
                </span>
              )}
              {point.output !== undefined && (
                <span>
                  {t("输出词元", "Output tokens")}
                  <b>{number(point.output)}</b>
                </span>
              )}
              {data.contextHeatmap && (
                <span>
                  {deltaLabel}
                  <b>
                    {point.contextDelta === undefined
                      ? "—"
                      : signed(point.contextDelta)}
                  </b>
                </span>
              )}
            </div>
            {config.details && (
              <Answer
                key={query.toString()}
                url={`${base}/detail?${query}`}
                onError={detailError}
              />
            )}
            <h2>
              <GitCompareArrows />
              {t("同轮对比", "Same-round comparison")}
              <small>{comparisons.length}</small>
            </h2>
            <p>
              {t(
                "选择线路查看同一道题的检测结果。",
                "Select a route to inspect its result for this question.",
              )}
            </p>
            {comparisons.map(({ other, i, match }) => (
              <button
                key={i}
                className="bd-compare"
                aria-pressed={i === index}
                onClick={() => select({ index: i, at, slot })}
              >
                <Identity route={other} />
                <Badge status={match.status} />
                <span>
                  {latency(match.ms)}
                  {longest > 0 && (
                    <span className="bd-meter">
                      <i style={{ width: `${(100 * match.ms) / longest}%` }} />
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </dialog>
  );
}

function Answer({
  url,
  onError,
}: {
  url: string;
  onError: (error: unknown) => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request(url, signal)
      .then((res) => res.json())
      .then((value: Detail) => {
        if (!signal.aborted) setDetail(value);
      })
      .catch((error) => {
        if (!signal.aborted) onError(error);
      });
    return () => controller.abort();
  }, [url, onError]);
  if (!detail) return <p role="status">{labels.loading}</p>;
  return (
    <div className="bd-answer">
      <strong>{t("题目", "Question")}</strong>
      <pre>{detail.question}</pre>
      <strong>{t("预期答案", "Expected answer")}</strong>
      <pre>{detail.expected}</pre>
      <strong>{t("实际回答", "Response")}</strong>
      {detail.answer === "" ? (
        <p>{t("回答未公开", "Response not shared")}</p>
      ) : (
        <pre>{detail.answer}</pre>
      )}
    </div>
  );
}
