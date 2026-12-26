import { useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Share2, ShieldCheck, X } from "lucide-react";
import { english, t } from "./i18n";
import { endToEndLabel, endToEndTip } from "./endToEnd";
import { useCurrency } from "./pricing";
import type { Bucket, Config, Currency } from "./types";
import "./share.css";

type Props = { config: Config; stats: Bucket[]; rangeLabel: string; version: string };
const locale = english ? "en-US" : "zh-CN";
const count = new Intl.NumberFormat(locale).format;
const amount = new Intl.NumberFormat(locale, { maximumSignificantDigits: 7 })
  .format;

function reports(config: Config, stats: Bucket[], unit: Currency) {
  const groups = new Map<string, Bucket[]>();
  for (const b of stats) {
    if (b.previous) continue;
    const group = groups.get(b.monitor);
    if (group) group.push(b);
    else groups.set(b.monitor, [b]);
  }
  return config.monitors.flatMap(({ id, name, model }) => {
    const rows = groups.get(id);
    if (!rows) return [];
    let pass = 0,
      wrong = 0,
      format = 0,
      unavailable = 0,
      ms = 0,
      cost = 0,
      covered = 0;
    for (const b of rows) {
      pass += b.pass;
      wrong += b.wrong;
      format += b.format;
      unavailable += b.error + b.timeout + b.incomplete;
      ms += b.ms;
      const subtotal = unit === "CNY" ? b.knownCny : b.knownCost;
      if (subtotal !== null) cost += subtotal;
      covered += unit === "CNY" ? b.cnyCount : b.costCount;
    }
    const valid = pass + wrong + format;
    const total = valid + unavailable;
    if (!total) return [];
    // Keep local selector labels out of the export data.
    return [
      {
        id,
        name,
        model,
        metrics: {
          total,
          valid,
          pass,
          wrong,
          format,
          unavailable,
          covered,
          latency: `${count(Math.round(ms / total))} ms`,
          cost: covered ? (unit === "CNY" ? "¥" : "$") + amount(cost) : "—",
        },
      },
    ];
  });
}

type Metrics = ReturnType<typeof reports>[number]["metrics"];
const ink = "#171837",
  muted = "#565d7a",
  indigo = "#5145dc";

// Fit exact counts and date ranges without truncating the exported values.
function Line({
  x,
  y,
  width,
  size,
  children,
  color = ink,
  weight = 500,
  end = false,
}: {
  x: number;
  y: number;
  width: number;
  size: number;
  children: string;
  color?: string;
  weight?: number;
  end?: boolean;
}) {
  const units = children.replace(/[^\x00-\x7f]/g, "xx").length;
  return (
    <text
      x={x}
      y={y}
      fill={color}
      fontSize={size}
      fontWeight={weight}
      textAnchor={end ? "end" : "start"}
      lengthAdjust="spacingAndGlyphs"
      textLength={units * size * 0.6 > width ? width : undefined}
    >
      {children}
    </text>
  );
}

