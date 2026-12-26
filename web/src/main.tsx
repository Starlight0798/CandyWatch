import {
  useMemo,
  useCallback,
  useState,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  lazy,
  Suspense,
} from "react";
import { createRoot } from "react-dom/client";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { t as tr, english, changeLanguage } from "./i18n";
import Share from "./Share";
import { QuickSetup } from "./QuickSetup";
import { Setup } from "./Setup";
import { Attention } from "./Attention";
import {
  healthHint,
  lastCheckTime,
  RouteRates,
  verdictHelp,
  type RouteTotals,
} from "./CheckInfo";
import { useNavigation } from "./useNavigation";
import {
  allVersions,
  currentVersion,
  questionLabels,
  questionVersions,
  setQuestionVersion,
} from "./question";
import { scheduleLabel } from "./schedule";
import { useCheckHistory, verdicts } from "./useCheckHistory";
import {
  Activity,
  Route,
  Fingerprint as PrintIcon,
  HeartPulse,
  Calculator,
  GitCommitHorizontal,
  Database,
  Link2,
  Layers,
  LayoutDashboard,
  Cable,
  ChartNoAxesCombined,
  History,
  Table2,
  Siren,
  Wallet,
  ReceiptText,
  Radio,
  Tags,
  DollarSign,
  JapaneseYen,
  Bell,
  Sun,
  Moon,
  Languages,
  LogOut,
  Plus,
  Play,
  Pause,
  Settings2,
  FlaskConical,
  Stethoscope,
  GripVertical,
  X,
  ChevronRight,
  ArrowLeft,
  RefreshCw,
  CheckCircle2,
  TriangleAlert,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowDownWideNarrow,
  ListFilter,
  Square,
  SquareCheck,
  Search,
  Clock,
  CircleDot,
  ArrowUpRight,
} from "lucide-react";
import type {
  Config,
  Comparison,
  Snapshot,
  History as Page,
  Run,
  Bucket,
  Currency,
  Monitor,
  State,
} from "./types";
import { Editor, monitorPlan } from "./Editor";
import { Providers, blockedReason } from "./Providers";
import { Prices } from "./Prices";
import { CurrencyContext } from "./pricing";
import { CostLabel, CostDetail } from "./Cost";
import { toast, Toaster } from "sonner";
import * as Tabs from "@radix-ui/react-tabs";
import { useAnimate } from "motion/react-mini";
import candyMark from "./candy.svg";
import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/geist-mono/index.css";
import "./style.css";
import { Audit, marks, RangeBar, useWindow, type AuditData } from "./Window";
import { Timeline, TimelineTools, useTimeline } from "./Timeline";
const Insights = lazy(() =>
  import("./Insights").then((m) => ({ default: m.Insights })),
);
const Fingerprint = lazy(() =>
  import("./Fingerprint").then((m) => ({ default: m.Fingerprint })),
);
const Incidents = lazy(() =>
  import("./Incidents").then((m) => ({ default: m.Incidents })),
);
const Storage = lazy(() =>
  import("./Storage").then((m) => ({ default: m.Storage })),
);
const Billing = lazy(() => import("./Billing"));
const Context = lazy(() => import("./Context"));
const BoardSettings = lazy(() => import("./BoardSettings"));
const Diagnostics = lazy(() =>
  import("./Diagnostics").then((m) => ({ default: m.Diagnostics })),
);
const Simulator = lazy(() =>
  import("./Simulator").then((m) => ({ default: m.Simulator })),
);
const Matrix = lazy(() =>
  import("./Analytics").then((m) => ({ default: m.Matrix })),
);
const Overview = lazy(() =>
  import("./Analytics").then((m) => ({ default: m.Overview })),
);
const Analytics = lazy(() =>
  import("./Analytics").then((m) => ({ default: m.Analytics })),
);
const Usage = lazy(() =>
  import("./Analytics").then((m) => ({ default: m.Usage })),
);
const Compare = lazy(() =>
  import("./Compare").then((m) => ({ default: m.Compare })),
);
const nav = [
  [tr("概览", "Overview"), LayoutDashboard],
  [tr("监控项", "Monitors"), Activity],
  [tr("供应商", "Providers"), Cable],
  [tr("检测记录", "Check history"), History],
  [tr("同轮对比", "Round comparison"), Table2],
  [tr("异常与投递", "Alerts & delivery"), Siren],
  [tr("用量统计", "Usage"), Wallet],
  [tr("通知渠道", "Notifications"), Bell],
  [tr("模型对比", "Model comparison"), ChartNoAxesCombined],
  [tr("模型价格", "Model pricing"), Tags],
  [tr("智能选线", "Smart routing"), Route],
  [tr("行为指纹", "Fingerprints"), PrintIcon],
  [tr("故障分析", "Incidents"), HeartPulse],
  [tr("成本模拟", "Cost simulator"), Calculator],
  [tr("配置变更", "Config changes"), GitCommitHorizontal],
  [tr("数据管理", "Data management"), Database],
  [tr("费用分析", "Cost analysis"), ReceiptText],
  [tr("公开分享", "Public sharing"), Radio],
  [tr("上下文分析", "Context analysis"), Layers],
] as const;
const sections = [
  [tr("工作区", "Workspace"), [0, 1, 2]],
  [tr("质量分析", "Quality"), [10, 11, 12, 8, 4]],
  [tr("费用", "Costs"), [16, 18, 6, 13, 9]],
  [tr("记录", "Logs"), [3, 5, 14]],
  [tr("设置", "Settings"), [7, 15, 17]],
] as const;
const detailTabs = [
  ["overview", tr("概览", "Overview")],
  ["history", tr("检测历史", "Check history")],
  ["tokens", tr("Token 分析", "Token analysis")],
  ["cost", tr("费用分析", "Cost analysis")],
  ["events", tr("告警", "Alerts")],
] as const;
const descriptions = [
  tr(
    "查看全部线路的健康状态与趋势",
    "View health and trends across all routes",
  ),
  tr(
    "管理监控项、检测间隔与告警规则",
    "Manage monitors, check intervals and alert rules",
  ),
  tr(
    "配置中转站、协议和 API 密钥",
    "Configure gateways, protocols and API keys",
  ),
  tr(
    "按监控项查询题目和模型回答",
    "Browse prompts and model responses by monitor",
  ),
  tr(
    "对比不同线路对同一题的回答",
    "Compare responses to the same question across routes",
  ),
  tr(
    "查看告警、恢复和通知投递结果",
    "View alerts, recoveries and notification delivery results",
  ),
  tr("查看 Token 消耗和预估费用", "View token usage and estimated costs"),
  tr(
    "管理告警渠道并发送测试通知",
    "Manage alert channels and send test notifications",
  ),
  tr(
    "横向比较相同模型在不同供应商和分组的表现",
    "Compare the same model across providers and groups",
  ),
  tr(
    "维护标准文本单价、模型别名与监控引用，改价只影响后续检测",
    "Manage standard text rates, model aliases and monitor references. Price changes apply only to future checks.",
  ),
  tr(
    "按相同请求条件比较质量、速度、可靠性与实际用量估价",
    "Compare quality, speed, reliability and usage-based cost estimates under identical request conditions",
  ),
  tr(
    "从近期行为、历史基线与响应元数据观察线路变化",
    "Track route changes using recent behavior, historical baselines and response metadata",
  ),
  tr(
    "查看不可用时段、故障原因与高峰规律",
    "Review outages, causes and peak-hour patterns",
  ),
  tr(
    "按日常工作负载比较各分组的预估支出",
    "Compare estimated costs by group for your daily workload",
  ),
  tr(
    "查看请求配置、计费参数与运行版本的变更记录",
    "Review changes to request settings, billing parameters and runtime versions",
  ),
  tr(
    "管理长期汇总、原始记录与本机备份",
    "Manage long-term summaries, raw records and local backups",
  ),
  tr(
    "核对费用覆盖率、线路成本与额外输入开销",
    "Review cost coverage, route costs and input overhead",
  ),
  tr(
    "选择对外展示的线路、数据和访问方式",
    "Choose which routes and metrics to share, and who can see them",
  ),
  tr(
    "对比输入差额、缓存和费用影响",
    "Compare input deltas, caching and cost impact",
  ),
];

