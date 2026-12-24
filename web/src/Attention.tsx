import { useId, useState } from "react";
import { ChevronDown, RotateCw, TriangleAlert } from "lucide-react";
import { english, t } from "./i18n";
import { blockedReason } from "./Providers";
import { labels } from "./timelineShared";
import { healthHint, verdictHelp } from "./CheckInfo";
import type { Monitor, Run, Snapshot, State } from "./types";
import "./attention.css";

const previewSize = 2;
const checkTime = new Intl.DateTimeFormat(t("zh-CN", "en-US"), {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function issue(m: Monitor, s: State) {
  if (!m.enabled || s.blocked.endsWith("已暂停")) return;

  // Keep the overview's health priority, but retain concurrent alerts.
  const alerts: [number, string][] = [];
  const active = Object.entries(s.incidents ?? {}).filter(
    ([, item]) => !item.Until || item.Until * 1000 > Date.now(),
  );
  const has = (prefix: string) =>
    active.some(([key]) => key.startsWith(prefix));
  if (has("auth:"))
    alerts.push([0, t("API 鉴权失败", "API authentication failed")]);
  if (s.offline) alerts.push([0, t("接口不可用", "Unavailable")]);
  if (s.quality) alerts.push([1, t("疑似降智", "Possible quality drop")]);
  if (s.inputHigh) alerts.push([2, t("输入 Token 超限", "Input over limit")]);
  if (s.peerHigh) alerts.push([2, t("同轮输入偏高", "High input vs. peers")]);
  if (s.driftHigh)
    alerts.push([2, t("输入偏离历史基线", "Input drift from baseline")]);
  if (has("slow:")) alerts.push([2, t("响应延迟异常", "High latency")]);
  if (has("warn"))
    alerts.push([3, t("每日预算已用 ≥ 80%", "Daily budget ≥ 80% used")]);
  if (s.blocked && !s.running) alerts.push([3, blockedReason(s.blocked)]);
  if (!alerts.length) {
    if (!s.last || s.last.status === "pass") return;
    alerts.push([4, t("观察中", "Under observation")]);
  }
  const reasons = alerts.map(([, reason]) => reason);
  const earliest = active
    .map(([, item]) => item)
    .sort((a, b) => a.Since - b.Since)[0];
  if (earliest?.Since) {
    const at = checkTime.format(earliest.Since * 1000);
    reasons.push(t(`最早告警 ${at}`, `First alert ${at}`));
    if (!english && earliest.Reason) reasons.push(earliest.Reason);
  }
  if (s.slowed) reasons.push(t("已自动降频", "Auto backoff"));
  return { m, s, priority: alerts[0][0], reasons };
}

export function Attention({
  snapshot,
  openMonitor,
  history,
  compare,
  show,
  run,
  busy,
}: {
  snapshot: Snapshot;
  openMonitor: (id: string) => void;
  history: (id: string) => void;
  compare: (model: string) => void;
  show: (r: Run) => void;
  run: (id: string) => void;
  busy: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [all, setAll] = useState(false);
  const listId = useId();
  const { config, states } = snapshot;
  const providers = new Map(config.providers.map((p) => [p.id, p]));
  const groups = new Map(config.connections.map((g) => [g.id, g]));
  const models = new Map<string, number>();
  const issues = config.monitors.flatMap((m) => {
    models.set(m.model, (models.get(m.model) ?? 0) + 1);
    const group = groups.get(m.connection);
    const provider = group && providers.get(group.provider);
    if (group?.enabled === false || provider?.enabled === false) return [];
    const item = issue(m, states[m.id]);
    if (!item) return [];
    const path = [provider?.name, group?.name, m.model]
      .filter(Boolean)
      .join(" / ");
    return [{ ...item, path }];
  });
  if (!issues.length) return null;
  issues.sort((a, b) => a.priority - b.priority);
  const visible = all ? issues : issues.slice(0, previewSize);

  return (
    <section
      className="attention"
      aria-label={t("需要处理", "Needs attention")}
    >
      <div className="attention-head">
        <h2>
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={() => setCollapsed(!collapsed)}
          >
            <TriangleAlert
              size={16}
              className={issues[0].priority < 2 ? "wrong" : "format"}
            />
            {t("需要处理", "Needs attention")} · {issues.length}
            <ChevronDown size={15} />
          </button>
        </h2>
        {!collapsed && issues.length > previewSize && (
          <button
            type="button"
            aria-controls={listId}
            onClick={() => setAll(!all)}
          >
            {all
              ? t(`仅看前 ${previewSize} 项`, `Show top ${previewSize}`)
              : t("全部异常", "View all")}
          </button>
        )}
      </div>
      <ul id={listId} hidden={collapsed}>
        {visible.map(({ m, s, priority, reasons, path }) => {
          const { last } = s;
          const unique = models.get(m.model) === 1;
          return (
            <li key={m.id}>
              <div className="attention-info">
                <div className="attention-title">
                  <button
                    type="button"
                    data-explain
                    data-tip={healthHint(m, s)}
                    className={priority < 2 ? "wrong" : "format"}
                  >
                    {reasons[0]}
                  </button>
                  <strong data-tip={m.name}>{m.name}</strong>
                  <small data-tip={path}>{path}</small>
                </div>
                {reasons.length > 1 && (
                  <small>{reasons.slice(1).join(" · ")}</small>
                )}
                <div className="attention-latest">
                  {last ? (
                    <button
                      type="button"
                      onClick={() => show(last)}
                      data-tip={[
                        verdictHelp[last.status],
                        last.error,
                        t("查看检测详情", "Inspect this check"),
                      ]
                        .filter(Boolean)
                        .join("\n")}
                    >
                      {t("查看最近检测", "View latest check")}
                      <b className={last.status}>{labels[last.status]}</b>
                      {last.http >= 400 && `HTTP ${last.http}`}
                      <span>
                        {checkTime.format(last.at * 1000)} · {last.ms} ms
                      </span>
                    </button>
                  ) : (
                    <small>{t("暂无检测记录", "No checks yet")}</small>
                  )}
                  {s.queued
                    ? t("预算队列中", "In budget queue")
                    : s.running && t("检测中", "Checking")}
                </div>
              </div>
              <div
                className="attention-actions"
                role="group"
                aria-label={m.name}
              >
                <button type="button" onClick={() => openMonitor(m.id)}>
                  {t("监控详情", "Monitor details")}
                </button>
                <button type="button" onClick={() => history(m.id)}>
                  {t("异常历史", "Incident history")}
                </button>
                <button
                  type="button"
                  disabled={unique}
                  data-tip={
                    unique
                      ? t(
                          "暂无其他同模型监控",
                          "No other monitor uses this model",
                        )
                      : undefined
                  }
                  onClick={() => compare(m.model)}
                >
                  {t("同模型对比", "Compare model")}
                </button>
                <button
                  type="button"
                  disabled={busy || s.running || s.queued || !!s.blocked}
                  data-tip={blockedReason(s.blocked) || undefined}
                  onClick={() => {
                    if (
                      window.confirm(
                        t(
                          `立即复测「${m.name}」(${m.model})？将真实调用模型 API，可能产生费用。`,
                          `Retest “${m.name}” (${m.model}) now? This makes a real model API call and may incur charges.`,
                        ),
                      )
                    )
                      run(m.id);
                  }}
                >
                  <RotateCw size={13} />
                  {t("立即复测", "Retest now")}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
