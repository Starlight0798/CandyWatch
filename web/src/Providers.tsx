import { Activity, useMemo, useState, type ReactNode } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowUpRight,
  ChevronRight,
  Copy,
  Ellipsis,
  ListPlus,
  Pencil,
  Plus,
} from "lucide-react";
import type {
  Bucket,
  Config,
  Connection,
  Monitor,
  Provider,
  Snapshot,
  State,
} from "./types";
import { t, english } from "./i18n";
import { scheduleLabel } from "./schedule";
import "./providers.css";

type Kind = "providers" | "connections" | "monitors";
type Props = {
  snapshot: Snapshot;
  buckets?: Bucket[];
  open: (
    kind: Kind,
    id?: string,
    parentId?: string,
    copyId?: string,
    batch?: boolean,
  ) => void;
  save: (c: Config) => Promise<void>;
  go: (page: number, id: string) => void;
  busy: boolean;
};

const levels = {
  providers: t("供应商", "provider"),
  connections: t("分组", "group"),
  monitors: t("监控", "monitor"),
};
const availability = t("可用率", "Availability");
const passRate = t("通过率", "Pass rate");
const latency = t("平均延迟", "Avg. latency");
const latencyTip = t(
  "所选时段全部检测的平均耗时",
  "Average duration of all checks in the selected period",
);
const noStats = t(
  "所选时段统计暂不可用",
  "Statistics for the selected period are temporarily unavailable",
);
const dailySpend = t("今日费用 / 预算", "Spent today / Budget");
const running = t("检测中", "Checking");
const monitorCount = (n: number) =>
  t(`${n} 项监控`, `${n} ${n === 1 ? "monitor" : "monitors"}`);
const streamMode = (stream: boolean) =>
  stream ? t("流式", "streaming") : t("非流式", "non-streaming");
const protocols = {
  chat: "Chat Completions",
  responses: "Responses",
  anthropic: "Anthropic",
  gemini: "Gemini",
};
const amount = (n: number) =>
  n.toLocaleString("en-US", { maximumSignificantDigits: 9 });

type Stats = { passed: number; judged: number; total: number; ms: number };
function statistics(buckets: Bucket[]) {
  const stats = new Map<string, Stats>();
  for (const b of buckets) {
    const sum = stats.get(b.monitor) ?? {
      passed: 0,
      judged: 0,
      total: 0,
      ms: 0,
    };
    const judged = b.pass + b.wrong + b.format;
    sum.passed += b.pass;
    sum.judged += judged;
    sum.total += judged + b.timeout + b.error + b.incomplete;
    sum.ms += b.ms;
    stats.set(b.monitor, sum);
  }
  return stats;
}

function Performance({
  stats,
  monitors,
}: {
  stats?: Map<string, Stats>;
  monitors: Monitor[];
}) {
  let passed = 0,
    judged = 0,
    total = 0,
    ms = 0;
  for (const m of monitors) {
    const s = stats?.get(m.id);
    if (s) {
      passed += s.passed;
      judged += s.judged;
      total += s.total;
      ms += s.ms;
    }
  }
  const percent = (n: number, d: number) =>
    d ? `${((100 * n) / d).toFixed(1)}%` : "—";
  return (
    <>
      <td
        className="pv-metric"
        data-tip={
          stats
            ? t(
                `所选时段完整响应 / 全部检测：${judged} / ${total}，超时、接口错误和不完整响应计为不可用`,
                `Complete responses / all checks in the selected period: ${judged} / ${total}. Timeouts, API errors and incomplete responses count as unavailable.`,
              )
            : noStats
        }
      >
        <span className="pv-label">{availability}</span>
        {percent(judged, total)}
      </td>
      <td
        className="pv-metric"
        data-tip={
          stats
            ? t(
                `所选时段通过 / 可判定：${passed} / ${judged}，可判定含通过、答错和格式错误`,
                `Passed / graded responses in the selected period: ${passed} / ${judged}. Graded responses include passes, wrong answers and format errors.`,
              )
            : noStats
        }
      >
        <span className="pv-label">{passRate}</span>
        {percent(passed, judged)}
      </td>
      <td className="pv-metric" data-tip={latencyTip}>
        <span className="pv-label">{latency}</span>
        {total ? `${Math.round(ms / total)} ms` : "—"}
      </td>
    </>
  );
}

