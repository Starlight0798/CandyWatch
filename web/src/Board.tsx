import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GitCompareArrows,
  Languages,
  LockKeyhole,
  LogOut,
  Moon,
  RefreshCw,
  Sun,
  X,
} from "lucide-react";
import { changeLanguage, english, t } from "./i18n";
import {
  type BucketCount,
  counts,
  periods,
  type Mode,
  labels as timelineLabels,
  deltaLabel,
  deltaLegend,
  statusTone,
  aggregate,
  type StatusCounts,
} from "./timelineShared";
import {
  type View,
  readMode,
  readBuckets,
  readView,
  savePreference,
  PulseControls,
  PulseLegend,
  PulseFill,
  PulsePanels,
  usePulseLayout,
  type Track,
  type Layout,
  deltaComparison,
  pairedBounds,
} from "./PulseTools";
import { currentVersion as questionVersion } from "./question";
import { versionMarkers } from "./versionMarkers";
import "./timelineShared.css";
import candyMark from "./candy.svg";
import "./style.css";
import "./timeline.css";
import "./board.css";

type Config = {
  mode: "open" | "password" | "link";
  days: number;
  filters: boolean;
  timeline: boolean;
  details: boolean;
  endToEnd: boolean;
  revision: string;
};
type Point = {
  version: number;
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
    | "paused"
    | "unknown"
    | "normal"
    | "wrong"
    | "quality"
    | "down"
    | "drift";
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
  routes: Route[];
};
type Detail = { question: string; expected: string; answer: string };
type PageView =
  | { state: "loading" | "disabled" | "error" }
  | { state: "login"; rejected: boolean }
  | { state: "ready"; config: Config; data: Data };
type TimelineSettings = { mode: Mode; buckets: BucketCount };
function initialTimeline(): TimelineSettings {
  return { mode: readMode("board"), buckets: readBuckets("board") };
}
type Selection = { index: number; at: number; slot: number };
const checkKey = (p: Point) => `${p.at}:${p.slot}`;