// Delegate to one floating label, including controls in native modal dialogs.
function Tooltips() {
  useEffect(() => {
    const label = document.createElement("div");
    label.setAttribute("role", "tooltip");
    label.id = "cw-hint";
    let active: HTMLElement | null = null;
    let timer: number | undefined;
    let pinned = false;
    const observer = new MutationObserver(() => {
      if (!active?.isConnected) hide();
      else if (label.textContent !== active.dataset.tip) display(active);
    });
    function hide() {
      window.clearTimeout(timer);
      observer.disconnect();
      if (active?.getAttribute("aria-describedby") === label.id)
        active.removeAttribute("aria-describedby");
      label.remove();
      active = null;
      pinned = false;
    }
    function display(target: HTMLElement) {
      if (!target.isConnected || !target.dataset.tip) return hide();
      label.textContent = target.dataset.tip;
      if (!target.hasAttribute("aria-describedby"))
        target.setAttribute("aria-describedby", label.id);
      const root = target.closest("dialog") ?? document.body;
      if (label.parentElement !== root) root.append(label);
      observer.observe(root, { childList: true, subtree: true });
      observer.observe(target, {
        attributes: true,
        attributeFilter: ["data-tip"],
      });
      const rect = target.getBoundingClientRect();
      const gap = 8;
      const x = rect.left + (rect.width - label.offsetWidth) / 2;
      const y = rect.top - gap - label.offsetHeight;
      label.style.left = `${Math.max(gap, Math.min(x, document.documentElement.clientWidth - label.offsetWidth - gap))}px`;
      label.style.top = `${Math.max(gap, Math.min(y >= gap ? y : rect.bottom + gap, window.innerHeight - label.offsetHeight - gap))}px`;
    }
    function click(e: MouseEvent) {
      const target =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>("[data-explain]")
          : null;
      const close = pinned && target === active;
      hide();
      if (!target || close) return;
      pinned = true;
      active = target;
      display(target);
    }
    function enter(e: Event) {
      if (!(e.target instanceof Element)) return;
      if (e instanceof PointerEvent && (e.pointerType === "touch" || e.buttons))
        return;
      const target = e.target.closest<HTMLElement>("[data-tip]");
      if (pinned && e.type === "pointerover" && target !== active) hide();
      if (!target?.dataset.tip || target === active) return;
      if (e.type === "focusin" && !target.matches(":focus-visible")) return;
      hide();
      active = target;
      if (e.type === "focusin") display(target);
      else timer = window.setTimeout(() => display(target), 220);
    }
    function leave(e: MouseEvent | FocusEvent) {
      if (
        active &&
        e.target instanceof Node &&
        active.contains(e.target) &&
        !(pinned && e.type === "pointerout") &&
        !(e.relatedTarget instanceof Node && active.contains(e.relatedTarget))
      )
        hide();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && label.isConnected) {
        e.preventDefault();
        hide();
      }
    }
    document.addEventListener("pointerover", enter);
    document.addEventListener("focusin", enter);
    document.addEventListener("pointerout", leave);
    document.addEventListener("focusout", leave);
    document.addEventListener("click", click, true);
    document.addEventListener("close", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", hide);
    return () => {
      hide();
      document.removeEventListener("pointerover", enter);
      document.removeEventListener("focusin", enter);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("focusout", leave);
      document.removeEventListener("click", click, true);
      document.removeEventListener("close", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", hide);
    };
  }, []);
  return null;
}
const labels = {
  pass: tr("通过", "Passed"),
  wrong: tr("答错", "Incorrect"),
  format: tr("格式错误", "Format error"),
  timeout: tr("超时", "Timeout"),
  incomplete: tr("不完整", "Incomplete"),
  error: tr("接口错误", "API error"),
};
const date = (s: number) =>
  new Date(s * 1000).toLocaleString(tr("zh-CN", "en-US"), { hour12: false });
const value = (n: number | null) => (n === null ? "—" : n.toLocaleString());
const money = (n: number, unit: Currency) =>
  (unit === "CNY" ? "¥" : "$") +
  n.toLocaleString("en-US", { maximumSignificantDigits: 9 });
type Kind = "providers" | "connections" | "monitors" | "channels";
const apiErrors = new Map([
  ["请求来源无效", "Invalid request origin."],
  ["请求地址无效", "Invalid request URL."],
  ["请求格式错误", "Invalid request format."],
  ["尝试过于频繁，请稍后再试", "Too many attempts. Try again later."],
  ["密码错误", "Incorrect password."],
  ["在线会话已满", "The session limit has been reached."],
  ["请登录", "Please sign in."],
  [
    "数据读取失败，请查看服务日志",
    "Could not read the data. Check the service logs.",
  ],
  ["请选择时间段", "Select a time range."],
  [
    "请选择有效的起止时间（最多 366 天）",
    "Select a valid time range of up to 366 days.",
  ],
  ["无效的题目版本", "Invalid question version."],
  ["无效游标", "Invalid page cursor."],
  [
    "请选择监控项、比较范围和同轮条件",
    "Select monitors, a comparison range and matching criteria.",
  ],
  [
    "请选择相同模型的不同监控项",
    "Select different monitors for the same model.",
  ],
  [
    "配置已更新，请关闭编辑窗口并刷新后重试",
    "Configuration changed. Close the editor and refresh before retrying.",
  ],
  [
    "该监控正在执行，请稍后编辑",
    "Wait for the current check to finish before editing.",
  ],
  [
    "检测中，请稍后删除",
    "Wait for the current check to finish before deleting.",
  ],
  ["监控不存在或未开启限次", "Monitor not found or no check limit set."],
  ["监控正在执行", "A check is already running."],
  ["监控不存在", "Monitor not found."],
]);

function api<T>(path: string): Promise<T>;
function api<T = void>(
  path: string,
  method: string,
  data?: unknown,
): Promise<T>;
async function api(
  path: string,
  method = "GET",
  data?: unknown,
): Promise<unknown> {
  const res = await fetch("./api/" + path, {
    method,
    headers: { "X-CandyWatch": "1", "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (res.status === 401 && path !== "login")
    window.dispatchEvent(new Event("expired"));
  if (!res.ok) {
    const message = await res.text();
    const translated = apiErrors.get(message.trim());
    throw new Error(english && translated !== undefined ? translated : message);
  }
  return res.status === 204 ? undefined : await res.json();
}
function Brand() {
  return (
    <strong className="brand">
      <img src={candyMark} alt="" width="36" height="36" />
      <span>CandyWatch</span>
    </strong>
  );
}
function LanguageButton() {
  const label = tr("切换到英语", "Switch to Chinese");
  return (
    <button
      type="button"
      data-tip={label}
      aria-label={label}
      onClick={changeLanguage}
    >
      <Languages size={17} />
      <span>{english ? "中文" : "English"}</span>
    </button>
  );
}
function Result({ r }: { r: Run }) {
  return (
    <b data-tip={verdictHelp[r.status]} className={"badge " + r.status}>
      {labels[r.status]}
    </b>
  );
}
function timing(r: Run) {
  const total = `${r.ms} ms`;
  if (!r.stream) return `${tr("非流式", "Non-streaming")} · ${total}`;
  const first = r.ttftMs === undefined ? "—" : `${r.ttftMs} ms`;
  return `${tr("流式", "Streaming")} · ${total} · ${tr("首字", "TTFT")} ${first} · ${r.tps === undefined ? "—" : r.tps.toFixed(1)} TPS`;
}
function contextLabel(r: Run, compact: boolean) {
  const o = r.overhead!;
  const signed = (v: number) =>
    (v > 0 ? "+" : "") + v.toLocaleString(english ? "en-US" : "zh-CN");
  const ratio = `${((o.base + o.delta) / o.base).toFixed(2)}×`;
  const cache =
    r.cached == null || !r.input
      ? "—"
      : `${((100 * r.cached) / r.input).toFixed(1)}%`;
  const label = `${tr("上下文", "Context")} ${signed(o.delta)} · ${ratio}`;
  if (compact) return `${label} · ${tr("缓存", "Cache")} ${cache}`;
  const source =
    o.source === "history"
      ? tr("历史中位数", "Historical median")
      : o.source === "peer"
        ? tr("同轮最低", "Round minimum")
        : `${tr("本地估算", "Local estimate")} (${o.source})`;
  const cost =
    o.extraCny !== undefined
      ? `¥${o.extraCny.toFixed(6)}`
      : o.upperExtraCny !== undefined
        ? `≤ ¥${o.upperExtraCny.toFixed(6)}`
        : "—";
  return `${source} ${value(o.base)} · ${tr("上游输入", "Reported input")} ${value(r.input)} · ${label} · ${tr("缓存", "Cache")} ${cache} · ${tr("未缓存", "Uncached")} ${r.cached == null || r.input == null ? "—" : value(r.input - r.cached)} · ${tr("相对无缓存基线费用差", "Cost delta vs uncached baseline")} ${cost}`;
}

function Detail({
  r,
  close,
  analyze,
  rows,
  show,
}: {
  r: Run;
  close: () => void;
  analyze: () => void;
  rows?: Run[];
  show: (r: Run) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current!.showModal();
  }, []);
  const [linkState, setLinkState] = useState<{ id: number; manual?: string }>();
  useEffect(() => {
    ref.current!.scrollTop = 0;
    setLinkState(undefined);
  }, [r.id]);
  async function copyLink() {
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set("page", "history");
    url.searchParams.set("run", String(r.id));
    setQuestionVersion(url.searchParams, String(r.question.version));
    try {
      await navigator.clipboard.writeText(url.href);
      setLinkState({ id: r.id });
    } catch {
      setLinkState({ id: r.id, manual: url.href });
    }
  }
  const q = r.question;
  const labels = questionLabels(q, tr);
  let newer: Run | undefined, older: Run | undefined;
  for (const row of rows ?? []) {
    if (row.status === "pass" || row.id === r.id) continue;
    if (row.id > r.id) newer = row;
    else {
      older = row;
      break;
    }
  }
  return (
    <dialog
      className="detail"
      ref={ref}
      onClose={close}
      aria-labelledby="run-title"
    >
      <div className="line check-heading">
        <h2 id="run-title" aria-live="polite">
          {tr("检测", "Check")} #{r.round} · V{q.version} ·{" "}
          <Result r={r} />
        </h2>
        <button
          type="button"
          onClick={copyLink}
          data-tip={tr(
            "复制这条检测的管理端链接，不包含筛选词。仅登录后可查看。",
            "Copy the admin link without search terms. Sign-in required.",
          )}
          aria-label={tr("复制检测链接", "Copy check link")}
        >
          <Link2 size={17} />
        </button>
        <button
          type="button"
          data-tip={tr("关闭检测详情", "Close check details")}
          aria-label={tr("关闭检测详情", "Close check details")}
          onClick={close}
        >
          <X size={17} />
        </button>
      </div>
      {linkState?.id === r.id && (
        <p className="link-result" role="status">
          {linkState.manual ? (
            <>
              {tr(
                "无法访问剪贴板，请手动复制：",
                "Clipboard unavailable. Copy manually: ",
              )}
              <code>{linkState.manual}</code>
            </>
          ) : (
            tr(
              "已复制管理端链接，需登录查看。",
              "Admin link copied. Sign-in required.",
            )
          )}
        </p>
      )}
      <p className="run-identity">
        <strong>{r.name}</strong> · {date(r.at)}
        <br />
        {r.provider} / {r.model} {r.effort} · {timing(r)}
        {r.http > 0 && ` · HTTP ${r.http}`}
      </p>
      {r.status !== "pass" && (
        <div className="check-reason">
          {verdictHelp[r.status]}
          {r.error && <div className="wrong">{r.error}</div>}
        </div>
      )}
      {rows && (older || newer) && (
        <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
          <small>{tr("已加载记录内", "In loaded checks")}</small>
          <button disabled={!newer} onClick={() => newer && show(newer)}>
            {tr("较新异常", "Newer failure")}
          </button>
          <button disabled={!older} onClick={() => older && show(older)}>
            {tr("较早异常", "Older failure")}
          </button>
        </div>
      )}
      {labels.scenarioName && (
        <p>
          {tr("题目场景：", "Scenario: ")}
          <strong data-tip={labels.scenario}>{labels.scenarioName}</strong>
        </p>
      )}
      <table>
        <thead>
          <tr>
            {labels.columns.map((column) => <th key={column}>{column}</th>)}
          </tr>
        </thead>
        <tbody>
          {labels.rows.map((s, i) => (
            <tr key={s}>
              <td>{s}</td>
              {q.values.slice(i * 3, i * 3 + 3).map((n, j) => (
                <td key={j}>{n}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="answers">
        <div>
          {tr("正确答案", "Correct answer")}
          <strong>{q.answer}</strong>
        </div>
        <div>
          {tr("模型回答", "Model response")}
          <strong className={r.status + (r.text.length > 12 ? " long" : "")}>
            {r.text === "" ? tr("（空）", "(empty)") : r.text}
          </strong>
        </div>
      </div>
      {labels.strategies.map((s, i) => (
        <div className="line strategy" key={s}>
          <span>
            {i + 1}. {s}
          </span>
          <b>
            {i + 1 === q.strategy
              ? tr("最优 · ", "Optimal · ")
              : r.text.trim() === String(q.candidates[i])
                ? tr("与回答一致 · ", "Matches response · ")
                : ""}
            {q.candidates[i]}
          </b>
        </div>
      ))}
      <p>
        {tr("返回模型：", "Returned model: ")}
        {r.returnedModel || "—"}
        {r.protocol && ` · ${r.protocol}`}
      </p>
      <div className="cw-metadata">
        {(
          [
            [tr("模型版本", "Model version"), r.modelVersion],
            [tr("系统指纹", "System fingerprint"), r.systemFingerprint],
            [tr("服务层级", "Service tier"), r.serviceTier],
            [tr("结束原因", "Finish reason"), r.finishReason],
            [tr("请求 ID", "Request ID"), r.requestId],
            [tr("响应 ID", "Response ID"), r.responseId],
            [tr("缓存写入", "Cache writes"), r.cacheWrite],
          ] as const
        ).map(
          ([name, v]) =>
            v !== undefined && (
              <div key={name}>
                {name}
                {tr("：", ": ")}
                {v}
              </div>
            ),
        )}
      </div>
      {r.stream && (
        <dl className="stream-timing">
          <div
            data-tip={tr(
              "从发出请求到首次收到可见文本增量，不含角色、心跳或推理事件",
              "Time from sending the request to receiving the first visible text, excluding role, heartbeat and reasoning events",
            )}
          >
            <dt>{tr("首字 TTFT", "First token (TTFT)")}</dt>
            <dd>{r.ttftMs === undefined ? "—" : `${r.ttftMs} ms`}</dd>
          </div>
          <div>
            <dt>{tr("总耗时", "Total time")}</dt>
            <dd>{r.ms} ms</dd>
          </div>
          <div
            data-tip={tr(
              "完整流的输出 Token（含推理）除以请求总秒数；未报告用量或流中断时无法计算",
              "Total output tokens (including reasoning) divided by request duration in seconds. Unavailable if usage is missing or the stream was interrupted.",
            )}
          >
            <dt>{tr("端到端 TPS", "End-to-end TPS")}</dt>
            <dd>{r.tps === undefined ? "—" : r.tps.toFixed(2)}</dd>
          </div>
        </dl>
      )}
      <p>
        {tr("输入", "Input")} {value(r.input)}
        {tr("（含缓存读取 ", " (cache reads: ")}
        {r.cached == null ? tr("未知", "unknown") : value(r.cached)}
        {tr("） / 输出 ", ") / Output ")}
        {value(r.output)}
        {tr("（含推理 ", " (reasoning: ")}
        {value(r.reasoning)}
        {tr("）", ")")}
        {r.baseline != null && r.input != null && (
          <>
            <br />
            {tr("基线中位数", "Baseline median")} {r.baseline} ·{" "}
            {tr("本轮为基线的 ", "This round: ")}
            {(r.input / r.baseline).toFixed(2)}
            {tr(" 倍", "× baseline")}
          </>
        )}
      </p>
      {r.overhead && (
        <p>
          {contextLabel(r, false)}{" "}
          <button type="button" className="link" onClick={analyze}>
            {tr("查看上下文分析", "View context analysis")}{" "}
            <ArrowUpRight size={13} />
          </button>
        </p>
      )}
      <CostDetail r={r} />
      <details>
        <summary
          data-tip={tr(
            "展开或收起发送给模型的原始题目",
            "Show or hide the original prompt sent to the model",
          )}
        >
          {tr("查看完整题目", "View full prompt")} · V{q.version}
        </summary>
        <pre>{q.prompt}</pre>
      </details>
    </dialog>
  );
}
function Records({
  rows,
  show,
  clear,
}: {
  rows: Run[];
  show: (r: Run) => void;
  clear?: () => void;
}) {
  if (!rows.length)
    return (
      <div className="empty">
        {clear
          ? tr(
              "所选时段内没有符合筛选条件的检测。",
              "No checks match these filters in this period.",
            )
          : tr("所选时段内暂无检测记录。", "No checks in the selected period.")}
        {clear && (
          <div>
            <button type="button" onClick={clear}>
              {tr("清除记录筛选", "Clear history filters")}
            </button>
          </div>
        )}
      </div>
    );
  return (
    <div className="scroll check-list">
      <table>
        <thead>
          <tr>
            {[
              tr("检测时间", "Check time"),
              tr("监控项", "Monitor"),
              tr("判定", "Result"),
              tr("标准 / 回答", "Expected / actual"),
              tr("耗时", "Duration"),
              tr("输入 / 缓存读取", "Input / cache reads"),
              tr("推理 Token", "Reasoning tokens"),
              tr("预估费用", "Estimated cost"),
              tr("轮次", "Round"),
            ].map((s) => (
              <th key={s}>{s}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr className="record" key={r.id} onClick={() => show(r)}>
              <td
                className="record-at"
                data-tip={tr(
                  "检测时间（本地时区）",
                  "Check time in your local time zone",
                )}
              >
                {date(r.at)}
              </td>
              <td
                className="clip record-monitor"
                data-tip={`${r.name}\n${r.provider} / ${r.model} ${r.effort}`}
              >
                {r.name}
              </td>
              <td className="record-verdict">
                <Result r={r} />
                {r.error && (
                  <small className="record-error clip" data-tip={r.error}>
                    {r.error}
                  </small>
                )}
              </td>
              <td
                className="clip record-response"
                data-tip={
                  r.text
                    ? `${tr("模型回答", "Response")} · ${r.text.slice(0, 180)}${r.text.length > 180 ? "…" : ""}`
                    : tr("没有可见回答", "No visible response")
                }
              >
                <span className="record-caption">
                  {tr("标准 / 回答", "Expected / actual")}{" "}
                </span>
                {r.question.answer} /{" "}
                <span className={r.status}>{r.text === "" ? "—" : r.text}</span>
              </td>
              <td className="record-time" data-tip={timing(r)}>
                {r.ms} ms
                <small>
                  {r.stream
                    ? `${tr("流式 · 首字", "Streaming · TTFT")} ${r.ttftMs === undefined ? "—" : `${r.ttftMs} ms`}`
                    : tr("非流式", "Non-streaming")}
                </small>
              </td>
              <td
                className="record-usage"
                data-tip={
                  r.overhead
                    ? contextLabel(r, false)
                    : tr(
                        "输入包含缓存读取。— 表示接口未上报。",
                        "Input includes cache reads. A dash means it wasn't reported.",
                      )
                }
              >
                {value(r.input)} / {r.cached == null ? "—" : value(r.cached)}
              </td>
              <td
                className="record-usage"
                data-tip={`${tr("输出 / 其中推理", "Output / of which reasoning")} · ${value(r.output)} / ${value(r.reasoning)}`}
              >
                {value(r.reasoning)}
              </td>
              <td className="record-usage">
                <CostLabel r={r} />
              </td>
              <td className="record-open">
                <button
                  type="button"
                  data-tip={tr(
                    `查看第 ${r.round} 轮详情`,
                    `View details for round ${r.round}`,
                  )}
                  aria-label={tr(
                    `查看 ${r.name} 第 ${r.round} 轮详情，${labels[r.status]}`,
                    `Inspect ${r.name}, round ${r.round}, ${labels[r.status]}`,
                  )}
                >
                  #{r.round} · V{r.question.version}
                  <ChevronRight size={14} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function status(m: Monitor, s: State): keyof typeof priority {
  if (!m.enabled || s.blocked.endsWith("已暂停")) return "已暂停";
  if (s.offline) return "不可用";
  if (s.quality) return "疑似降智";
  if (s.blocked && !s.running) return "已拦停";
  if (s.inputHigh) return "输入超限";
  if (s.peerHigh || s.driftHigh) return "输入异常";
  if (!s.last) return "待检测";
  return s.last.status === "pass" ? "正常" : "观察中";
}
function countdown(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return `${seconds}s`;
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
function NextRun({ state, enabled }: { state: State; enabled: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!enabled || state.running || state.blocked) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [enabled, state.running, state.blocked]);
  if (state.blocked && !state.running)
    return (
      <small className="next format">
        <TriangleAlert size={13} />
        {blockedReason(state.blocked)}
      </small>
    );
  const seconds = Math.max(0, state.next - Math.floor(now / 1000));
  return (
    <small
      className="next"
      data-tip={
        !state.running && enabled && state.next
          ? tr(
              `计划检测时间：${date(state.next)}（本地时间）`,
              `Scheduled: ${date(state.next)} (local time)`,
            )
          : undefined
      }
    >
      <Clock size={13} />
      {state.running
        ? state.queued
          ? tr("预算队列中…", "In budget queue…")
          : tr("检测中…", "Checking…")
        : !enabled
          ? tr("已暂停", "Paused")
          : seconds
            ? tr(
                `下次检测 ${countdown(seconds)}`,
                `Next check in ${countdown(seconds)}`,
              )
            : tr("等待同步", "Waiting for sync")}
    </small>
  );
}

const priority = {
  不可用: 0,
  疑似降智: 1,
  输入超限: 2,
  输入异常: 2,
  已拦停: 3,
  观察中: 4,
  待检测: 5,
  正常: 6,
  已暂停: 7,
};
const statusLabels = {
  不可用: tr("不可用", "Unavailable"),
  疑似降智: tr("疑似降智", "Possible quality drop"),
  输入超限: tr("输入超限", "Input over limit"),
  输入异常: tr("输入异常", "Unusual input"),
  已拦停: tr("已拦停", "Blocked"),
  观察中: tr("观察中", "Under observation"),
  待检测: tr("待检测", "Pending"),
  正常: tr("正常", "Healthy"),
  已暂停: tr("已暂停", "Paused"),
};
const needsAttention = (s: keyof typeof priority) =>
  priority[s] <= priority.观察中;
type Health = keyof typeof priority;
const allStatuses = Object.keys(priority) as Health[];
const attentionStatuses = allStatuses.filter(needsAttention);

function StatusFilter({
  selected,
  onChange,
}: {
  selected: Health[];
  onChange: (statuses: Health[]) => void;
}) {
  const excluded = allStatuses.filter((s) => !selected.includes(s));
  const attention = tr("需关注", "Needs attention");
  const label =
    excluded.length === 0
      ? tr("全部状态", "All statuses")
      : excluded.length === 1
        ? tr(`排除${excluded[0]}`, `Except ${statusLabels[excluded[0]]}`)
        : selected.length === 1
          ? statusLabels[selected[0]]
          : selected.length === attentionStatuses.length &&
              selected.every(needsAttention)
            ? attention
            : tr(
                `已选 ${selected.length} 种状态`,
                `${selected.length} statuses selected`,
              );
  return (
    <Menu.Root>
      <Menu.Trigger
        className="choice status-filter"
        data-filtered={excluded.length > 0}
        data-tip={tr("勾选要显示的状态，可多选", "Select the statuses to show")}
        aria-label={`${tr("筛选状态", "Filter by status")}: ${label}`}
      >
        <ListFilter size={15} />
        {label}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="dropdown-menu status-menu"
          align="end"
          sideOffset={5}
          collisionPadding={8}
        >
          <div className="presets">
            <Menu.Item onSelect={() => onChange(allStatuses)}>
              {tr("全选", "Select all")}
            </Menu.Item>
            <Menu.Item onSelect={() => onChange(attentionStatuses)}>
              {attention}
            </Menu.Item>
          </div>
          {allStatuses.map((s) => (
            <div key={s}>
              <Menu.CheckboxItem
                checked={selected.includes(s)}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...selected, s]
                      : selected.filter((v) => v !== s),
                  )
                }
              >
                {selected.includes(s) ? (
                  <SquareCheck size={15} />
                ) : (
                  <Square size={15} />
                )}
                {statusLabels[s]}
              </Menu.CheckboxItem>
              <Menu.Item
                className="only"
                aria-label={tr(`仅看${s}`, `Show only ${statusLabels[s]}`)}
                onSelect={() => onChange([s])}
              >
                {tr("仅看", "Only")}
              </Menu.Item>
            </div>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function Loading() {
  return (
    <div
      role="status"
      aria-label={tr("正在加载数据", "Loading data")}
      className="skeleton"
    >
      <i />
      <i />
      <i />
    </div>
  );
}
function resolveManualMonitors({
  config,
  manualOrder,
  monitorOrder,
}: Snapshot) {
  const invalid = () => new Error(tr("监控顺序无效", "Invalid monitor order"));
  if (manualOrder !== (monitorOrder !== null)) throw invalid();
  if (monitorOrder === null) return config.monitors;
  if (
    !Array.isArray(monitorOrder) ||
    monitorOrder.length !== config.monitors.length
  )
    throw invalid();
  const remaining = new Map(config.monitors.map((m) => [m.id, m]));
  return monitorOrder.map((id) => {
    const monitor = remaining.get(id);
    if (!monitor) throw invalid();
    remaining.delete(id);
    return monitor;
  });
}

function App() {
  const passwordLabel = tr("管理密码", "Admin password");
  const [currency, setCurrency] = useState<Currency>(() =>
    localStorage.currency === "USD" ? "USD" : "CNY",
  );
  const switchLabel =
    currency === "CNY"
      ? tr("切换到站内美元额度", "Switch to USD credits")
      : tr("切换到人民币预估成本", "Switch to estimated cost in CNY");
  const [snap, setSnap] = useState<Snapshot & { manualMonitors: Monitor[] }>(),
    [login, setLogin] = useState(false),
    [error, setError] = useState(""),
    [note, setNote] = useState(""),
    [reload, retry] = useState(0),
    [pausedHistory, pauseHistory] = useState(false),
    [statsError, setStatsError] = useState(""),
    [diagnosis, diagnose] = useState<string>(),
    [contextView, analyze] = useState<{ monitor?: string }>(),
    [form, edit] = useState<{
      kind: Kind;
      id?: string;
      parentId?: string;
      copyId?: string;
      initialBatch?: boolean;
      config: Config;
    }>(),
    [report, stats] = useState<{ version: string; rows: Bucket[] }>(),
    [collapsed, collapse] = useState(localStorage.sidebar === "compact"),
    [draggingId, setDraggingId] = useState<string>(),
    [dragOverId, setDragOverId] = useState<string>(),
    [dark, theme] = useState(localStorage.theme === "dark"),
    [busy, setBusy] = useState(false);
  const latest = snap?.recent[0]?.id;
  const range = useWindow(
    `${latest}:${snap?.config.revision}:${snap?.events[0]?.at}`,
    reload,
  );
  const {
    page,
    focus,
    setFocus,
    initialTab,
    setInitialTab,
    health,
    setHealth,
    filter,
    search,
    order,
    setOrder,
    historyVersion,
    setHistoryVersion,
    statsVersion,
    setStatsVersion,
    verdict,
    setVerdict,
    model,
    setModel,
    selected,
    show,
    go,
    backToList,
  } = useNavigation(
    allStatuses,
    detailTabs,
    snap?.manualOrder,
    range,
    (id) => api<Run>(`run/${id}`),
    (message) => toast.error(message),
    () => {
      edit(undefined);
      diagnose(undefined);
      analyze(undefined);
    },
  );
  const [workspace, animate] = useAnimate<HTMLElement>();
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  useEffect(() => {
    if (
      workspace.current &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const transition = animate(
        workspace.current,
        { opacity: [0.55, 1] },
        { duration: 0.18 },
      );
      return () => transition.stop();
    }
  }, [page, focus, !!snap]);
  const seq = useRef(0),
    syncing = useRef(false);
  const dragRef = useRef<{ id: string; pointerId: number } | undefined>(
    undefined,
  );
  async function refresh() {
    const ticket = ++seq.current;
    syncing.current = true;
    try {
      const s = await api<Snapshot>("snapshot");
      if (ticket === seq.current) {
        setSnap({ ...s, manualMonitors: resolveManualMonitors(s) });
        setLogin(false);
        setError("");
      }
    } catch (e) {
      if (ticket === seq.current)
        setError(tr("同步失败：", "Sync failed: ") + String(e));
    } finally {
      if (ticket === seq.current) syncing.current = false;
    }
  }
  useEffect(() => {
    const expired = () => {
      seq.current++;
      syncing.current = false;
      setError("");
      setNote("");
      toast.dismiss();
      stats(undefined);
      setSnap(undefined);
      edit(undefined);
      diagnose(undefined);
      analyze(undefined);
      setLogin(true);
    };
    window.addEventListener("expired", expired);
    const poll = () => {
      if (!login && !document.hidden && !syncing.current) void refresh();
    };
    poll();
    const timer = setInterval(poll, 5000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.removeEventListener("expired", expired);
      document.removeEventListener("visibilitychange", poll);
      clearInterval(timer);
    };
  }, [login]);
  const { from, to } = range.bounds;
  const query = `from=${from}&to=${to}`;
  const [audit, setAudit] = useState<AuditData>();
  const [auditError, setAuditError] = useState("");
  const span = useMemo(
    () => ({ ...range.bounds, marks: marks(audit, focus), statsVersion }),
    [range.bounds, audit, focus, statsVersion],
  );
  const [reportRange, setReportRange] = useState("");
  // Never label the previous response with the newly selected version.
  const buckets = report?.version === statsVersion ? report.rows : undefined;
  const statsQuery = `${query}&version=${statsVersion}`;
  const selectedBuckets = useMemo(
    () => buckets?.filter((b) => !b.previous),
    [buckets],
  );
  const loadComparison = useCallback(
    (ids: string[], hours: number, common: boolean) =>
      api<Comparison[]>(`compare?${statsQuery}`, "POST", { ids, hours, common }),
    [statsQuery],
  );
  const revision = snap?.config.revision;
  const timeline = useTimeline(
    api,
    show,
    !!snap?.config.monitors.length && (page === 0 || page === 1),
    focus,
    to,
    `${latest}:${revision}:${reload}`,
  );
  const lastEvent = snap?.events[0]?.at;
  useEffect(() => {
    if (revision === undefined) {
      setAudit(undefined);
      return;
    }
    let alive = true;
    api<AuditData>(`changes?${query}`)
      .then((d) => {
        if (alive) {
          setAudit(d);
          setAuditError("");
        }
      })
      .catch((e) => {
        if (alive) {
          setAudit(undefined);
          setAuditError(String(e));
        }
      });
    return () => {
      alive = false;
    };
  }, [revision, lastEvent, query, reload, range.selection]);
  useEffect(() => {
    stats(undefined);
    setAudit(undefined);
  }, [range.selection]);
  useEffect(() => {
    if (!snap || ![0, 1, 2, 6].includes(page)) return;
    let alive = true;
    setStatsError("");
    api<Bucket[]>(`stats?${statsQuery}`)
      .then((v) => {
        if (alive) {
          const utc = (seconds: number) =>
            new Date(seconds * 1000)
              .toISOString()
              .slice(0, 19)
              .replace("T", " ");
          setReportRange(`${utc(from)} – ${utc(to)} UTC`);
          stats({ version: statsVersion, rows: v });
        }
      })
      .catch((e) => {
        if (alive) {
          stats(undefined);
          setStatsError(String(e));
        }
      });
    return () => {
      alive = false;
    };
  }, [latest, page, snap?.config.revision, reload, statsQuery, range.selection]);
  const historyPath = `history?version=${historyVersion}&monitor=${encodeURIComponent(focus)}&status=${verdict}`;
  const historyKey =
    snap && (page === 0 || (page === 1 && focus) || page === 3 || page === 4)
      ? `${page}:${historyPath}:${JSON.stringify(range.selection)}:${range.selection.kind === "yesterday" || range.selection.kind === "today" ? from : ""}:${reload}`
      : "";
  useEffect(() => pauseHistory(false), [historyKey]);
  const { history, historyError, pending, older } = useCheckHistory(
    (url) => api<Page>(url),
    historyKey,
    `${historyPath}&${query}`,
    snap?.recent ?? [],
    pausedHistory,
  );
  async function act(fn: () => Promise<unknown>, success = "") {
    setBusy(true);
    setNote("");
    try {
      await fn();
      if (success) {
        toast.success(success);
        await refresh();
      }
      return true;
    } catch (e) {
      if (snap) toast.error(String(e));
      else setNote(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(c: Config) {
    await api("config", "PUT", c);
    if (focus && !c.monitors.some((m) => m.id === focus)) go(1);
    toast.success(tr("配置已保存", "Settings saved"));
    await refresh();
  }
  if (!snap)
    return (
      <div className="login">
        <form
          className="panel"
          id="admin-login"
          autoComplete="on"
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            if (!login || busy) return;
            const password = new FormData(e.currentTarget).get("password");
            void act(async () => {
              await api("login", "POST", { password });
              setLogin(false);
            });
          }}
        >
          <div className="line">
            <Brand />
            <LanguageButton />
          </div>
          <div>
            <h1>{tr("登录控制台", "Sign in to the console")}</h1>
            <p>
              {tr(
                "使用管理密码查看模型表现与告警。",
                "Use the admin password to view model performance and alerts.",
              )}
            </p>
          </div>
          {login && (
            <>
              <input
                name="password"
                type="password"
                aria-label={passwordLabel}
                autoComplete="current-password"
                placeholder={passwordLabel}
                required
                autoFocus
              />
              <button
                type="submit"
                data-tip={tr(
                  "登录 CandyWatch 控制台",
                  "Sign in to the CandyWatch console",
                )}
                disabled={busy}
                className="primary"
              >
                {tr("登录", "Sign in")}
              </button>
            </>
          )}
          {(note || error || !login) && (
            <p role="status">
              {note || error || tr("正在连接…", "Connecting…")}
            </p>
          )}
          <a href="./licenses.txt" target="_blank" rel="noreferrer">
            {tr("开源许可与声明", "Licenses and notices")}
          </a>
        </form>
      </div>
    );
  const events = audit ? audit.events : [];
  const recent = snap.recent.filter((r) => r.at >= from && r.at < to);
  const tools = {
    config: snap.config,
    from,
    to,
    refresh: reload + (latest === undefined ? 0 : latest),
  };
  const { config: c, states, manualMonitors } = snap,
    target = c.monitors.find((m) => m.id === diagnosis),
    current = page === 1 ? c.monitors.find((m) => m.id === focus) : undefined;
  const open = (
    kind: Kind,
    id?: string,
    parentId?: string,
    copyId?: string,
    initialBatch?: boolean,
  ) => edit({ kind, id, parentId, copyId, initialBatch, config: c });
  const create: Kind =
    page === 7
      ? "channels"
      : page === 2 || !c.providers.length
        ? "providers"
        : !c.connections.length
          ? "connections"
          : "monitors";
  const paths = new Map(
    c.connections.map((g) => [
      g.id,
      `${c.providers.find((p) => p.id === g.provider)!.name} / ${g.name}`,
    ]),
  );
  const createLabel = {
    providers: tr("供应商", "provider"),
    connections: tr("分组", "group"),
    monitors: tr("监控", "monitor"),
    channels: tr("渠道", "channel"),
  }[create];
  const monitors = order === "manual" ? manualMonitors : c.monitors;
  const lines = monitors.map((m) => ({ m, s: status(m, states[m.id]) }));
  const attention = lines.filter(({ s }) => needsAttention(s)).length;
  const paused = lines.filter(({ s }) => s === "已暂停").length;
  if (order !== "manual") {
    lines.sort((a, b) => {
      if (order === "name") return a.m.name.localeCompare(b.m.name, "zh-CN");
      if (order === "latency") {
        const x = states[a.m.id].last,
          y = states[b.m.id].last;
        if (!x || !y) return Number(!!y) - Number(!!x);
        return y.ms - x.ms;
      }
      return priority[a.s] - priority[b.s];
    });
  }
  const filtered = lines.filter(({ m, s }) => {
    if (focus) return m.id === focus;
    if (!health.includes(s)) return false;
    return [m.name, m.model, paths.get(m.connection)]
      .join(" ")
      .toLowerCase()
      .includes(filter.toLowerCase());
  });
  function saveMonitorOrder(id: string, targetId: string, after = false) {
    if (id === targetId || busy) return;
    const visibleIds = filtered.map(({ m }) => m.id),
      visible = new Set(visibleIds),
      reorderedVisible = [...visibleIds],
      from = reorderedVisible.indexOf(id),
      target = reorderedVisible.indexOf(targetId);
    if (from < 0 || target < 0) return;
    reorderedVisible.splice(from, 1);
    const insertion = reorderedVisible.indexOf(targetId) + (after ? 1 : 0);
    if (insertion === from) return;
    reorderedVisible.splice(insertion, 0, id);
    let next = 0;
    const ids = manualMonitors.map(({ id }) =>
      visible.has(id) ? reorderedVisible[next++] : id,
    );
    void act(
      async () => {
        const result = await api<boolean>("monitor-order", "PUT", {
          revision: c.revision,
          ids,
        });
        if (result !== true)
          throw new Error(
            tr("保存监控顺序失败", "Could not save monitor order"),
          );
        setOrder("manual");
      },
      tr("监控顺序已保存", "Monitor order saved"),
    );
  }
  function finishPointer(e: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const element = document.elementFromPoint(e.clientX, e.clientY);
    const target = element?.closest<HTMLElement>("article[data-monitor-id]");
    const targetId = target?.dataset.monitorId;
    if (targetId && targetId !== drag.id) {
      const after =
        e.clientY >=
        target!.getBoundingClientRect().top +
          target!.getBoundingClientRect().height / 2;
      saveMonitorOrder(drag.id, targetId, after);
    }
    dragRef.current = undefined;
    setDraggingId(undefined);
    setDragOverId(undefined);
  }
  const visibleEvents = current
    ? events.filter((e) => e.monitor === current.id)
    : events;
  const totals = new Map<string, RouteTotals>();
  if (selectedBuckets)
    for (const b of selectedBuckets) {
      let t = totals.get(b.monitor);
      if (!t) {
        t = { pass: 0, numeric: 0, total: 0, calls: 0 };
        totals.set(b.monitor, t);
      }
      t.pass += b.pass;
      t.numeric += b.pass + b.wrong;
      t.total += b.pass + b.wrong + b.format;
      t.calls +=
        b.pass + b.wrong + b.format + b.error + b.timeout + b.incomplete;
    }
  const combined = history?.rows.filter((r) => r.at >= from && r.at < to) ?? [];
  return (
    <CurrencyContext.Provider value={currency}>
      <Toaster
        theme={dark ? "dark" : "light"}
        position="bottom-right"
        toastOptions={{ style: { fontFamily: "var(--font)" } }}
      />
      <div className={collapsed ? "shell compact" : "shell"}>
        <aside>
          <div className="brand-row">
            <Brand />
            <button
              className="collapse"
              aria-label={
                collapsed
                  ? tr("展开侧边栏", "Expand sidebar")
                  : tr("收起侧边栏", "Collapse sidebar")
              }
              data-tip={
                collapsed
                  ? tr("展开侧边栏", "Expand sidebar")
                  : tr("收起侧边栏", "Collapse sidebar")
              }
              onClick={() => {
                localStorage.sidebar = collapsed ? "full" : "compact";
                collapse(!collapsed);
              }}
            >
              {collapsed ? (
                <PanelLeftOpen size={16} />
              ) : (
                <PanelLeftClose size={16} />
              )}
            </button>
          </div>
          <nav aria-label={tr("主导航", "Main navigation")}>
            {sections.map(([section, ids]) => (
              <div key={section}>
                <small>{section}</small>
                {ids.map((i) => {
                  const [s, Icon] = nav[i];
                  return (
                    <button
                      key={s}
                      type="button"
                      data-tip={`${s} · ${descriptions[i]}`}
                      aria-label={s}
                      aria-current={page === i ? "page" : undefined}
                      className={page === i ? "active" : ""}
                      onClick={() => (i === 18 ? analyze({}) : go(i))}
                    >
                      <Icon size={17} />
                      <span>{s}</span>
                      {i === 1 && attention > 0 && (
                        <b
                          aria-label={tr(
                            `${attention} 条需要关注`,
                            `Needs attention: ${attention}`,
                          )}
                        >
                          {attention}
                        </b>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="foot">
            <LanguageButton />
            <button
              type="button"
              aria-label={switchLabel}
              data-tip={
                switchLabel +
                tr(
                  " · 旧记录按 1:1 估算，预算按设置币种执行",
                  " · Older records use a 1:1 estimate. Budgets use their configured currency.",
                )
              }
              onClick={() => {
                const unit = currency === "CNY" ? "USD" : "CNY";
                localStorage.currency = unit;
                setCurrency(unit);
              }}
            >
              {currency === "CNY" ? <JapaneseYen /> : <DollarSign />}
              <span>
                {currency === "CNY"
                  ? tr("人民币预估成本", "Estimated CNY cost")
                  : tr("站内美元额度", "USD credits")}
              </span>
            </button>
            <button
              type="button"
              data-tip={
                dark
                  ? tr("切换到浅色主题", "Switch to light theme")
                  : tr("切换到深色主题", "Switch to dark theme")
              }
              aria-label={
                dark
                  ? tr("切换到浅色主题", "Switch to light theme")
                  : tr("切换到深色主题", "Switch to dark theme")
              }
              onClick={() => {
                localStorage.theme = dark ? "light" : "dark";
                theme(!dark);
              }}
            >
              {dark ? <Sun /> : <Moon />}
              <span>
                {dark
                  ? tr("浅色主题", "Light theme")
                  : tr("深色主题", "Dark theme")}
              </span>
            </button>
            <button
              data-tip={tr(
                "退出当前登录，后台监控继续运行",
                "Sign out and keep monitors running in the background",
              )}
              aria-label={tr("退出登录", "Sign out")}
              onClick={() =>
                act(async () => {
                  await api("logout", "POST");
                  location.reload();
                })
              }
            >
              <LogOut />
              <span>{tr("退出登录", "Sign out")}</span>
            </button>
          </div>
        </aside>
        <Tabs.Root
          asChild
          key={current ? current.id : page}
          value={current || page === 6 ? initialTab : "overview"}
          onValueChange={setInitialTab}
        >
          <main ref={workspace}>
            <header>
              <div className="tw:min-w-0">
                {current && (
                  <button
                    className="back"
                    data-tip={tr("返回监控项列表", "Back to monitor list")}
                    aria-label={tr("返回监控项列表", "Back to monitor list")}
                    onClick={backToList}
                  >
                    <ArrowLeft size={14} />
                    {tr("监控项", "Monitors")} / {paths.get(current.connection)}
                  </button>
                )}
                <h1>{current ? current.name : nav[page][0]}</h1>
                {!current &&
                  (page === 0 || page === 1 ? (
                    <div className="health tw:flex tw:flex-wrap tw:items-center tw:gap-x-3 tw:gap-y-1">
                      <span
                        data-tip={tr(
                          "同一轮使用相同题目。时间轴包含全部版本，统计按所选版本计算，实时状态和告警仍以 V3 为准。",
                          "Each round uses one puzzle. Timelines show all versions. Metrics use the selected version; live status and alerts use V3.",
                        )}
                      >
                        {tr("多场景推理 V3", "Scenario reasoning V3")}
                      </span>
                      <span>
                        {lines.length}{" "}
                        {tr("条线路", lines.length === 1 ? "route" : "routes")}
                      </span>
                      <span>
                        {lines.length - paused} {tr("已启用", "enabled")}
                      </span>
                      {paused > 0 && (
                        <span>
                          {paused} {tr("已暂停", "paused")}
                        </span>
                      )}
                      {attention > 0 && (
                        <button
                          className="link wrong"
                          data-tip={tr(
                            "只看异常、拦停或观察中的监控项",
                            "Show only monitors with issues, blocked monitors or those under observation",
                          )}
                          onClick={() => {
                            go(1);
                            search("");
                            setHealth(attentionStatuses);
                          }}
                        >
                          <CircleDot size={13} />
                          {attention}{" "}
                          {tr(
                            "需关注",
                            attention === 1
                              ? "needs attention"
                              : "need attention",
                          )}
                        </button>
                      )}
                    </div>
                  ) : (
                    <p>{descriptions[page]}</p>
                  ))}
              </div>
              <div className="actions">
                <span className={"sync " + (error ? "wrong" : "pass")}>
                  <i />
                  {error
                    ? tr("同步中断", "Sync interrupted")
                    : tr("每 5 秒同步", "Syncs every 5s")}
                </span>
                <button
                  data-tip={tr(
                    "刷新当前页面数据，不触发模型检测",
                    "Refresh page data without running a model check",
                  )}
                  aria-label={tr("刷新", "Refresh")}
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      retry((n) => n + 1);
                      await refresh();
                    })
                  }
                >
                  <RefreshCw size={16} />
                </button>
                {page === 0 &&
                  selectedBuckets &&
                  selectedBuckets.length > 0 && (
                    <Share
                      config={c}
                      stats={selectedBuckets}
                      rangeLabel={reportRange}
                      version={statsVersion}
                    />
                  )}
                {!current && [0, 1, 2, 7].includes(page) && (
                  <button
                    data-tip={tr(
                      `新建${createLabel}并设置参数`,
                      `Create and configure a ${createLabel}`,
                    )}
                    className="primary"
                    onClick={() => open(create)}
                  >
                    <Plus size={17} />
                    {tr(`添加${createLabel}`, `Add ${createLabel}`)}
                  </button>
                )}
              </div>
            </header>
            {![7, 9, 13, 15, 16, 17].includes(page) && (
              <RangeBar {...range}>
                {[0, 1, 2, 6, 8].includes(page) && (
                  <select
                    aria-label={tr("统计版本", "Metrics version")}
                    data-tip={tr(
                      "统计和对比只计算所选版本，不影响时间轴、检测历史、实时状态或账单。",
                      "Metrics and comparisons use one version. Timelines, history, live status and billing are unchanged.",
                    )}
                    value={statsVersion}
                    onChange={(e) => setStatsVersion(e.target.value)}
                  >
                    {questionVersions.map((version) => (
                      <option key={version} value={version}>
                        {tr("统计", "Metrics")} · V{version} {version === currentVersion ? tr("当前", "current") : tr("历史", "legacy")}
                      </option>
                    ))}
                  </select>
                )}
              </RangeBar>
            )}
            {auditError && (
              <p className="message wrong" role="alert">
                {tr(
                  "变更与事件读取失败：",
                  "Failed to load changes and events: ",
                )}
                {auditError}
              </p>
            )}
            {page >= 10 && (
              <Suspense fallback={<Loading />}>
                {page === 10 && <Insights {...tools} currency={currency} />}
                {page === 11 && <Fingerprint {...tools} />}
                {page === 12 && <Incidents {...tools} />}
                {page === 13 && <Simulator config={c} currency={currency} />}
                {page === 14 &&
                  (audit ? <Audit data={audit} /> : !auditError && <Loading />)}
                {page === 15 && <Storage key={reload} />}
                {page === 17 && <BoardSettings config={c} />}
                {page === 16 && (
                  <Billing
                    config={c}
                    save={save}
                    generation={tools.refresh}
                    refresh={() => {
                      retry((n) => n + 1);
                      void refresh();
                    }}
                  />
                )}
              </Suspense>
            )}
            {error && (
              <div className="message wrong" role="alert">
                {error}
                <button
                  data-tip={tr("重新连接控制台", "Reconnect to the console")}
                  onClick={() => act(refresh)}
                >
                  {tr("重新连接", "Reconnect")}
                </button>
              </div>
            )}
            {[0, 1, 2, 6].includes(page) &&
              !buckets &&
              (statsError ? (
                <div className="message wrong" role="alert">
                  {tr("统计加载失败：", "Failed to load statistics: ")}
                  {statsError}
                  <button
                    data-tip={tr(
                      "重新加载所选时段的统计",
                      "Reload statistics for the selected period",
                    )}
                    onClick={() => retry((n) => n + 1)}
                  >
                    {tr("重试", "Retry")}
                  </button>
                </div>
              ) : (
                <Loading />
              ))}
            {page === 0 && lines.length > 0 && (
              <Attention
                snapshot={snap}
                busy={busy}
                show={show}
                openMonitor={(id) => go(1, id)}
                history={(id) => go(3, id, { status: "abnormal" })}
                compare={(model) => go(8, "", { model })}
                run={(id) =>
                  void act(
                    () => api("run/" + id, "POST"),
                    tr("已提交单次检测", "One-time check submitted"),
                  )
                }
              />
            )}
            {page === 0 && buckets && lines.length > 0 && (
              <Suspense fallback={<Loading />}>
                <Overview span={span} buckets={buckets} config={c} />
              </Suspense>
            )}
            {(page === 0 || page === 1) && (
              <>
                <section
                  data-split={!current && timeline.view === "both"}
                  className={`panel monitors${current ? " focused" : ""}`}
                >
                  {!focus && (
                    <QuickSetup
                      snapshot={snap}
                      save={save}
                      run={(id) => api(`run/${id}`, "POST")}
                      go={go}
                      openAdvanced={() => open("providers")}
                    />
                  )}
                  {!focus && c.providers.length > 0 && !lines.length && (
                    <Setup config={c} open={open} />
                  )}
                  {!focus && lines.length > 0 && (
                    <div className="line section-head">
                      <h2>
                        {tr("监控线路", "Monitored routes")}{" "}
                        <span className="count">{filtered.length}</span>
                      </h2>
                      <div className="tools tw:flex tw:flex-wrap tw:gap-2">
                        <label className="search">
                          <Search size={16} />
                          <input
                            data-tip={tr(
                              "按监控名、供应商或模型 ID 筛选列表",
                              "Filter by monitor name, provider or model ID",
                            )}
                            type="search"
                            aria-label={tr(
                              "搜索监控项、供应商或模型",
                              "Search monitors, providers or models",
                            )}
                            placeholder={tr(
                              "搜索线路或模型",
                              "Search routes or models",
                            )}
                            value={filter}
                            onChange={(e) => search(e.target.value)}
                          />
                        </label>
                        <StatusFilter selected={health} onChange={setHealth} />
                        <label className="choice">
                          <ArrowDownWideNarrow size={15} />
                          <select
                            data-tip={tr(
                              "选择线路排序方式",
                              "Choose how to sort routes",
                            )}
                            aria-label={tr("排序方式", "Sort order")}
                            value={order}
                            onChange={(e) => setOrder(e.target.value)}
                          >
                            <option value="manual">
                              {tr("手动排序", "Manual order")}
                            </option>
                            <option value="priority">
                              {tr("异常优先", "Issues first")}
                            </option>
                            <option value="name">
                              {tr("按名称", "By name")}
                            </option>
                            <option value="latency">
                              {tr("最慢优先", "Slowest first")}
                            </option>
                          </select>
                        </label>
                      </div>
                    </div>
                  )}
                  {!current && filtered.length > 0 && (
                    <TimelineTools timeline={timeline} to={to} />
                  )}
                  {!current && filtered.length > 0 && (
                    <div className="route-grid route-head">
                      <span>{tr("监控项 / 分组", "Monitor / group")}</span>
                      <span
                        data-tip={tr(
                          "按所选时段统计。点按数值查看各项比例及样本数。",
                          "Based on the selected period. Select a rate for counts and definitions.",
                        )}
                      >
                        {tr(
                          "可用率 / 严格通过率",
                          "Availability / strict pass rate",
                        )}
                      </span>
                      <span
                        data-tip={tr(
                          "由旧到新，悬浮或轻触色块查看摘要",
                          "Oldest to newest. Hover over or tap a block for a summary.",
                        )}
                      >
                        {tr("检测时间轴", "Check timeline")}
                      </span>
                      <span
                        data-tip={tr(
                          "最近一次检测的结果和总耗时，不受统计时段限制。点按查看详情。",
                          "Latest check and duration, regardless of the selected period. Select to inspect.",
                        )}
                      >
                        {tr("最近检测", "Last check")}
                      </span>
                      <span>{tr("操作", "Actions")}</span>
                    </div>
                  )}
                  {!filtered.length && (focus || lines.length > 0) && (
                    <div className="empty">
                      <img src={candyMark} alt="" width="58" height="58" />
                      {focus ? (
                        <>
                          <h2>
                            {tr(
                              "此监控已被移除",
                              "This monitor has been removed",
                            )}
                          </h2>
                          <button
                            data-tip={tr(
                              "返回监控项列表",
                              "Back to monitor list",
                            )}
                            onClick={() => go(1)}
                          >
                            {tr("返回监控项", "Back to monitors")}
                          </button>
                        </>
                      ) : filter || health.length !== allStatuses.length ? (
                        <>
                          <h2>{tr("未找到匹配项", "No matches found")}</h2>
                          <button
                            data-tip={tr(
                              "清除搜索和状态筛选并显示全部监控",
                              "Clear the search and status filter to show all monitors",
                            )}
                            onClick={() => {
                              search("");
                              setHealth(allStatuses);
                            }}
                          >
                            {tr("清除筛选", "Clear filters")}
                          </button>
                        </>
                      ) : null}
                    </div>
                  )}
                  {filtered.map(({ m, s }) => {
                    const st = states[m.id],
                      conn = c.connections.find((x) => x.id === m.connection)!,
                      protocol = m.protocol === "" ? conn.protocol : m.protocol,
                      mode = (m.stream === null ? conn.stream : m.stream)
                        ? tr("流式", "Streaming")
                        : tr("非流式", "Non-streaming"),
                      toggleLabel = m.enabled
                        ? tr("暂停", "Pause")
                        : tr("启用", "Enable"),
                      t = totals.get(m.id);
                    return (
                      <article
                        key={m.id}
                        data-monitor-id={m.id}
                        className={
                          draggingId === m.id
                            ? "dragging"
                            : dragOverId === m.id
                              ? "drag-over"
                              : undefined
                        }
                      >
                        <div className="route-grid">
                          <div className="identity">
                            {!current && (
                              <button
                                type="button"
                                className="route-drag-handle"
                                aria-label={tr(
                                  `拖动 ${m.name} 调整顺序`,
                                  `Drag ${m.name} to reorder`,
                                )}
                                aria-grabbed={draggingId === m.id}
                                aria-keyshortcuts="ArrowUp ArrowDown Home End"
                                data-tip={tr(
                                  "拖动或用 ↑ ↓ 调整顺序，Home / End 移到首尾。保存后同步到公开看板。",
                                  "Drag or use ↑ ↓ to reorder, Home / End to move to either end. Shared routes follow this order.",
                                )}
                                disabled={busy}
                                onPointerDown={(e) => {
                                  e.currentTarget.setPointerCapture(
                                    e.pointerId,
                                  );
                                  dragRef.current = {
                                    id: m.id,
                                    pointerId: e.pointerId,
                                  };
                                  setDraggingId(m.id);
                                }}
                                onPointerMove={(e) => {
                                  if (
                                    dragRef.current?.pointerId !== e.pointerId
                                  )
                                    return;
                                  const target = document
                                    .elementFromPoint(e.clientX, e.clientY)
                                    ?.closest<HTMLElement>(
                                      "article[data-monitor-id]",
                                    );
                                  const targetId = target?.dataset.monitorId;
                                  setDragOverId(
                                    targetId && targetId !== m.id
                                      ? targetId
                                      : undefined,
                                  );
                                }}
                                onPointerUp={finishPointer}
                                onPointerCancel={() => {
                                  dragRef.current = undefined;
                                  setDraggingId(undefined);
                                  setDragOverId(undefined);
                                }}
                                onKeyDown={(e) => {
                                  if (
                                    busy ||
                                    ![
                                      "ArrowUp",
                                      "ArrowDown",
                                      "Home",
                                      "End",
                                    ].includes(e.key)
                                  )
                                    return;
                                  e.preventDefault();
                                  const ids = filtered.map(
                                    ({ m: item }) => item.id,
                                  );
                                  const index = ids.indexOf(m.id);
                                  const targetIndex =
                                    e.key === "ArrowUp"
                                      ? Math.max(0, index - 1)
                                      : e.key === "ArrowDown"
                                        ? Math.min(ids.length - 1, index + 1)
                                        : e.key === "Home"
                                          ? 0
                                          : ids.length - 1;
                                  if (targetIndex !== index)
                                    saveMonitorOrder(
                                      m.id,
                                      ids[targetIndex],
                                      e.key === "ArrowDown" || e.key === "End",
                                    );
                                }}
                              >
                                <GripVertical size={16} aria-hidden="true" />
                              </button>
                            )}
                            {!current && (
                              <button
                                className="title"
                                data-tip={tr(
                                  `查看「${m.name}」的趋势与历史记录`,
                                  `View trends and history for “${m.name}”`,
                                )}
                                onClick={() => {
                                  setInitialTab("overview");
                                  go(1, m.id);
                                }}
                              >
                                {m.name}
                                <ChevronRight size={14} />
                              </button>
                            )}
                            <button
                              type="button"
                              data-explain
                              data-tip={healthHint(m, st)}
                              className={
                                "badge " +
                                (s === "正常"
                                  ? "pass"
                                  : s === "不可用"
                                    ? "error"
                                    : [
                                          "疑似降智",
                                          "观察中",
                                          "输入超限",
                                          "输入异常",
                                          "已拦停",
                                        ].includes(s)
                                      ? "format"
                                      : "neutral")
                              }
                            >
                              {statusLabels[s]}
                            </button>
                            <p
                              data-tip={`${paths.get(m.connection)} · ${m.model} ${m.effort} · ${m.protocol === "" ? conn.protocol : m.protocol} · ${mode} · ${scheduleLabel(m)}`}
                            >
                              {!current && (
                                <span>{paths.get(m.connection)}</span>
                              )}
                              {(current ||
                                page === 1 ||
                                m.name !== m.model) && (
                                <code>
                                  {m.model} {m.effort}
                                </code>
                              )}
                              {(current || page === 1) && (
                                <span>
                                  {m.protocol === ""
                                    ? conn.protocol
                                    : m.protocol}{" "}
                                  · {mode} · {scheduleLabel(m)}
                                </span>
                              )}
                            </p>
                            {st.last?.overhead && (
                              <button
                                type="button"
                                className="link context-chip"
                                data-tip={contextLabel(st.last, false)}
                                onClick={() => analyze({ monitor: m.id })}
                              >
                                <Layers size={12} />{" "}
                                {contextLabel(st.last, true)}
                              </button>
                            )}
                          </div>
                          <RouteRates totals={t} />
                          {!current && (
                            <Timeline timeline={timeline} id={m.id} />
                          )}
                          <div className="latency">
                            <small>{tr("最近检测", "Last check")}</small>
                            {st.last ? (
                              <button
                                className="link"
                                aria-label={`${m.name} · ${date(st.last.at)} · ${labels[st.last.status]} · ${timing(st.last)}`}
                                data-tip={[
                                  `${date(st.last.at)} · ${labels[st.last.status]}`,
                                  timing(st.last),
                                  st.last.error,
                                  tr(
                                    "点按查看检测详情",
                                    "Select to inspect the check",
                                  ),
                                ]
                                  .filter(Boolean)
                                  .join("\n")}
                                onClick={() => show(st.last!)}
                              >
                                <span
                                  className={
                                    st.last.status === "pass"
                                      ? ""
                                      : st.last.status
                                  }
                                >
                                  {st.last.status !== "pass"
                                    ? labels[st.last.status]
                                    : st.last.ms < 1000
                                      ? `${st.last.ms} ms`
                                      : `${(st.last.ms / 1000).toFixed(2)} s`}
                                  <ArrowUpRight size={13} />
                                </span>
                                <time
                                  dateTime={new Date(
                                    st.last.at * 1000,
                                  ).toISOString()}
                                >
                                  {lastCheckTime(st.last)}
                                </time>
                                {st.last.status !== "pass" && (
                                  <span className="check-ms">
                                    {st.last.ms} ms
                                  </span>
                                )}
                              </button>
                            ) : (
                              "—"
                            )}
                          </div>
                          <div className="actions">
                            <button
                              disabled={busy || st.running || !!st.blocked}
                              data-tip={
                                st.running
                                  ? tr("检测进行中", "Check in progress")
                                  : st.blocked
                                    ? blockedReason(st.blocked)
                                    : tr(
                                        `立即测试「${m.name}」，会产生一次模型调用`,
                                        `Test “${m.name}” now. This makes one model call.`,
                                      )
                              }
                              aria-label={tr(
                                `立即测试 ${m.name}`,
                                `Test now: ${m.name}`,
                              )}
                              onClick={() =>
                                act(
                                  () => api("run/" + m.id, "POST"),
                                  tr(
                                    "已提交单次检测",
                                    "One-time check submitted",
                                  ),
                                )
                              }
                            >
                              <FlaskConical size={16} />
                            </button>
                            {(protocol === "chat" ||
                              protocol === "responses") && (
                              <button
                                data-tip={tr(
                                  "渠道诊断 · 对比协议、流式和推理强度",
                                  "Channel diagnostics · Compare protocols, streaming and reasoning",
                                )}
                                aria-label={tr(
                                  `渠道诊断 ${m.name}`,
                                  `Channel diagnostics ${m.name}`,
                                )}
                                onClick={() => diagnose(m.id)}
                              >
                                <Stethoscope size={16} />
                              </button>
                            )}
                            <button
                              disabled={busy || st.running}
                              data-tip={
                                st.running
                                  ? tr(
                                      "检测结束后可修改",
                                      "Wait for the check to finish before making changes",
                                    )
                                  : tr(
                                      `${toggleLabel}「${m.name}」定时检测`,
                                      `${toggleLabel} scheduled checks for “${m.name}”`,
                                    )
                              }
                              aria-label={`${toggleLabel} ${m.name}`}
                              onClick={() =>
                                act(() =>
                                  save({
                                    ...c,
                                    monitors: c.monitors.map((x) =>
                                      x.id === m.id
                                        ? { ...x, enabled: !x.enabled }
                                        : x,
                                    ),
                                  }),
                                )
                              }
                            >
                              {m.enabled ? (
                                <Pause size={16} />
                              ) : (
                                <Play size={16} />
                              )}
                            </button>
                            <button
                              data-tip={tr(
                                `编辑「${m.name}」的监控与告警配置`,
                                `Edit monitoring and alert settings for “${m.name}”`,
                              )}
                              aria-label={tr(
                                `编辑监控 ${m.name}`,
                                `Edit monitor ${m.name}`,
                              )}
                              onClick={() => open("monitors", m.id)}
                            >
                              <Settings2 size={16} />
                            </button>
                          </div>
                        </div>
                        {(m.runLimit !== null ||
                          m.dailyBudget !== null ||
                          m.inputThreshold !== null ||
                          m.peerRatio != null ||
                          m.driftRatio != null ||
                          st.slowed) && (
                          <div className="guardrails">
                            {m.runLimit !== null && (
                              <span>
                                {tr("已用", "Used")}{" "}
                                <strong>
                                  {value(st.used)} / {value(m.runLimit)}
                                </strong>{" "}
                                {tr("次", "checks")}
                                <button
                                  className="link"
                                  disabled={busy || st.running || st.used === 0}
                                  aria-label={tr(
                                    `重置次数 ${m.name}`,
                                    `Reset check count for ${m.name}`,
                                  )}
                                  data-tip={tr(
                                    "清零已用次数，保留当日费用和所有检测记录",
                                    "Reset the check count and keep today's costs and all check history",
                                  )}
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        tr(
                                          `重置「${m.name}」的已用次数？将重新获得 ${m.runLimit} 次检测额度。已启用的监控可能立即发出请求，今日费用不会清零。`,
                                          `Reset the check count for “${m.name}”? This restores the full check quota (${m.runLimit}). If enabled, the monitor may send a request immediately. Today's costs will not be reset.`,
                                        ),
                                      )
                                    )
                                      void act(
                                        () => api("reset/" + m.id, "POST"),
                                        tr(
                                          "已重置检测次数",
                                          "Check count reset",
                                        ),
                                      );
                                  }}
                                >
                                  {tr("重置", "Reset")}
                                </button>
                              </span>
                            )}
                            {m.dailyBudget !== null && (
                              <span>
                                {tr("今日", "Today")}{" "}
                                <strong>
                                  {st.unknown && tr("已知 ", "known ")}
                                  {money(
                                    m.budgetUnit === "CNY"
                                      ? st.spentCny
                                      : st.spent,
                                    m.budgetUnit,
                                  )}{" "}
                                  / {money(m.dailyBudget, m.budgetUnit)}
                                </strong>
                                <small>
                                  {tr(
                                    `${date(st.resetAt)} 重置`,
                                    `Resets ${date(st.resetAt)}`,
                                  )}
                                </small>
                              </span>
                            )}
                            {m.inputThreshold !== null && (
                              <span className={st.inputHigh ? "format" : ""}>
                                {st.inputHigh && <TriangleAlert size={13} />}
                                {tr("输入 Token", "Input tokens")}{" "}
                                <strong>
                                  {st.last ? value(st.last.input) : "—"} /{" "}
                                  {value(m.inputThreshold)}
                                </strong>
                                {st.inputHigh &&
                                  tr("超限告警中", "Over-limit alert active")}
                              </span>
                            )}
                            {m.peerRatio != null && (
                              <span className={st.peerHigh ? "format" : ""}>
                                {tr(
                                  `同轮输入 ≥ ${m.peerRatio} 倍 `,
                                  `Same-round input ≥ ${m.peerRatio}× `,
                                )}
                                {st.peerHigh &&
                                  tr("· 告警中", "· Alert active")}
                              </span>
                            )}
                            {m.driftRatio != null && (
                              <span className={st.driftHigh ? "format" : ""}>
                                {tr(
                                  `基线偏离 ≥ ${m.driftRatio} 倍 `,
                                  `Baseline deviation ≥ ${m.driftRatio}× `,
                                )}
                                {st.driftHigh
                                  ? tr("· 告警中", "· Alert active")
                                  : st.baselineSamples < 10 &&
                                    tr(
                                      `· 采样 ${st.baselineSamples}/10`,
                                      `· Samples ${st.baselineSamples}/10`,
                                    )}
                              </span>
                            )}
                            {st.slowed && m.backoffFactor != null && (
                              <span className="format">
                                {m.schedule
                                  ? tr(
                                      `自动降频 · 每 ${m.backoffFactor} 个时点检测一次`,
                                      `Auto backoff · every ${m.backoffFactor} slots`,
                                    )
                                  : `${tr("自动降频 · 每", "Auto backoff · every")} ${m.interval * m.backoffFactor}s`}
                              </span>
                            )}
                          </div>
                        )}
                        {current && (
                          <div className="full-timeline">
                            <TimelineTools timeline={timeline} to={to} />
                            <Timeline timeline={timeline} id={m.id} />
                          </div>
                        )}
                        {(page === 1 || st.blocked || st.running) && (
                          <NextRun state={st} enabled={m.enabled} />
                        )}
                      </article>
                    );
                  })}
                </section>
                {current && (
                  <>
                    <Tabs.List
                      className="detail-tabs"
                      aria-label={tr("监控详情", "Monitor details")}
                    >
                      {detailTabs.map(([id, label]) => (
                        <Tabs.Trigger
                          key={id}
                          value={id}
                          data-tip={tr(
                            `查看此监控的${label}`,
                            `View ${label.toLowerCase()} for this monitor`,
                          )}
                        >
                          {label}
                        </Tabs.Trigger>
                      ))}
                    </Tabs.List>
                    {(["overview", "tokens", "cost"] as const).map((tab) => (
                      <Tabs.Content key={tab} value={tab}>
                        {buckets && (
                          <Suspense fallback={<Loading />}>
                            <Analytics
                              span={span}
                              tab={tab}
                              buckets={buckets}
                              config={c}
                              monitor={current.id}
                            />
                          </Suspense>
                        )}
                      </Tabs.Content>
                    ))}
                  </>
                )}
                {page === 0 && (
                  <section className="panel">
                    <div className="line">
                      <h2>{tr("最近检测", "Recent checks")}</h2>
                      <button
                        className="link"
                        data-tip={tr(
                          "打开全部检测记录",
                          "Open all check records",
                        )}
                        onClick={() => go(3)}
                      >
                        {tr("查看全部", "View all")}
                        <ChevronRight size={14} />
                      </button>
                    </div>
                    <Records
                      rows={(history ? combined : recent).slice(0, 6)}
                      show={show}
                    />
                  </section>
                )}
              </>
            )}
            {page === 2 && (
              <Providers
                snapshot={snap}
                buckets={selectedBuckets}
                open={open}
                save={async (config) => {
                  await act(() => save(config));
                }}
                go={go}
                busy={busy}
              />
            )}
            {page === 9 && (
              <Prices config={c} save={(config) => act(() => save(config))} />
            )}
            {page === 8 && (
              <Suspense
                fallback={
                  <p className="empty">
                    {tr("正在加载模型对比…", "Loading model comparison…")}
                  </p>
                }
              >
                <Compare
                  model={model || undefined}
                  onModelChange={setModel}
                  span={span}
                  key={reload}
                  config={c}
                  show={show}
                  load={loadComparison}
                  latest={latest === undefined ? 0 : latest}
                />
              </Suspense>
            )}
            {page === 7 && (
              <section className="panel">
                <h2>{tr("通知渠道", "Notification channels")}</h2>
                {c.channels.map((x) => (
                  <article key={x.id} className="line">
                    <div>
                      <b>{x.name}</b>
                      <p>
                        {x.kind} · {tr("已绑定", "Linked monitors:")}{" "}
                        {
                          c.monitors.filter((m) => m.channels.includes(x.id))
                            .length
                        }
                        {tr(" 条监控", "")}
                      </p>
                      <small className="channel-rules">
                        {[
                          x.bot && tr("私聊查询", "Direct message queries"),
                          x.reportTime &&
                            tr(
                              `日报 ${x.reportTime}`,
                              `Daily report at ${x.reportTime}`,
                            ),
                          x.remindAfter &&
                            tr(
                              `持续提醒 ${x.remindAfter} / ${x.remindEvery} 分钟`,
                              `Remind after ${x.remindAfter} min, then every ${x.remindEvery} min`,
                            ),
                          x.aggregate && tr("聚合同类故障", "Grouped alerts"),
                          x.budgetWarning && tr("预算 80%", "80% of budget"),
                          x.budgetExhausted &&
                            tr("预算耗尽", "Budget exhausted"),
                          x.runsExhausted &&
                            tr("次数用尽", "Check quota exhausted"),
                          x.authFailed &&
                            tr("鉴权失败", "Authentication failed"),
                          x.latencyMS &&
                            tr(
                              `延迟 > ${x.latencyMS} ms`,
                              `Latency > ${x.latencyMS} ms`,
                            ),
                          x.startup && tr("启动通知", "Startup notification"),
                        ]
                          .filter(Boolean)
                          .map((label) => (
                            <span key={String(label)}>{label}</span>
                          ))}
                      </small>
                    </div>
                    <div className="actions">
                      <button
                        data-tip={tr(
                          `向「${x.name}」发送一条真实测试通知`,
                          `Send a real test notification to “${x.name}”`,
                        )}
                        disabled={busy}
                        onClick={() =>
                          act(
                            () => api("test/" + x.id, "POST"),
                            tr("测试通知已投递", "Test notification delivered"),
                          )
                        }
                      >
                        {tr("测试推送", "Send test")}
                      </button>
                      <button
                        data-tip={tr(
                          `编辑渠道「${x.name}」`,
                          `Edit channel “${x.name}”`,
                        )}
                        onClick={() => open("channels", x.id)}
                      >
                        {tr("编辑", "Edit")}
                      </button>
                    </div>
                  </article>
                ))}
                {!c.channels.length && (
                  <p className="empty">
                    {tr(
                      "还没有配置，点击右上角添加",
                      "No channels configured. Click Add channel in the top right.",
                    )}
                  </p>
                )}
              </section>
            )}
            {(page === 3 || page === 4 || current) && (
              <Tabs.Content asChild value={current ? "history" : "overview"}>
                <section className="panel">
                  <div className="line tw:flex-wrap">
                    <h2>
                      {page === 4
                        ? tr(
                            "同一道题 · 各站回答",
                            "Same question · Responses by provider",
                          )
                        : tr("检测历史", "Check history")}
                    </h2>
                    <select
                      aria-label={tr("题目版本", "Question version")}
                      data-tip={tr(
                        "仅筛选历史记录，不改变统计版本或实际账单。",
                        "Filter history without changing the metrics version or billing.",
                      )}
                      value={historyVersion}
                      onChange={(e) => setHistoryVersion(e.target.value)}
                    >
                      <option value={allVersions}>{tr("全部版本", "All versions")}</option>
                      {questionVersions.map((version) => (
                        <option key={version} value={version}>
                          V{version} · {version === currentVersion
                            ? tr("当前", "Current")
                            : tr("历史", "Legacy")}
                        </option>
                      ))}
                    </select>
                    {page !== 4 && (
                      <select
                        aria-label={tr("检测结果", "Check result")}
                        value={verdict}
                        onChange={(e) => setVerdict(e.target.value)}
                      >
                        <option value="">
                          {tr("全部结果", "All results")}
                        </option>
                        {Object.entries(verdicts).map(([v, label]) => (
                          <option key={v} value={v}>
                            {label}
                          </option>
                        ))}
                      </select>
                    )}
                    {(historyVersion === currentVersion || historyVersion === allVersions) && (
                      <button
                        data-tip={tr(
                          "仅暂停此列表的自动更新，不会暂停定时检测或计费。",
                          "Only freezes this list. Scheduled checks and billing continue.",
                        )}
                        aria-pressed={pausedHistory}
                        onClick={() => pauseHistory(!pausedHistory)}
                      >
                        {pending
                          ? tr("有新检测 · 恢复更新", "New checks · Resume")
                          : pausedHistory
                            ? tr("恢复更新", "Resume updates")
                            : tr("暂停更新", "Pause updates")}
                      </button>
                    )}
                    {page === 3 && (
                      <select
                        aria-label={tr(
                          "按监控项筛选检测历史",
                          "Filter check history by monitor",
                        )}
                        value={focus}
                        data-tip={tr(
                          "仅显示所选监控项的检测记录",
                          "Show only checks for the selected monitor",
                        )}
                        onChange={(e) => setFocus(e.target.value)}
                      >
                        <option value="">
                          {tr("全部监控", "All monitors")}
                        </option>
                        {c.monitors.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  {historyVersion !== currentVersion && historyVersion !== allVersions && (
                    <p>
                      {tr(
                        "旧题面记录按原判定保留，不参与 V3 质量统计。费用仍计入账单。",
                        "Legacy checks retain their original results and are excluded from V3 quality metrics. Their costs still count toward billing.",
                      )}
                    </p>
                  )}
                  {historyError ? (
                    <p role="alert" className="wrong">
                      {tr("历史记录加载失败：", "Failed to load history: ")}
                      {historyError}{" "}
                      <button
                        data-tip={tr(
                          "重新请求当前筛选条件的历史记录",
                          "Reload history with the current filters",
                        )}
                        onClick={() => retry((n) => n + 1)}
                      >
                        {tr("重试", "Retry")}
                      </button>
                    </p>
                  ) : !history ? (
                    <p>{tr("加载中…", "Loading…")}</p>
                  ) : page === 4 ? (
                    <Suspense fallback={<Loading />}>
                      <Matrix rows={combined} show={show} />
                    </Suspense>
                  ) : (
                    <Records
                      rows={combined}
                      show={show}
                      clear={
                        verdict || (page === 3 && focus) || historyVersion !== allVersions
                          ? () => {
                              setHistoryVersion(allVersions);
                              setVerdict("");
                              if (page === 3) setFocus("");
                            }
                          : undefined
                      }
                    />
                  )}
                  {history?.more && (
                    <button
                      data-tip={tr(
                        "加载当前筛选条件下更早的检测记录",
                        "Load older checks matching the current filters",
                      )}
                      disabled={busy}
                      onClick={() => act(older)}
                    >
                      {tr("加载更早记录", "Load older records")}
                    </button>
                  )}
                </section>
              </Tabs.Content>
            )}
            {(page === 5 || current) && (
              <Tabs.Content asChild value={current ? "events" : "overview"}>
                <section className="panel events">
                  <h2>
                    {current
                      ? tr(
                          "此监控的告警与投递 · 全站最近 200 条内",
                          "Alerts and deliveries for this monitor · From the latest 200 events sitewide",
                        )
                      : tr("最近 200 条事件", "Latest 200 events")}
                  </h2>
                  {visibleEvents.length === 0 && (
                    <p className="empty">
                      <CheckCircle2 /> {tr("暂无事件", "No events yet")}
                    </p>
                  )}
                  {visibleEvents.map((e, i) => (
                    <article key={i}>
                      <div className="line">
                        <b
                          className={
                            e.error ? "wrong" : e.channel ? "pass" : ""
                          }
                        >
                          {e.channel
                            ? e.channel +
                              (e.error
                                ? tr(" · 投递失败", " · Delivery failed")
                                : tr(" · 已送达", " · Delivered"))
                            : tr("状态变更", "Status change")}
                        </b>
                        <small>{date(e.at)}</small>
                      </div>
                      <pre>{e.message}</pre>
                      {e.error && <p className="wrong">{e.error}</p>}
                    </article>
                  ))}
                </section>
              </Tabs.Content>
            )}
            {page === 6 && buckets && (
              <>
                <Tabs.List
                  className="detail-tabs"
                  aria-label={tr("全站统计", "Sitewide statistics")}
                >
                  <Tabs.Trigger
                    value="overview"
                    data-tip={tr(
                      "查看全站用量、费用和监控明细",
                      "View sitewide usage, costs and monitor details",
                    )}
                  >
                    {tr("用量明细", "Usage details")}
                  </Tabs.Trigger>
                  <Tabs.Trigger
                    value="quality"
                    data-tip={tr(
                      "查看全站通过率、延迟分布、策略准确率和热力图",
                      "View sitewide pass rates, latency distribution, strategy accuracy and heatmaps",
                    )}
                  >
                    {tr("质量分析", "Quality analysis")}
                  </Tabs.Trigger>
                  <Tabs.Trigger
                    value="tokens"
                    data-tip={tr(
                      "查看全站输入、输出和推理 Token 趋势",
                      "View sitewide input, output and reasoning token trends",
                    )}
                  >
                    {tr("Token 分析", "Token analysis")}
                  </Tabs.Trigger>
                </Tabs.List>
                <Tabs.Content value="overview">
                  <Suspense fallback={<Loading />}>
                    <Usage span={span} buckets={buckets} config={c} />
                  </Suspense>
                </Tabs.Content>
                <Tabs.Content value="quality">
                  <Suspense fallback={<Loading />}>
                    <Analytics
                      span={span}
                      tab="overview"
                      buckets={buckets}
                      config={c}
                    />
                  </Suspense>
                </Tabs.Content>
                <Tabs.Content value="tokens">
                  <Suspense fallback={<Loading />}>
                    <Analytics
                      span={span}
                      tab="tokens"
                      buckets={buckets}
                      config={c}
                    />
                  </Suspense>
                </Tabs.Content>
              </>
            )}
          </main>
        </Tabs.Root>
        {selected && (
          <Detail
            r={selected}
            rows={
              page === 3 || (current && initialTab === "history")
                ? combined
                : undefined
            }
            show={show}
            close={() => show(undefined)}
            analyze={() => {
              show(undefined);
              analyze({ monitor: selected.monitor });
            }}
          />
        )}
        {contextView && (
          <Suspense fallback={<Loading />}>
            <Context
              monitor={contextView.monitor}
              onClose={() => analyze(undefined)}
            />
          </Suspense>
        )}
        {target && (
          <Suspense fallback={<Loading />}>
            <Diagnostics
              monitor={target}
              config={c}
              api={api}
              close={() => diagnose(undefined)}
              apply={async (variant, revision) => {
                if (revision !== c.revision) {
                  throw new Error(
                    tr(
                      "配置已更新，请重新诊断",
                      "Settings changed. Run a new diagnostic.",
                    ),
                  );
                }
                const group = c.connections.find(
                  (x) => x.id === target.connection,
                )!;
                const { duplicates } = monitorPlan(
                  c,
                  [group],
                  [target.model],
                  [variant.effort],
                  variant.protocol,
                  variant.stream,
                  target.id,
                );
                if (duplicates) {
                  throw new Error(
                    tr(
                      "此组合已有监控",
                      "A monitor already uses this combination.",
                    ),
                  );
                }
                await save({
                  ...c,
                  monitors: c.monitors.map((m) =>
                    m.id === target.id
                      ? {
                          ...m,
                          effort: variant.effort,
                          protocol:
                            m.protocol === "" &&
                            group.protocol === variant.protocol
                              ? ""
                              : variant.protocol,
                          stream:
                            m.stream === null && group.stream === variant.stream
                              ? null
                              : variant.stream,
                        }
                      : m,
                  ),
                });
              }}
            />
          </Suspense>
        )}
        {form && (
          <Editor
            {...form}
            usageKey={`${form.id && states[form.id]?.last?.id}:${c.forecastSamples}`}
            save={save}
            close={() => edit(undefined)}
          />
        )}
      </div>
    </CurrencyContext.Provider>
  );
}

async function start() {
  const root = createRoot(document.getElementById("root")!);
  try {
    const res = await fetch("./api/access", {
      headers: { "X-CandyWatch": "1" },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const access = await res.json();
    const preview =
      access?.readOnly === false &&
      new URLSearchParams(location.search).get("board") === "preview";
    if (access?.board === true || preview) {
      const { default: Board } = await import("./Board");
      root.render(
        <>
          <Tooltips />
          <Board preview={preview} />
        </>,
      );
      return;
    }
    if (access?.readOnly !== false)
      throw new Error(tr("访问模式无效", "Invalid access mode"));
    root.render(
      <>
        <Tooltips />
        <App />
      </>,
    );
  } catch (error) {
    root.render(
      <div className="login">
        <div className="message wrong" role="alert">
          {tr("无法确认访问模式：", "Could not determine access mode: ")}
          {String(error)}
          <button onClick={() => location.reload()}>
            {tr("重试", "Retry")}
          </button>
        </div>
      </div>,
    );
  }
}
void start();
