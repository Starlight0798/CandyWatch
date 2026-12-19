import { useState } from "react";
import { Calculator, RotateCcw } from "lucide-react";
import { t, english } from "./i18n";
import { matchPrice } from "./pricing";
import type { Config, Currency, Price } from "./types";
import "./simulator.css";

const example = {
  requests: "200",
  input: "20000",
  output: "2000",
  ratio: "80",
};
const usageFields = [
  ["requests", t("每日请求数", "Requests per day")],
  ["input", t("单次输入 Token", "Input tokens per request")],
  ["output", t("单次输出 Token", "Output tokens per request")],
  ["ratio", t("输入缓存命中率 (%)", "Input cache hit rate (%)")],
] as const;
const rateFields = [
  ["input", t("输入单价", "Input rate")],
  ["cached", t("缓存读取单价", "Cache read rate")],
  ["output", t("输出单价", "Output rate")],
] as const;
const maxRate = 1_000_000_000;
const locale = english ? "en-US" : "zh-CN";
const amount = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 8,
});
function money(cost: number, currency: Currency) {
  const symbol = currency === "CNY" ? "¥" : "$";
  return cost > 0 && cost < 1e-8
    ? `<${symbol}0.00000001`
    : symbol + amount.format(cost);
}

type Rates = Pick<Price, "input" | "cached" | "output">;
type Source = { id: string; model: string; label: string; rates?: Rates };

function sourcesFor(config: Config) {
  const sources: Source[] = config.prices.map((p) => ({
    id: `price:${p.id}`,
    model: p.model,
    label: `${p.model} · ${t("价格目录", "Price catalog")}${p.vendor ? ` / ${p.vendor}` : ""}`,
    rates: p,
  }));
  for (const m of config.monitors) {
    const source = { id: `monitor:${m.id}`, model: m.model };
    if (m.inputPrice !== null && m.outputPrice !== null) {
      sources.push({
        ...source,
        label: `${m.model} · ${t("监控自定义", "Custom monitor rates")} / ${m.name}`,
        rates: {
          input: m.inputPrice,
          output: m.outputPrice,
          cached: m.cachedPrice ?? null,
        },
      });
    } else if (m.priceId !== undefined) {
      const rates = config.prices.find((p) => p.id === m.priceId);
      sources.push({
        ...source,
        label: `${m.model} · ${rates ? t(`指定 ${rates.model}`, `Uses rates for ${rates.model}`) : t("指定价格失效", "Assigned price unavailable")} / ${m.name}`,
        rates,
      });
    } else if (!matchPrice(config.prices, m.model)) {
      sources.push({
        ...source,
        label: `${m.model} · ${t("缺少定价", "No pricing")} / ${m.name}`,
      });
    }
  }
  return sources;
}

function rateValues(rates?: Rates) {
  return {
    input: rates ? String(rates.input) : "",
    cached: rates?.cached == null ? "" : String(rates.cached),
    output: rates ? String(rates.output) : "",
  };
}