const currentVersion = Number(questionVersion);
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
const availability = (r: Counts) => (r.total ? r.valid / r.total : null);
const labels = {
  accuracy: t("正确率", "Accuracy"),
  endToEnd: t("端到端", "E2E"),
  availability: t("可用率", "Availability"),
  speed: t("平均耗时", "Avg latency"),
  route: t("线路", "Route"),
  timeline: t("检测时间轴", "Check timeline"),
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
  ok: timelineLabels.pass,
  format: timelineLabels.format,
  error: timelineLabels.error,
  timeout: timelineLabels.timeout,
  incomplete: timelineLabels.incomplete,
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

function failure(error: unknown, rejected = false): PageView {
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
  const [view, setView] = useState<PageView>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(true);
  const [settings, setSettings] = useState(initialTimeline);
  const requestedTimeline = useRef(settings);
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
                ? "100"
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
              setSettings({ mode: allowedMode, buckets });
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

type Row = { route: Route; index: number; bins: Point[][] };
function durationSeconds(mode: Mode) {
  return mode in periods ? periodHours[mode as keyof typeof periods] * 3600 : 0;
}

function timelineRows(data: Data, settings: TimelineSettings | null): Row[] {
  if (!settings)
    return data.routes.map((route, index) => ({ route, index, bins: [] }));
  const { mode, buckets } = settings;
  const count = Number(mode in counts ? mode : buckets);
  const duration = durationSeconds(mode);
  return data.routes.map((route, index) => {
    const bins = Array.from({ length: count }, (): Point[] => []);
    const points = route.timelinePoints ?? [];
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

function identitySubtitle(route: Route) {
  const source = [route.provider, route.group].filter(Boolean).join(" · ");
  return [source, route.model].filter((v) => v && v !== route.name).join(" · ");
}
function Identity({ route }: { route: Route }) {
  const subtitle = identitySubtitle(route);
  return (
    <span className="bd-identity">
      <strong>{route.name}</strong>
      {subtitle && <small>{subtitle}</small>}
    </span>
  );
}

function Badge({ status }: { status: keyof typeof states }) {
  return (
    <span className="bd-badge" data-tone={status}>
      {states[status]}
    </span>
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
  const { layout, onLayout } = usePulseLayout("board");
  const [preferredView, setPreferredView] = useState(() => readView("board"));
  const { mode, buckets } = settings;
  const allowContext = !!data.contextHeatmap;
  const view = allowContext ? preferredView : "status";
  const rows = useMemo(
    () => timelineRows(data, config.timeline ? settings : null),
    [data, config.timeline, settings],
  );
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
      <div className="bd-title bd-between">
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
              {t("自动刷新", "Auto-refresh")}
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
      <section
        className="bd-panel bd-list"
        data-timeline={config.timeline}
        data-split={config.timeline && view === "both"}
        data-e2e={config.endToEnd}
        aria-label={t("监控线路", "Monitored routes")}
      >
        <div className="bd-heading bd-between">
          <h2>
            {t("监控线路", "Monitored routes")} <small>{visible.length}</small>
          </h2>
          <div className="bd-filters">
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
        </div>
        <div className="bd-tools">
          <div
            className="bd-ranges"
            role="group"
            aria-label={t("时间范围", "Time range")}
          >
            <span>{t("指标时段（仅 V3）", "Metrics (V3 only)")}</span>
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
          {config.timeline && (
            <>
              <fieldset
                className="bd-controls pulse-controls"
                disabled={busy}
                aria-label={labels.timeline}
              >
                <PulseControls
                  mode={mode}
                  buckets={buckets}
                  view={view}
                  layout={layout}
                  onLayout={onLayout}
                  allowContext={allowContext}
                  maxDays={config.days}
                  onMode={(next) => {
                    if (next === mode) return;
                    savePreference("board", "mode", next);
                    setSettings({ mode: next, buckets });
                  }}
                  onBuckets={(next) => {
                    savePreference("board", "buckets", next);
                    setSettings({ mode, buckets: next });
                  }}
                  onView={(next) => {
                    savePreference("board", "view", next);
                    setPreferredView(next);
                  }}
                />
              </fieldset>
              <div className="bd-legend" data-testid="board-timeline-legend">
                <PulseLegend view={view} grouped={mode in periods} />
                <span>
                  {t(
                    "时间轴保留各版本检测，竖线标记版本切换。正确率等指标和摘要仅统计 V3。",
                    "The timeline includes all versions. Vertical lines mark version changes. Accuracy, other metrics and summaries use V3 only.",
                  )}
                </span>
              </div>
            </>
          )}
        </div>
        <div className="bd-grid bd-columns" aria-hidden="true">
          <span>{labels.route}</span>
          {config.timeline && <span>{labels.timeline}</span>}
          <div className="bd-metrics">
            <span>{labels.accuracy}</span>
            <span>{labels.availability}</span>
            {config.endToEnd && (
              <span title={t("端到端答对率", "End-to-end accuracy")}>
                {labels.endToEnd}
              </span>
            )}
            <span>{labels.speed}</span>
          </div>
          <span>{t("状态", "Status")}</span>
        </div>
        {!visible.length && (
          <p className="bd-empty">
            {t("没有匹配的线路", "No matching routes")}
          </p>
        )}
        {visible.map((row) => (
          <RouteRow
            key={row.index}
            row={row}
            config={config}
            updated={data.updated}
            mode={mode}
            layout={layout}
            view={view}
            allowContext={allowContext}
            select={select}
          />
        ))}
      </section>
      {config.timeline && selection && rows[selection.index] && (
        <Drawer
          bins={rows[selection.index].bins}
          grouped={mode in periods}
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

type TimelineProps = {
  row: Row;
  updated: number;
  mode: Mode;
  view: View;
  layout: Layout;
  allowContext: boolean;
  select: (selection: Selection) => void;
};

function RouteRow({ config, ...timeline }: TimelineProps & { config: Config }) {
  const [expanded, setExpanded] = useState(false);
  const { route } = timeline.row;
  const { multiplier, price, contextPatterns: pattern } = route;
  const { correct, valid, total } = route;
  const metricsHint = [
    t(
      `指标时段 · 仅 V3 · ${number(total)} 次检测`,
      `Metrics period · V3 only · ${number(total)} checks`,
    ),
    t(
      `正确率：正确 ${number(correct)} / 有效 ${number(valid)}`,
      `Accuracy: ${number(correct)} correct / ${number(valid)} gradable`,
    ),
    t(
      `可用率：有效 ${number(valid)} / 全部 ${number(total)}`,
      `Availability: ${number(valid)} gradable / ${number(total)} total`,
    ),
    config.endToEnd &&
      t(
        `端到端答对率：正确 ${number(correct)} / 全部 ${number(total)}`,
        `End-to-end accuracy: ${number(correct)} correct / ${number(total)} total`,
      ),
    t(
      "平均耗时包含超时和失败请求。",
      "Average latency includes timeouts and failed requests.",
    ),
    config.timeline &&
      t(
        "指标时段与时间轴范围独立。",
        "The metrics period is independent of the timeline range.",
      ),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div className="bd-row bd-grid">
      <button
        className="bd-name"
        aria-expanded={expanded}
        data-tip={[
          route.name,
          identitySubtitle(route),
          expanded
            ? t("收起线路详情", "Hide route details")
            : t("展开线路详情", "Show route details"),
        ]
          .filter(Boolean)
          .join("\n")}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronDown size={14} />
        <Identity route={route} />
      </button>
      {config.timeline && (
        <Timeline
          key={`${timeline.mode}-${timeline.view}-${timeline.layout}-${timeline.row.bins.length}`}
          {...timeline}
        />
      )}
      <button
        type="button"
        className="bd-metrics"
        data-explain
        data-tip={metricsHint}
      >
        <span>
          <small>{labels.accuracy}</small>
          {percent(accuracy(route))}
        </span>
        <span>
          <small>{labels.availability}</small>
          {percent(availability(route))}
        </span>
        {config.endToEnd && (
          <span>
            <small>{labels.endToEnd}</small>
            {percent(route.endToEnd ?? null)}
          </span>
        )}
        <span>
          <small>{labels.speed}</small>
          {latency(route.avgMs)}
        </span>
      </button>
      <Badge status={route.status} />
      {expanded && (
        <div className="bd-extra">
          <span>
            {t("检测", "Checks")} <b>{number(route.total)}</b>
          </span>
          <span>
            {t("有效", "Valid")} <b>{number(route.valid)}</b>
          </span>
          <span>
            {t("正确", "Correct")} <b>{number(route.correct)}</b>
          </span>
          {multiplier !== undefined && (
            <span>
              {t("分组倍率", "Group rate")} <b>{multiplier}×</b>
            </span>
          )}
          {price && (
            <span>
              {t(
                `输入 $${price.input} / 输出 $${price.output}（每百万词元）`,
                `In $${price.input} / out $${price.output} per 1M tokens`,
              )}
            </span>
          )}
          {pattern && (
            <span>
              {t("上下文模式", "Context pattern")}{" "}
              <b>{patternLabels[pattern.pattern]}</b>
              {" · "}
              {t("可比样本", "Matched checks")} {number(pattern.samples)}
            </span>
          )}
          {route.contextCost && <CostImpact cost={route.contextCost} />}
        </div>
      )}
    </div>
  );
}

const shortTime = new Intl.DateTimeFormat(locale, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const shortDate = new Intl.DateTimeFormat(locale, {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function statusCounts(bin: Point[]) {
  const totals: StatusCounts = {
    pass: 0,
    wrong: 0,
    format: 0,
    incomplete: 0,
    error: 0,
    timeout: 0,
  };
  for (const p of bin) totals[statusTone(p.status)]++;
  return totals;
}

function breakdown(totals: StatusCounts) {
  return (Object.keys(totals) as (keyof StatusCounts)[])
    .filter((key) => totals[key])
    .map((key) => `${timelineLabels[key]} ${number(totals[key])}`)
    .join(" · ");
}

function versionBreakdown(bin: Point[]) {
  return Array.from(new Set(bin.map((p) => p.version)), (version) => {
    const points = bin.filter((p) => p.version === version);
    return `V${version} · ${breakdown(statusCounts(points))}`;
  }).join(" / ");
}

function compareBin(bins: Point[][], i: number) {
  if (bins[i]?.[0]?.version !== bins[i - 1]?.[0]?.version) return "";
  return deltaComparison(
    bins[i]?.[0]?.contextDelta,
    bins[i - 1]?.[0]?.contextDelta,
  );
}

function Timeline({
  row,
  updated,
  mode,
  select,
  view,
  layout,
  allowContext,
}: TimelineProps) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [active, setActive] = useState<{
    index: number;
    track: Track;
    anchor: HTMLButtonElement;
  } | null>(null);
  const { bins, route, index } = row;
  const markers = useMemo(() => {
    const groups = bins.map((bin) => bin.map((p) => p.version));
    // Give adjacent changes separate lines, including version rollbacks.
    const laneEnds: number[] = [];
    return versionMarkers(groups).map((marker, i) => {
      if (!marker.label) return { ...marker, style: undefined };
      let lane = laneEnds.findIndex((end) => end <= i);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = i + 8;
      const style = {
        "--index": i,
        "--bd-marker-space": `${16 * (lane + 1)}px`,
      } as CSSProperties;
      return { ...marker, style };
    });
  }, [bins]);
  const duration = durationSeconds(mode);
  // Both panels use the same descriptions. Don't format the whole timeline on every hover.
  const cells = useMemo(
    () =>
      bins.map((bin, i) => {
        const point = bin.at(-1);
        if (!point) return null;
        const totals = statusCounts(bin);
        const { tone, strength } = duration
          ? aggregate(totals)
          : { tone: statusTone(point.status), strength: undefined };
        const value = allowContext ? point.contextDelta : undefined;
        const from = updated - duration + (i * duration) / bins.length;
        const interval = duration
          ? `${stamp(from)} – ${stamp(from + duration / bins.length)}`
          : "";
        const check = `V${point.version} · ${states[point.status]} · ${latency(point.ms)}`;
        const time = `${duration ? t("最后检测", "Last check") + " · " : ""}${stamp(point.at)}`;
        const distribution = duration ? versionBreakdown(bin) : "";
        const tokens = [
          point.input !== undefined &&
            `${t("输入", "Input")} ${number(point.input)}`,
          point.output !== undefined &&
            `${t("输出", "Output")} ${number(point.output)}`,
        ]
          .filter(Boolean)
          .join(" · ");
        const delta = allowContext
          ? `${deltaLabel} ${value === undefined ? deltaLegend.missing : signed(value)}`
          : "";
        const comparison = allowContext && !duration ? compareBin(bins, i) : "";
        const info = [
          markers[i].label,
          interval,
          distribution,
          time,
          check,
          tokens,
          delta,
          comparison,
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          point,
          tone,
          strength,
          value,
          interval,
          check,
          time,
          distribution,
          tokens,
          delta,
          comparison,
          info,
        };
      }),
    [bins, markers, duration, allowContext, updated],
  );
  const last = bins.map((bin) => bin.length > 0).lastIndexOf(true);
  const tabStop = cursor !== null && bins[cursor]?.length ? cursor : last;
  const n = bins.reduce((sum, bin) => sum + bin.length, 0);
  const start = duration
    ? updated - duration
    : bins.find((bin) => bin.length)?.[0].at;
  const end = duration ? updated : bins[last]?.[0].at;
  const axis =
    start &&
    end &&
    new Date(start * 1000).toDateString() !==
      new Date(end * 1000).toDateString()
      ? shortDate
      : shortTime;
  const caption = duration
    ? t(`${number(n)} 次`, n === 1 ? "1 check" : `${number(n)} checks`)
    : `${n}/${mode}`;
  return (
    <div className="pulse-line" data-mode={bins.length} data-view={view}>
      <PulsePanels
        view={view}
        layout={layout}
        samples={
          !duration
            ? bins
                .flat()
                .filter((p) => p.version === currentVersion)
                .map((p) => ({
                  status: statusTone(p.status),
                  delta: allowContext ? p.contextDelta : undefined,
                }))
            : undefined
        }
      >
        {(track) => (
          <div
            className="pulse-cells pulse-track"
            data-testid="board-timeline"
            data-route-index={index}
            role="group"
            aria-label={`${route.name} · ${caption} · ${t("由旧到新，左右键切换", "Oldest to newest. Use arrow keys to navigate.")}`}
            onKeyDown={(e) => {
              if (e.key === "Escape") setActive(null);
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                return;
              e.preventDefault();
              const items = Array.from(
                e.currentTarget.querySelectorAll("button"),
              );
              const position = items.indexOf(e.target as HTMLButtonElement);
              const next =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? items.length - 1
                    : position + (e.key === "ArrowLeft" ? -1 : 1);
              items[next]?.focus();
            }}
          >
            {cells.map((cell, i) => {
              if (!cell)
                return (
                  <span
                    key={i}
                    aria-hidden="true"
                    data-testid="board-timeline-gap"
                  >
                    <PulseFill view={track} tone="empty" />
                  </span>
                );
              const {
                point,
                tone,
                strength,
                value,
                interval,
                check,
                time,
                distribution,
                tokens,
                delta,
                comparison,
                info,
              } = cell;
              return (
                <button
                  key={i}
                  data-active={active?.index === i}
                  data-testid="board-timeline-cell"
                  data-at={point.at}
                  data-slot={point.slot}
                  data-version={point.version}
                  style={markers[i].style}
                  data-version-boundary={markers[i].boundary || undefined}
                  aria-label={info}
                  aria-haspopup="dialog"
                  tabIndex={i === tabStop ? 0 : -1}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse")
                      setActive({ index: i, track, anchor: e.currentTarget });
                  }}
                  onPointerLeave={() => setActive(null)}
                  onFocus={(e) => {
                    setCursor(i);
                    if (e.currentTarget.matches(":focus-visible"))
                      setActive({ index: i, track, anchor: e.currentTarget });
                  }}
                  onBlur={() => setActive(null)}
                  onClick={() => {
                    setActive(null);
                    select({ index, at: point.at, slot: point.slot });
                  }}
                >
                  <PulseFill
                    view={track}
                    tone={tone}
                    strength={strength}
                    delta={value}
                  />
                  {markers[i].label && (
                    <span className="bd-version" aria-hidden="true">
                      {markers[i].label}
                    </span>
                  )}
                  {active?.index === i && active.track === track && (
                    <CheckTip anchor={active.anchor}>
                      {markers[i].label && <b>{markers[i].label}</b>}
                      {interval && <small>{interval}</small>}
                      {distribution && <b>{distribution}</b>}
                      <small>{time}</small>
                      <header>
                        <i data-tone={statusTone(point.status)} />
                        <b>{check}</b>
                      </header>
                      {tokens && <small>{tokens}</small>}
                      {delta && <b>{delta}</b>}
                      {comparison && <small>{comparison}</small>}
                    </CheckTip>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </PulsePanels>
      <div className="pulse-axis">
        <span>{start === undefined ? "—" : axis.format(start * 1000)}</span>
        <b>{caption}</b>
        <span>{end === undefined ? "—" : axis.format(end * 1000)}</span>
      </div>
    </div>
  );
}

function CheckTip({
  anchor,
  children,
}: {
  anchor: HTMLButtonElement;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current!;
    const position = () => {
      const box = anchor.getBoundingClientRect();
      tip.style.visibility =
        box.bottom < 0 || box.top > innerHeight ? "hidden" : "visible";
      const left = box.left + (box.width - tip.offsetWidth) / 2;
      const bounds = pairedBounds(
        anchor,
        tip.offsetHeight,
        16,
        innerHeight - 16,
      );
      const above = bounds.top - tip.offsetHeight - 8;
      tip.style.left = `${Math.max(8, Math.min(left, innerWidth - tip.offsetWidth - 8))}px`;
      const top = above >= 8 ? above : bounds.bottom + 8;
      tip.style.top = `${Math.max(8, Math.min(top, innerHeight - tip.offsetHeight - 8))}px`;
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [anchor, children]);
  return createPortal(
    <div
      ref={ref}
      className="pulse-preview"
      data-pinned="false"
      role="tooltip"
      aria-hidden="true"
    >
      {children}
    </div>,
    document.body,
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

type DrawerProps = Pick<
  DashboardProps,
  "data" | "config" | "base" | "detailError"
> & {
  bins: Point[][];
  grouped: boolean;
  selection: Selection;
  select: (selection: Selection | null) => void;
};

function Drawer({
  base,
  bins,
  grouped,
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
  const sameCheck = (p: Point) => p.at === at && p.slot === slot;
  const position = points.findIndex(sameCheck);
  const point = points[position];
  const binIndex = bins.findIndex((bin) => bin.some(sameCheck));
  const interval = bins[binIndex];
  const comparison =
    data.contextHeatmap && !grouped && binIndex > 0
      ? compareBin(bins, binIndex)
      : "";
  const intervalPoints = interval === undefined && point ? [point] : interval;
  const comparisons = data.routes.flatMap((other, i) => {
    const match =
      other.timelinePoints?.find(sameCheck) ?? other.points.find(sameCheck);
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
                    V{p.version} · {stamp(p.at)} · {states[p.status]}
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
            {intervalPoints && intervalPoints.length > 1 && (
              <p>{versionBreakdown(intervalPoints)}</p>
            )}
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
                  {comparison && <small>{comparison}</small>}
                </span>
              )}
            </div>
            {config.details && point.version !== currentVersion && (
              <p>
                {t(
                  "旧版题目和答案不公开。",
                  "Legacy questions and answers are not shared.",
                )}
              </p>
            )}
            {config.details && point.version === currentVersion && (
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
