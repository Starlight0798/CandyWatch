import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Check,
  CircleAlert,
  Pencil,
  Plus,
  Search,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import { t, english } from "./i18n";
import { matchPrice } from "./pricing";
import type { Config, Monitor, Price } from "./types";
import "./editor.css";
import "./prices.css";

type Props = {
  config: Config;
  save: (config: Config) => Promise<boolean>;
};

const maxTokenPrice = 1_000_000_000;
const rates = [
  ["input", t("输入", "Input")],
  ["output", t("输出", "Output")],
  ["cached", t("缓存读取", "Cache read")],
] as const;
const unit = t("美元 / 百万 Tokens", "USD per million tokens");
const sameAsInput = t("同输入", "Same as input");
const manual = t("指定", "Manual");
const auto = t("自动", "Auto");
const separator = t("、", ", ");
const rateTip = (label: string) =>
  t(
    `每百万${label} Tokens 的美元单价`,
    `USD per million ${label.toLowerCase()} tokens`,
  );

function displaySource(price: Price) {
  const url = "https://mdkj.lol/model-plaza?embedded=1";
  if (price.id === "claude-haiku-5-5" && price.source === `${url}（首档 ≤100K）`)
    return t(price.source, `${url} (first tier ≤100K)`);
  return price.source;
}

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // HTTP 上可能只有 getRandomValues 可用，按 UUID v4 设置版本与变体位。
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(
    bytes,
    (b, i) =>
      ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0"),
  ).join("");
}