type Ledger = Snapshot["ledgers"][string];
function Budget({
  ledger,
  item,
}: {
  ledger: Ledger;
  item: Provider | Connection | Monitor;
}) {
  const { dailyBudget: limit, budgetUnit } = item;
  const spent = budgetUnit === "CNY" ? ledger.spentCny : ledger.spent;
  const money = (n: number) => (budgetUnit === "CNY" ? "¥" : "$") + amount(n);
  const reset = new Date(ledger.resetAt * 1000).toLocaleString(
    t("zh-CN", "en-US"),
    { hourCycle: "h23" },
  );
  return (
    <td
      className="pv-budget"
      data-tip={t(
        `今日费用 / 每日预算（${budgetUnit}） · ${reset} 重置${ledger.unknown ? " · 存在费用未知的检测" : ""}`,
        `Spent today / daily budget (${budgetUnit}) · Resets at ${reset}${ledger.unknown ? " · Some checks have unknown costs" : ""}`,
      )}
    >
      <span className="pv-label">{dailySpend}</span>
      <span className={ledger.unknown ? "format" : undefined}>
        {ledger.unknown ? t("未知", "Unknown") : money(spent)}
      </span>{" "}
      <span className="pv-limit">
        / {limit === null ? t("不限", "Unlimited") : money(limit)}
      </span>
      {limit !== null && !ledger.unknown && (
        <span className="pv-track">
          <i
            className={spent >= limit ? "wrong" : undefined}
            style={{ width: `${Math.min(100, (spent / limit) * 100)}%` }}
          />
        </span>
      )}
    </td>
  );
}

export function blockedReason(reason: string) {
  if (!english || !reason) return reason;
  switch (reason) {
    case "检测次数已用完":
      return "Check limit reached";
    case "今日费用未知，已拦停":
      return "Checks blocked: today’s spend is unknown";
    case "已达每日预算":
      return "Daily budget reached";
    case "供应商已暂停":
      return "Provider paused";
    case "分组已暂停":
      return "Group paused";
    case "供应商今日费用未知，已拦停":
      return "Checks blocked: today’s provider spend is unknown";
    case "分组今日费用未知，已拦停":
      return "Checks blocked: today’s group spend is unknown";
    case "供应商已达每日预算":
      return "Provider daily budget reached";
    case "分组已达每日预算":
      return "Group daily budget reached";
    default:
      return reason;
  }
}

function health(s: State) {
  if (s.offline) return [t("不可用", "Unavailable"), "wrong"];
  if (s.quality) return [t("疑似降智", "Possible quality drop"), "format"];
  if (s.inputHigh) return [t("输入超限", "Input over limit"), "format"];
  if (!s.last) return [t("待检测", "Pending"), "neutral"];
  return s.last.status === "pass"
    ? [t("正常", "Healthy"), "pass"]
    : [t("观察中", "Watching"), "format"];
}

function Status({
  paused,
  blocked,
  state,
}: {
  paused: string;
  blocked: string;
  state?: State;
}) {
  const [label, tone] = paused
    ? [paused, "neutral"]
    : blocked
      ? [t("已拦停", "Blocked"), "format"]
      : state
        ? health(state)
        : [t("已启用", "Enabled"), "pass"];
  return (
    <td
      className="pv-status"
      data-tip={[label, state?.running && running, blocked]
        .filter(Boolean)
        .join(" · ")}
    >
      <span className={`pv-state ${tone}`}>{label}</span>
      {state?.running && <small>{running}</small>}
    </td>
  );
}

type RowProps = Pick<Props, "open" | "busy" | "go"> & {
  kind: Kind;
  item: Provider | Connection | Monitor;
  ledger: Ledger;
  paused: string;
  blocked: string;
  state?: State;
  stats?: Map<string, Stats>;
  monitors: Monitor[];
  info: ReactNode;
  toggle: (kind: Kind, id: string) => Promise<void>;
  children?: ReactNode;
};