function Panel({
  data,
  width,
  height,
  index,
  compare,
  portrait,
  costs,
}: {
  data: Metrics;
  width: number;
  height: number;
  index: number;
  compare: boolean;
  portrait: boolean;
  costs: boolean;
}) {
  const {
    total,
    valid,
    pass,
    wrong,
    format,
    unavailable,
    covered,
    latency,
    cost,
  } = data;
  const stacked = portrait && !compare;
  const pad = compare ? 30 : 40;
  const col = (width - 3 * pad) / 2;
  const accent = index === 0 ? indigo : "#087e83";
  const rates = [
    {
      label: t("严格通过率", "Strict pass rate"),
      detail: t("通过 / 有效", "Passed / valid"),
      n: pass,
      d: valid,
    },
    {
      label: endToEndLabel,
      detail: t("通过 / 全部", "Passed / total"),
      tip: endToEndTip,
      n: pass,
      d: total,
    },
    {
      label: t("可用率", "Availability"),
      detail: t("有效 / 全部", "Valid / total"),
      n: valid,
      d: total,
    },
  ];
  const bottom = height - (stacked ? 112 : 96);
  const rateGap = compare ? 16 : pad;
  const rateWidth = stacked
    ? width - 2 * pad
    : (width - 2 * pad - (rates.length - 1) * rateGap) / rates.length;
  const valueSize = compare ? (portrait ? 48 : 38) : 56;
  const labelSize = compare ? (portrait ? 20 : 17) : 23;
  return (
    <g>
      <rect width={width} height={height} rx="28" fill="#fff" />
      <circle cx={pad + 7} cy="43" r="7" fill={accent} />
      <Line
        x={pad + 26}
        y={51}
        width={col - 12}
        size={labelSize}
        weight={700}
        color={accent}
      >
        {compare
          ? `${t("监控项", "Monitor")} ${index === 0 ? "A" : "B"}`
          : t("匿名监控项", "Anonymous monitor")}
      </Line>
      <Line
        x={width - pad}
        y={51}
        width={col}
        size={labelSize}
        end
        weight={600}
      >
        {`${count(total)} ${t("次检测", "checks")}`}
      </Line>
      {rates.map(({ label, detail, tip, n, d }, i) => {
        const w = rateWidth;
        const ratio = d ? n / d : null;
        const counts = `${count(n)} / ${count(d)}`;
        const x = pad + (stacked ? 0 : i * (w + rateGap));
        const y = stacked ? 110 + i * 176 : 98;
        return (
          <g
            key={label}
            data-tip={tip}
            transform={`translate(${x} ${y})`}
          >
            <Line x={0} y={0} width={w} size={labelSize} color={muted}>
              {label}
            </Line>
            <Line
              x={0}
              y={valueSize + 8}
              width={w}
              size={valueSize}
              color={i ? ink : accent}
              weight={700}
            >
              {ratio === null ? "—" : `${(ratio * 100).toFixed(1)}%`}
            </Line>
            <rect
              y={valueSize + 29}
              width={w}
              height="10"
              rx="5"
              fill="#edeef7"
            />
            {ratio !== null && (
              <rect
                y={valueSize + 29}
                width={w * ratio}
                height="10"
                rx="5"
                fill={accent}
              />
            )}
            <Line
              x={0}
              y={valueSize + 72}
              width={w}
              size={labelSize - 2}
              color={muted}
            >
              {compare ? detail : `${detail}  ${counts}`}
            </Line>
            {compare && (
              <Line x={0} y={valueSize + 98} width={w} size={labelSize}>
                {counts}
              </Line>
            )}
          </g>
        );
      })}
      {!compare &&
        [
          { label: t("答错", "Wrong"), n: wrong },
          { label: t("格式错误", "Format errors"), n: format },
          { label: t("不可用", "Unavailable"), n: unavailable },
        ].map(({ label, n }, i) => {
          const w = (width - pad * 2) / 3;
          return (
            <Line
              key={label}
              x={pad + i * w}
              y={bottom - (portrait ? 58 : 26)}
              width={w - 12}
              size={21}
            >
              {`${label}  ${count(n)}`}
            </Line>
          );
        })}
      <rect
        x={pad}
        y={bottom}
        width={width - 2 * pad}
        height="1"
        fill="#dedfee"
      />
      <Line
        x={pad}
        y={bottom + 35}
        width={col}
        size={labelSize - 2}
        color={muted}
      >
        {t("平均耗时", "Mean latency")}
      </Line>
      <Line
        x={pad}
        y={bottom + 73}
        width={col}
        size={compare ? 27 : 32}
        weight={700}
      >
        {latency}
      </Line>
      <g transform={`translate(${pad * 2 + col} ${bottom})`}>
        <Line x={0} y={35} width={col} size={labelSize - 2} color={muted}>
          {!costs
            ? t("格式遵循率", "Format adherence")
            : covered === total
              ? t("预估费用", "Est. cost")
              : `${t("已知费用", "Known cost")}  ${count(covered)} / ${count(total)}`}
        </Line>
        <Line x={0} y={73} width={col} size={compare ? 27 : 32} weight={700}>
          {costs
            ? cost
            : valid
              ? `${((100 * (pass + wrong)) / valid).toFixed(1)}%`
              : "—"}
        </Line>
      </g>
    </g>
  );
}

