import { t, english } from "./i18n";
import { useCurrency } from "./pricing";
import type { Bucket, Currency, Run } from "./types";
import "./cost.css";

const MILLION = 1_000_000;
const locale = english ? "en-US" : "zh-CN";
const amount = new Intl.NumberFormat(locale, { maximumSignificantDigits: 9 });
const money = (value: number, unit: Currency) =>
  (unit === "CNY" ? "¥" : "$") + amount.format(value);
const historical = t(
  "旧记录未保存充值比例，按 ¥1 = $1 估算。",
  "No top-up rate was saved for this legacy record. Estimate assumes ¥1 = $1.",
);
const unknown = t("未知", "Unknown");
const unknownCost = t("费用未知", "Unknown cost");
const freeLabel = t("免费", "Free");
const backfilled = t("已回填", "Backfilled");

function billing(r: Run, unit: Currency) {
  const p = r.pricing;
  const legacy = r.cny === undefined && r.cost !== null;
  const cny = legacy ? r.cost : r.cny;
  const value = unit === "CNY" ? cny : r.cost;
  const upper = unit === "CNY" ? r.upperCny : r.upperCost;
  const assumption =
    r.upperCost === undefined && r.upperCny === undefined
      ? null
      : p?.cached !== undefined && p.cached > p.input
        ? t("按全量缓存", "all input cached")
        : t("按无缓存", "no input cached");
  const free =
    p?.input === 0 &&
    value === 0 &&
    p.output === 0 &&
    (p.cached === undefined || p.cached === 0);
  let label: string;
  let reason: string | undefined;
  if (free) label = freeLabel;
  else if (value != null) {
    label = money(value, unit);
    if (r.assumedUncached) {
      label = `${t("估算", "Est.")} ${label}`;
      reason = t(
        "上游未返回缓存读取量，按分组设置将全部输入按未缓存估算。",
        "Cache reads were not reported. This group prices all input as uncached in that case.",
      );
    }
  } else if (assumption) {
    label =
      upper === undefined
        ? unknownCost
        : `${t("上限", "Up to")} ${money(upper, unit)}`;
    reason = t(
      `缓存读取量未知，${assumption}估算上限。`,
      `Cache reads are unknown. The upper bound assumes ${assumption}.`,
    );
  } else {
    label = unknownCost;
    if (unit === "CNY" && r.cost !== null)
      reason = t("未记录人民币成本。", "No CNY cost was recorded.");
    else if (!p)
      reason = t(
        "本次没有匹配的计价模型或自定义单价。",
        "No model pricing or custom rate matched this request.",
      );
    else {
      const missing = [];
      if (r.input === null) missing.push(t("输入", "input"));
      if (p.cached !== undefined && r.cached == null)
        missing.push(t("缓存读取", "cache reads"));
      if (r.output === null) missing.push(t("输出", "output"));
      reason = missing.length
        ? t(
            `${missing.join("、")}用量未知。`,
            `Unknown usage: ${missing.join(", ")}.`,
          )
        : t("未记录计费结果。", "No billing result was recorded.");
    }
  }
  return { label, reason, legacy, cny, free, assumption };
}

export function CostLabel({ r }: { r: Run }) {
  const unit = useCurrency();
  const { label, reason, legacy, assumption } = billing(r, unit);
  return (
    <span className="cost-label" data-tip={legacy ? historical : reason}>
      {label}
      {r.backfilled && <span className="cost-badge">{backfilled}</span>}
      {assumption && (
        <small>
          {t("缓存未知", "Cache unknown")} · {assumption}
        </small>
      )}
      {legacy && unit === "CNY" && <small>{t("旧记录", "Legacy")} · 1:1</small>}
    </span>
  );
}

function ComponentCost({
  name,
  tokens,
  price,
}: {
  name: string;
  tokens: number | null | undefined;
  price: number;
}) {
  const subtotal = tokens == null ? null : (tokens * price) / MILLION;
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {tokens == null ? unknown : tokens.toLocaleString(locale)} × ${price}
      </dd>
      <dd>
        {price === 0
          ? freeLabel
          : subtotal === null
            ? unknown
            : money(subtotal, "USD")}
      </dd>
    </div>
  );
}