function Row({
  kind,
  item,
  ledger,
  paused,
  blocked,
  state,
  stats,
  monitors,
  info,
  toggle,
  open,
  busy,
  go,
  children,
}: RowProps) {
  const [expanded, setExpanded] = useState(true);
  const { id, name, enabled } = item;
  const level = levels[kind];
  const target = t(`${level}「${name}」`, `${level} “${name}”`);
  const action = enabled
    ? t(`暂停${target}`, `Pause ${target}`)
    : t(`启用${target}`, `Enable ${target}`);
  const more = t(`${target}的更多操作`, `More actions for ${target}`);
  const leaf = kind === "monitors";
  const nameTip = leaf
    ? t(
        `查看${target}的趋势与历史记录`,
        `View trends and history for ${target}`,
      )
    : expanded
      ? t(`收起${target}`, `Collapse ${target}`)
      : t(`展开${target}`, `Expand ${target}`);
  const edit = {
    label: t(`编辑${level}`, `Edit ${level}`),
    tip: t(`编辑${target}`, `Edit ${target}`),
    icon: Pencil,
    run: () => open(kind, id),
  };
  const actions =
    "connection" in item
      ? [
          edit,
          {
            label: t("复制监控", "Duplicate monitor"),
            tip: t(`复制${target}`, `Duplicate ${target}`),
            icon: Copy,
            run: () => open("monitors", undefined, item.connection, id),
          },
          {
            label: t("趋势与历史记录", "Trends and history"),
            tip: nameTip,
            icon: ArrowUpRight,
            run: () => go(1, id),
          },
        ]
      : kind === "providers"
        ? [
            {
              label: t("添加分组", "Add group"),
              tip: t(`在${target}下添加分组`, `Add a group to ${target}`),
              icon: Plus,
              run: () => open("connections", undefined, id),
            },
            edit,
          ]
        : [
            {
              label: t("添加监控", "Add monitor"),
              tip: t(`在${target}下添加监控`, `Add a monitor to ${target}`),
              icon: Plus,
              run: () => open("monitors", undefined, id),
            },
            {
              label: t("批量创建监控", "Create monitors in bulk"),
              tip: t(
                `在${target}下批量创建监控`,
                `Create multiple monitors for ${target}`,
              ),
              icon: ListPlus,
              run: () => open("monitors", undefined, id, undefined, true),
            },
            edit,
          ];
  const [quick] = actions;
  return (
    <>
      <tr className={`pv-row pv-${kind}`}>
        <th scope="row" className="pv-identity">
          <button
            className="pv-name"
            aria-expanded={leaf ? undefined : expanded}
            data-tip={nameTip}
            onClick={() => (leaf ? go(1, id) : setExpanded(!expanded))}
          >
            {!leaf && <ChevronRight size={14} />}
            <span>{name}</span>
            {leaf && <ArrowUpRight size={13} />}
          </button>
          <div className="pv-info">{info}</div>
          {blocked && (!paused || !state) && (
            <div className="pv-reason format">{blocked}</div>
          )}
        </th>
        <Status paused={paused} blocked={blocked} state={state} />
        <Performance stats={stats} monitors={monitors} />
        <Budget ledger={ledger} item={item} />
        <td className="pv-tools">
          <button
            role="switch"
            aria-checked={enabled}
            aria-label={t(
              `${target}本级启用`,
              `Enable ${target} at this level`,
            )}
            data-tip={t(
              `${action} · 只修改本级开关，实际执行仍受各级开关和限额约束`,
              `${action} · Only this switch changes. Checks still depend on the switches and limits at every level.`,
            )}
            disabled={busy}
            onClick={() => toggle(kind, id)}
          >
            <span />
          </button>
          <button
            className="pv-quick"
            data-tip={quick.tip}
            aria-label={quick.tip}
            disabled={busy}
            onClick={quick.run}
          >
            <quick.icon size={15} />
          </button>
          <Menu.Root>
            <Menu.Trigger data-tip={more} aria-label={more} disabled={busy}>
              <Ellipsis size={17} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                className="dropdown-menu pv-menu"
                align="end"
                sideOffset={5}
                collisionPadding={8}
              >
                {actions.map(({ label, tip, icon: Icon, run }) => (
                  <Menu.Item
                    key={label}
                    data-tip={tip}
                    disabled={busy}
                    onSelect={run}
                  >
                    <Icon size={15} />
                    {label}
                  </Menu.Item>
                ))}
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </td>
      </tr>
      {!leaf && (
        <Activity mode={expanded ? "visible" : "hidden"}>{children}</Activity>
      )}
    </>
  );
}