export function Simulator({
  config,
  currency,
}: {
  config: Config;
  currency: Currency;
}) {
  const sources = sourcesFor(config);
  const [selection, setSelection] = useState(() => sources[0]?.id ?? "");
  const [usage, setUsage] = useState(example);
  const [custom, setCustom] = useState<ReturnType<typeof rateValues> | null>(
    null,
  );
  const source = sources.find((s) => s.id === selection);
  const rates = custom ?? rateValues(source?.rates);
  const invalidUsage = usageFields.filter(([key]) => {
    const n = Number(usage[key]);
    return (
      usage[key] === "" ||
      n < 0 ||
      (key === "ratio" ? !(n <= 100) : !Number.isSafeInteger(n))
    );
  });
  const invalidRates = rateFields.filter(([key]) => {
    const value = rates[key];
    return value === ""
      ? key !== "cached"
      : !/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
          Number(value) > maxRate;
  });
  const input = Number(usage.input);
  const cached = input * (Number(usage.ratio) / 100);
  const inputRate = Number(rates.input);
  const cachedRate = rates.cached === "" ? inputRate : Number(rates.cached);
  const base =
    invalidUsage.length || invalidRates.length
      ? null
      : (((input - cached) * inputRate +
          cached * cachedRate +
          Number(usage.output) * Number(rates.output)) *
          Number(usage.requests)) /
        1_000_000;

  const price = source && matchPrice(config.prices, source.model);
  const monitors = config.monitors.filter(
    (m) =>
      m.model === source?.model ||
      price?.model === m.model ||
      price?.aliases.includes(m.model),
  );
  const covered = new Set(monitors.map((m) => m.connection));
  const active = new Set(
    monitors.filter((m) => m.enabled).map((m) => m.connection),
  );
  const providers = new Map(config.providers.map((p) => [p.id, p]));
  const rows = config.connections
    .map((group) => {
      const provider = providers.get(group.provider);
      if (!provider)
        throw new Error(
          t(
            `分组「${group.name}」缺少供应商 ${group.provider}`,
            `Provider ${group.provider} not found for group “${group.name}”.`,
          ),
        );
      const exchange = provider.paid / provider.credits;
      const factor = group.multiplier * (currency === "CNY" ? exchange : 1);
      const enabled = provider.enabled && group.enabled;
      return {
        group,
        provider,
        exchange,
        factor,
        enabled,
        daily: base === null ? null : base * factor,
      };
    })
    .sort((a, b) => a.factor - b.factor);
  const highest = rows.at(-1)?.daily;

  return (
    <div className="simulator">
      <form
        className="panel sim-form"
        aria-label={t("成本模拟", "Cost simulator")}
        onSubmit={(e) => e.preventDefault()}
      >
        <div className="line">
          <h2>
            <Calculator size={18} /> {t("成本模拟", "Cost simulator")}
          </h2>
          <button
            type="button"
            data-tip={t(
              "恢复示例请求数、Token 数和缓存命中率，保留当前单价",
              "Reset request and token counts and the cache hit rate to the example values. Keep the current rates.",
            )}
            onClick={() => setUsage(example)}
          >
            <RotateCcw size={15} />{" "}
            {t("恢复示例用量", "Reset to example usage")}
          </button>
        </div>
        <p>
          {t(
            "示例：每天 200 次请求，每次输入 20,000 Token（含 80% 缓存读取），输出 2,000 Token。",
            "Example: 200 requests per day, each with 20,000 input tokens (80% cached) and 2,000 output tokens.",
          )}
        </p>
        <div className="sim-usage">
          {usageFields.map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                type="number"
                required
                min={0}
                max={key === "ratio" ? 100 : Number.MAX_SAFE_INTEGER}
                step={key === "ratio" ? "any" : 1}
                value={usage[key]}
                aria-invalid={invalidUsage.some(([k]) => k === key)}
                onChange={(e) => setUsage({ ...usage, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        {invalidUsage.length > 0 && (
          <p className="incomplete" role="alert">
            {t(
              "请求数与 Token 数须为非负整数，缓存命中率须在 0% 至 100% 之间。",
              "Request and token counts must be nonnegative whole numbers. The cache hit rate must be between 0% and 100%.",
            )}
          </p>
        )}
        <div className="sim-source">
          <label>
            {t("模型与单价来源", "Model and pricing source")}
            <select
              value={source ? selection : ""}
              data-tip={t(
                "选取目录价格或已有监控的指定、自定义单价，统一用于所有分组",
                "Apply catalog rates or a monitor’s assigned or custom rates to all groups.",
              )}
              onChange={(e) => {
                setSelection(e.target.value);
                setCustom(null);
              }}
            >
              {!source && (
                <option disabled value="">
                  {sources.length
                    ? t("请重新选择单价来源", "Reselect a pricing source")
                    : t(
                        "暂无模型，请自定义单价",
                        "No models available. Enter custom rates.",
                      )}
                </option>
              )}
              {sources.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            aria-pressed={custom !== null}
            data-tip={
              custom
                ? t(
                    "放弃临时单价，恢复所选价格",
                    "Discard custom rates and restore the selected rates.",
                  )
                : t(
                    "编辑本次模拟的美元单价，不保存到价格目录",
                    "Edit USD rates for this simulation only. Changes won’t be saved to the price catalog.",
                  )
            }
            onClick={() => setCustom(custom ? null : rates)}
          >
            {custom
              ? t("取消自定义", "Discard custom rates")
              : t("自定义单价", "Custom rates")}
          </button>
        </div>
        <div className="sim-rates">
          {rateFields.map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                type="text"
                inputMode="decimal"
                required={key !== "cached"}
                readOnly={!custom}
                placeholder={
                  key === "cached"
                    ? t("同输入单价", "Same as input")
                    : t("未定价", "Not priced")
                }
                value={rates[key]}
                aria-invalid={
                  custom !== null && invalidRates.some(([k]) => k === key)
                }
                onChange={(e) => setCustom({ ...rates, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <p>
          {t(
            "美元 / 百万 Token · 缓存单价留空时，全部输入按输入单价计算。",
            "USD per million tokens · Leave the cache read rate blank to charge all input tokens at the input rate.",
          )}
        </p>
        {invalidRates.length > 0 && (
          <p className="incomplete" role="alert">
            {custom
              ? t(
                  "请填写输入和输出单价，各项单价须在 0 至 10 亿之间。",
                  "Enter input and output rates. Each rate must be between 0 and 1,000,000,000.",
                )
              : t(
                  "缺少定价，请选择其他来源或自定义单价。",
                  "Pricing unavailable. Choose another source or enter custom rates.",
                )}
          </p>
        )}
      </form>
      <section className="panel sim-results">
        <div className="line">
          <h2>
            {t("分组模拟对比", "Estimated costs by group")} ·{" "}
            {currency === "CNY"
              ? t("人民币", "CNY")
              : t("美元额度", "USD credits")}
          </h2>
          <span className="sim-base" aria-live="polite">
            {t("每日基础费用", "Base daily cost")}{" "}
            <b>{base === null ? "—" : money(base, "USD")}</b>
          </span>
        </div>
        <p>
          {t(
            `仅模拟，不发送请求或修改配置。全部 ${rows.length} 个分组按同一单价估算，`,
            `This simulation sends no requests and makes no configuration changes. Estimates use the same rates for each group (${rows.length} total). `,
          )}
          {source
            ? t(
                `其中 ${covered.size} 个已配置该模型监控（含别名）。`,
                `${covered.size} ${covered.size === 1 ? "group has" : "groups have"} a monitor configured for this model or one of its aliases. `,
              )
            : t("未指定模型。", "No model selected. ")}
          {t(
            "未监控的分组需另行确认模型支持情况。",
            "Check model support separately for groups without a monitor.",
          )}
        </p>
        {rows.length === 0 ? (
          <div className="empty">
            {t(
              "暂无分组，请先添加供应商和分组。",
              "No groups yet. Add a provider and a group first.",
            )}
          </div>
        ) : (
          <table aria-label={t("各分组模拟成本", "Estimated costs by group")}>
            <thead>
              <tr>
                <th>{t("供应商 / 分组", "Provider / Group")}</th>
                <th>{t("监控覆盖", "Monitoring")}</th>
                <th>{t("分组倍率", "Multiplier")}</th>
                <th
                  data-tip={t(
                    "实付人民币 ÷ 到账美元额度，仅人民币成本使用该比例",
                    "CNY paid ÷ USD credits received. Used only for costs in CNY.",
                  )}
                >
                  {t("充值折算 ¥ / $", "Top-up rate ¥ / $")}
                </th>
                <th
                  data-tip={t(
                    "每日基础费用 × 分组倍率，人民币再乘充值折算比例",
                    "Base daily cost × group multiplier. For CNY, also multiply by the top-up rate.",
                  )}
                >
                  {t("每日成本", "Daily cost")}
                </th>
                <th>{t("30 天成本", "30-day cost")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ group, provider, exchange, enabled, daily }) => (
                <tr key={group.id}>
                  <td>
                    <strong>
                      {provider.name} / {group.name}
                    </strong>
                    {!enabled && <small> · {t("已停用", "Disabled")}</small>}
                  </td>
                  <td>
                    <span
                      className={
                        enabled && active.has(group.id) ? "pass" : "incomplete"
                      }
                    >
                      {!source
                        ? t("未指定模型", "No model selected")
                        : !covered.has(group.id)
                          ? t("未监控", "Not monitored")
                          : enabled && active.has(group.id)
                            ? t("已监控", "Monitored")
                            : t("监控停用", "Monitoring disabled")}
                    </span>
                  </td>
                  <td data-label={t("分组倍率", "Multiplier")}>
                    {group.multiplier}×
                  </td>
                  <td
                    data-label={t("充值折算 ¥ / $", "Top-up rate ¥ / $")}
                    data-tip={t(
                      `实付 ¥${provider.paid} / 到账 $${provider.credits}`,
                      `Paid ¥${provider.paid} / Received $${provider.credits} in credits`,
                    )}
                  >
                    {exchange.toLocaleString(locale, {
                      maximumSignificantDigits: 6,
                    })}
                  </td>
                  <td data-label={t("每日成本", "Daily cost")}>
                    {daily === null ? "—" : money(daily, currency)}
                  </td>
                  <td data-label={t("30 天成本", "30-day cost")}>
                    <strong>
                      {daily === null ? "—" : money(daily * 30, currency)}
                    </strong>
                    {daily !== null && highest != null && highest > 0 && (
                      <div className="sim-track">
                        <div style={{ width: `${(daily / highest) * 100}%` }} />
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
