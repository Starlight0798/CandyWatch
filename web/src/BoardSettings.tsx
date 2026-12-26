import { useEffect, useState } from "react";
import {
  Activity, ArrowUpRight, Eye, LockKeyhole, PanelsTopLeft, Save, ShieldCheck,
} from "lucide-react";
import { t } from "./i18n";
import type { Config } from "./types";
import "./board-settings.css";

const modes = {
  open: t("公开", "Open"),
  password: t("密码", "Password"),
  link: t("私密链接", "Secret link"),
};
const names = {
  showProvider: t("供应商", "Provider"),
  showGroup: t("分组", "Group"),
  showModel: t("模型", "Model"),
};
const costs = {
  tokens: t("Token 用量", "Token usage"),
  multiplier: t("分组倍率", "Group multiplier"),
  price: t("价格", "Price"),
};
const contextOptions = {
  contextHeatmap: {
    label: t("逐次输入差值（热力图）", "Per-check input deltas (heatmap)"),
    requires: ["timeline"],
    hint: t("仅需开启时间轴。公开每次检测的输入 Token 数与估算基线之差，不公开基线。", "Requires only the timeline. Shares each check’s input token count minus the estimated baseline, not the baseline itself."),
  },
  contextPatterns: {
    label: t("上下文模式分布", "Context pattern distribution"),
    requires: ["tokens"],
    hint: t("公开每条线路的差值模式和样本数。需开启 Token 用量。", "Shares the delta pattern and sample count for each route. Requires token usage."),
  },
  contextCost: {
    label: t("上下文费用差额", "Context cost impact"),
    requires: ["price", "multiplier"],
    hint: t("按线路公开相对未缓存基线的人民币费用差额。需开启价格和分组倍率。", "Shares cost differences in CNY per route against an uncached baseline. Requires price and group multiplier."),
  },
} as const;
const nameKeys = Object.keys(names) as (keyof typeof names)[];
const costKeys = Object.keys(costs) as (keyof typeof costs)[];
const contextKeys = Object.keys(contextOptions) as (keyof typeof contextOptions)[];
const flags = [
  ...nameKeys, ...costKeys, ...contextKeys, "endToEnd", "details", "timeline", "filters",
] as const;
const periods = [1, 7, 30] as const;
const nameLimit = 80;
const descriptionLimit = 300;
const linkBytes = 32;
const minPasswordBytes = 12;
const maxPasswordBytes = 128;

type Route = { id: string; alias: string };
type Settings = Record<(typeof flags)[number], boolean> & {
  revision: string;
  enabled: boolean;
  mode: keyof typeof modes;
  title: string;
  description: string;
  days: (typeof periods)[number];
  routes: Route[];
  hasCode: boolean;
};

async function request(init: RequestInit): Promise<Settings> {
  const response = await fetch("./api/board/settings", {
    ...init,
    cache: "no-store",
    headers: { "X-CandyWatch": "1", "Content-Type": "application/json" },
  });
  if (response.status === 409) throw new Error(t("设置已更新，请重新加载。", "Settings changed. Reload before saving."));
  if (response.status === 400) throw new Error(t("请检查访问码、线路和别名。", "Check the access code, routes and aliases."));
  if (!response.ok) throw new Error(t(`看板设置请求失败（${response.status}）。`, `Board settings request failed (${response.status}).`));
  const data: Settings = await response.json();
  if (
    !data || typeof data.revision !== "string" ||
    typeof data.mode !== "string" || !Object.hasOwn(modes, data.mode) ||
    typeof data.title !== "string" || typeof data.description !== "string" ||
    !periods.includes(data.days) ||
    typeof data.enabled !== "boolean" || typeof data.hasCode !== "boolean" ||
    flags.some((key) => typeof data[key] !== "boolean") ||
    contextKeys.some((key) => data[key] && !contextOptions[key].requires.every((flag) => data[flag])) ||
    (data.details && !data.timeline) || !Array.isArray(data.routes) ||
    data.routes.some((r) => !r || typeof r.id !== "string" || typeof r.alias !== "string") ||
    new Set(data.routes.map((r) => r.id)).size !== data.routes.length
  ) throw new Error(t("看板设置响应无效。", "Invalid board settings response."));
  return data;
}