export function Providers({ snapshot, buckets, open, save, go, busy }: Props) {
  const { config, states, ledgers } = snapshot;
  const stats = useMemo(
    () => (buckets === undefined ? undefined : statistics(buckets)),
    [buckets],
  );
  function toggle(kind: Kind, id: string) {
    return save({
      ...config,
      [kind]: config[kind].map((item) =>
        item.id === id ? { ...item, enabled: !item.enabled } : item,
      ),
    });
  }
  const common = { open, go, busy, stats, toggle };
  return (
    <div className="pv-tree">
      <div className="pv-summary">
        <span>
          {t("供应商", "Providers")} <b>{config.providers.length}</b>
        </span>
        <span>
          {t("分组", "Groups")} <b>{config.connections.length}</b>
        </span>
        <span>
          {t("监控", "Monitors")} <b>{config.monitors.length}</b>
        </span>
        <small
          data-tip={t(
            "可用率、通过率和平均延迟按所选时段的检测汇总，费用按今日累计",
            "Availability, pass rate and average latency cover the selected period. Costs are for today only.",
          )}
        >
          {t("所选时段表现", "Performance for the selected period")}
        </small>
      </div>
      <table
        className="pv-table"
        aria-label={t("供应商、分组与监控", "Providers, groups and monitors")}
      >
        <thead>
          <tr className="pv-row">
            <th scope="col">{t("名称 / 配置", "Name / Configuration")}</th>
            <th scope="col">{t("状态", "Status")}</th>
            <th
              scope="col"
              className="pv-metric"
              data-tip={t(
                "所选时段完整响应占全部检测的比例",
                "Percentage of checks that returned a complete response in the selected period",
              )}
            >
              {availability}
            </th>
            <th
              scope="col"
              className="pv-metric"
              data-tip={t(
                "所选时段通过占可判定响应的比例",
                "Percentage of graded responses that passed in the selected period",
              )}
            >
              {passRate}
            </th>
            <th scope="col" className="pv-metric" data-tip={latencyTip}>
              {latency}
            </th>
            <th scope="col" className="pv-budget">
              {dailySpend}
            </th>
            <th scope="col" className="pv-tools">
              {t("操作", "Actions")}
            </th>
          </tr>
        </thead>
        <tbody>
          {!config.providers.length && (
            <tr>
              <td className="pv-empty" colSpan={7}>
                <h2>{t("暂无供应商", "No providers yet")}</h2>
                <p>
                  {t(
                    "从上方添加供应商，再为其配置分组和监控。",
                    "Add a provider above, then set up its groups and monitors.",
                  )}
                </p>
              </td>
            </tr>
          )}
          {config.providers.map((p) => {
            const groups = config.connections.filter(
              (c) => c.provider === p.id,
            );
            const ids = new Set(groups.map((c) => c.id));
            const monitors = config.monitors.filter((m) =>
              ids.has(m.connection),
            );
            const provider = ledgers[p.id];
            return (
              <Row
                {...common}
                key={p.id}
                kind="providers"
                item={p}
                ledger={provider}
                paused={p.enabled ? "" : t("已暂停", "Paused")}
                blocked={blockedReason(provider.blocked)}
                monitors={monitors}
                info={
                  <>
                    <span>
                      {t(
                        `${groups.length} 个分组`,
                        `${groups.length} ${groups.length === 1 ? "group" : "groups"}`,
                      )}{" "}
                      · {monitorCount(monitors.length)}
                    </span>
                    <span
                      className="pv-rate"
                      data-tip={t(
                        "每 1 美元额度的实际人民币成本 = 实付金额 ÷ 到账额度",
                        "Actual cost in CNY per $1 of credit = amount paid ÷ credits received",
                      )}
                    >
                      {t("实付", "Paid")} ¥{amount(p.paid)} ·{" "}
                      {t("到账", "Received")} ${amount(p.credits)} ·{" "}
                      {t("折合", "Effective cost")} ¥
                      {amount(p.paid / p.credits)} / $1
                    </span>
                    {p.baseURL && (
                      <span>
                        {t("默认地址", "Default URL:")} {p.baseURL}
                      </span>
                    )}
                    {p.website && (
                      <span>
                        {t("官网", "Website:")} {p.website}
                      </span>
                    )}
                    {p.notes && <span>{p.notes}</span>}
                  </>
                }
              >
                {!groups.length && (
                  <tr>
                    <td className="pv-hint pv-connections" colSpan={7}>
                      {t(
                        "暂无分组，可通过供应商行的「添加分组」配置协议和密钥。",
                        "No groups yet. Select “Add group” on the provider row to set up the protocol and API key.",
                      )}
                    </td>
                  </tr>
                )}
                {groups.map((c) => {
                  const group = ledgers[c.id];
                  const items = monitors.filter((m) => m.connection === c.id);
                  const paused = !p.enabled
                    ? t("供应商暂停", "Provider paused")
                    : !c.enabled
                      ? t("分组暂停", "Group paused")
                      : "";
                  return (
                    <Row
                      {...common}
                      key={c.id}
                      kind="connections"
                      item={c}
                      ledger={group}
                      paused={paused}
                      blocked={[
                        provider.blocked &&
                          t(
                            `供应商：${provider.blocked}`,
                            blockedReason(provider.blocked),
                          ),
                        group.blocked &&
                          t(
                            `分组：${group.blocked}`,
                            blockedReason(group.blocked),
                          ),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      monitors={items}
                      info={
                        <>
                          <span>{monitorCount(items.length)}</span>
                          <span>{protocols[c.protocol]}</span>
                          <span
                            className="pv-stream"
                            data-tip={t(
                              "分组默认探测模式，监控可单独覆盖",
                              "Default check mode for this group. Individual monitors can override it.",
                            )}
                          >
                            {t("默认", "Default: ")}
                            {streamMode(c.stream)}
                          </span>
                          <span>
                            {t("倍率", "Multiplier")} ×{c.multiplier}
                          </span>
                          <span
                            className="pv-rate"
                            data-tip={`${t("分组倍率 × 实付金额 ÷ 到账额度", "Group multiplier × amount paid ÷ credits received")} = ${c.multiplier} × ¥${p.paid} ÷ $${p.credits}`}
                          >
                            {t("等效倍率", "Effective rate")} ×
                            {amount((c.multiplier * p.paid) / p.credits)}{" "}
                            {t("元/美元", "CNY/USD")}
                          </span>
                          {c.hasHeaders && (
                            <span>{t("自定义请求头", "Custom headers")}</span>
                          )}
                          {c.hasExtraBody && (
                            <span>
                              {t("额外请求体", "Extra request body fields")}
                            </span>
                          )}
                          <span>
                            {c.baseURL === ""
                              ? `${t("继承地址", "Inherited URL:")} ${p.baseURL}`
                              : `${t("分组地址", "Group URL:")} ${c.baseURL}`}
                          </span>
                        </>
                      }
                    >
                      {!items.length && (
                        <tr>
                          <td className="pv-hint pv-monitors" colSpan={7}>
                            {t(
                              "暂无监控，可在本组添加或批量创建监控。",
                              "No monitors yet. Add one monitor or create several in bulk for this group.",
                            )}
                          </td>
                        </tr>
                      )}
                      {items.map((m) => {
                        const s = states[m.id];
                        return (
                          <Row
                            {...common}
                            key={m.id}
                            kind="monitors"
                            item={m}
                            ledger={s}
                            state={s}
                            paused={m.enabled ? paused : t("已暂停", "Paused")}
                            blocked={blockedReason(s.blocked)}
                            monitors={[m]}
                            info={
                              <>
                                <span className="pv-model">{m.model}</span>
                                <span>
                                  {m.protocol === ""
                                    ? `${t("继承", "Inherited:")} ${protocols[c.protocol]}`
                                    : protocols[m.protocol]}
                                </span>
                                <span
                                  className="pv-stream"
                                  data-tip={
                                    m.stream === null
                                      ? t(
                                          "探测模式随分组设置变化",
                                          "Check mode follows the group setting",
                                        )
                                      : t(
                                          "此监控单独指定探测模式",
                                          "This monitor overrides the group’s check mode",
                                        )
                                  }
                                >
                                  {m.stream === null
                                    ? t("继承", "Inherited: ")
                                    : t("强制", "Override: ")}
                                  {streamMode(m.stream ?? c.stream)}
                                </span>
                                <span>
                                  {m.effort === ""
                                    ? t("默认推理", "Default reasoning effort")
                                    : `${t("推理", "Reasoning effort:")} ${m.effort}`}
                                </span>
                                <span>
                                  {scheduleLabel(m)}
                                </span>
                                {s.last && (
                                  <span>
                                    {t("最近", "Last check:")} {s.last.ms} ms
                                  </span>
                                )}
                              </>
                            }
                          />
                        );
                      })}
                    </Row>
                  );
                })}
              </Row>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