function Report({
  ref,
  items,
  rangeLabel,
  version,
  portrait,
  costs,
}: {
  ref: React.Ref<SVGSVGElement>;
  items: Metrics[];
  rangeLabel: string;
  version: string;
  portrait: boolean;
  costs: boolean;
}) {
  const [width, height] = portrait ? [864, 1080] : [1200, 675];
  const compare = items.length === 2;
  const pad = 48,
    top = 208,
    gap = 24;
  const w = width - 2 * pad,
    h = height - top - 80;
  const panelWidth = compare && !portrait ? (w - gap) / 2 : w;
  const panelHeight = compare && portrait ? (h - gap) / 2 : h;
  const id = useId();
  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fontFamily="Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif"
      role="group"
      aria-labelledby={`${id}-title`}
    >
      <title id={`${id}-title`}>
        {t("质量报告预览", "Quality report preview")}
      </title>
      <defs>
        <linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#17143e" />
          <stop offset=".58" stopColor="#302981" />
          <stop offset="1" stopColor="#6252ed" />
        </linearGradient>
      </defs>
      <rect width={width} height={height} fill={`url(#${id})`} />
      <g
        transform={`translate(${width - 105} 56)`}
        fill="none"
        stroke="#c9c4ff"
      >
        {[72, 108, 144, 180].map((r) => (
          <circle key={r} r={r} opacity=".26" />
        ))}
        <circle cx="-108" r="5" fill="#e2dfff" />
        <circle cy="108" r="5" fill="#e2dfff" />
        <path
          d="M-48 0h25l12-22L8 24 22 0h26"
          strokeWidth="6"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </g>
      <g transform={`translate(${pad} 0)`}>
        <g transform="translate(0 26) scale(.69)">
          <g transform="rotate(-32 32 32)">
            <path
              fill="#bbb5ff"
              d="M11 25 4 20Q0 18 1 23L3 32 1 41Q0 46 4 44L11 39A22 22 0 0 1 11 25M53 25 60 20Q64 18 63 23L61 32 63 41Q64 46 60 44L53 39A22 22 0 0 0 53 25"
            />
            <circle fill="white" cx="32" cy="32" r="18.5" />
          </g>
          <path
            d="M17 33h7l4-10 7 19 4-9h8"
            stroke={indigo}
            fill="none"
            strokeWidth="3.8"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>
        <text x="54" y="57" fontSize="26" fontWeight="700" fill="white">
          CandyWatch
        </text>
        <rect
          x="234"
          y="31"
          width="124"
          height="34"
          rx="17"
          fill="#ffffff"
          fillOpacity=".15"
        />
        <text
          x="296"
          y="54"
          textAnchor="middle"
          fontSize="18"
          fontWeight="600"
          fill="white"
        >
          {t("推理题", "Reasoning")} V{version}
        </text>
        <Line
          x={0}
          y={129}
          width={w - 160}
          size={52}
          weight={700}
          color="white"
        >
          {compare
            ? t("质量对比", "Quality comparison")
            : t("质量报告", "Quality report")}
        </Line>
        <Line x={0} y={174} width={w} size={24} color="#e4e2ff">
          {rangeLabel}
        </Line>
        {items.map((data, i) => (
          <g
            key={i}
            transform={`translate(${portrait ? 0 : i * (panelWidth + gap)} ${top + (portrait ? i * (panelHeight + gap) : 0)})`}
          >
            <Panel
              data={data}
              width={panelWidth}
              height={panelHeight}
              index={i}
              compare={compare}
              portrait={portrait}
              costs={costs}
            />
          </g>
        ))}
        <Line x={0} y={height - 33} width={w} size={20} color="#e0dfff">
          {t(
            "有效回答 = 通过 + 答错 + 格式错误 · 全部检测含超时、异常与响应不完整",
            "Valid = passed + wrong + format errors · Total includes timeouts, errors and incomplete responses",
          )}
        </Line>
      </g>
    </svg>
  );
}

