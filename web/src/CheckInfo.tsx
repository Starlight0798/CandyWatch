import { t, english } from "./i18n";
import type { Monitor, Run, State } from "./types";
import { blockedReason } from "./Providers";

export const verdictHelp = {
  pass: t(
    "回答符合格式，且与标准答案一致。",
    "The response follows the format and matches the answer.",
  ),
  wrong: t(
    "回答是合规整数，但与标准答案不同。",
    "The response is a valid integer but differs from the answer.",
  ),
  format: t(
    "去掉首尾空白后，回答应只有一个整数，不能有解释或多余的前导零。",
    "After trimming whitespace, only one integer is allowed, without explanations or extra leading zeros.",
  ),
  incomplete: t(
    "未收到完整回答。即使已出现正确数字，也不参与质量判定。",
    "The response was incomplete. Even a correct partial answer is excluded from quality grading.",
  ),
  timeout: t(
    "请求超时，计入可用率和端到端答对率的分母，不参与质量判定。",
    "The request timed out. It counts toward availability and end-to-end accuracy, but not quality grading.",
  ),
  error: t(
    "请求失败，不参与质量判定。请核对接口状态和下方错误信息。",
    "Request failed. It is excluded from quality grading. Check the HTTP status and error details.",
  ),
};

export function healthHint(m: Monitor, s: State) {
  const info: string[] = [];
  const active = Object.entries(s.incidents ?? {}).filter(
    ([, item]) => !item.Until || item.Until * 1000 > Date.now(),
  );
  const has = (prefix: string) =>
    active.some(([key]) => key.startsWith(prefix));
  if (has("auth:"))
    info.push(
      t(
        "鉴权失败，请核对密钥和模型访问权限。",
        "Authentication failed. Check the API key and model permissions.",
      ),
    );
  if (has("slow:"))
    info.push(
      t(
        "响应延迟达到告警阈值，请对比首字延迟与总耗时。",
        "Latency reached the alert threshold. Compare TTFT and total duration.",
      ),
    );
  if (has("warn"))
    info.push(
      t(
        "每日预算已使用至少 80%，请核对剩余额度。",
        "At least 80% of the daily budget has been used. Check remaining funds.",
      ),
    );
  if (!m.enabled)
    info.push(t("已暂停定时检测。", "Scheduled checks are paused."));
  if (s.blocked) info.push(blockedReason(s.blocked));
  if (s.offline)
    info.push(
      t(
        `接口告警：连续 ${m.consecutive} 次无法判定后触发。恢复进度 ${s.Up}/${m.recovery} 次连续有效回答。`,
        `Availability alert after ${m.consecutive} consecutive ungradable checks. Recovery: ${s.Up}/${m.recovery} consecutive gradable replies.`,
      ),
    );
  if (s.quality)
    info.push(
      t(
        `质量告警：连续 ${m.consecutive} 次失败，或最近 ${m.window} 次有效回答中失败至少 ${m.failures} 次。恢复进度 ${s.Good}/${m.recovery} 次连续通过。`,
        `Quality alert after ${m.consecutive} consecutive failures or ${m.failures} failures in ${m.window} gradable replies. Recovery: ${s.Good}/${m.recovery} consecutive passes.`,
      ),
    );
  if (s.inputHigh && m.inputThreshold != null)
    info.push(
      t(
        `输入超过 ${m.inputThreshold} Token。`,
        `Input exceeded ${m.inputThreshold} tokens.`,
      ),
    );
  if (s.peerHigh)
    info.push(
      t(
        "同轮线路的输入量差异达到告警阈值。",
        "Input differs from peer routes by the configured threshold.",
      ),
    );
  if (s.driftHigh)
    info.push(
      t(
        "输入量偏离历史基线，达到告警阈值。",
        "Input deviation from the historical baseline reached the alert threshold.",
      ),
    );
  if (!info.length) {
    if (!s.last)
      return t("尚未收到首次检测结果。", "No check has completed yet.");
    if (s.last.status === "pass")
      return t(
        "最近检测通过，当前没有活动告警。",
        "The latest check passed. No active health alerts.",
      );
    const quality = s.last.status === "wrong" || s.last.status === "format";
    info.push(
      quality
        ? t(
            `连续 ${s.Bad}/${m.consecutive} 次质量失败；最近 ${s.window.length}/${m.window} 次有效回答中有 ${s.window.split("-").length - 1} 次失败，满窗口阈值 ${m.failures} 次。`,
            `Consecutive quality failures: ${s.Bad}/${m.consecutive}. Window: ${s.window.length}/${m.window} replies, ${s.window.split("-").length - 1} failures (threshold ${m.failures} when full).`,
          )
        : t(
            `连续 ${s.Down}/${m.consecutive} 次无法判定，尚未触发接口告警。`,
            `Consecutive ungradable checks: ${s.Down}/${m.consecutive}. No availability alert yet.`,
          ),
    );
  }
  return info.join("\n");
}

export type RouteTotals = {
  pass: number;
  numeric: number;
  total: number;
  calls: number;
};
const rate = (n: number, d: number) =>
  d ? `${((100 * n) / d).toFixed(1)}%` : "—";
export function RouteRates({ totals }: { totals?: RouteTotals }) {
  const { pass, numeric, total, calls } = totals ?? {
    pass: 0,
    numeric: 0,
    total: 0,
    calls: 0,
  };
  const name = t("可用率 / 严格通过率", "Availability / strict pass rate");
  const text = `${rate(total, calls)} / ${rate(pass, total)}`;
  const hint = calls
    ? [
        t(`所选时段 · 共 ${calls} 次检测`, `Selected period · ${calls} checks`),
        ...(
          [
            [t("可用率", "Availability"), total, calls],
            [t("严格通过率", "Strict pass rate"), pass, total],
            [t("端到端答对率", "End-to-end accuracy"), pass, calls],
            [t("数学正确率", "Math accuracy"), pass, numeric],
            [t("格式遵循率", "Format compliance"), numeric, total],
          ] as const
        ).map(([label, n, d]) => `${label}  ${rate(n, d)}  (${n}/${d})`),
        t(
          "有效回答包括通过、答错和格式错误。",
          "Gradable replies include passes, wrong answers and format errors.",
        ),
      ].join("\n")
    : t("所选时段暂无检测记录。", "No checks in this period.");
  return (
    <button
      type="button"
      className="rate"
      aria-label={`${name}: ${text}`}
      data-explain
      data-tip={hint}
    >
      <small>{name}</small>
      {text}
    </button>
  );
}

export function lastCheckTime(r: Run) {
  const at = new Date(r.at * 1000);
  const sameDay = at.toDateString() === new Date().toDateString();
  return at.toLocaleString(
    english ? "en-GB" : "zh-CN",
    sameDay
      ? { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }
      : {
          month: "2-digit",
          day: "2-digit",
          ...(at.getFullYear() !== new Date().getFullYear()
            ? { year: "numeric" }
            : {}),
        },
  );
}