function textError(value: string, limit: number) {
  if (/\p{Cc}/u.test(value)) return t("不能包含控制字符或换行。", "Remove control characters and line breaks.");
  if (Array.from(value.trim()).length > limit) return t(`最多 ${limit} 个字符。`, `Use at most ${limit} characters.`);
  return "";
}

function focusResult(el: HTMLDivElement | null) {
  el?.focus();
  el?.scrollIntoView({ block: "center" });
}

function Fragment({ value }: { value: string }) {
  const [notice, setNotice] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(t("片段已复制。", "Fragment copied."));
    } catch {
      setNotice(t("无法访问剪贴板，请手动复制片段。", "Clipboard unavailable. Copy the fragment manually."));
    }
  }
  return (
    <div className="bs-fragment" ref={focusResult} tabIndex={-1}>
      <strong>{t("链接已保存，请立即复制", "Link saved. Copy the fragment now.")}</strong>
      <p>{t(
        "将片段接在公开网站域名后，替换原路径。离开后需轮换密钥才能获取新片段。",
        "Replace the path of the public site with this fragment. Once you leave, rotate the key to get a new fragment.",
      )}</p>
      <code dir="ltr">{value}</code>
      <div className="line">
        <button type="button" onClick={copy}>{t("复制片段", "Copy fragment")}</button>
        <small role="status">{notice}</small>
      </div>
    </div>
  );
}

export default function BoardSettings({ config }: { config: Config }) {
  const [initial, setInitial] = useState<Settings>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    request({ method: "GET", signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setInitial(data); },
      (err) => { if (!controller.signal.aborted) setError(String(err)); },
    );
    return () => controller.abort();
  }, [version]);

  function reload() {
    setInitial(undefined);
    setError("");
    setVersion((v) => v + 1);
  }
  if (error) return (
    <div className="panel line">
      <p className="error" role="alert">{error}</p>
      <button onClick={reload}>{t("重试", "Retry")}</button>
    </div>
  );
  if (!initial) return <p role="status">{t("正在加载看板设置…", "Loading board settings…")}</p>;
  return <BoardForm initial={initial} config={config} reload={reload} />;
}

function RouteDisplay({ draft, change }: {
  draft: Settings;
  change: (patch: Partial<Settings>) => void;
}) {
  return (
    <section className="panel bs-card">
      <h2><Activity size={18} />{t("线路与时间轴", "Routes & timelines")}</h2>
      <p>{t("每条公开线路占一行，显示当前状态和所选时段的指标。正确率等指标仅统计 V3。", "Each shared route shows its current status and metrics for the selected period in one row. Accuracy and other metrics use V3 only.")}</p>
      <label className="bs-check bs-note">
        <input type="checkbox" checked={draft.timeline} onChange={(e) => change(e.target.checked
          ? { timeline: true } : { timeline: false, details: false })} />
        <span>
          <strong>{t("显示线路时间轴", "Show route timelines")}</strong>
          <small>{t("公开 V1、V2、V3 每次检测的版本、时间、结果和耗时，标记版本切换。关闭时也会关闭详情和逐次输入差值。", "Share each V1, V2 and V3 check’s version, time, result and latency, with version changes marked. Turning this off also disables details and per-check input deltas.")}</small>
        </span>
      </label>
      <label className="bs-check bs-note">
        <input type="checkbox" checked={draft.details} disabled={!draft.timeline}
          onChange={(e) => change({ details: e.target.checked })} />
        <span>
          <strong>{t("时间轴详情", "Timeline details")}</strong>
          <small>{t("仅公开已校验的 V3 题目、参考答案和模型的数字答案。需开启时间轴。", "Share only verified V3 questions, expected answers and numeric model answers. Requires timelines.")}</small>
        </span>
      </label>
      <label className="bs-check bs-note">
        <input type="checkbox" checked={draft.endToEnd} onChange={(e) => change({ endToEnd: e.target.checked })} />
        <span>
          <strong>{t("端到端答对率", "End-to-end accuracy")}</strong>
          <small>{t("严格通过次数 ÷ 全部请求次数，含错误、超时和不完整响应。仅使用已公开的计数。", "Strict passes divided by all requests, including errors, timeouts and incomplete responses. Uses only counts already shared.")}</small>
        </span>
      </label>
      <label className="bs-check bs-note">
        <input type="checkbox" checked={draft.filters} onChange={(e) => change({ filters: e.target.checked })} />
        <span>
          <strong>{t("访客筛选器", "Visitor filters")}</strong>
          <small>{t("访客可按已公开的模型或供应商筛选线路。关闭筛选器不会隐藏这些名称。", "Visitors can filter routes by shared model or provider. Turning filters off leaves shared names visible.")}</small>
        </span>
      </label>
    </section>
  );
}