async function png(source: Blob) {
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth * 2;
    canvas.height = image.naturalHeight * 2;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("PNG encoding failed")),
        "image/png",
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function Share({ config, stats, rangeLabel, version }: Props) {
  const unit = useCurrency();
  const options = useMemo(
    () => reports(config, stats, unit),
    [config, stats, unit],
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const title = useId();
  const [ids, setIds] = useState<string[]>([]);
  const [portrait, setPortrait] = useState(false);
  const [costs, setCosts] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = ids.flatMap((id) => options.filter((o) => o.id === id));
  const ready =
    ids.length > 0 &&
    selected.length === ids.length &&
    rangeLabel.trim() !== "";
  const compare = ids.length === 2;
  function open() {
    setIds(options.slice(0, 1).map((o) => o.id));
    setFailed(false);
    dialog.current?.showModal();
  }
  async function download(format: "png" | "svg") {
    if (!svg.current) return;
    setBusy(true);
    setFailed(false);
    try {
      const source = new Blob(
        [new XMLSerializer().serializeToString(svg.current)],
        { type: "image/svg+xml;charset=utf-8" },
      );
      const url = URL.createObjectURL(
        format === "png" ? await png(source) : source,
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `candywatch-v${version}-${compare ? "comparison" : "report"}.${format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="share-trigger"
        aria-haspopup="dialog"
        onClick={open}
        data-tip={t(
          "在本地生成质量报告，下载 PNG 或 SVG",
          "Create a local quality report as PNG or SVG",
        )}
      >
        <Share2 size={16} />
        <span>{t("分享", "Share")}</span>
      </button>
      {createPortal(
        <dialog
          className="share-dialog"
          ref={dialog}
          aria-labelledby={title}
          aria-describedby={`${title}-privacy`}
          onClose={() => setIds([])}
        >
          <div className="share-heading">
            <h2 id={title}>{t("分享质量报告", "Share quality report")}</h2>
            <button
              type="button"
              aria-label={t("关闭", "Close")}
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </button>
          </div>
          {ids.length > 0 && (
            <div className="share-body">
              <div className="share-preview">
                {ready ? (
                  <Report
                    ref={svg}
                    items={selected.map((o) => o.metrics)}
                    rangeLabel={rangeLabel}
                    version={version}
                    portrait={portrait}
                    costs={costs}
                  />
                ) : (
                  <p role="status">
                    {t(
                      "缺少时段或所选监控项的数据，请重新选择。",
                      "Missing time range or monitor data. Check your selection.",
                    )}
                  </p>
                )}
              </div>
              <div className="share-settings">
                <div
                  className="share-switch"
                  role="group"
                  aria-label={t("报告类型", "Report type")}
                >
                  <button
                    type="button"
                    aria-pressed={!compare}
                    onClick={() => setIds(ids.slice(0, 1))}
                  >
                    {t("单项", "Single")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={compare}
                    disabled={options.length < 2}
                    onClick={() => {
                      const other = options.find((o) => o.id !== ids[0]);
                      if (!compare && other) setIds([ids[0], other.id]);
                    }}
                  >
                    {t("对比", "Compare")}
                  </button>
                </div>
                {options.length < 2 && (
                  <small>
                    {t(
                      "对比需要两项在此时段有数据的监控。",
                      "Comparison requires two monitors with data in this period.",
                    )}
                  </small>
                )}
                {ids.map((id, i) => (
                  <label key={i} className="share-select">
                    {t("监控项", "Monitor")}
                    {compare && (i === 0 ? " A" : " B")}
                    <select
                      value={id}
                      onChange={(event) => {
                        const value = event.target.value;
                        setIds(
                          ids.map((old, j) =>
                            i === j ? value : old === value ? id : old,
                          ),
                        );
                      }}
                    >
                      {!options.some((o) => o.id === id) && (
                        <option value={id} disabled>
                          {t("无数据", "No data")}
                        </option>
                      )}
                      {options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name} · {o.model} · {count(o.metrics.total)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <div
                  className="share-switch"
                  role="group"
                  aria-label={t("画幅", "Aspect ratio")}
                >
                  <button
                    type="button"
                    aria-pressed={!portrait}
                    onClick={() => setPortrait(false)}
                  >
                    {t("横版", "Wide")} 16:9
                  </button>
                  <button
                    type="button"
                    aria-pressed={portrait}
                    onClick={() => setPortrait(true)}
                  >
                    {t("竖版", "Portrait")} 4:5
                  </button>
                </div>
                <label className="share-costs">
                  <input
                    type="checkbox"
                    checked={costs}
                    onChange={(e) => setCosts(e.target.checked)}
                  />
                  {t("包含预估费用", "Include estimated costs")} ({unit})
                </label>
              </div>
            </div>
          )}
          {!ids.length && (
            <p className="share-empty" role="status">
              {t(
                `所选时段暂无 V${version} 检测数据。`,
                `No V${version} checks in this period.`,
              )}
            </p>
          )}
          <div className="share-privacy" id={`${title}-privacy`}>
            <ShieldCheck size={18} />
            <p>
              {t(
                "仅在本地生成匿名图片，包含时段、题目版本、样本数、质量指标、耗时和可选费用。监控名称、模型、接口地址、密钥及回答均不导出。",
                "Generated locally. The anonymous image includes the period, question version, counts, rates, latency and optional costs. Monitor names, models, endpoints, keys and responses are excluded.",
              )}
            </p>
          </div>
          {failed && (
            <p className="share-error" role="alert">
              {t(
                "图片生成失败，请重试或更换格式。",
                "Image generation failed. Retry or choose another format.",
              )}
            </p>
          )}
          <div className="share-downloads">
            {(["svg", "png"] as const).map((format) => (
              <button
                key={format}
                type="button"
                disabled={!ready || busy}
                onClick={() => download(format)}
              >
                <Download size={16} />
                {t("下载", "Download")} {format.toUpperCase()}
              </button>
            ))}
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