export function CostDetail({ r }: { r: Run }) {
  const unit = useCurrency();
  const { label, reason, legacy, cny, free, assumption } = billing(r, unit);
  const p = r.pricing;
  const split = p?.cached !== undefined;
  const input =
    !split || r.assumedUncached
      ? r.input
      : r.input === null || r.cached == null
        ? null
        : r.input - r.cached;
  return (
    <div className="price-note cost-detail">
      <strong>
        {!free &&
          !reason &&
          (unit === "CNY"
            ? t("预估成本 ", "Estimated cost ")
            : t("站内额度 ", "Credits "))}
        {label}
      </strong>
      {r.backfilled && <span className="cost-badge">{backfilled}</span>}
      {reason && <p className="cost-reason">{reason}</p>}
      {p && (
        <>
          <small>
            {p.model === undefined
              ? t("自定义价格", "Custom pricing")
              : p.model}{" "}
            · {t("美元 / 百万 Token · 分组", "USD per million tokens · Group")}{" "}
            ×{p.multiplier} ·{" "}
            {t("以下为倍率前小计", "Subtotals before multiplier")}
          </small>
          <dl
            className="cost-parts"
            aria-label={t(
              "基础费用明细（倍率前）",
              "Base costs before multiplier",
            )}
          >
            <ComponentCost
              name={
                split
                  ? t("输入（扣除缓存）", "Uncached input")
                  : t("输入（全量）", "All input")
              }
              tokens={input}
              price={p.input}
            />
            {p.cached !== undefined && (
              <ComponentCost
                name={t("缓存读取", "Cache reads")}
                tokens={r.cached}
                price={p.cached}
              />
            )}
            <ComponentCost
              name={t("输出", "Output")}
              tokens={r.output}
              price={p.output}
            />
          </dl>
          {p.paid !== undefined && p.credits !== undefined && (
            <small>
              {t("充值", "Top-up")} ¥{p.paid} / ${p.credits} ·{" "}
              {t("等效倍率", "Effective multiplier")}{" "}
              {((p.multiplier * p.paid) / p.credits).toLocaleString(locale, {
                maximumSignificantDigits: 8,
              })}{" "}
              ×
            </small>
          )}
        </>
      )}
      {(r.baseCost != null || r.cost !== null || cny != null) && (
        <p>
          {r.baseCost != null &&
            `${t("基础", "Base")} ${money(r.baseCost, "USD")} · `}
          {t("站内", "Credits")}{" "}
          {r.cost === null ? unknown : money(r.cost, "USD")} ·{" "}
          {t("预估成本", "Estimated cost")}{" "}
          {cny == null ? unknown : money(cny, "CNY")}
        </p>
      )}
      {assumption && (
        <p>
          {t("站内上限", "Credit upper bound")}{" "}
          {r.upperCost === undefined ? unknown : money(r.upperCost, "USD")} ·{" "}
          {t("成本上限", "Cost upper bound")}{" "}
          {r.upperCny === undefined ? unknown : money(r.upperCny, "CNY")}
        </p>
      )}
      {legacy && <small>{historical}</small>}
    </div>
  );
}

type CostBucket = Pick<
  Bucket,
  | "cost"
  | "cny"
  | "pass"
  | "wrong"
  | "format"
  | "error"
  | "timeout"
  | "incomplete"
  | "knownCost"
  | "knownCny"
  | "costCount"
  | "cnyCount"
>;

// Only complete totals can feed averages, projections and route rankings.
export function summarizeCost(rows: CostBucket[], unit: Currency) {
  let total = 0;
  let n = 0;
  let covered = 0;
  for (const b of rows) {
    n += b.pass + b.wrong + b.format + b.error + b.timeout + b.incomplete;
    const subtotal = unit === "CNY" ? b.knownCny : b.knownCost;
    if (subtotal !== null) total += subtotal;
    covered += unit === "CNY" ? b.cnyCount : b.costCount;
  }
  return {
    totalCost: n && covered === n ? total : null,
    partialCost:
      covered && covered < n
        ? `${t("已知小计", "Known subtotal")} ${money(total, unit)} · ${covered} / ${n} ${t("次", "requests")}`
        : null,
  };
}