function BoardForm({ initial, config, reload }: {
  initial: Settings;
  config: Config;
  reload: () => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [code, setCode] = useState("");
  const [fragment, setFragment] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const keepCode = saved.mode === draft.mode && saved.hasCode;
  const needsLink = draft.mode === "link" && !keepCode && !code;
  const needsRoute = draft.enabled && draft.routes.length === 0;
  const dirty = code !== "" || JSON.stringify(draft) !== JSON.stringify(saved);
  const passwordBytes = new TextEncoder().encode(code).length;
  const passwordRange = `${minPasswordBytes}–${maxPasswordBytes}`;
  const passwordError = code !== code.trim()
    ? t("密码首尾不能有空白。", "Remove leading or trailing spaces.")
    : code && (passwordBytes < minPasswordBytes || passwordBytes > maxPasswordBytes)
      ? t(`密码需为 ${passwordRange} 字节。`, `Use ${passwordRange} bytes for the password.`)
      : "";
  const groups = new Map(config.connections.map((g) => [g.id, g]));
  const providers = new Map(config.providers.map((p) => [p.id, p.name]));
  const monitorIds = new Set(config.monitors.map((m) => m.id));
  const missing = draft.routes.filter((r) => !monitorIds.has(r.id));
  const blocker = missing.length ? t("请处理缺失的监控项", "Resolve missing monitors")
    : needsLink ? t("请先生成密钥", "Generate a key first")
    : needsRoute ? t("启用前请至少选择一条线路", "Select a monitor to enable sharing")
    : "";
  const blocked = saving || !!blocker;
  const selected = new Map(draft.routes.map((r, index) => [r.id, { ...r, index }]));
  const aliasCounts = new Map<string, number>();
  for (const { alias } of draft.routes) {
    const name = alias.trim();
    if (name) aliasCounts.set(name, (aliasCounts.get(name) ?? 0) + 1);
  }

  function change(patch: Partial<Settings>) {
    const next = { ...draft, ...patch };
    for (const key of contextKeys) {
      if (contextOptions[key].requires.some((flag) => patch[flag] === false)) next[key] = false;
    }
    setDraft(next);
    setSuccess(false);
    setError("");
  }
  function remove(id: string) {
    change({ routes: draft.routes.filter((r) => r.id !== id) });
  }
  function generate() {
    const bytes = crypto.getRandomValues(new Uint8Array(linkBytes));
    setCode(Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
    setFragment("");
    setError("");
    setSuccess(false);
  }
  function status() {
    if (saving) return t("正在保存…", "Saving…");
    if (error) return t("保存失败", "Save failed");
    if (dirty) return t("有未保存的修改", "Unsaved changes");
    if (success) return t("已保存", "Saved");
    return t("没有未保存的修改", "No unsaved changes");
  }
  async function save() {
    if (blocked || !dirty) return;
    setSaving(true);
    setError("");
    setSuccess(false);
    try {
      const updated = await request({
        method: "PUT",
        body: JSON.stringify({
          revision: saved.revision,
          enabled: draft.enabled,
          mode: draft.mode,
          title: draft.title.trim(),
          description: draft.description.trim(),
          days: draft.days,
          ...Object.fromEntries(flags.map((key) => [key, draft[key]])),
          routes: draft.routes.map(({ id, alias }) => ({ id, alias: alias.trim() })),
          code: draft.mode === "open" ? "" : code,
        }),
      });
      setSaved(updated);
      setDraft(updated);
      if (updated.mode === "link" && updated.hasCode && code) setFragment(`/#share=${code}`);
      setCode("");
      setSuccess(true);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="bs-root" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <fieldset disabled={saving}>
        <section className="panel bs-card">
          <div className="line">
            <h2><LockKeyhole size={18} />{t("访问权限", "Access")}</h2>
            <label className="bs-check">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
              {t("启用公开看板", "Enable public board")}
            </label>
          </div>
          <div className="bs-note line">
            <strong className={saved.enabled ? "pass" : "neutral"}>
              {saved.enabled ? t(`已启用 · ${modes[saved.mode]}`, `Live · ${modes[saved.mode]}`) : t("当前已停用", "Currently disabled")}
            </strong>
            {saved.enabled && (
              <a href={new URL("/", window.location.origin).href} target="_blank" rel="noopener noreferrer">
                {t("打开公开页面", "Open public page")}<ArrowUpRight size={15} />
              </a>
            )}
          </div>
          <div className="bs-modes" role="radiogroup" aria-label={t("访问方式", "Access mode")}>
            {(Object.keys(modes) as Settings["mode"][]).map((mode) => (
              <label key={mode}>
                <input type="radio" name="mode" checked={draft.mode === mode} onChange={() => {
                  setCode("");
                  setFragment("");
                  change({ mode });
                }} />
                {modes[mode]}
              </label>
            ))}
          </div>
          {draft.mode === "open" && (
            <p className="bs-warning">{t(
              "启用后，任何能访问公开地址的人都能查看看板，无需验证。",
              "Once enabled, anyone who can reach the public address can view the board without signing in.",
            )}</p>
          )}
          {draft.mode === "password" && (
            <label className="bs-field">
              {t("看板密码", "Board password")}
              <input type="password" autoComplete="new-password" value={code} required={!keepCode}
                ref={(el) => { el?.setCustomValidity(passwordError); }}
                onChange={(e) => { setCode(e.target.value); setSuccess(false); setError(""); }} />
              <small>
                {t(`当前 ${passwordBytes} 字节，需 ${passwordRange} 字节（UTF-8）。`, `${passwordBytes} bytes · ${passwordRange} UTF-8 bytes required. `)}
                {keepCode ? t("留空保留现有密码。", "Leave blank to keep the current password.") : t("请设置独立密码。", "Set a separate password.")}
              </small>
            </label>
          )}
          {draft.mode === "link" && (
            <div>
              <p>{t("持有链接即可访问。保存后复制 /#share=… 片段，接在公开网站域名后。", "Anyone with the link can enter. After saving, append the /#share=… fragment to the public site’s domain.")}</p>
              {keepCode && (
                <p>{t(
                  "原密钥无法读回。可保留现有链接，或轮换密钥并保存，旧链接随即失效。",
                  "Stored keys cannot be retrieved. Keep the existing link or rotate and save to invalidate it.",
                )}</p>
              )}
              {code ? <strong role="status">{t("新密钥已生成，保存后显示片段。", "New key generated. Save to reveal the fragment.")}</strong> : (
                <button type="button" onClick={generate}>{keepCode ? t("轮换密钥", "Rotate key") : t("生成密钥", "Generate key")}</button>
              )}
            </div>
          )}
        </section>

        <section className="panel bs-card">
          <h2><PanelsTopLeft size={18} />{t("看板内容", "Board content")}</h2>
          <label className="bs-field">
            {t("标题", "Title")} · {Array.from(draft.title.trim()).length}/{nameLimit}
            <input
              required
              value={draft.title}
              ref={(el) => {
                el?.setCustomValidity(draft.title.trim()
                  ? textError(draft.title, nameLimit)
                  : t("请填写标题。", "Enter a title."));
              }}
              onChange={(e) => change({ title: e.target.value })}
            />
          </label>
          <label className="bs-field">
            {t("简介", "Description")} · {Array.from(draft.description.trim()).length}/{descriptionLimit}
            <textarea rows={3} value={draft.description} ref={(el) => { el?.setCustomValidity(textError(draft.description, descriptionLimit)); }}
              onChange={(e) => change({ description: e.target.value })} />
          </label>
          <label className="bs-field">
            {t("最长公开时段", "Maximum public time window")}
            <select value={draft.days} onChange={(e) => change({ days: periods[e.target.selectedIndex] })}>
              {periods.map((d) => <option key={d} value={d}>{d} {t("天", d === 1 ? "day" : "days")}</option>)}
            </select>
          </label>
        </section>

        <div className="bs-wide bs-editor">
          <RouteDisplay draft={draft} change={change} />
          <section className="panel bs-card">
            <h2><ShieldCheck size={18} />{t("隐私设置", "Privacy")}</h2>
            <p>{t(
              "勾选的字段将对所有公开线路的访客可见。",
              "Selected fields are public for all shared routes.",
            )}</p>
            <div className="bs-group">
              <strong>{t("线路名称", "Route identity")}</strong>
              <div className="bs-flags">
                {nameKeys.map((key) => (
                  <label className="bs-check" key={key}>
                    <input type="checkbox" checked={draft[key]} onChange={(e) => change({ [key]: e.target.checked })} />
                    {names[key]}
                  </label>
                ))}
              </div>
              <small>{t("如需匿名，请隐藏三个名称，并检查公开别名。", "For anonymity, hide all three names and review public aliases.")}</small>
            </div>
            <div className="bs-group">
              <strong>{t("用量与成本", "Usage & costs")}</strong>
              <div className="bs-flags">
                {costKeys.map((key) => (
                  <label className="bs-check" key={key}>
                    <input type="checkbox" checked={draft[key]} onChange={(e) => change({ [key]: e.target.checked })} />
                    {costs[key]}
                  </label>
                ))}
              </div>
              <small>{t("价格和倍率可能暴露上游成本。Token 用量随时间轴展示。", "Prices and multipliers can reveal supplier costs. Token usage appears in the timeline.")}</small>
            </div>
          </section>
          <section className="panel bs-card bs-wide">
            <div className="line">
              <h2>{t("上下文差值", "Context differences")}</h2>
              <small>{t("关闭所需字段会同步关闭对应的分享项。", "Turning off a required field also turns off the corresponding sharing options.")}</small>
            </div>
            <div className="bs-context">
              {contextKeys.map((key) => {
                const { label, requires, hint } = contextOptions[key];
                return (
                  <label className="bs-check bs-note" key={key}>
                    <input type="checkbox" checked={draft[key]} disabled={!requires.every((flag) => draft[flag])}
                      onChange={(e) => change({ [key]: e.target.checked })} />
                    <span>
                      <strong>{label}</strong>
                      <small>{hint}</small>
                      {key === "contextHeatmap" && (
                        <small className="bs-warning">{t(
                          "即使不公开 Token 用量，访客也可能通过差值推测输入 Token 数。",
                          "Even with token usage hidden, visitors may infer input token counts from the deltas.",
                        )}</small>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        </div>

        <section className="panel bs-card bs-wide">
          <div className="line">
            <h2>{t("分享监控项", "Shared monitors")}</h2>
            <strong>{selected.size} / {config.monitors.length} {t("已选", "selected")}</strong>
          </div>
          <p>{t(
            "新增监控默认私有。留空时用已公开的服务商和分组作标题；两者都隐藏时用公开模型，全部隐藏时仅显示序号。别名须唯一，最多 80 个字符，不会隐藏已勾选的名称。",
            "New monitors start private. Blank titles use the shared provider and group, then the public model, or just a number if all are hidden. Aliases must be unique (80 characters max) and do not hide enabled fields.",
          )}</p>
          {missing.map(({ id }) => (
            <div className="line" key={id}>
              <span className="error">{t("找不到监控项：", "Missing monitor: ")}{id}</span>
              <button type="button" onClick={() => remove(id)}>{t("移除", "Remove")}</button>
            </div>
          ))}
          {!config.monitors.length && <p>{t("暂无监控项。", "No monitors configured.")}</p>}
          {config.monitors.map((monitor) => {
            const { id, name, model } = monitor;
            const group = groups.get(monitor.connection);
            const provider = group && providers.get(group.provider);
            if (!group || provider === undefined) {
              throw new Error(t(
                `监控「${name}」缺少分组或供应商。`,
                `Missing group or provider for “${name}”.`,
              ));
            }
            const route = selected.get(id);
            const alias = route?.alias.trim();
            const visible: string[] = [];
            if (alias) visible.push(alias);
            if (draft.showProvider) visible.push(provider);
            if (draft.showGroup) visible.push(group.name);
            if (draft.showModel) visible.push(model);
            if (route && !visible.length) visible.push(`#${route.index + 1}`);
            return (
              <div className="bs-monitor" key={id}>
                <label className="bs-check">
                  <input
                    type="checkbox"
                    checked={!!route}
                    onChange={(e) => e.target.checked
                      ? change({ routes: [...draft.routes, { id, alias: "" }] })
                      : remove(id)}
                  />
                  <span>
                    <strong>{name}</strong>
                    <small>{names.showProvider}: {provider} · {names.showGroup}: {group.name} · {names.showModel}: {model}</small>
                  </span>
                </label>
                {route ? (
                  <div className="bs-field">
                    <input
                      value={route.alias}
                      aria-label={t(`${name} 的公开别名`, `Public alias for ${name}`)}
                      placeholder={t("公开别名（可选）", "Public alias (optional)")}
                      ref={(el) => {
                        el?.setCustomValidity(alias && aliasCounts.get(alias) !== 1
                          ? t("别名重复，请换一个。", "Choose a unique alias.")
                          : textError(route.alias, nameLimit));
                      }}
                      onChange={(e) => change({
                        routes: draft.routes.map((r) => r.id === id ? { id, alias: e.target.value } : r),
                      })}
                    />
                    <small className="bs-visible">{t("访客可见名称：", "Visible names: ")}{visible.join(" · ")}</small>
                  </div>
                ) : <small>{t("私有", "Private")}</small>}
              </div>
            );
          })}
        </section>
      </fieldset>
      {fragment && <Fragment key={fragment} value={fragment} />}
      {error && (
        <div className="panel line" ref={focusResult} tabIndex={-1}>
          <p role="alert" className="error">{error}</p>
          <button type="button" onClick={reload}>{t("放弃修改并重新加载", "Discard changes and reload")}</button>
        </div>
      )}
      <div className="panel line bs-bar">
        <div role="status" className="bs-status" data-state={error ? "error" : saving ? "saving" : dirty ? "dirty" : "saved"}>
          <strong>{status()}</strong>
          <small>{blocker ? blocker : dirty
            ? t("预览仅显示上次保存的内容。", "Preview shows the last saved version.")
            : t("仅管理员可预览，停用时也可查看。", "Admin preview works even when sharing is off.")}</small>
        </div>
        <div className="bs-buttons">
          <a href="?board=preview" target="_blank" rel="noopener noreferrer">
            <Eye size={16} />{t("预览已保存内容", "Preview saved version")}
          </a>
          <button type="submit" className="primary" disabled={blocked || !dirty}>
            <Save size={16} />{saving ? t("正在保存…", "Saving…") : t("保存设置", "Save settings")}
          </button>
        </div>
      </div>
    </form>
  );
}