function PriceEditor({
  config,
  save,
  price,
  monitors,
  vendors,
  showReferences,
  close,
}: Props & {
  price: Price | undefined;
  monitors: Monitor[];
  vendors: string[];
  showReferences?: boolean;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const explicit = monitors.filter((m) => m.priceId);
  const automatic = monitors.filter((m) => !m.priceId);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const target = showReferences ? "#pc-references" : "input[name=model]";
    node.querySelector<HTMLElement>(target)!.focus();
    return () => node.close();
  }, [showReferences]);

  async function persist(prices: Price[]) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (await save({ ...config, prices })) close();
      else
        setError(
          t(
            "保存失败，请检查价格配置后重试。",
            "Could not save. Check the pricing settings and try again.",
          ),
        );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (key: string) => (data.get(key) as string).trim();
    const model = text("model");
    const vendor = text("vendor");
    const source = text("source");
    if (!model || !vendor || !source) {
      setError(
        t(
          "模型、厂商和价格来源均不能为空。",
          "Model, vendor, and pricing source are required.",
        ),
      );
      return;
    }
    const aliases = text("aliases")
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const names = [model, ...aliases];
    if (new Set(names).size !== names.length) {
      setError(
        t(
          "模型名称与别名不能重复。",
          "The model name and aliases must all be unique.",
        ),
      );
      return;
    }
    const others = config.prices.filter((p) => p.id !== price?.id);
    for (const name of names) {
      const conflict = matchPrice(others, name);
      if (conflict) {
        setError(
          t(
            `「${name}」已用于 ${conflict.vendor} 的「${conflict.model}」，请更换模型名称或别名。`,
            `“${name}” is already in use by ${conflict.vendor} for “${conflict.model}”. Choose a different model name or alias.`,
          ),
        );
        return;
      }
    }
    const updated = text("updated");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(updated)) {
      setError(
        t(
          "更新日期须为 YYYY-MM-DD 格式。",
          "Use YYYY-MM-DD for the update date.",
        ),
      );
      return;
    }
    const next: Price = {
      id: price ? price.id : newId(),
      model,
      vendor,
      aliases,
      source,
      updated,
      input: Number(text("input")),
      output: Number(text("output")),
      cached: text("cached") === "" ? null : Number(text("cached")),
    };
    const lost = automatic.filter((m) => !matchPrice([next], m.model));
    const lostNames = lost.map((m) => m.name).join(separator);
    if (
      lost.length &&
      !window.confirm(
        t(
          `修改后，以下监控将失去自动匹配的价格：${lostNames}。确定保存？`,
          `These monitors will lose their automatic price match: ${lostNames}. Save changes?`,
        ),
      )
    )
      return;
    void persist(
      price
        ? config.prices.map((p) => (p.id === price.id ? next : p))
        : [...config.prices, next],
    );
  }

  function remove() {
    if (!price || explicit.length || busy) return;
    const affected = automatic.map((m) => m.name).join(separator);
    const warning = automatic.length
      ? t(
          `\n以下监控将失去自动匹配的价格，费用可能无法计算：${affected}。`,
          `\nThese monitors will lose their automatic price match and may no longer show costs: ${affected}.`,
        )
      : "";
    if (
      window.confirm(
        t(
          `确定删除「${price.model}」的价格？此操作无法撤销。${warning}`,
          `Delete the price for “${price.model}”? This cannot be undone.${warning}`,
        ),
      )
    ) {
      void persist(config.prices.filter((p) => p.id !== price.id));
    }
  }

  return (
    <dialog
      ref={dialog}
      className="candy-editor"
      aria-labelledby="pc-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        autoComplete="off"
        onSubmit={submit}
        aria-busy={busy}
        onInput={() => setError("")}
      >
        <header>
          <span className="ce-icon">
            <Tags size={18} />
          </span>
          <h2 id="pc-title">
            {price
              ? t("编辑模型价格", "Edit model price")
              : t("添加模型价格", "Add model price")}
          </h2>
          <button
            type="button"
            className="ce-close"
            aria-label={t("关闭价格编辑器", "Close price editor")}
            data-tip={t("关闭价格编辑器", "Close price editor")}
            disabled={busy}
            onClick={close}
          >
            <X size={20} />
          </button>
        </header>
        <div className="ce-body">
          <fieldset className="ce-stack" disabled={busy}>
            <h3>{t("模型信息", "Model details")}</h3>
            <div className="ce-grid">
              <label className="ce-field">
                <span>{t("模型名称", "Model name")}</span>
                <input
                  name="model"
                  required
                  defaultValue={price?.model}
                  placeholder={t("模型 ID", "Model ID")}
                  data-tip={t(
                    "与监控中的模型名称精确匹配",
                    "Must match the model name in the monitor exactly",
                  )}
                />
              </label>
              <label className="ce-field">
                <span>{t("厂商", "Vendor")}</span>
                <input
                  name="vendor"
                  required
                  defaultValue={price?.vendor}
                  placeholder={t("模型厂商", "Model vendor")}
                  list="pc-vendors"
                  data-tip={t(
                    "选择已有厂商或输入新厂商",
                    "Select an existing vendor or enter a new one",
                  )}
                />
                <datalist id="pc-vendors">
                  {vendors.map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
              </label>
            </div>
            <label className="ce-field">
              <span>
                {t("别名", "Aliases")} <small>{t("可选", "Optional")}</small>
              </span>
              <textarea
                name="aliases"
                rows={2}
                defaultValue={price?.aliases.join("\n")}
                placeholder={t(
                  "每行一个，或用逗号分隔",
                  "One per line or separated by commas",
                )}
                data-tip={t(
                  "别名与模型名称共享同一组单价，自动匹配时区分大小写",
                  "Aliases use the same rates as the model. Automatic matching is case-sensitive.",
                )}
              />
            </label>
            <h3>
              {t("单价", "Rates")} <small>{unit}</small>
            </h3>
            <div className="ce-grid ce-trio">
              {rates.map(([key, label]) => (
                <label className="ce-field" key={key}>
                  <span>{label}</span>
                  <input
                    name={key}
                    type="number"
                    required={key !== "cached"}
                    min="0"
                    max={maxTokenPrice}
                    step="any"
                    defaultValue={price?.[key] ?? ""}
                    placeholder={
                      key === "cached" ? sameAsInput : t("美元", "USD")
                    }
                    data-tip={rateTip(label)}
                  />
                </label>
              ))}
            </div>
            <small>
              {t(
                "缓存读取单价留空时按输入单价计费，填 0 表示免费。",
                "Leave the cache read rate blank to use the input rate, or enter 0 for free cache reads.",
              )}
            </small>
            <h3>{t("价格依据", "Pricing reference")}</h3>
            <label className="ce-field">
              <span>{t("价格来源", "Pricing source")}</span>
              <textarea
                name="source"
                rows={2}
                required
                defaultValue={price?.source}
                placeholder={t(
                  "如官方定价页、合同或报价说明",
                  "E.g. official pricing page, contract, or quote",
                )}
                data-tip={t(
                  "填写价格出处，支持普通文本和网址",
                  "Enter the pricing source as plain text or a URL",
                )}
              />
            </label>
            <label className="ce-field">
              <span>{t("更新日期", "Last updated")}</span>
              <input
                type="date"
                name="updated"
                required
                defaultValue={price?.updated}
                data-tip={t(
                  "最近一次核实价格的日期",
                  "Date the price was last verified",
                )}
              />
            </label>
            {price && (
              <>
                <h3 id="pc-references" tabIndex={-1}>
                  {t("引用监控", "Monitors using this price")}{" "}
                  <small>
                    {t(`${monitors.length} 项`, `${monitors.length}`)}
                  </small>
                </h3>
                {monitors.length === 0 && (
                  <small>
                    {t("暂无监控引用此价格。", "No monitors use this price.")}
                  </small>
                )}
                {monitors.length > 0 && (
                  <div className="pc-references">
                    {monitors.map((m) => (
                      <div key={m.id}>
                        <span>{m.priceId ? manual : auto}</span>
                        <strong>{m.name}</strong>
                        <code>{m.model}</code>
                      </div>
                    ))}
                  </div>
                )}
                {explicit.length > 0 && (
                  <p className="pc-warning">
                    {t(
                      "请先在上方标记为「指定」的监控中解除价格关联，再删除此价格。",
                      "Before deleting this price, unlink it from the monitors marked “Manual” above.",
                    )}
                  </p>
                )}
                {automatic.length > 0 && (
                  <p className="pc-warning">
                    {t(
                      "更改模型名称、别名或删除价格，可能导致自动匹配的监控无法计算费用。",
                      "Changing the model name or aliases, or deleting this price, may prevent cost calculation for automatically matched monitors.",
                    )}
                  </p>
                )}
              </>
            )}
          </fieldset>
        </div>
        {error && (
          <div className="ce-error" role="alert">
            <CircleAlert size={17} />
            {error}
          </div>
        )}
        <footer>
          <div className="ce-actions">
            {price && (
              <button
                className="ce-delete"
                type="button"
                data-tip={
                  explicit.length
                    ? t(
                        "请先解除监控的指定关联",
                        "Unlink monitors with manual assignments first",
                      )
                    : t("删除模型价格", "Delete model price")
                }
                disabled={busy || explicit.length > 0}
                onClick={remove}
              >
                <Trash2 size={16} />
                {t("删除", "Delete")}
              </button>
            )}
            <button
              className="ce-cancel"
              type="button"
              disabled={busy}
              data-tip={t("放弃修改", "Discard changes")}
              onClick={close}
            >
              {t("取消", "Cancel")}
            </button>
            <button
              className="ce-save"
              type="submit"
              disabled={busy}
              data-tip={t("保存模型价格", "Save model price")}
            >
              <Check size={17} />
              {busy ? t("保存中…", "Saving…") : t("保存", "Save")}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}

export function Prices({ config, save }: Props) {
  const [query, setQuery] = useState("");
  const [vendor, setVendor] = useState("");
  const [editing, setEditing] = useState<{
    id?: string;
    showReferences?: boolean;
  } | null>(null);
  const { prices, monitors } = config;
  const vendors = [...new Set(prices.map((p) => p.vendor))].sort((a, b) =>
    a.localeCompare(b, english ? "en" : "zh-CN"),
  );
  const term = query.trim().toLowerCase();
  const visible = prices.filter(
    (p) =>
      (!vendor || vendor === p.vendor) &&
      [p.model, p.vendor, ...p.aliases, p.source, displaySource(p)].some((value) =>
        value.toLowerCase().includes(term),
      ),
  );
  const references = new Map<string, Monitor[]>();
  for (const m of monitors) {
    const id =
      m.priceId ||
      (m.inputPrice === null ? matchPrice(prices, m.model)?.id : undefined);
    if (id) {
      const list = references.get(id) ?? [];
      list.push(m);
      references.set(id, list);
    }
  }
  const selected = prices.find((p) => p.id === editing?.id);
  function clearFilters() {
    setQuery("");
    setVendor("");
  }
  return (
    <div className="pc-catalog">
      <div className="pc-toolbar">
        <label className="pc-search">
          <Search size={16} />
          <input
            type="search"
            aria-label={t("搜索价格", "Search prices")}
            placeholder={t(
              "搜索模型、别名、厂商或来源",
              "Search model, alias, vendor, or source",
            )}
            data-tip={t(
              "按模型、别名、厂商或来源搜索",
              "Search by model, alias, vendor, or source",
            )}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label={t("筛选厂商", "Filter vendors")}
          data-tip={t("按模型厂商筛选", "Filter by model vendor")}
          value={vendor}
          onChange={(e) => setVendor(e.target.value)}
        >
          <option value="">{t("全部厂商", "All vendors")}</option>
          {vendors.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <button
          className="primary"
          onClick={() => setEditing({})}
          data-tip={t(
            "添加模型及其美元单价",
            "Add a model and its rates in USD",
          )}
        >
          <Plus size={16} />
          {t("添加价格", "Add price")}
        </button>
      </div>
      <div className="pc-summary">
        <span>
          {t("模型", "Models")}{" "}
          <b>
            {visible.length}
            {visible.length !== prices.length && ` / ${prices.length}`}
          </b>{" "}
          · {t("厂商", "Vendors")} <b>{vendors.length}</b>
        </span>
        <span
          data-tip={t(
            "目录记录基础单价，不含分组倍率和供应商充值折算",
            "Base rates exclude group multipliers and provider top-up conversions.",
          )}
        >
          {unit}
        </span>
      </div>
      <div className="pc-panel">
        {!visible.length ? (
          <div className="pc-empty">
            <Tags size={26} />
            {prices.length ? (
              <>
                <h2>{t("没有匹配的价格", "No matching prices")}</h2>
                <button
                  onClick={clearFilters}
                  data-tip={t("显示全部模型价格", "Show all model prices")}
                >
                  {t("清除筛选", "Clear filters")}
                </button>
              </>
            ) : (
              <>
                <h2>{t("暂无模型价格", "No model prices yet")}</h2>
                <p>
                  {t(
                    "添加价格后，监控可按模型名称或别名自动匹配单价。",
                    "Add a price so monitors can automatically match rates by model name or alias.",
                  )}
                </p>
              </>
            )}
          </div>
        ) : (
          <table
            className="pc-table"
            aria-label={t(
              "模型单价（美元 / 百万 Tokens）",
              "Model rates (USD per million tokens)",
            )}
          >
            <thead>
              <tr>
                <th scope="col">{t("模型 / 厂商", "Model / Vendor")}</th>
                {rates.map(([key, label]) => (
                  <th
                    className="pc-rate"
                    key={key}
                    scope="col"
                    data-tip={rateTip(label)}
                  >
                    {label}
                  </th>
                ))}
                <th scope="col">
                  {t("价格来源 / 更新日期", "Source / Updated")}
                </th>
                <th
                  scope="col"
                  data-tip={t(
                    "含指定价格和自动匹配，不含自定义单价",
                    "Includes manual assignments and automatic matches, excluding custom rates",
                  )}
                >
                  {t("引用监控", "Monitors")}
                </th>
                <th scope="col">{t("操作", "Edit")}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => {
                const linked = references.get(p.id) ?? [];
                const fixed = linked.filter((m) => m.priceId).length;
                const edit = () => setEditing({ id: p.id });
                const editLabel = t(
                  `编辑「${p.model}」的价格`,
                  `Edit price for “${p.model}”`,
                );
                return (
                  <tr key={p.id}>
                    <th scope="row" className="pc-model">
                      <button onClick={edit} data-tip={editLabel}>
                        {p.model}
                      </button>
                      <div>
                        <span>{p.vendor}</span>
                        {p.aliases.length > 0 && (
                          <small>
                            {t("别名：", "Aliases: ")}
                            {p.aliases.join(separator)}
                          </small>
                        )}
                      </div>
                    </th>
                    {rates.map(([key, label]) => (
                      <td className="pc-rate" key={key}>
                        <small>{label}</small>
                        {p[key] === null ? (
                          <span
                            data-tip={t(
                              "缓存读取按输入单价计费",
                              "Cache reads are billed at the input rate",
                            )}
                          >
                            {sameAsInput}
                          </span>
                        ) : (
                          `$${p[key]}`
                        )}
                      </td>
                    ))}
                    <td className="pc-source">
                      <div>{displaySource(p)}</div>
                      <time dateTime={p.updated}>{p.updated}</time>
                    </td>
                    <td className="pc-linked">
                      {linked.length ? (
                        <button
                          onClick={() =>
                            setEditing({ id: p.id, showReferences: true })
                          }
                          data-tip={linked
                            .map((m) => {
                              const mode = m.priceId ? manual : auto;
                              return t(
                                `${m.name}（${mode}）`,
                                `${m.name} (${mode})`,
                              );
                            })
                            .join(separator)}
                          aria-label={t(
                            `查看「${p.model}」的引用监控`,
                            `View monitors using the price for “${p.model}”`,
                          )}
                        >
                          {fixed > 0 && (
                            <span>
                              {manual} {fixed}
                            </span>
                          )}
                          {linked.length > fixed && (
                            <span>
                              {auto} {linked.length - fixed}
                            </span>
                          )}
                        </button>
                      ) : (
                        <small>{t("未引用", "Unused")}</small>
                      )}
                    </td>
                    <td className="pc-action">
                      <button
                        aria-label={editLabel}
                        data-tip={t(
                          "编辑价格、查看引用或删除",
                          "Edit or delete this price, or see which monitors use it",
                        )}
                        onClick={edit}
                      >
                        <Pencil size={15} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {editing && (editing.id === undefined || selected) && (
        <PriceEditor
          config={config}
          price={selected}
          vendors={vendors}
          showReferences={editing.showReferences}
          monitors={selected ? (references.get(selected.id) ?? []) : []}
          close={() => setEditing(null)}
          save={async (next) => {
            const saved = await save(next);
            if (
              saved &&
              (!selected ||
                (vendor && !next.prices.some((p) => p.vendor === vendor)))
            )
              clearFilters();
            return saved;
          }}
        />
      )}
    </div>
  );
}
