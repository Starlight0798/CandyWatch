import { t } from "./i18n";
import "./ContextNotify.css";

type ContextNotifyConfig = {
  enabled: boolean;
  baseline: boolean;
  newMode: boolean;
  dailySummary: boolean;
  dailyCny?: number;
};

declare module "./types" {
  interface Monitor {
    contextNotify?: ContextNotifyConfig;
  }
}

const options = [
  [
    "baseline",
    "contextBaseline",
    t("输入基线升高与恢复", "Input increase and recovery"),
    t(
      "最近 5 次有效输入中，至少 4 次比此前 10 次的中位数增加 ≥512 Token 且增幅超过 50%。至少 4 次回到范围内时提醒恢复。",
      "Notify when at least 4 of the last 5 valid inputs exceed the previous 10-sample median by both ≥512 tokens and >50%. Notify again when at least 4 return to range.",
    ),
  ],
  [
    "newMode",
    "contextNewMode",
    t("新模式", "New pattern"),
    t(
      "最近 100 次有效输入中，新档位（±64 Token）累计出现 5 次后提醒，无需连续。",
      "Notify on the fifth occurrence of a new input level (±64 tokens) in the last 100 valid samples. Occurrences need not be consecutive.",
    ),
  ],
  [
    "dailySummary",
    "contextDailySummary",
    t("每日摘要", "Daily summary"),
    t(
      "按服务器本地时间，跨日后汇总前一天的输入差值和额外费用。",
      "Summarize the previous day’s input differences and extra cost after midnight (server time).",
    ),
  ],
] as const;

export function ContextNotify({ value }: { value?: ContextNotifyConfig }) {
  return (
    <div className="ce-context-notify">
      <label className="ce-choice ce-channel">
        <input
          type="checkbox"
          name="contextEnabled"
          defaultChecked={value?.enabled}
        />
        {t("启用上下文变化提醒", "Enable context reminders")}
      </label>
      <small>
        {t(
          "默认关闭。使用下方勾选的渠道，每类每天最多提醒一次，恢复另行通知。关闭总开关可保留选项。提醒不影响健康状态或排名。",
          "Off by default. Uses the channels below, at most once per type per day, with a separate recovery notice. Turning this off keeps your options. Health and rankings are unaffected.",
        )}
      </small>
      {options.map(([key, name, label, description]) => (
        <label key={name} className="ce-choice">
          <input type="checkbox" name={name} defaultChecked={value?.[key]} />
          <span>
            {label}
            <small>{description}</small>
          </span>
        </label>
      ))}
      <label className="ce-field">
        <span>
          {t("每日额外费用阈值（元）", "Daily extra cost threshold (CNY)")}
        </span>
        <input
          name="contextDailyCny"
          type="number"
          min="0"
          step="any"
          defaultValue={value?.dailyCny}
          placeholder={t(
            "留空关闭费用提醒",
            "Leave blank to disable cost reminders",
          )}
        />
        <small>
          {t(
            "相对未缓存基线，只累计已知的正差值，不计上限估算。超过阈值时每天提醒一次。",
            "Only known positive differences from the uncached baseline count. Upper bounds are excluded. Notify once per day above the threshold.",
          )}
        </small>
      </label>
    </div>
  );
}
