import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  Bell,
  BellRing,
  ChevronDown,
  Timer,
  Wallet,
  type LucideIcon,
  Building2,
  Check,
  CircleAlert,
  LoaderCircle,
  Plug,
  Trash2,
  X,
} from "lucide-react";
import type {
  Channel,
  Config,
  Connection,
  Currency,
  Monitor,
  Price,
  Provider,
} from "./types";
import { newId } from "./newId";
import { scheduleSeconds, dailyRequests, secondsPerDay } from "./schedule";
import { matchPrice } from "./pricing";
import { t, english } from "./i18n";
import "./editor.css";
import { ContextNotify } from "./ContextNotify";

type Props = {
  config: Config;
  usageKey: string;
  kind: "providers" | "connections" | "monitors" | "channels";
  id?: string;
  parentId?: string;
  copyId?: string;
  initialBatch?: boolean;
  close: () => void;
  save: (c: Config) => Promise<void>;
};

const titles = {
  providers: t("供应商", "provider"),
  connections: t("分组", "group"),
  monitors: t("监控", "monitor"),
  channels: t("通知渠道", "notification channel"),
};
const icons = {
  providers: Building2,
  connections: Plug,
  monitors: Activity,
  channels: Bell,
};
const protocols = {
  chat: "OpenAI · Chat Completions",
  responses: "OpenAI · Responses",
  anthropic: "Anthropic",
  gemini: "Gemini",
};
const destinations = {
  dingtalk: t("钉钉", "DingTalk"),
  bark: "Bark",
  telegram: "Telegram",
  webhook: "Webhook",
};

function upsert<T extends { id: string }>(
  items: T[],
  item: T,
  editing: boolean,
) {
  return editing
    ? items.map((old) => (old.id === item.id ? item : old))
    : [...items, item];
}

class FieldError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

function checkURL(value: string, field: string) {
  if (
    !/^https?:\/\//i.test(value) ||
    /[\s#]/.test(value) ||
    !URL.canParse(value)
  ) {
    throw new FieldError(
      field,
      t(
        "请输入有效的 HTTP(S) 地址，不能包含空格或 #。",
        "Enter a valid HTTP(S) URL without spaces or #.",
      ),
    );
  }
  const url = new URL(value);
  if (url.username || url.password)
    throw new FieldError(
      field,
      t(
        "地址中不能包含用户名或密码。",
        "The URL cannot contain a username or password.",
      ),
    );
  return url.pathname;
}

const efforts = {
  "": t("不指定", "Unspecified"),
  low: t("低 · low", "Low"),
  medium: t("中 · medium", "Medium"),
  high: t("高 · high", "High"),
};

function supportsEffort(protocol: Connection["protocol"]) {
  return protocol === "chat" || protocol === "responses";
}

function checkBase(
  base: string,
  protocol?: Connection["protocol"],
  field = "baseURL",
) {
  const path = checkURL(base, field).replace(/\/$/, "");
  const suffix = protocol === "gemini" ? "/v1beta" : "/v1";
  if (
    base.includes("?") ||
    !(protocol ? path.endsWith(suffix) : /\/v1(beta)?$/.test(path))
  )
    throw new FieldError(
      field,
      t(
        `基础地址应以 ${protocol ? suffix : "/v1 或 /v1beta"} 结尾，且不能包含查询参数。`,
        `The base URL must end in ${protocol ? suffix : "/v1 or /v1beta"} and contain no query parameters.`,
      ),
    );
}

function effectiveBase(base: string, provider: Provider) {
  return base === "" ? provider.baseURL : base;
}

function checkProbe(
  base: string,
  group: Connection,
  m: Pick<Monitor, "protocol" | "model" | "effort" | "maxTokens">,
) {
  const protocol = m.protocol === "" ? group.protocol : m.protocol;
  if (!Object.hasOwn(protocols, protocol))
    throw new FieldError(
      "protocol",
      t("请选择有效的监控协议。", "Select a valid monitor protocol."),
    );
  checkBase(base, protocol, "protocol");
  if (
    !Object.hasOwn(efforts, m.effort) ||
    (m.effort !== "" && !supportsEffort(protocol))
  )
    throw new FieldError(
      "effort",
      t(
        "仅 Chat 和 Responses 支持推理强度，请选择「不指定」或更改协议。",
        "Only Chat and Responses support reasoning effort. Select “Unspecified” or change the protocol.",
      ),
    );
  if (protocol === "anthropic" && m.maxTokens <= 0)
    throw new FieldError(
      "maxTokens",
      t(
        "Anthropic 的最大输出必须为正整数。",
        "Anthropic requires a positive integer for maximum output tokens.",
      ),
    );
  if (
    protocol === "gemini" &&
    (/[\/\\:?#%]/.test(m.model) || /^\.{1,2}$/.test(m.model))
  )
    throw new FieldError(
      "model",
      t(
        "Gemini 请填写不含路径的模型 ID。",
        "For Gemini, enter a model ID without a path.",
      ),
    );
}

function credentials(
  data: FormData,
  prefix: string,
  item: Connection | undefined,
  keep: boolean,
) {
  const value = (name: string) => {
    const field = data.get(prefix + name);
    if (typeof field !== "string")
      throw new Error(
        t(
          "分组凭据字段缺失，请重新打开表单。",
          "Group credential fields are missing. Reopen the form.",
        ),
      );
    return field.trim();
  };
  const key = value("key");
  if (!keep && !key)
    throw new FieldError(
      prefix + "key",
      t(
        "新建分组或更改有效地址、默认协议时，请填写 API 密钥。",
        "Enter the API key when creating a group or changing its effective URL or default protocol.",
      ),
    );
  function object(
    field: "headers" | "extraBody",
    configured: boolean | undefined,
  ) {
    const raw = value(field);
    const label =
      field === "headers"
        ? t("自定义请求头", "custom headers")
        : t("额外参数", "extra parameters");
    if (!raw) {
      if (!keep && configured)
        throw new FieldError(
          prefix + field,
          t(
            `请重新填写${label}，或输入 {} 清除。`,
            `Re-enter the ${label} or enter {} to clear them.`,
          ),
        );
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      throw new FieldError(
        prefix + field,
        t(`${label}的 JSON 格式无效。`, `Invalid JSON for ${label}.`),
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new FieldError(
        prefix + field,
        t(`${label}必须是 JSON 对象。`, `Enter ${label} as a JSON object.`),
      );
    return parsed as Record<string, unknown>;
  }
  const headers = object("headers", item?.hasHeaders);
  if (headers && Object.values(headers).some((v) => typeof v !== "string"))
    throw new FieldError(
      prefix + "headers",
      t(
        "自定义请求头的值必须是字符串。",
        "Custom header values must be strings.",
      ),
    );
  if (
    headers &&
    Object.keys(headers).some((name) => name.toLowerCase() === "accept")
  )
    throw new FieldError(
      prefix + "headers",
      t(
        "Accept 由探测模式决定，不能自定义。",
        "Probe mode sets Accept. You cannot override it.",
      ),
    );
  const extraBody = object("extraBody", item?.hasExtraBody);
  if (
    extraBody &&
    Object.keys(extraBody).some((name) =>
      /^stream(options)?$/i.test(name.replace(/[-_]/g, "")),
    )
  )
    throw new FieldError(
      prefix + "extraBody",
      t(
        "stream 和 stream_options 由探测模式决定，不能自定义。",
        "Probe mode sets stream and stream_options. You cannot override them.",
      ),
    );
  return {
    ...(key && { key }),
    ...(headers && { headers: headers as Record<string, string> }),
    ...(extraBody && { extraBody }),
  };
}

function modelsFrom(value: string) {
  return [
    ...new Set(
      value
        .split(/[\n,，]/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

function parseStream(value: string): Monitor["stream"] {
  if (value === "") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new FieldError(
    "stream",
    t("请选择有效的探测模式。", "Select a valid probe mode."),
  );
}

export function monitorPlan(
  config: Config,
  groups: Connection[],
  models: string[],
  levels: Monitor["effort"][],
  protocol: Monitor["protocol"],
  stream: Monitor["stream"],
  id?: string,
) {
  const targets: {
    group: Connection;
    model: string;
    effort: Monitor["effort"];
  }[] = [];
  let duplicates = 0;
  for (const group of groups) {
    const resolved = (p: Monitor["protocol"]) =>
      p === "" ? group.protocol : p;
    const existing = new Set<string>();
    let original: string | undefined;
    for (const m of config.monitors) {
      if (
        m.connection !== group.id ||
        resolved(m.protocol) !== resolved(protocol) ||
        (m.stream ?? group.stream) !== (stream ?? group.stream)
      )
        continue;
      const key = JSON.stringify([m.model, m.effort]);
      if (m.id === id) original = key;
      else existing.add(key);
    }
    // 允许编辑历史上已经重复的监控，但不新增重复组合。
    if (original !== undefined) existing.delete(original);
    for (const model of models)
      for (const effort of levels) {
        if (existing.has(JSON.stringify([model, effort]))) duplicates++;
        else targets.push({ group, model, effort });
      }
  }
  return { targets, duplicates, stream };
}

type Rates = Pick<Price, "input" | "output" | "cached">;

function hasPrice(
  prices: Price[],
  model: string,
  {
    inputPrice,
    outputPrice,
    priceId,
  }: Pick<Monitor, "inputPrice" | "outputPrice" | "priceId">,
) {
  if (inputPrice !== null && outputPrice !== null) return true;
  return priceId !== undefined
    ? prices.some((p) => p.id === priceId)
    : matchPrice(prices, model) !== undefined;
}

function checkSharedBudget(config: Config, groups: Set<string>) {
  for (const m of config.monitors) {
    if (groups.has(m.connection) && !hasPrice(config.prices, m.model, m))
      throw new FieldError(
        "dailyBudget",
        t(
          `请先为监控「${m.name}」设置有效价格，再启用共享预算。`,
          `Set a valid price for monitor “${m.name}” before enabling a shared budget.`,
        ),
      );
  }
}

const maxReminderMinutes = 525_600;
const maxLatencyMS = 300_000;
const maxTokenPrice = 1_000_000_000;
const maxRecharge = 1_000_000_000;
const maxInputRatio = 1_000;
const maxBackoffFactor = 30;

function updatedConfig(
  { config, kind, id, copyId }: Props,
  data: FormData,
): Config {
  const text = (field: string) => {
    const value = data.get(field);
    if (typeof value !== "string")
      throw new Error(
        t(`缺少表单字段：${field}。`, `Missing form field: ${field}.`),
      );
    return value.trim();
  };
  const common = { id: id ?? newId(), name: text("name") };
  if (!common.name && (kind !== "monitors" || id !== undefined))
    throw new FieldError("name", t("请填写名称。", "Enter a name."));
  const enabled = data.has("enabled");
  const budget = kind === "channels" ? "" : text("dailyBudget");
  const dailyBudget = budget === "" ? null : Number(budget);
  if (
    dailyBudget !== null &&
    (!Number.isFinite(dailyBudget) || dailyBudget <= 0)
  )
    throw new FieldError(
      "dailyBudget",
      t("每日预算必须大于 0。", "The daily budget must be greater than 0."),
    );
  const budgetUnit = (): Currency => {
    const unit = text("budgetUnit");
    if (unit !== "CNY" && unit !== "USD")
      throw new FieldError(
        "budgetUnit",
        t("请选择预算币种。", "Select a budget currency."),
      );
    return unit;
  };

  if (kind === "providers") {
    const website = text("website");
    if (website) checkURL(website, "website");
    const baseURL = text("baseURL");
    if (website.includes("?"))
      throw new FieldError(
        "website",
        t(
          "官网地址不能包含查询参数。",
          "The website URL cannot contain query parameters.",
        ),
      );
    if (baseURL) checkBase(baseURL);
    const paid = Number(text("paid"));
    const credits = Number(text("credits"));
    if (!(paid > 0 && paid <= maxRecharge))
      throw new FieldError(
        "paid",
        t(
          "实付金额必须大于 0 且不超过 10 亿。",
          "The amount paid must be greater than 0 and at most 1 billion.",
        ),
      );
    if (!(credits > 0 && credits <= maxRecharge))
      throw new FieldError(
        "credits",
        t(
          "到账额度必须大于 0 且不超过 10 亿。",
          "Credits received must be greater than 0 and at most 1 billion.",
        ),
      );
    if (paid / credits < 1 / maxRecharge || paid / credits > maxRecharge)
      throw new FieldError(
        "credits",
        t(
          "实付与到账的比例须在 0.000000001 至 10 亿之间。",
          "The ratio of amount paid to credits received must be between 0.000000001 and 1 billion.",
        ),
      );
    if (id !== undefined && dailyBudget !== null)
      checkSharedBudget(
        config,
        new Set(
          config.connections.filter((c) => c.provider === id).map((c) => c.id),
        ),
      );
    const provider = {
      ...common,
      website,
      notes: text("notes"),
      baseURL,
      enabled,
      dailyBudget,
      budgetUnit: budgetUnit(),
      paid,
      credits,
    };
    const prior = config.providers.find((p) => p.id === id);
    const connections = config.connections.map((c) => {
      if (
        !prior ||
        prior.baseURL === baseURL ||
        c.provider !== id ||
        c.baseURL !== ""
      )
        return c;
      checkBase(baseURL, c.protocol);
      return { ...c, ...credentials(data, `${c.id}:`, c, false) };
    });
    return {
      ...config,
      providers: upsert(config.providers, provider, !!prior),
      connections,
    };
  }

  if (kind === "connections") {
    const prior = config.connections.find((c) => c.id === id);
    const provider = config.providers.find((p) => p.id === text("provider"));
    if (!provider || (prior && provider.id !== prior.provider))
      throw new Error(
        t(
          "请选择有效供应商，已有分组不能更换供应商。",
          "Select a valid provider. Existing groups cannot change providers.",
        ),
      );
    const protocol = text("protocol") as Connection["protocol"];
    if (!Object.hasOwn(protocols, protocol))
      throw new Error(
        t("请选择有效的默认协议。", "Select a valid default protocol."),
      );
    const baseURL = text("baseURL");
    const base = effectiveBase(baseURL, provider);
    checkBase(base, protocol);
    const multiplier = Number(text("multiplier"));
    if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 1e9)
      throw new FieldError(
        "multiplier",
        t(
          "费用倍率必须大于 0 且不超过 10 亿。",
          "The cost multiplier must be greater than 0 and at most 1 billion.",
        ),
      );
    const keep =
      prior?.protocol === protocol &&
      effectiveBase(prior.baseURL, provider) === base;
    if (id !== undefined && dailyBudget !== null)
      checkSharedBudget(config, new Set([id]));
    const connection = {
      ...common,
      provider: provider.id,
      protocol,
      stream: data.has("stream"),
      baseURL,
      enabled,
      dailyBudget,
      budgetUnit: budgetUnit(),
      multiplier,
      assumeUncached: data.has("assumeUncached"),
      ...credentials(data, "", prior, keep),
    };
    for (const m of config.monitors) {
      if (m.connection !== id) continue;
      try {
        checkProbe(base, connection, m);
      } catch (err) {
        if (!(err instanceof Error)) throw err;
        throw new Error(
          t(
            `请先调整监控「${m.name}」：${err.message}`,
            `Update monitor “${m.name}” first: ${err.message}`,
          ),
        );
      }
    }
    return {
      ...config,
      connections: upsert(config.connections, connection, !!prior),
    };
  }

  if (kind === "channels") {
    const channelKind = text("kind") as Channel["kind"];
    const changed =
      config.channels.find((c) => c.id === id)?.kind !== channelKind;
    const url = text("url");
    const secret = data.has("secret") ? text("secret") : "";
    const bot = channelKind === "telegram" && data.has("bot");
    const siteURL = channelKind === "telegram" ? text("siteURL") : "";
    if (changed && !url)
      throw new FieldError(
        "url",
        channelKind === "telegram"
          ? t("请填写聊天 ID。", "Enter a chat ID.")
          : t("请填写通知地址。", "Enter a notification URL."),
      );
    if (channelKind === "telegram") {
      if (bot && url && !/^[1-9]\d*$/.test(url))
        throw new FieldError(
          "url",
          t(
            "启用机器人轮询需要正整数的私聊 Chat ID。",
            "Bot polling requires a private chat ID that is a positive integer.",
          ),
        );
      if (url && !/^(-?\d+|@[\w]+)$/.test(url))
        throw new FieldError(
          "url",
          t(
            "聊天 ID 应为数字或 @频道名。",
            "Enter a numeric chat ID or @channelname.",
          ),
        );
      if (changed && !secret)
        throw new FieldError(
          "secret",
          t("请填写 Telegram 机器人令牌。", "Enter the Telegram bot token."),
        );
      if (siteURL) {
        checkURL(siteURL, "siteURL");
        if (!/^https?:\/\/[^/?#@\\]+\/?$/i.test(siteURL))
          throw new FieldError(
            "siteURL",
            t(
              "站点地址只允许协议、主机和可选端口。",
              "The site URL can only include a scheme, host and optional port.",
            ),
          );
      }
    } else if (url) {
      const path = checkURL(url, "url");
      if (channelKind === "bark" && !/[^/]/.test(path))
        throw new FieldError(
          "url",
          t(
            "Bark 地址必须包含设备密钥。",
            "The Bark URL must include the device key.",
          ),
        );
    }
    const positiveInt = (field: string, label: string, max: number) => {
      const value = Number(text(field));
      if (!Number.isInteger(value) || value < 1 || value > max)
        throw new FieldError(
          field,
          t(
            `${label}必须是 1 至 ${max} 的整数。`,
            `${label} must be an integer from 1 to ${max}.`,
          ),
        );
      return value;
    };
    const reportTime = data.has("report") ? text("reportTime") : undefined;
    if (
      reportTime !== undefined &&
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(reportTime)
    )
      throw new FieldError(
        "reportTime",
        t(
          "请按 HH:MM 填写日报发送时间。",
          "Enter the daily report time in HH:MM format.",
        ),
      );
    const channel: Channel = {
      ...common,
      kind: channelKind,
      ...(url && { url }),
      ...(secret || data.has("clearSecret") ? { secret } : {}),
      ...(bot && { bot }),
      ...(siteURL && { siteURL }),
      ...(reportTime && { reportTime }),
      ...(data.has("aggregate") && { aggregate: true }),
      ...(data.has("startup") && { startup: true }),
      ...(data.has("reminders") && {
        remindAfter: positiveInt(
          "remindAfter",
          t("首次提醒时间", "First reminder delay"),
          maxReminderMinutes,
        ),
        remindEvery: positiveInt(
          "remindEvery",
          t("提醒间隔", "Reminder interval"),
          maxReminderMinutes,
        ),
      }),
      ...(data.has("budgetWarning") && { budgetWarning: true }),
      ...(data.has("budgetExhausted") && { budgetExhausted: true }),
      ...(data.has("runsExhausted") && { runsExhausted: true }),
      ...(data.has("authFailed") && { authFailed: true }),
      ...(data.has("latency") && {
        latencyMS: positiveInt(
          "latencyMS",
          t("延迟阈值", "Latency threshold"),
          maxLatencyMS,
        ),
      }),
    };
    return {
      ...config,
      channels: upsert(config.channels, channel, id !== undefined),
    };
  }

  const prior = config.monitors.find((m) => m.id === id);
  const source = config.monitors.find((m) => m.id === copyId);
  const batch = data.has("batch");
  const groups = [...new Set(data.getAll("connection"))].map((value) => {
    const group = config.connections.find((c) => c.id === value);
    if (!group || group.id === source?.connection)
      throw new Error(
        t("请选择有效的目标分组。", "Select a valid target group."),
      );
    if (prior && prior.connection !== group.id)
      throw new Error(
        t(
          "更换分组请使用复制监控。",
          "Copy the monitor to use a different group.",
        ),
      );
    return group;
  });
  if (!groups.length)
    throw new FieldError(
      "connection",
      t("请至少选择一个分组。", "Select at least one group."),
    );
  const protocol = text("protocol") as Monitor["protocol"];
  const stream = parseStream(text("stream"));
  const models = batch
    ? modelsFrom(text("model"))
    : [text("model")].filter(Boolean);
  if (!models.length)
    throw new FieldError("model", t("请填写模型 ID。", "Enter a model ID."));
  const levels = [...new Set(data.getAll("effort"))] as Monitor["effort"][];
  if (!levels.length)
    throw new FieldError(
      "effort",
      t(
        "请选择推理强度，可选「不指定」。",
        "Select a reasoning effort level or “Unspecified”.",
      ),
    );
  if (
    (prior && batch) ||
    (!batch && (groups.length !== 1 || levels.length !== 1))
  )
    throw new Error(
      t(
        "单条监控只能选择一个分组和一种推理强度。",
        "A single monitor supports only one group and one reasoning effort level.",
      ),
    );
  const { targets, duplicates } = monitorPlan(
    config,
    groups,
    models,
    levels,
    protocol,
    stream,
    id,
  );
  if (!targets.length)
    throw new FieldError(
      "model",
      t(
        "同分组、协议、探测模式、模型和推理强度的监控已存在。",
        "A monitor with this group, protocol, probe mode, model and reasoning effort already exists.",
      ),
    );
  if (targets.length + duplicates > 1 && !data.has("confirmed"))
    throw new FieldError(
      "confirmed",
      t("请先确认批量创建预览。", "Confirm the batch preview first."),
    );
  const number = (field: string) => {
    const value = Number(text(field));
    if (!Number.isSafeInteger(value))
      throw new FieldError(
        field,
        t(
          "请填写有效范围内的整数。",
          "Enter an integer within the allowed range.",
        ),
      );
    return value;
  };
  const interval = number("interval"),
    timeout = number("timeout");
  const schedule = data.has("schedule")
    ? {
        start: text("scheduleStart"),
        end: text("scheduleEnd"),
        interval: number("scheduleInterval"),
      }
    : undefined;
  if (schedule) {
    if (!scheduleSeconds(schedule))
      throw new FieldError(
        "scheduleEnd",
        t(
          "请填写不同的起止时间（HH:mm）。",
          "Enter different start and end times (HH:mm).",
        ),
      );
    if (schedule.interval < 10 || schedule.interval > secondsPerDay)
      throw new FieldError(
        "scheduleInterval",
        t(
          "分时间隔须为 10–86400 秒。",
          "The scheduled interval must be 10–86400 seconds.",
        ),
      );
    if (timeout > schedule.interval)
      throw new FieldError(
        "timeout",
        t(
          "超时时间不能超过分时间隔。",
          "The timeout cannot exceed the scheduled interval.",
        ),
      );
  }
  const window = number("window"),
    failures = number("failures");
  if (timeout > interval)
    throw new FieldError(
      "timeout",
      t(
        "超时时间不能超过监控间隔。",
        "The timeout cannot exceed the monitor interval.",
      ),
    );
  if (failures > window)
    throw new FieldError(
      "failures",
      t(
        "失败次数不能超过窗口大小。",
        "The failure count cannot exceed the window size.",
      ),
    );
  const price = (field: string) => {
    const raw = text(field);
    if (raw === "") return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > maxTokenPrice)
      throw new FieldError(
        field,
        t(
          "单价须在 0 至 10 亿美元之间。",
          "The unit price must be between $0 and $1 billion.",
        ),
      );
    return value;
  };
  const mode = text("priceMode");
  if (mode !== "auto" && mode !== "manual" && mode !== "custom")
    throw new FieldError(
      "priceMode",
      t("请选择计价方式。", "Select a pricing method."),
    );
  const inputPrice = mode === "custom" ? price("inputPrice") : null;
  const outputPrice = mode === "custom" ? price("outputPrice") : null;
  if (mode === "custom" && (inputPrice === null || outputPrice === null))
    throw new FieldError(
      inputPrice === null ? "inputPrice" : "outputPrice",
      t(
        "自定义价格需同时填写输入和输出单价。",
        "Custom pricing requires both input and output prices.",
      ),
    );
  const cachedPrice = mode === "custom" ? price("cachedPrice") : null;
  const priceId = mode === "manual" ? text("priceId") : undefined;
  if (mode === "manual" && !config.prices.some((p) => p.id === priceId))
    throw new FieldError(
      "priceId",
      t("请选择有效的价格条目。", "Select a valid price entry."),
    );
  const optionalCount = (field: string, label: string) => {
    if (text(field) === "") return null;
    const value = number(field);
    if (value <= 0)
      throw new FieldError(
        field,
        t(`${label}必须为正整数。`, `${label} must be a positive integer.`),
      );
    return value;
  };
  const optionalRatio = (field: string) => {
    const raw = text(field);
    if (raw === "") return null;
    const value = Number(raw);
    if (!(value > 1 && value <= maxInputRatio))
      throw new FieldError(
        field,
        t(
          `告警倍率须大于 1 且不超过 ${maxInputRatio}。`,
          `The alert multiplier must be greater than 1 and at most ${maxInputRatio}.`,
        ),
      );
    return value;
  };
  const backoffFactor = optionalCount(
    "backoffFactor",
    t("退避倍率", "Backoff multiplier"),
  );
  if (
    backoffFactor !== null &&
    (backoffFactor < 2 || backoffFactor > maxBackoffFactor)
  )
    throw new FieldError(
      "backoffFactor",
      t(
        `退避倍率须为 2 至 ${maxBackoffFactor} 的整数。`,
        `The backoff multiplier must be an integer from 2 to ${maxBackoffFactor}.`,
      ),
    );
  const threshold = text("contextDailyCny");
  const contextNotify = {
    enabled: data.has("contextEnabled"),
    baseline: data.has("contextBaseline"),
    newMode: data.has("contextNewMode"),
    dailySummary: data.has("contextDailySummary"),
    dailyCny: threshold === "" ? undefined : Number(threshold),
  };
  if (
    contextNotify.dailyCny !== undefined &&
    (!Number.isFinite(contextNotify.dailyCny) || contextNotify.dailyCny <= 0)
  )
    throw new FieldError(
      "contextDailyCny",
      t("额外费用阈值须大于 0。", "The extra cost threshold must be positive."),
    );
  const hasContextRule =
    contextNotify.baseline ||
    contextNotify.newMode ||
    contextNotify.dailySummary ||
    contextNotify.dailyCny !== undefined;
  if (contextNotify.enabled && !data.has("channels"))
    throw new FieldError(
      "contextEnabled",
      t("启用上下文提醒需绑定通知渠道。", "Context reminders require a notification channel."),
    );
  if (contextNotify.enabled && !hasContextRule)
    throw new FieldError(
      "contextEnabled",
      t("请至少选择一项上下文提醒。", "Choose at least one context reminder."),
    );
  const settings = {
    protocol,
    stream,
    enabled,
    maxTokens: number("maxTokens"),
    interval,
    ...(schedule && { schedule }),
    timeout,
    window,
    failures,
    consecutive: number("consecutive"),
    recovery: number("recovery"),
    channels: data.getAll("channels") as string[],
    ...(hasContextRule && { contextNotify }),
    inputPrice,
    outputPrice,
    cachedPrice,
    ...(priceId !== undefined && { priceId }),
    budgetUnit: budgetUnit(),
    backoffFactor,
    peerRatio: optionalRatio("peerRatio"),
    driftRatio: optionalRatio("driftRatio"),
    runLimit: optionalCount("runLimit", t("运行次数上限", "Run limit")),
    dailyBudget,
    inputThreshold: optionalCount(
      "inputThreshold",
      t("输入告警阈值", "Input alert threshold"),
    ),
  };
  const monitors = targets.map(({ group, model, effort }, index) => {
    const provider = config.providers.find((p) => p.id === group.provider);
    if (!provider)
      throw new Error(
        t(
          `分组「${group.name}」的供应商不存在。`,
          `The provider for group “${group.name}” does not exist.`,
        ),
      );
    if (
      (dailyBudget !== null ||
        provider.dailyBudget !== null ||
        group.dailyBudget !== null) &&
      !hasPrice(config.prices, model, settings)
    )
      throw new FieldError(
        "priceMode",
        t(
          `分组「${group.name}」的监控受预算限制，模型「${model}」需关联价格或自定义单价。`,
          `A budget applies to monitors in group “${group.name}”. Link a price or set custom prices for “${model}”.`,
        ),
      );
    const name = !common.name
      ? `${provider.name} · ${group.name}`
      : targets.length + duplicates === 1
        ? common.name
        : [common.name, group.name, model, effort].filter(Boolean).join(" · ");
    const monitor = {
      ...settings,
      id: index === 0 ? common.id : newId(),
      name,
      connection: group.id,
      model,
      effort,
    };
    checkProbe(effectiveBase(group.baseURL, provider), group, monitor);
    return monitor;
  });
  return {
    ...config,
    monitors: prior
      ? upsert(config.monitors, monitors[0], true)
      : [...config.monitors, ...monitors],
  };
}

function expandSection(field: Element) {
  const section = field.closest("details");
  if (section) section.open = true;
}

function focusField(root: HTMLElement, name: string) {
  const field = root.querySelector<HTMLElement>(
    `[name="${CSS.escape(name)}"]:enabled:not([type=hidden])`,
  );
  if (!field) return;
  expandSection(field);
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "center" });
}

function AdvancedSection({
  icon: Icon,
  title,
  hint,
  children,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <details className="ce-section">
      <summary
        data-tip={t(`展开或收起${title}`, `Expand or collapse ${title}`)}
      >
        <Icon size={17} />
        <span>{title}</span>
        <small>{hint}</small>
        <ChevronDown className="ce-chevron" size={16} />
      </summary>
      <div className="ce-stack">{children}</div>
    </details>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="ce-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

type Budget = Pick<Monitor, "dailyBudget" | "budgetUnit">;

function initialBudget(item?: Budget): Budget {
  return item
    ? { dailyBudget: item.dailyBudget, budgetUnit: item.budgetUnit }
    : { dailyBudget: null, budgetUnit: "CNY" };
}

function BudgetFields({
  budget,
  onChange,
  ratios,
  perMonitor = false,
}: {
  budget: Budget;
  onChange: (value: Budget) => void;
  ratios: number[];
  perMonitor?: boolean;
}) {
  const { dailyBudget, budgetUnit } = budget;
  const cny = budgetUnit === "CNY";
  return (
    <div className="ce-budget">
      <div className="ce-grid">
        <Field
          label={
            perMonitor
              ? t("每条监控的每日预算", "Daily budget per monitor")
              : t("每日共享预算", "Shared daily budget")
          }
        >
          <input
            type="number"
            name="dailyBudget"
            min={0}
            step="any"
            defaultValue={dailyBudget ?? ""}
            onChange={(e) =>
              onChange({
                ...budget,
                dailyBudget: previewValue(e.currentTarget),
              })
            }
            placeholder={t("留空不限预算", "Leave blank for no limit")}
            data-tip={t(
              "按服务器本地时间每日零点重置",
              "Resets at midnight, server local time",
            )}
          />
        </Field>
        <Field label={t("预算币种", "Budget currency")}>
          <select
            name="budgetUnit"
            required
            value={budgetUnit}
            onChange={(e) =>
              onChange({ ...budget, budgetUnit: e.target.value as Currency })
            }
          >
            <option value="CNY">
              {t("人民币 · CNY（预估成本）", "CNY (estimated cost)")}
            </option>
            <option value="USD">
              {t("美元 · USD（额度）", "USD (credits)")}
            </option>
          </select>
        </Field>
      </div>
      {dailyBudget !== null && dailyBudget > 0 && (
        <strong aria-live="polite">
          {perMonitor ? t("每条", "Per monitor:") : t("共享", "Shared:")}{" "}
          {estimateAmount(dailyBudget, budgetUnit)} / {t("天", "day")}
          {[...new Set(ratios)].map((ratio) => (
            <span key={ratio}>
              {" "}
              ≈{" "}
              {estimateAmount(
                cny ? dailyBudget / ratio : dailyBudget * ratio,
                cny ? "USD" : "CNY",
              )}
              {t(`（按 ${ratioText(ratio)}）`, ` (at ${ratioText(ratio)})`)}
            </span>
          ))}
        </strong>
      )}
      <small>
        {perMonitor
          ? t(
              "监控、分组或供应商设有预算时，模型必须有有效价格。",
              "Models need a valid price if the monitor, group or provider has a budget. ",
            )
          : t(
              "所有下级监控共享，设限前需为每条监控配置有效价格。",
              "All monitors here share this budget. Set a valid price for each before adding a limit. ",
            )}
        {t(
          "按服务器本地时间每日零点重置。达到预算或费用未知时暂停后续运行，最后一笔可能超出预算。",
          "The budget resets at midnight, server local time. Runs pause when the budget is reached or costs are unknown. The last run may exceed the budget.",
        )}
      </small>
    </div>
  );
}

function ratioText(ratio: number) {
  return `${estimateAmount(ratio, "CNY")} / $1`;
}

function effectiveRate(ratio: number, multiplier: number) {
  return t(
    `继承供应商 ${ratioText(ratio)} × 分组倍率 ${multiplier}，实际 ${ratioText(ratio * multiplier)}`,
    `Provider rate ${ratioText(ratio)} × group multiplier ${multiplier} = effective rate ${ratioText(ratio * multiplier)}`,
  );
}

// Keep saved values local to the editor and unmount them on destination changes.
function SavedField({
  id,
  revision,
  name,
}: {
  id: string;
  revision: number;
  name: "headers" | "extraBody" | "url";
}) {
  const resource = name === "url" ? "channels" : "connections";
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetch(
      `./api/${resource}/${encodeURIComponent(id)}/${name}?revision=${revision}`,
      {
        signal,
        cache: "no-store",
        headers: { "X-CandyWatch": "1" },
      },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const value = await response.json();
        if (!signal.aborted)
          setText(name === "url" ? value : JSON.stringify(value, null, 2));
      })
      .catch(() => {
        if (!signal.aborted) setText(null);
      });
    return () => controller.abort();
  }, [id, name, resource, revision]);
  const props = {
    name,
    defaultValue: text ?? "",
    readOnly: text === undefined,
    autoComplete: "off",
    spellCheck: false,
    placeholder:
      text === undefined
        ? t("正在读取…", "Loading…")
        : t("留空保留原值", "Leave blank to keep the current value"),
  };
  const key = text === undefined ? "loading" : "ready";
  return (
    <>
      {text === null && (
        <small role="alert">
          {t(
            "读取失败，请重新打开编辑器。留空保留原值。",
            "Could not load the saved value. Reopen the editor or leave blank to keep it.",
          )}
        </small>
      )}
      {name === "url" ? (
        <input key={key} type="text" {...props} />
      ) : (
        <textarea
          key={key}
          {...props}
          rows={text ? Math.min(8, text.split("\n").length) : 2}
        />
      )}
    </>
  );
}

function CredentialFields({
  item,
  keep,
  revision,
  prefix = "",
}: {
  item?: Connection;
  keep: boolean;
  revision?: number;
  prefix?: string;
}) {
  return (
    <>
      <Field
        label={t("API 密钥", "API key")}
        hint={
          item && !keep
            ? t(
                "有效地址或默认协议已变更，请重填密钥和已设置的参数。",
                "The effective URL or default protocol changed. Re-enter the key and any configured parameters.",
              )
            : undefined
        }
      >
        <input
          name={prefix + "key"}
          type="password"
          autoComplete="new-password"
          required={!keep}
          placeholder={
            keep
              ? t("留空保留原密钥", "Leave blank to keep the current key")
              : t("输入 API Key", "Enter API key")
          }
          data-tip={t("密钥保存后不回显", "The key is hidden after saving")}
        />
      </Field>
      <div className="ce-stack ce-custom">
        <small>
          {t(
            "请求头和额外参数均为 JSON 对象，编辑分组时可查看和复制。留空保留，输入 {} 清除。",
            "Headers and extra parameters are JSON objects. You can view and copy both when editing a group. Leave blank to keep or enter {} to clear.",
          )}
        </small>
        {(
          [
            ["headers", t("自定义请求头", "Custom headers"), item?.hasHeaders],
            [
              "extraBody",
              t("额外参数", "Extra parameters"),
              item?.hasExtraBody,
            ],
          ] as const
        ).map(([field, label, configured]) => (
          <Field
            key={field}
            label={`${label}${configured ? (keep ? t("（已设置）", " (configured)") : t("（需重填）", " (re-enter)")) : t("（可选）", " (optional)")}`}
          >
            {item && configured && keep && revision !== undefined ? (
              <SavedField
                key={`${item.id}:${revision}`}
                name={field}
                id={item.id}
                revision={revision}
              />
            ) : (
              <textarea
                name={prefix + field}
                rows={2}
                autoComplete="off"
                spellCheck={false}
                required={configured && !keep}
                data-tip={
                  field === "headers"
                    ? t(
                        "请求头的值必须是字符串，不能覆盖 Accept",
                        "Header values must be strings. You cannot override Accept.",
                      )
                    : t(
                        "附加到请求体的 JSON 字段，不能覆盖 stream 或 stream_options",
                        "JSON fields added to the request body. You cannot override stream or stream_options.",
                      )
                }
                placeholder={
                  configured
                    ? keep
                      ? t(
                          "留空保留原值",
                          "Leave blank to keep the current value",
                        )
                      : t(
                          "重新填写或输入 {} 清除",
                          "Re-enter the value or enter {} to clear it",
                        )
                    : field === "headers"
                      ? '{"X-Project": "demo"}'
                      : '{"temperature": 0.2}'
                }
              />
            )}
          </Field>
        ))}
      </div>
    </>
  );
}

function ProviderFields({ item, config }: { item?: Provider; config: Config }) {
  const [base, setBase] = useState(item?.baseURL ?? "");
  const [budget, setBudget] = useState(initialBudget(item));
  const [paid, setPaid] = useState(item ? String(item.paid) : "100");
  const [credits, setCredits] = useState(item ? String(item.credits) : "100");
  const ratio =
    Number(paid) > 0 && Number(credits) > 0
      ? Number(paid) / Number(credits)
      : null;
  const inherited =
    item && base.trim() !== item.baseURL
      ? config.connections.filter(
          (c) => c.provider === item.id && c.baseURL === "",
        )
      : [];
  return (
    <>
      <Field label={t("官网（可选）", "Website (optional)")}>
        <input
          type="url"
          name="website"
          defaultValue={item?.website}
          placeholder="https://example.com"
          data-tip={t(
            "供应商官网地址，不含查询参数或片段",
            "Provider website URL without query parameters or fragments",
          )}
        />
      </Field>
      <Field
        label={t("默认基础地址（Base URL）", "Default base URL")}
        hint={t(
          "以 /v1 或 /v1beta 结尾。留空时，每个分组需单独填写地址。",
          "Must end in /v1 or /v1beta. If blank, each group needs its own URL.",
        )}
      >
        <input
          name="baseURL"
          type="url"
          value={base}
          required={inherited.length > 0}
          onChange={(e) => setBase(e.target.value)}
          placeholder="https://api.example.com/v1"
          data-tip={t(
            "未单独填写地址的分组将使用此地址",
            "Groups without their own URL use this one",
          )}
        />
      </Field>
      {inherited.length > 0 && !base.trim() && (
        <small className="ce-warning">
          {t(
            "请先为继承此地址的分组单独设置地址，再清空默认地址。",
            "Set a URL for each group that inherits this address before clearing the default.",
          )}
        </small>
      )}
      {base.trim() &&
        inherited.map((c) => (
          <div key={c.id} className="ce-stack ce-estimate">
            <strong>
              {t("继承新地址", "Inherits new URL")} · {c.name}
            </strong>
            <CredentialFields item={c} keep={false} prefix={`${c.id}:`} />
          </div>
        ))}
      <h3>{t("充值与计费", "Top-ups and billing")}</h3>
      <div className="ce-presets">
        <button
          type="button"
          onClick={() => {
            setPaid("100");
            setCredits("100");
          }}
        >
          1 : 1
        </button>
        <button
          type="button"
          onClick={() => {
            setPaid("100");
            setCredits("110");
          }}
        >
          {t("赠送 10%", "10% bonus")}
        </button>
        <button
          type="button"
          onClick={(e) => focusField(e.currentTarget.form!, "paid")}
        >
          {t("自定义", "Custom")}
        </button>
      </div>
      <div className="ce-grid">
        <Field label={t("实付金额（CNY）", "Amount paid (CNY)")}>
          <input
            name="paid"
            type="number"
            required
            min={0}
            max={maxRecharge}
            step="any"
            value={paid}
            onChange={(e) => setPaid(e.target.value)}
          />
        </Field>
        <Field label={t("到账额度（USD）", "Credits received (USD)")}>
          <input
            name="credits"
            type="number"
            required
            min={0}
            max={maxRecharge}
            step="any"
            value={credits}
            onChange={(e) => setCredits(e.target.value)}
          />
        </Field>
      </div>
      <small className="ce-rate">
        {ratio === null
          ? t(
              "实付金额和到账额度都须大于 0。",
              "Amount paid and credits received must both be greater than 0.",
            )
          : t(
              `实付 ÷ 到账 = ${ratioText(ratio)}，所有下属分组继承此比例。`,
              `Amount paid ÷ credits received = ${ratioText(ratio)}. All groups under this provider inherit this rate.`,
            )}
      </small>
      <h3>{t("预算与备注", "Budget and notes")}</h3>
      <BudgetFields
        budget={budget}
        onChange={setBudget}
        ratios={ratio === null ? [] : [ratio]}
      />
      <Field label={t("备注（可选）", "Notes (optional)")}>
        <textarea
          name="notes"
          rows={3}
          defaultValue={item?.notes}
          data-tip={t(
            "记录供应商的使用说明",
            "Add notes about using this provider",
          )}
        />
      </Field>
    </>
  );
}

function ConnectionFields({
  item,
  config,
  parentId,
}: Pick<Props, "config" | "parentId"> & { item?: Connection }) {
  const [protocol, setProtocol] = useState<string>(item?.protocol ?? "");
  const [base, setBase] = useState(item?.baseURL ?? "");
  const [owner, setOwner] = useState(item?.provider ?? parentId ?? "");
  const provider = config.providers.find((p) => p.id === owner);
  const [budget, setBudget] = useState(initialBudget(item));
  const [multiplier, setMultiplier] = useState<number | null>(
    item ? item.multiplier : 1,
  );
  const ratio = provider ? provider.paid / provider.credits : null;
  const keep =
    !!provider &&
    item?.protocol === protocol &&
    effectiveBase(base.trim(), provider) ===
      effectiveBase(item.baseURL, provider);
  const suffix = protocol === "gemini" ? "/v1beta" : "/v1";
  return (
    <>
      {item && <input type="hidden" name="provider" value={item.provider} />}
      <div className="ce-grid">
        <Field
          label={t("所属供应商", "Provider")}
          hint={
            item
              ? t(
                  "已有分组不能更换供应商。",
                  "Existing groups cannot change providers.",
                )
              : undefined
          }
        >
          <select
            name="provider"
            required
            disabled={!!item}
            value={provider?.id ?? ""}
            onChange={(e) => setOwner(e.target.value)}
            data-tip={t(
              "选择分组所属的供应商，保存后不可更换",
              "Choose a provider for this group. You cannot change it after saving.",
            )}
          >
            <option value="" disabled>
              {config.providers.length
                ? t("请选择供应商", "Select a provider")
                : t("请先创建供应商", "Create a provider first")}
            </option>
            {config.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("默认协议", "Default protocol")}>
          <select
            data-tip={t(
              "选择供应商兼容的请求与响应格式",
              "Select a request and response format the provider supports",
            )}
            name="protocol"
            required
            value={protocol}
            onChange={(e) => setProtocol(e.target.value)}
          >
            <option value="" disabled>
              {t("请选择协议", "Select a protocol")}
            </option>
            {Object.entries(protocols).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="ce-rules ce-stream">
        <SettingSwitch
          name="stream"
          label={t("默认使用流式探测", "Stream probes by default")}
          hint={t(
            "关闭时使用非流式探测。监控可单独覆盖此设置。",
            "Turn off for non-streaming probes. Individual monitors can override this setting.",
          )}
          initial={item?.stream}
        />
      </div>
      <Field
        label={t("基础地址（Base URL）", "Base URL")}
        hint={
          provider?.baseURL
            ? t(
                `留空继承 ${provider.baseURL}，自定义地址须以 ${suffix} 结尾。`,
                `Leave blank to inherit ${provider.baseURL}. Custom URLs must end in ${suffix}.`,
              )
            : t(
                `请填写含版本路径 ${suffix} 的地址，不含具体接口路径。`,
                `Include the version path ${suffix}, but omit the endpoint path.`,
              )
        }
      >
        <input
          name="baseURL"
          type="url"
          required={!provider?.baseURL}
          value={base}
          onChange={(e) => setBase(e.target.value)}
          placeholder={
            provider?.baseURL
              ? t("继承供应商地址", "Use provider URL")
              : `https://api.example.com${suffix}`
          }
          data-tip={t(
            "单独设置此分组的请求地址",
            "Set a custom request URL for this group",
          )}
        />
      </Field>
      <h3>{t("访问凭据", "Credentials")}</h3>
      <CredentialFields item={item} keep={keep} revision={config.revision} />
      <h3>{t("计费设置", "Billing settings")}</h3>
      <Field
        label={t("分组倍率", "Group multiplier")}
        hint={t(
          "模型标价乘以倍率扣减美元额度，再按充值比例折算人民币预估成本。",
          "The model price times this multiplier determines the USD credits used. The top-up rate converts that amount to an estimated cost in CNY.",
        )}
      >
        <input
          type="number"
          required
          name="multiplier"
          min={0}
          max={1e9}
          step="any"
          defaultValue={item ? item.multiplier : 1}
          onChange={(e) => setMultiplier(previewValue(e.currentTarget))}
          data-tip={t(
            "填写大于 0 的倍率，应用于此分组的所有监控",
            "Enter a multiplier greater than 0 for all monitors in this group",
          )}
        />
      </Field>
      <small className="ce-rate">
        {ratio === null
          ? t(
              "选择供应商后显示充值比例。",
              "Select a provider to see the top-up rate.",
            )
          : multiplier !== null && multiplier > 0
            ? effectiveRate(ratio, multiplier)
            : t("请填写大于 0 的倍率。", "Enter a multiplier greater than 0.")}
      </small>
      <div className="ce-rules">
        <SettingSwitch
          name="assumeUncached"
          initial={item?.assumeUncached}
          label={t(
            "缓存用量缺失时按未缓存估算",
            "Assume uncached input when cache usage is missing",
          )}
          hint={t(
            "默认仅计算费用上限。开启后，缺少缓存读取量时按普通输入价估算并计入预算。上游返回缓存量时仍按实际用量计费。",
            "By default, only an upper bound is available. Enable to price missing cache reads at the regular input rate and count the estimate toward budgets. Reported cache reads always take priority.",
          )}
        />
      </div>
      <BudgetFields
        budget={budget}
        onChange={setBudget}
        ratios={ratio === null ? [] : [ratio]}
      />
    </>
  );
}

function SettingSwitch({
  name,
  label,
  hint,
  initial,
  onToggle,
  children,
}: {
  name: string;
  label: string;
  hint: string;
  initial?: boolean;
  onToggle?: (enabled: boolean) => void;
  children?: ReactNode;
}) {
  const [on, setOn] = useState(initial === true);
  return (
    <div className="ce-rule">
      <label
        className="ce-choice ce-toggle"
        data-tip={t(
          `${on ? "关闭" : "开启"}${label}`,
          `${on ? "Disable" : "Enable"} ${label}`,
        )}
      >
        <span>
          {label}
          <small>{hint}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          name={name}
          aria-label={label}
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            onToggle?.(e.target.checked);
          }}
        />
      </label>
      {children && (
        <fieldset hidden={!on} disabled={!on}>
          {children}
        </fieldset>
      )}
    </div>
  );
}

const alertOptions = [
  [
    "budgetWarning",
    t("预算预警", "Budget warning"),
    t(
      "监控、分组或供应商的每日预算达到 80% 时通知",
      "Notify when a monitor, group or provider uses 80% of its daily budget",
    ),
  ],
  [
    "budgetExhausted",
    t("预算耗尽", "Budget exhausted"),
    t("预算耗尽时通知", "Notify when the budget runs out"),
  ],
  [
    "runsExhausted",
    t("次数用尽", "Run limit reached"),
    t(
      "监控达到运行次数上限时通知",
      "Notify when a monitor reaches its run limit",
    ),
  ],
  [
    "authFailed",
    t("鉴权失败", "Authentication failure"),
    t(
      "模型请求鉴权失败时通知",
      "Notify when a model request fails authentication",
    ),
  ],
] as const;

function NotificationFields({ item }: { item?: Channel }) {
  const reminders = !!item?.remindAfter && !!item.remindEvery;
  const latency = !!item?.latencyMS;
  return (
    <>
      <h3>{t("通知设置", "Notification settings")}</h3>
      <small>
        {t(
          "仅适用于绑定此渠道的所有监控。可在「编辑监控 → 通知渠道」中绑定。 自动通知投递失败后，依次等待 10 秒、60 秒、5 分钟重试；手动测试不重试。",
          "These settings apply only to monitors linked to this channel. Link them under Edit monitor → Notification channels. Failed automatic notifications are retried after 10 seconds, then 60 seconds, then 5 minutes. Manual tests are not retried.",
        )}
      </small>
      <div className="ce-rules">
        <SettingSwitch
          name="report"
          label={t("监控日报", "Daily monitor report")}
          hint={t(
            "按服务器本地时间发送昨日监控汇总。",
            "Send a summary of yesterday’s monitoring activity using server local time.",
          )}
          initial={!!item?.reportTime}
        >
          <Field label={t("发送时间（HH:MM）", "Send time (HH:MM)")}>
            <input
              name="reportTime"
              type="time"
              required
              defaultValue={item?.reportTime ? item.reportTime : "09:00"}
              data-tip={t(
                "选择每天发送昨日报告的服务器本地时间",
                "Choose when to send yesterday’s report each day, in server local time",
              )}
            />
          </Field>
        </SettingSwitch>
        <SettingSwitch
          name="aggregate"
          label={t("聚合同类故障", "Group similar alerts")}
          hint={t(
            "短暂等待，将同一供应商下多条线路的同类故障合并发送。",
            "Briefly hold similar alerts from different routes of one provider and send them together.",
          )}
          initial={!!item?.aggregate}
        />
        <SettingSwitch
          name="startup"
          label={t("启动通知", "Startup notification")}
          hint={t(
            "CandyWatch 服务启动时发送通知。",
            "Send a notification when CandyWatch starts.",
          )}
          initial={item?.startup}
        />
        <SettingSwitch
          name="reminders"
          label={t("持续告警提醒", "Ongoing alert reminders")}
          hint={t(
            "告警持续未恢复时重复提醒，恢复后停止。",
            "Repeat reminders until the alert clears.",
          )}
          initial={reminders}
        >
          <div className="ce-grid">
            <Field label={t("首次提醒（分钟）", "First reminder (min)")}>
              <input
                name="remindAfter"
                type="number"
                min={1}
                max={maxReminderMinutes}
                required
                defaultValue={reminders ? item.remindAfter : 30}
                data-tip={t(
                  "告警持续多少分钟后首次提醒，范围 1–525600",
                  "Minutes an alert must remain active before the first reminder (1–525600)",
                )}
              />
            </Field>
            <Field label={t("提醒间隔（分钟）", "Reminder interval (min)")}>
              <input
                name="remindEvery"
                type="number"
                min={1}
                max={maxReminderMinutes}
                required
                defaultValue={reminders ? item.remindEvery : 120}
                data-tip={t(
                  "首次提醒后每隔多少分钟再提醒，范围 1–525600",
                  "Minutes between reminders after the first one (1–525600)",
                )}
              />
            </Field>
          </div>
        </SettingSwitch>
        <SettingSwitch
          name="latency"
          label={t("延迟告警", "Latency alerts")}
          hint={t(
            "单次检测超过阈值即告警，回落至阈值或以下时通知恢复。",
            "Alert when a single check exceeds the threshold and notify when latency returns to or below it.",
          )}
          initial={latency}
        >
          <Field label={t("延迟阈值（毫秒）", "Latency threshold (ms)")}>
            <input
              name="latencyMS"
              type="number"
              min={1}
              max={maxLatencyMS}
              required
              placeholder={t(
                "输入 1–300000 的整数",
                "Integer from 1 to 300000",
              )}
              defaultValue={latency ? item.latencyMS : undefined}
              data-tip={t(
                "填写触发延迟告警的毫秒数，范围 1–300000",
                "Enter the latency alert threshold in milliseconds (1–300000)",
              )}
            />
          </Field>
        </SettingSwitch>
      </div>
      <h3>{t("其他告警", "Other alerts")}</h3>
      <div className="ce-grid">
        {alertOptions.map(([name, label, tip]) => (
          <label className="ce-choice ce-channel" key={name} data-tip={tip}>
            <input type="checkbox" name={name} defaultChecked={item?.[name]} />
            {label}
          </label>
        ))}
      </div>
    </>
  );
}

function ChannelFields({
  item,
  revision,
}: {
  item?: Channel;
  revision: number;
}) {
  const [kind, setKind] = useState<string>(item?.kind ?? "");
  const [clear, setClear] = useState(false);
  const keep = item?.kind === kind;
  const telegram = kind === "telegram";
  return (
    <>
      <Field label={t("渠道类型", "Channel type")}>
        <select
          data-tip={t(
            "选择接收告警与恢复通知的服务",
            "Choose a service to receive alerts and recovery notifications",
          )}
          name="kind"
          required
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setClear(false);
          }}
        >
          <option value="" disabled>
            {t("请选择类型", "Select a type")}
          </option>
          {Object.entries(destinations).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {kind && (
        <div key={kind} className="ce-stack">
          <h3>{t("接收设置", "Delivery settings")}</h3>
          <Field
            label={
              telegram
                ? t("聊天 ID（Chat ID）", "Chat ID")
                : t("通知地址（URL）", "Notification URL")
            }
            hint={
              kind === "bark"
                ? t(
                    "填写含设备密钥的完整 Bark 地址。",
                    "Enter the full Bark URL, including the device key.",
                  )
                : telegram
                  ? t(
                      "支持数字 ID 或 @频道名；启用轮询须使用私聊 ID。",
                      "Use a numeric ID or @channelname. Polling requires a private chat ID.",
                    )
                  : t(
                      "完整通知地址可能包含令牌，请勿公开分享。",
                      "The full notification URL may contain a token. Keep it private.",
                    )
            }
          >
            {keep && (telegram || kind === "dingtalk" || kind === "webhook") ? (
              <SavedField
                key={`${item.id}:${revision}`}
                name="url"
                id={item.id}
                revision={revision}
              />
            ) : (
              <input
                name="url"
                type={kind === "bark" ? "password" : "text"}
                autoComplete={kind === "bark" ? "new-password" : "off"}
                spellCheck={false}
                required={!keep}
                placeholder={
                  keep
                    ? t("留空保留原值", "Leave blank to keep the current value")
                    : telegram
                      ? t("输入聊天 ID", "Enter chat ID")
                      : "https://…"
                }
              />
            )}
          </Field>
          {(telegram || kind === "dingtalk") && (
            <Field
              label={
                telegram
                  ? t("机器人令牌（Bot Token）", "Bot token")
                  : t("加签密钥（可选）", "Signing key (optional)")
              }
            >
              <input
                name="secret"
                data-tip={
                  telegram
                    ? t(
                        "填写 Telegram 机器人令牌",
                        "Enter the Telegram bot token",
                      )
                    : t(
                        "开启钉钉加签时填写密钥",
                        "Enter the key if DingTalk signing is enabled",
                      )
                }
                type="password"
                autoComplete="new-password"
                disabled={clear}
                required={telegram && !keep}
                placeholder={
                  clear
                    ? t("保存后清除", "Will be cleared on save")
                    : keep
                      ? t(
                          "留空保留原值",
                          "Leave blank to keep the current value",
                        )
                      : telegram
                        ? t("输入 Bot Token", "Enter bot token")
                        : t(
                            "未开启加签可留空",
                            "Leave blank if signing is disabled",
                          )
                }
              />
            </Field>
          )}
          {telegram && (
            <>
              <div className="ce-rules">
                <SettingSwitch
                  name="bot"
                  label={t("机器人查询（轮询）", "Bot queries (polling)")}
                  hint={t(
                    "仅支持私聊，Chat ID 须为正整数。同一令牌只能有一个轮询实例，请先停用 Webhook。发送 /help 查看排名、故障、缓存、周报等查询按钮。",
                    "Private chats only. The chat ID must be a positive integer. Disable the webhook first and use only one polling instance per token. Send /help for buttons to view rankings, incidents, cache usage, weekly reports and more.",
                  )}
                  initial={item?.bot}
                />
              </div>
              <Field
                label={t("站点地址（可选）", "Site URL (optional)")}
                hint={t(
                  "用于 Telegram 详情链接。仅填 HTTP(S) 协议、主机和可选端口。",
                  "Used for details links in Telegram. Include only the HTTP(S) scheme, host and optional port.",
                )}
              >
                <input
                  name="siteURL"
                  type="url"
                  defaultValue={item?.siteURL}
                  placeholder="https://watch.example.com"
                  data-tip={t(
                    "填写 CandyWatch 站点地址，留空不附加详情链接",
                    "Enter the CandyWatch site URL or leave blank to omit links to details",
                  )}
                />
              </Field>
            </>
          )}
          {kind === "dingtalk" && keep && (
            <label
              className="ce-choice"
              data-tip={t(
                "勾选后保存将移除原有钉钉加签密钥",
                "Check to remove the current DingTalk signing key on save",
              )}
            >
              <input
                type="checkbox"
                name="clearSecret"
                checked={clear}
                onChange={(e) => setClear(e.target.checked)}
              />
              {t("清除原加签密钥", "Remove current signing key")}
            </label>
          )}
        </div>
      )}
      {kind && <NotificationFields item={item} />}
    </>
  );
}

const tokensPerPriceUnit = 1_000_000;
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 8,
});
const tokens = new Intl.NumberFormat(english ? "en-US" : "zh-CN", {
  maximumFractionDigits: 2,
});

const yuan = new Intl.NumberFormat(english ? "en-US" : "zh-CN", {
  style: "currency",
  currency: "CNY",
  maximumFractionDigits: 8,
});

function estimateAmount(value: number, unit: Currency) {
  const format = unit === "USD" ? usd : yuan;
  return value > 0 && value < 1e-8
    ? `<${format.format(1e-8)}`
    : format.format(value);
}

function previewValue(field: HTMLInputElement) {
  return field.validity.valid && field.value !== ""
    ? field.valueAsNumber
    : null;
}

type UsageReport = {
  version: number;
  limit: number;
  usage: Rates & { count: number; estimated: number };
};

function useRecentUsage(
  monitor: string | undefined,
  split: boolean,
  usageKey: string,
) {
  const [result, setResult] = useState<{
    url: string;
    report: UsageReport | null;
  }>();
  const url =
    monitor &&
    `./api/billing/usage/${encodeURIComponent(monitor)}?split=${split}`;
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    fetch(url, { signal, headers: { "X-CandyWatch": "1" } })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const report: UsageReport = await response.json();
        if (!signal.aborted) setResult({ url, report });
      })
      .catch(() => {
        if (!signal.aborted) setResult({ url, report: null });
      });
    return () => controller.abort();
  }, [url, usageKey]);
  return result && result.url === url ? result.report : undefined;
}

type Amounts = Record<Currency, number>;

function estimateCost(
  price: Rates | undefined,
  usage: Rates | null,
  multiplier: number,
  ratio: number,
  assumeUncached = false,
): Amounts | null {
  if (!price || !usage) return null;
  const { input, output } = usage;
  const cached = usage.cached ?? (assumeUncached || input === 0 ? 0 : null);
  let inputCost = input * price.input;
  if (price.cached !== null && price.cached !== price.input) {
    if (cached === null || cached < 0 || cached > input) return null;
    inputCost = (input - cached) * price.input + cached * price.cached;
  }
  const USD =
    ((inputCost + output * price.output) * multiplier) / tokensPerPriceUnit;
  return { USD, CNY: USD * ratio };
}

function AmountPreview({
  label,
  amount,
  times,
}: {
  label: string;
  amount: Amounts | null;
  times: number | null;
}) {
  return (
    <div>
      <dt>{label}</dt>
      {amount && times !== null ? (
        <>
          <dd>{estimateAmount(amount.CNY * times, "CNY")}</dd>
          <dd>{estimateAmount(amount.USD * times, "USD")}</dd>
        </>
      ) : (
        <dd>{t("未知", "Unknown")}</dd>
      )}
    </div>
  );
}

function monitorCount(count: number) {
  return t(
    `${count} 条监控`,
    `${count} ${count === 1 ? "monitor" : "monitors"}`,
  );
}

function streamLabel(stream: boolean) {
  return stream ? t("流式", "Streaming") : t("非流式", "Non-streaming");
}
const pricingModes = {
  auto: t("自动匹配", "Auto-match"),
  manual: t("手动关联", "Link manually"),
  custom: t("自定义单价", "Custom prices"),
};

function priceText(price: Price) {
  return `${price.vendor} · ${price.model}${t(" ｜ 输入 ", " | Input ")}${price.input} · ${t("输出", "Output")} ${price.output} · ${t("缓存", "Cached")} ${price.cached === null ? t("按输入", "same as input") : price.cached}`;
}

function CostEstimate({
  summary,
  config,
  models,
  item,
  monitor,
  usageKey,
  interval,
  schedule,
  plan,
  protocol,
}: Pick<Props, "config" | "usageKey"> & {
  summary: HTMLFieldSetElement | null;
  models: string[];
  item?: Monitor;
  monitor?: string;
  interval: number | null;
  schedule: Monitor["schedule"];
  plan: ReturnType<typeof monitorPlan>;
  protocol: Monitor["protocol"];
}) {
  const [inputPrice, setInputPrice] = useState(item?.inputPrice ?? null);
  const [outputPrice, setOutputPrice] = useState(item?.outputPrice ?? null);
  const [cachedPrice, setCachedPrice] = useState<number | null | undefined>(
    item?.cachedPrice ?? null,
  );
  const [expectedInput, setExpectedInput] = useState<number | null>(null);
  const [expectedOutput, setExpectedOutput] = useState<number | null>(null);
  const [expectedCached, setExpectedCached] = useState<number | null>(null);
  const [budget, setBudget] = useState(initialBudget(item));
  const [mode, setMode] = useState<keyof typeof pricingModes>(
    inputPrice !== null && outputPrice !== null
      ? "custom"
      : item?.priceId !== undefined
        ? "manual"
        : "auto",
  );
  const [priceId, setPriceId] = useState(item?.priceId ?? "");
  const [query, setQuery] = useState("");
  const manual = config.prices.find((p) => p.id === priceId);
  const custom =
    inputPrice !== null && outputPrice !== null && cachedPrice !== undefined
      ? { input: inputPrice, output: outputPrice, cached: cachedPrice }
      : undefined;
  const matches = new Map<string, Price | undefined>();
  if (mode === "auto") {
    for (const model of models)
      matches.set(model, matchPrice(config.prices, model));
  }
  const { targets, duplicates, stream } = plan;
  const count = targets.length;
  const prices = targets.map(({ model }) =>
    mode === "custom"
      ? custom
      : mode === "manual"
        ? manual
        : matches.get(model),
  );
  const splitInput = prices.some(
    (p) => p && p.cached !== null && p.cached !== p.input,
  );
  const missingPrice = prices.some((p) => !p);
  const groups = [...new Set(targets.map((t) => t.group))];
  const ratios = new Map(
    groups.map((group) => {
      const provider = config.providers.find((p) => p.id === group.provider);
      if (!provider)
        throw new Error(
          t(
            `分组「${group.name}」的供应商不存在。`,
            `The provider for group “${group.name}” does not exist.`,
          ),
        );
      return [group, provider.paid / provider.credits];
    }),
  );
  const report = useRecentUsage(monitor, splitInput, usageKey);
  const totals = report?.usage;
  const history = totals?.count
    ? {
        count: totals.count,
        input: totals.input / totals.count,
        output: totals.output / totals.count,
        cached: totals.cached === null ? null : totals.cached / totals.count,
      }
    : null;
  const usage =
    monitor !== undefined
      ? history
      : expectedInput !== null && expectedOutput !== null
        ? {
            input: expectedInput,
            output: expectedOutput,
            cached: expectedCached,
          }
        : null;
  const costs = targets.map(({ group }, i) =>
    estimateCost(
      prices[i],
      usage,
      group.multiplier,
      ratios.get(group)!,
      group.assumeUncached,
    ),
  );
  // 任一目标缺少单价或必要用量时，不把部分费用当成整轮合计。
  const round =
    count === 0
      ? null
      : costs.reduce<Amounts | null>(
          (sum, cost) =>
            sum && cost
              ? { CNY: sum.CNY + cost.CNY, USD: sum.USD + cost.USD }
              : null,
          { CNY: 0, USD: 0 },
        );
  const requestsPerDay = dailyRequests(interval, schedule);
  const overBudget = costs.filter(
    (cost) =>
      cost &&
      requestsPerDay !== null &&
      budget.dailyBudget !== null &&
      cost[budget.budgetUnit] * requestsPerDay > budget.dailyBudget,
  ).length;
  const batch = count + duplicates > 1;

  return (
    <>
      <AdvancedSection
        icon={Wallet}
        title={t("单价与预算", "Pricing and budget")}
        hint={`${pricingModes[mode]} · ${missingPrice ? t("价格未知", "Unknown price") : t("每日预算", "Daily budget")}`}
      >
        <Field
          label={t("计价方式", "Pricing method")}
          hint={
            mode === "auto"
              ? t(
                  "仅精确匹配模型 ID 或别名。未匹配时费用未知，无预算限制仍可保存。",
                  "Requires an exact model ID or alias match. Without a match, costs are unknown. You can still save if no budget applies.",
                )
              : t(
                  "对本次所有目标使用同一份单价，不改变请求的模型 ID。",
                  "Use the same prices for all targets without changing the model IDs in requests.",
                )
          }
        >
          <select
            name="priceMode"
            value={mode}
            onChange={(e) =>
              setMode(e.target.value as keyof typeof pricingModes)
            }
          >
            {Object.entries(pricingModes).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {mode === "manual" && (
          <div className="ce-grid">
            <Field label={t("搜索价格库", "Search price catalog")}>
              <input
                type="search"
                value={query}
                placeholder={t("厂商、模型或别名", "Vendor, model or alias")}
                onChange={(e) => setQuery(e.target.value)}
              />
            </Field>
            <Field label={t("关联价格", "Linked price")}>
              <select
                required
                name="priceId"
                value={manual ? priceId : ""}
                onChange={(e) => setPriceId(e.target.value)}
              >
                <option value="" disabled>
                  {priceId
                    ? t(
                        "原价格已失效，请重新选择",
                        "Price unavailable. Select another.",
                      )
                    : t("请选择价格条目", "Select a price entry")}
                </option>
                {config.prices
                  .filter(
                    (p) =>
                      p === manual ||
                      [p.vendor, p.model, ...p.aliases].some((name) =>
                        name.toLowerCase().includes(query.trim().toLowerCase()),
                      ),
                  )
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.vendor} · {p.model} · {p.id}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
        )}
        <small>
          {t(
            "单价单位：美元 / 百万 Tokens。缓存读取单价留空时，全部输入按输入单价计费；填 0 表示缓存读取免费。",
            "Prices are in USD per million tokens. Leave the cache read price blank to bill all input at the input rate. Enter 0 for free cache reads.",
          )}
        </small>
        {mode === "auto" && models.length > 0 && (
          <div className="ce-rates">
            {[...matches].map(([model, p]) => (
              <small key={model} className={p ? undefined : "ce-warning"}>
                {model} → {p ? priceText(p) : t("未匹配", "No match")}
              </small>
            ))}
          </div>
        )}
        {mode === "manual" && manual && (
          <small className="ce-rate">{priceText(manual)}</small>
        )}
        <fieldset
          className="ce-grid ce-trio"
          hidden={mode !== "custom"}
          disabled={mode !== "custom"}
        >
          <Field label={t("输入单价", "Input price")}>
            <input
              name="inputPrice"
              required
              data-tip={t(
                "每百万输入 Tokens 的美元单价",
                "USD per million input tokens",
              )}
              type="number"
              step="any"
              min={0}
              max={maxTokenPrice}
              defaultValue={item?.inputPrice ?? ""}
              onChange={(e) => setInputPrice(previewValue(e.currentTarget))}
              placeholder={t("未设置", "Not set")}
            />
          </Field>
          <Field label={t("输出单价", "Output price")}>
            <input
              name="outputPrice"
              required
              data-tip={t(
                "每百万输出 Tokens 的美元单价",
                "USD per million output tokens",
              )}
              type="number"
              step="any"
              min={0}
              max={maxTokenPrice}
              defaultValue={item?.outputPrice ?? ""}
              onChange={(e) => setOutputPrice(previewValue(e.currentTarget))}
              placeholder={t("未设置", "Not set")}
            />
          </Field>
          <Field label={t("缓存读取单价", "Cache read price")}>
            <input
              name="cachedPrice"
              data-tip={t(
                "每百万缓存读取 Tokens 的美元单价，允许填 0",
                "USD per million tokens read from cache. Zero is allowed.",
              )}
              type="number"
              step="any"
              min={0}
              max={maxTokenPrice}
              defaultValue={item?.cachedPrice ?? ""}
              onChange={({ currentTarget: field }) =>
                setCachedPrice(
                  field.validity.valid ? previewValue(field) : undefined,
                )
              }
              placeholder={t("按输入单价", "Same as input")}
            />
          </Field>
        </fieldset>
        {groups.length > 0 && (
          <div className="ce-rates">
            {groups.map((group) => (
              <small key={group.id}>
                {group.name} ·{" "}
                {effectiveRate(ratios.get(group)!, group.multiplier)}
              </small>
            ))}
          </div>
        )}
        {monitor === undefined ? (
          <>
            <div className={splitInput ? "ce-grid ce-trio" : "ce-grid"}>
              <Field label={t("预计单次输入", "Input per run")}>
                <input
                  type="number"
                  min={0}
                  max={Number.MAX_SAFE_INTEGER}
                  required={splitInput && expectedCached !== null}
                  placeholder={t("可选", "Optional")}
                  data-tip={t(
                    "预计单次输入量，仅用于费用预估",
                    "Expected input tokens per run, for cost estimates only",
                  )}
                  onChange={(e) =>
                    setExpectedInput(previewValue(e.currentTarget))
                  }
                />
              </Field>
              <Field label={t("预计单次输出", "Output per run")}>
                <input
                  type="number"
                  min={0}
                  max={Number.MAX_SAFE_INTEGER}
                  placeholder={t("可选", "Optional")}
                  data-tip={t(
                    "预计单次输出量，仅用于费用预估",
                    "Expected output tokens per run, for cost estimates only",
                  )}
                  onChange={(e) =>
                    setExpectedOutput(previewValue(e.currentTarget))
                  }
                />
              </Field>
              {splitInput && (
                <Field label={t("其中缓存读取", "Cached input")}>
                  <input
                    type="number"
                    min={0}
                    max={expectedInput ?? Number.MAX_SAFE_INTEGER}
                    defaultValue={expectedCached ?? ""}
                    placeholder={t("未知", "Unknown")}
                    data-tip={t(
                      "预计单次输入中从缓存读取的 Tokens，不得超过输入量",
                      "Expected input tokens read from cache per run. Cannot exceed total input.",
                    )}
                    onChange={(e) => {
                      const value = e.currentTarget.valueAsNumber;
                      setExpectedCached(
                        Number.isSafeInteger(value) ? value : null,
                      );
                    }}
                  />
                </Field>
              )}
            </div>
            <small>
              {t(
                "单次用量（Tokens）仅用于预估，不会保存。",
                "Token counts per run are for estimates only and will not be saved.",
              )}
              {splitInput &&
                t(
                  "无缓存填 0。留空时，仅开启未缓存估算的分组按 0 计算。",
                  " Enter 0 for no cache reads. If blank, only groups with uncached estimation enabled assume zero.",
                )}
            </small>
          </>
        ) : (
          <small>
            {report === undefined
              ? t("正在读取近期用量…", "Loading recent usage…")
              : report === null
                ? t(
                    "读取近期用量失败，请重新打开编辑器。",
                    "Could not load recent usage. Reopen the editor to retry.",
                  )
                : history
                  ? t(
                      `V${report.version} · 最近 ${history.count}/${report.limit} 次正常返回，平均每次输入 ${tokens.format(history.input)}、输出 ${tokens.format(history.output)} Tokens。`,
                      `V${report.version} · Latest ${history.count}/${report.limit} complete responses. Average tokens per run: ${tokens.format(history.input)} input, ${tokens.format(history.output)} output.`,
                    )
                  : t(
                      `V${report.version} 暂无正常返回且计费用量完整的记录。`,
                      `No V${report.version} responses with complete billable usage.`,
                    )}
            {!!totals?.estimated &&
              t(
                `其中 ${totals.estimated} 次缺少缓存用量，按未缓存估算。`,
                ` ${totals.estimated} samples assumed uncached input because cache usage was missing.`,
              )}
            {splitInput &&
              history &&
              !totals?.estimated &&
              (history.cached === null
                ? t(
                    "缓存读取量记录不完整，费用未知。",
                    " Cache read data is incomplete, so costs are unknown.",
                  )
                : t(
                    `其中平均每次从缓存读取 ${tokens.format(history.cached)} Tokens。`,
                    ` Average cached input per run: ${tokens.format(history.cached)} tokens.`,
                  ))}
          </small>
        )}
        <BudgetFields
          perMonitor
          budget={budget}
          onChange={setBudget}
          ratios={[...ratios.values()]}
        />
        {overBudget > 0 && (
          <small className="ce-warning">
            {t(
              `按当前间隔，预计有 ${overBudget} 条监控的每日费用超过单条预算。`,
              `At this interval, ${monitorCount(overBudget)} ${overBudget === 1 ? "is" : "are"} likely to exceed the daily budget per monitor.`,
            )}
          </small>
        )}
        <small>
          {t(
            "按各时段的时长与间隔预估，已计入分组倍率和供应商充值比例，不考虑退避、每日预算和运行次数上限。",
            "Estimates use each period’s duration and interval, the group multiplier and provider top-up rate. They exclude backoff, daily budgets and run limits.",
          )}
        </small>
      </AdvancedSection>
      <div className="ce-estimate">
        {batch && <strong>{t("批量创建预览", "Batch preview")}</strong>}
        <div className="ce-estimate-title" aria-live="polite">
          <strong>
            {monitor === undefined
              ? `${t("将创建 ", "Creating ")}${monitorCount(count)}`
              : t("计划请求量", "Planned requests")}
          </strong>
          <span>
            {requestsPerDay === null
              ? "—"
              : tokens.format(count * requestsPerDay)}{" "}
            {t("次 / 天", "requests/day")}
          </span>
        </div>
        {duplicates > 0 && (
          <small className="ce-warning">
            {count
              ? t(
                  `已排除 ${duplicates} 条已有监控。`,
                  `Excluded ${duplicates} existing ${duplicates === 1 ? "monitor" : "monitors"}.`,
                )
              : t(
                  "所选组合已存在，请调整分组、协议、探测模式、模型或推理强度。",
                  "These combinations already exist. Change the group, protocol, probe mode, model or reasoning effort.",
                )}
          </small>
        )}
        {batch && count > 0 && (
          <details className="ce-targets">
            <summary
              data-tip={t(
                "查看去重后将实际创建的监控",
                "Review the monitors to be created after removing duplicates",
              )}
            >
              {t(
                `查看 ${count} 个组合`,
                `View ${count} ${count === 1 ? "combination" : "combinations"}`,
              )}
            </summary>
            <ul>
              {targets.map(({ group, model, effort }, i) => (
                <li key={i}>
                  {group.name} × {group.multiplier} · {model} ·{" "}
                  {efforts[effort]} ·{" "}
                  {protocols[protocol === "" ? group.protocol : protocol]}
                  {` · ${stream === null ? t("继承", "Inherited: ") : t("强制", "Forced: ")}${streamLabel(stream ?? group.stream)}`}
                  {costs[i]
                    ? ` · ${t("单次", "Per run:")} ${estimateAmount(costs[i].CNY, "CNY")} / ${estimateAmount(costs[i].USD, "USD")}`
                    : t(" · 单次费用未知", " · Cost per run unknown")}
                </li>
              ))}
            </ul>
          </details>
        )}
        {summary &&
          createPortal(
            <>
              <div className="ce-estimate-title">
                <strong>
                  {t("费用预估", "Estimated cost")}{" "}
                  <small>
                    {t("成本 CNY / 额度 USD", "Cost CNY / Credits USD")}
                  </small>
                </strong>
                <button
                  type="button"
                  className="ce-jump"
                  data-tip={t(
                    "展开单价与预算，查看预估依据",
                    "Open Pricing and budget to see how the estimate is calculated",
                  )}
                  onClick={(e) =>
                    focusField(e.currentTarget.form!, "priceMode")
                  }
                >
                  {missingPrice
                    ? t("设置单价", "Set prices")
                    : monitor === undefined && round === null
                      ? t("单价与预计用量", "Prices and usage")
                      : t("查看明细", "View details")}
                </button>
              </div>
              <dl className="ce-amounts" aria-live="polite" aria-atomic="true">
                <AmountPreview
                  label={
                    count > 1
                      ? t("每轮合计", "Per round")
                      : t("单次", "Per run")
                  }
                  amount={round}
                  times={1}
                />
                <AmountPreview
                  label={t("每天", "Daily")}
                  amount={round}
                  times={requestsPerDay}
                />
                <AmountPreview
                  label={t("每月（30 天）", "Monthly (30 days)")}
                  amount={round}
                  times={requestsPerDay === null ? null : requestsPerDay * 30}
                />
              </dl>
            </>,
            summary,
          )}
        {batch && count > 0 && (
          <label
            className="ce-choice"
            data-tip={t(
              "确认去重后的数量与预计用量，预览变更后需再次确认",
              "Confirm the deduplicated count and estimated usage. Confirm again if the preview changes.",
            )}
          >
            <input
              key={JSON.stringify([
                targets.map((t) => [
                  t.group.id,
                  t.model,
                  t.effort,
                  t.group.multiplier,
                ]),
                protocol,
                stream,
                interval,
                schedule,
                mode,
                mode === "manual" ? priceId : null,
                prices.map((p) => p && [p.input, p.output, p.cached]),
                usage,
                [...ratios.values()],
                budget,
              ])}
              name="confirmed"
              type="checkbox"
              required
            />
            {round === null
              ? t(
                  "费用未知，仍确认创建",
                  "Costs are unknown. I still want to create",
                )
              : t(
                  "已核对请求量和预估费用，确认创建",
                  "I’ve reviewed the request volume and estimated costs. Create",
                )}{" "}
            {monitorCount(count)}
          </label>
        )}
      </div>
    </>
  );
}

function MonitorFields({
  summary,
  item,
  config,
  usageKey,
  parentId,
  copyId,
  initialBatch,
}: Pick<
  Props,
  "config" | "usageKey" | "parentId" | "copyId" | "initialBatch"
> & {
  summary: HTMLFieldSetElement | null;
  item?: Monitor;
}) {
  const initialInterval = item ? item.interval : 300;
  const [interval, setIntervalSeconds] = useState<number | null>(
    initialInterval,
  );
  const [scheduled, setScheduled] = useState(!!item?.schedule);
  const [schedule, setSchedule] = useState(
    item?.schedule ?? {
      start: "22:00",
      end: "08:00",
      interval: Math.min(initialInterval * 2, secondsPerDay),
    },
  );
  const [suggestion, setSuggestion] = useState("");
  const editing = item !== undefined && copyId === undefined;
  const available = config.connections.filter((c) =>
    editing ? c.id === item.connection : !copyId || c.id !== item?.connection,
  );
  const initialGroup = editing
    ? item.connection
    : available.find((c) => c.id === parentId)?.id;
  const [ids, setIds] = useState(initialGroup ? [initialGroup] : []);
  const [batch, setBatch] = useState(initialBatch === true);
  const firstSingle = !item && !batch && config.monitors.length === 0;
  const [limit, setLimit] = useState<string>();
  const runLimit = limit ?? item?.runLimit ?? (firstSingle ? 1 : "");
  const [model, setModel] = useState(item?.model ?? "");
  const [protocol, setProtocol] = useState<Monitor["protocol"]>(
    item?.protocol ?? "",
  );
  const [stream, setStream] = useState<Monitor["stream"]>(
    item ? item.stream : null,
  );
  const [selectedLevels, setLevels] = useState<Monitor["effort"][] | undefined>(
    item ? [item.effort] : undefined,
  );
  const groups = available.filter((c) => ids.includes(c.id));
  const effective =
    protocol === "" ? groups.map((c) => c.protocol) : [protocol];
  const anthropic = effective.includes("anthropic");
  const effortAllowed = effective.every(supportsEffort);
  const levels: Monitor["effort"][] = selectedLevels ?? [
    effortAllowed ? "medium" : "",
  ];
  const models = batch ? modelsFrom(model) : [model.trim()].filter(Boolean);
  const plan = monitorPlan(
    config,
    groups,
    models,
    levels,
    protocol,
    stream,
    editing ? item.id : undefined,
  );
  const multi = groups.length > 1 || models.length > 1 || levels.length > 1;
  const groupLabel = (c: Connection) =>
    `${config.providers.find((p) => p.id === c.provider)?.name} / ${c.name} · ${protocols[c.protocol]} · ${streamLabel(c.stream)} × ${c.multiplier}`;
  const emptyLabel = copyId
    ? t("请先创建其他分组", "Create another group first")
    : t("请先创建分组", "Create a group first");
  const levelOptions = Object.keys(efforts) as Monitor["effort"][];
  return (
    <>
      {editing && (
        <input type="hidden" name="connection" value={item.connection} />
      )}
      <h3>{t("探测目标", "Probe targets")}</h3>
      {!editing && (
        <div className="ce-mode">
          <label
            className="ce-choice ce-toggle"
            data-tip={t(
              "同时创建多个分组、模型和推理强度的所有组合",
              "Create monitors for every combination of groups, models and reasoning effort levels",
            )}
          >
            <input
              type="checkbox"
              name="batch"
              role="switch"
              checked={batch}
              onChange={(e) => {
                if (!e.target.checked) {
                  if (
                    multi &&
                    !window.confirm(
                      t(
                        "切回单条只保留首个分组、模型和推理强度，确认切换？",
                        "Switching to a single monitor keeps only the first group, model and reasoning effort level. Continue?",
                      ),
                    )
                  )
                    return;
                  setIds(ids.slice(0, 1));
                  setModel(models.slice(0, 1).join(""));
                  setLevels(selectedLevels?.slice(0, 1));
                }
                setBatch(e.target.checked);
              }}
            />
            {t("批量创建", "Batch creation")}
          </label>
          <small>
            {batch
              ? t(
                  "留空按「供应商 · 分组」命名；填写前缀后追加分组、模型与强度。",
                  "Leave blank for Provider · Group, or enter a prefix followed by group, model and effort.",
                )
              : t(
                  "可按分组、模型与推理强度组合创建。",
                  "Create monitors by combining groups, models and reasoning effort levels.",
                )}
          </small>
        </div>
      )}
      <datalist id="ce-models">
        {config.prices.flatMap((p) =>
          [p.model, ...p.aliases].map((name) => (
            <option
              key={JSON.stringify([p.id, name])}
              value={name}
              label={name === p.model ? p.vendor : `${p.vendor} · ${p.model}`}
            />
          )),
        )}
      </datalist>
      {batch ? (
        <>
          <fieldset className="ce-options">
            <legend>
              {t(
                `目标分组 · 已选 ${groups.length}`,
                `Target groups · ${groups.length} selected`,
              )}
            </legend>
            {!available.length && <small>{emptyLabel}</small>}
            {available.map((c) => (
              <label
                key={c.id}
                className="ce-choice ce-channel"
                data-tip={t(
                  `选择分组「${c.name}」`,
                  `Select group “${c.name}”`,
                )}
              >
                <input
                  name="connection"
                  type="checkbox"
                  value={c.id}
                  checked={ids.includes(c.id)}
                  onChange={(e) =>
                    setIds(
                      e.target.checked
                        ? [...ids, c.id]
                        : ids.filter((v) => v !== c.id),
                    )
                  }
                />
                {groupLabel(c)}
              </label>
            ))}
          </fieldset>
          <Field
            label={t(
              `模型 ID · ${models.length} 个`,
              `Model IDs · ${models.length}`,
            )}
            hint={t(
              "每行一个，也可用逗号分隔。相同模型 ID 自动去重。",
              "Enter one per line or separate with commas. Duplicate model IDs are removed automatically.",
            )}
          >
            <textarea
              name="model"
              required
              rows={3}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={"gpt-5\ngpt-5-mini"}
              data-tip={t(
                "所有分组将使用同一份模型列表",
                "All groups use the same model list",
              )}
            />
          </Field>
          {config.prices.length > 0 && (
            <div className="ce-add-model">
              <Field
                label={t(
                  "从价格库添加模型",
                  "Add a model from the price catalog",
                )}
              >
                <input
                  list="ce-models"
                  value={suggestion}
                  onChange={(e) => setSuggestion(e.target.value)}
                  placeholder={t("搜索模型或别名", "Search by model or alias")}
                />
              </Field>
              <button
                type="button"
                disabled={!suggestion.trim()}
                onClick={() => {
                  setModel(modelsFrom(`${model}\n${suggestion}`).join("\n"));
                  setSuggestion("");
                }}
              >
                {t("添加", "Add")}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="ce-grid">
          <Field
            label={copyId ? t("目标分组", "Target group") : t("分组", "Group")}
            hint={
              editing
                ? t(
                    "如需更换分组，请复制监控。",
                    "Copy this monitor to use another group.",
                  )
                : undefined
            }
          >
            <select
              name="connection"
              required
              disabled={editing}
              value={groups[0]?.id ?? ""}
              onChange={(e) => setIds([e.target.value])}
              data-tip={
                editing
                  ? t(
                      "已有监控不能更换分组",
                      "Existing monitors cannot change groups",
                    )
                  : t("选择供应商与分组", "Select a provider and group")
              }
            >
              <option value="" disabled>
                {available.length
                  ? t("请选择分组", "Select a group")
                  : emptyLabel}
              </option>
              {available.map((c) => (
                <option key={c.id} value={c.id}>
                  {groupLabel(c)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("模型 ID", "Model ID")}>
            <input
              required
              name="model"
              list="ce-models"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={t("例如 gpt-5", "e.g. gpt-5")}
              data-tip={t(
                "填写请求中使用的模型 ID",
                "Enter the model ID to use in requests",
              )}
            />
          </Field>
        </div>
      )}
      <div className="ce-grid">
        <Field
          label={t("监控协议", "Monitor protocol")}
          hint={t(
            "覆盖仅对此监控生效，须与分组地址匹配。",
            "Overrides apply only to this monitor and must match the group URL.",
          )}
        >
          <select
            name="protocol"
            value={protocol}
            onChange={(e) => setProtocol(e.target.value as Monitor["protocol"])}
            data-tip={t(
              "继承各分组默认协议，或为本次监控指定协议",
              "Use each group’s default protocol or choose one for this monitor",
            )}
          >
            <option value="">
              {t("继承分组默认协议", "Use group default")}
            </option>
            {Object.entries(protocols).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label={t("探测模式", "Probe mode")}
          hint={t(
            "继承时随目标分组的默认设置变化。",
            "Inherited mode follows changes to the group default.",
          )}
        >
          <select
            name="stream"
            value={stream === null ? "" : String(stream)}
            onChange={(e) => setStream(parseStream(e.target.value))}
            data-tip={t(
              "继承各分组的探测模式，或统一指定流式或非流式",
              "Inherit each group’s probe mode or set all probes to streaming or non-streaming",
            )}
          >
            <option value="">
              {t("继承分组", "Use group default")}
              {groups.length === 1 &&
                t(
                  `（${streamLabel(groups[0].stream)}）`,
                  ` (${streamLabel(groups[0].stream)})`,
                )}
            </option>
            <option value="true">{t("强制流式", "Force streaming")}</option>
            <option value="false">
              {t("强制非流式", "Force non-streaming")}
            </option>
          </select>
        </Field>
      </div>
      <div className={batch ? "ce-stack" : "ce-grid"}>
        <Field
          label={t("最大输出（Tokens）", "Max output tokens")}
          hint={
            anthropic
              ? t(
                  "Anthropic 要求正整数。",
                  "Anthropic requires a positive integer.",
                )
              : t("填 0 不发送此参数。", "Enter 0 to omit this parameter.")
          }
        >
          <input
            required
            name="maxTokens"
            data-tip={t(
              "限制单次请求的最大输出 Tokens",
              "Limit output tokens per request",
            )}
            type="number"
            min={anthropic ? 1 : 0}
            defaultValue={item?.maxTokens ?? 0}
          />
        </Field>
        {batch ? (
          <fieldset className="ce-options ce-levels">
            <legend>
              {t("推理强度 · 可多选", "Reasoning effort · Select one or more")}
            </legend>
            {levelOptions.map((v) => (
              <label
                key={v}
                className="ce-choice ce-channel"
                data-tip={t(
                  "每种选中的推理强度都会单独创建监控",
                  "Create a separate monitor for each selected effort level",
                )}
              >
                <input
                  name="effort"
                  type="checkbox"
                  value={v}
                  checked={levels.includes(v)}
                  disabled={!!v && !effortAllowed && !levels.includes(v)}
                  onChange={(e) =>
                    setLevels(
                      e.target.checked
                        ? [...levels, v]
                        : levels.filter((x) => x !== v),
                    )
                  }
                />
                {efforts[v]}
              </label>
            ))}
          </fieldset>
        ) : (
          <Field label={t("推理强度", "Reasoning effort")}>
            <select
              name="effort"
              value={levels[0] ?? "unselected"}
              onChange={(e) => setLevels([e.target.value as Monitor["effort"]])}
              data-tip={t(
                "推理强度越高，耗时与费用可能越高",
                "Higher reasoning effort may increase latency and cost",
              )}
            >
              {!levels.length && (
                <option value="unselected" disabled>
                  {t("请选择推理强度", "Select reasoning effort")}
                </option>
              )}
              {levelOptions.map((v) => (
                <option
                  key={v}
                  value={v}
                  disabled={!!v && !effortAllowed && !levels.includes(v)}
                >
                  {efforts[v]}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
      {!effortAllowed && (
        <small className={levels.some(Boolean) ? "ce-warning" : undefined}>
          {t(
            "仅 Chat 和 Responses 支持推理强度。当前协议请只选「不指定」。",
            "Only Chat and Responses support reasoning effort. Select only “Unspecified” for this protocol.",
          )}
        </small>
      )}
      {batch && (
        <div className="ce-mode" aria-live="polite">
          <strong>
            {t(
              `${groups.length} 个分组 × ${models.length} 个模型 × ${levels.length} 种强度`,
              `${groups.length} ${groups.length === 1 ? "group" : "groups"} × ${models.length} ${models.length === 1 ? "model" : "models"} × ${levels.length} ${levels.length === 1 ? "effort level" : "effort levels"}`,
            )}
          </strong>
          <small>
            {t(
              `排除 ${plan.duplicates} 条已有监控，将创建 ${plan.targets.length} 条。请在底部核对费用。`,
              `Duplicates excluded: ${plan.duplicates}. ${monitorCount(plan.targets.length)} to create. Review costs below.`,
            )}
          </small>
        </div>
      )}
      <h3>{t("高级设置", "Advanced settings")}</h3>
      {firstSingle && Number(runLimit) === 1 && (
        <small className="ce-warning">
          {t(
            "首条监控默认只运行 1 次，避免持续扣费。如需持续检测，请在「探测与运行」中清空运行次数上限。",
            "Your first monitor defaults to one run to avoid recurring charges. For continuous checks, clear the run limit under Probes and runs.",
          )}
        </small>
      )}
      <div className="ce-sections">
        <AdvancedSection
          icon={Timer}
          title={t("探测与运行", "Probes and runs")}
          hint={
            scheduled
              ? t(
                  `分时检测 · ${schedule.start}–${schedule.end}`,
                  `Daily schedule · ${schedule.start}–${schedule.end}`,
                )
              : interval === null
                ? t("间隔 · 超时 · 次数", "Interval · Timeout · Runs")
                : t(
                    `每 ${interval} 秒探测一次`,
                    `Probe every ${interval} seconds`,
                  )
          }
        >
          <div className="ce-grid">
            <Field
              label={t("监控间隔（秒）", "Monitor interval (s)")}
              hint={t("10–86400 秒", "10–86400 seconds")}
            >
              <input
                required
                type="number"
                name="interval"
                data-tip={t(
                  "设置自动探测的时间间隔",
                  "Set the time between automatic probes",
                )}
                min={10}
                max={secondsPerDay}
                defaultValue={initialInterval}
                onChange={(e) =>
                  setIntervalSeconds(previewValue(e.currentTarget))
                }
              />
            </Field>
            <Field
              label={t("超时时间（秒）", "Timeout (s)")}
              hint={t(
                "1–300 秒，不超过间隔",
                "1–300 seconds, up to the interval",
              )}
            >
              <input
                required
                type="number"
                name="timeout"
                data-tip={t(
                  "设置单次探测的最长等待时间",
                  "Set the maximum wait time for each probe",
                )}
                min={1}
                max={300}
                defaultValue={item?.timeout ?? 90}
              />
            </Field>
          </div>
          <SettingSwitch
            name="schedule"
            label={t("分时检测", "Daily schedule")}
            hint={t(
              "按服务端本地时间，含开始、不含结束。结束早于开始表示跨午夜，其余时间使用监控间隔。",
              "Server local time, start inclusive and end exclusive. An earlier end crosses midnight. The regular interval applies outside this period.",
            )}
            initial={scheduled}
            onToggle={setScheduled}
          >
            <div className="ce-grid ce-trio">
              <Field label={t("开始时间", "Start time")}>
                <input
                  required
                  type="time"
                  name="scheduleStart"
                  defaultValue={schedule.start}
                  onChange={(e) =>
                    setSchedule({ ...schedule, start: e.target.value })
                  }
                />
              </Field>
              <Field label={t("结束时间", "End time")}>
                <input
                  required
                  type="time"
                  name="scheduleEnd"
                  defaultValue={schedule.end}
                  onChange={(e) =>
                    setSchedule({ ...schedule, end: e.target.value })
                  }
                />
              </Field>
              <Field
                label={t("分时间隔（秒）", "Scheduled interval (s)")}
                hint={t(
                  "10–86400 秒，不小于超时时间",
                  "10–86400 seconds, at least the timeout",
                )}
              >
                <input
                  required
                  type="number"
                  name="scheduleInterval"
                  min={10}
                  max={secondsPerDay}
                  defaultValue={schedule.interval}
                  onChange={(e) =>
                    setSchedule({
                      ...schedule,
                      interval: previewValue(e.currentTarget) ?? 0,
                    })
                  }
                />
              </Field>
            </div>
          </SettingSwitch>
          <Field
            label={t("运行次数上限", "Run limit")}
            hint={t(
              "设限后，自动或手动运行每次扣 1 次，失败也计入。修改上限保留已用次数，可在列表重置。",
              "Each automatic or manual run counts toward the limit, including failures. Changing the limit keeps the current count. Reset it from the monitor list.",
            )}
          >
            <input
              type="number"
              name="runLimit"
              data-tip={t(
                "设置监控累计运行次数上限",
                "Limit the total number of runs for this monitor",
              )}
              min={1}
              value={runLimit}
              onChange={(e) => setLimit(e.target.value)}
              placeholder={t("留空不限次数", "Leave blank for unlimited runs")}
            />
          </Field>
          <Field
            label={t("自动探测退避倍率", "Automatic probe backoff multiplier")}
            hint={t(
              "连续传输错误（含响应不完整、超时）达到「连续失败次数」时，自动探测间隔乘以此倍率。收到首个有效响应即恢复原间隔。",
              "When consecutive transport errors (including incomplete responses and timeouts) reach the consecutive failure threshold, the automatic probe interval increases by this factor. The first valid response restores the original interval.",
            )}
          >
            <input
              type="number"
              name="backoffFactor"
              data-tip={t(
                "仅延长自动探测间隔，不影响手动运行",
                "Only automatic probes slow down. Manual runs are unaffected.",
              )}
              min={2}
              max={maxBackoffFactor}
              defaultValue={item?.backoffFactor ?? ""}
              placeholder={t(
                `2–${maxBackoffFactor} 的整数，留空关闭`,
                `Integer from 2 to ${maxBackoffFactor}; leave blank to disable`,
              )}
            />
          </Field>
        </AdvancedSection>
        <AdvancedSection
          icon={BellRing}
          title={t("告警规则", "Alert rules")}
          hint={t(
            "失败 · 恢复 · 输入异常",
            "Failure · Recovery · Input anomalies",
          )}
        >
          <div className="ce-grid">
            <Field
              label={t("连续失败次数", "Consecutive failures")}
              hint={t(
                "1–100 次，填 1 立即告警",
                "1–100; enter 1 to alert immediately",
              )}
            >
              <input
                required
                type="number"
                name="consecutive"
                data-tip={t(
                  "连续失败达到此次数时告警",
                  "Alert after this many consecutive failures",
                )}
                min={1}
                max={100}
                defaultValue={item?.consecutive ?? 3}
              />
            </Field>
            <Field
              label={t("连续成功恢复次数", "Successes to recover")}
              hint={t("1–100 次", "1–100 consecutive successes")}
            >
              <input
                required
                type="number"
                name="recovery"
                data-tip={t(
                  "连续成功达到此次数时恢复",
                  "Mark as recovered after this many consecutive successes",
                )}
                min={1}
                max={100}
                defaultValue={item?.recovery ?? 3}
              />
            </Field>
            <Field
              label={t("统计窗口大小", "Window size")}
              hint={t(
                "最近 1–100 次可判定回答",
                "Last 1–100 assessable responses",
              )}
            >
              <input
                required
                type="number"
                name="window"
                data-tip={t(
                  "选择纳入统计的最近可判定回答数量",
                  "Choose how many recent responses with a known outcome to include",
                )}
                min={1}
                max={100}
                defaultValue={item?.window ?? 10}
              />
            </Field>
            <Field
              label={t("窗口内失败次数", "Failures in window")}
              hint={t(
                "至少 1 次，不超过窗口大小",
                "At least 1, up to the window size",
              )}
            >
              <input
                required
                type="number"
                name="failures"
                data-tip={t(
                  "窗口内失败达到此次数时告警",
                  "Alert when failures in the window reach this count",
                )}
                min={1}
                max={100}
                defaultValue={item?.failures ?? 4}
              />
            </Field>
          </div>
          <Field
            label={t(
              "输入告警阈值（Tokens）",
              "Input alert threshold (tokens)",
            )}
            hint={t(
              "单次输入超过阈值时告警，回落至阈值或以下时恢复。",
              "Alert when input for one run exceeds the threshold. Clear the alert when input returns to or below it.",
            )}
          >
            <input
              type="number"
              name="inputThreshold"
              data-tip={t(
                "设置单次输入 Tokens 的告警阈值",
                "Set the input token threshold per run",
              )}
              min={1}
              defaultValue={item?.inputThreshold ?? ""}
              placeholder={t("留空不告警", "Leave blank to disable alerts")}
            />
          </Field>
          <div className="ce-grid">
            <Field
              label={t("同轮输入对比倍率", "Same-round input ratio")}
              hint={t(
                "将本监控输入量与同轮、同模型、同推理强度的最低有效输入量比较。比值达到阈值即告警。",
                "Compare this monitor’s input to the lowest valid input in the same round for the same model and reasoning effort. Alert when the ratio reaches the threshold.",
              )}
            >
              <input
                type="number"
                name="peerRatio"
                data-tip={t(
                  "设置本监控输入量相对同轮最低有效输入量的告警倍率",
                  "Set the alert ratio relative to the lowest valid input in the same round",
                )}
                min={1}
                max={maxInputRatio}
                step="any"
                defaultValue={item?.peerRatio ?? ""}
                placeholder={t("留空关闭", "Leave blank to disable")}
              />
            </Field>
            <Field
              label={t("历史输入漂移倍率", "Historical input drift factor")}
              hint={t(
                "以本监控此前 10 次有效输入量的中位数为基准，升高或降低均可告警，回到范围内恢复。",
                "Use the median of this monitor’s last 10 valid input counts as the baseline. Alert on increases or decreases and clear the alert when input returns to range.",
              )}
            >
              <input
                type="number"
                name="driftRatio"
                data-tip={t(
                  "设置输入量相对历史中位数的双向告警倍率",
                  "Set the alert factor for deviations above or below the historical median",
                )}
                min={1}
                max={maxInputRatio}
                step="any"
                defaultValue={item?.driftRatio ?? ""}
                placeholder={t("留空关闭", "Leave blank to disable")}
              />
            </Field>
          </div>
          <small>
            {t(
              `两项倍率均须大于 1 且不超过 ${maxInputRatio}，可填小数。例：漂移倍率为 2 时，正常范围为中位数的 ½ 至 2 倍。`,
              `Both values must be greater than 1 and at most ${maxInputRatio}. Decimals are allowed. A drift factor of 2 sets the normal range from half to twice the median.`,
            )}
          </small>
        </AdvancedSection>
        <AdvancedSection
          icon={BellRing}
          title={t("上下文变化提醒", "Context reminders")}
          hint={t("仅供参考", "Informational only")}
        >
          <ContextNotify value={item?.contextNotify} />
        </AdvancedSection>
        <AdvancedSection
          icon={Bell}
          title={t("通知渠道", "Notification channels")}
          hint={t("可多选，也可不选", "Select any or none")}
        >
          {config.channels.length ? (
            <div className="ce-grid">
              {config.channels.map((c) => (
                <label
                  className="ce-choice ce-channel"
                  key={c.id}
                  data-tip={t(
                    `绑定「${c.name}」后，此监控将按该渠道的设置接收通知`,
                    `Link “${c.name}” to receive notifications for this monitor using the channel’s settings`,
                  )}
                >
                  <input
                    type="checkbox"
                    name="channels"
                    value={c.id}
                    defaultChecked={item?.channels.includes(c.id)}
                  />
                  <span>{c.name}</span>
                  <small>{destinations[c.kind]}</small>
                </label>
              ))}
            </div>
          ) : (
            <small>
              {t(
                "暂无渠道，保存后可随时添加。",
                "No channels yet. You can add them any time after saving.",
              )}
            </small>
          )}
        </AdvancedSection>
        <CostEstimate
          monitor={editing ? item.id : undefined}
          usageKey={usageKey}
          plan={plan}
          protocol={protocol}
          interval={interval}
          schedule={scheduled ? schedule : undefined}
          item={item}
          config={config}
          models={models}
          summary={summary}
        />
      </div>
    </>
  );
}

export function Editor(props: Props) {
  return (
    <EditorDialog
      key={JSON.stringify([props.kind, props.id, props.parentId, props.copyId])}
      {...props}
    />
  );
}

function EditorDialog(props: Props) {
  const { config, kind, id, close, save } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  // 费用计算留在监控表单内，仅将摘要渲染到固定操作栏。
  const [summary, setSummary] = useState<HTMLFieldSetElement | null>(null);
  const [pending, setPending] = useState<"save" | "delete" | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState("");
  const item = config[kind].find((row) => row.id === id);
  const source = config.monitors.find((m) => m.id === props.copyId);
  const draft = item ?? source;
  const missing =
    (id !== undefined && !item) || (props.copyId !== undefined && !source);
  const creatingMonitor = kind === "monitors" && id === undefined;
  const action = source
    ? t("复制", "Copy")
    : id === undefined
      ? t("新建", "New")
      : t("编辑", "Edit");
  const title = titles[kind];
  const closeLabel = t(`关闭${title}编辑器`, `Close ${title} editor`);
  const namePrompt = t(`填写${title}名称`, `Enter a ${title} name`);
  const Icon = icons[kind];
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector<HTMLInputElement>("input[name=name]")?.focus();
    return () => node.close();
  }, []);

  async function persist(action: "save" | "delete", build: () => Config) {
    if (busy || missing) return;
    setError("");
    setPending(action);
    try {
      const next = build();
      await save({
        ...next,
        connections: next.connections.map(
          ({ hasHeaders, hasExtraBody, ...group }) => group,
        ),
      });
    } catch (err) {
      if (err instanceof FieldError) focusField(dialog.current!, err.field);
      setError(err instanceof Error ? err.message : String(err));
      setPending(null);
      return;
    }
    close();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    // An unchanged prefill should use the server's existing keep semantics.
    for (const name of ["headers", "extraBody", "url"]) {
      const field = event.currentTarget.elements.namedItem(name);
      if (
        (field instanceof HTMLTextAreaElement ||
          field instanceof HTMLInputElement) &&
        field.value === field.defaultValue
      )
        data.set(name, "");
    }
    void persist("save", () => updatedConfig(props, data));
  }

  function remove() {
    if (!item || busy) return;
    const linked =
      kind === "providers"
        ? config.connections.filter((c) => c.provider === item.id)
        : config.monitors.filter((m) =>
            kind === "connections"
              ? m.connection === item.id
              : kind === "channels" && m.channels.includes(item.id),
          );
    if (linked.length) {
      const instruction =
        kind === "channels"
          ? t("在以下监控中解除关联", "unlink it from these monitors")
          : kind === "providers"
            ? t("删除下属分组", "delete these groups")
            : t("删除下属监控", "delete these monitors");
      const names = linked.map((m) => m.name).join(t("、", ", "));
      setError(
        t(
          `请先${instruction}，再删除${title}：${names}。`,
          `Before deleting this ${title}, ${instruction}: ${names}.`,
        ),
      );
      return;
    }
    if (
      window.confirm(
        t(
          `确定删除${title}「${item.name}」？此操作无法撤销。`,
          `Delete the ${title} “${item.name}”? This cannot be undone.`,
        ),
      )
    ) {
      void persist("delete", () => ({
        ...config,
        [kind]: config[kind].filter((row) => row.id !== item.id),
      }));
    }
  }

  return (
    <dialog
      ref={dialog}
      className="candy-editor"
      aria-labelledby="ce-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={submit}
        autoComplete="off"
        aria-busy={busy}
        onInvalid={(event) => {
          if (event.target instanceof Element) expandSection(event.target);
        }}
        onInput={() => {
          if (error) setError("");
        }}
      >
        <header>
          <span className="ce-icon">
            <Icon size={21} />
          </span>
          <h2 id="ce-title">{t(`${action}${title}`, `${action} ${title}`)}</h2>
          <button
            type="button"
            className="ce-close"
            aria-label={closeLabel}
            data-tip={closeLabel}
            disabled={busy}
            onClick={close}
          >
            <X size={20} />
          </button>
        </header>
        <div className="ce-body">
          {missing ? (
            <div role="alert">
              {t(
                `该${title}已不存在，请关闭窗口。`,
                `This ${title} no longer exists. Please close this window.`,
              )}
            </div>
          ) : (
            <fieldset className="ce-stack" disabled={busy}>
              <h3>{t("基本信息", "Basics")}</h3>
              <div className="ce-identity">
                <Field
                  label={t(
                    `${title}名称`,
                    `${title[0].toUpperCase()}${title.slice(1)} name`,
                  )}
                >
                  <input
                    required={!creatingMonitor}
                    name="name"
                    data-tip={
                      creatingMonitor
                        ? t(
                            "留空自动命名，批量创建时可填写名称前缀",
                            "Leave blank to generate names automatically, or enter a prefix for a batch of monitors",
                          )
                        : namePrompt
                    }
                    defaultValue={item?.name}
                    placeholder={
                      creatingMonitor
                        ? t(
                            "留空使用「供应商 · 分组」",
                            "Default: Provider · Group",
                          )
                        : namePrompt
                    }
                  />
                </Field>
                {kind !== "channels" && (
                  <label
                    className="ce-choice ce-toggle"
                    data-tip={
                      kind === "monitors"
                        ? t(
                            "保存后按设定间隔自动调用模型，关闭可暂停定时检测",
                            "After saving, probe the model at the specified interval. Turn off to pause scheduled probes.",
                          )
                        : t(
                            `关闭后暂停该${title}下所有监控的定时检测`,
                            `Turn off to pause scheduled probes for all monitors in this ${title}`,
                          )
                    }
                  >
                    <input
                      type="checkbox"
                      role="switch"
                      name="enabled"
                      defaultChecked={
                        draft && "enabled" in draft ? draft.enabled : true
                      }
                    />
                    {t(`启用${title}`, `Enable ${title}`)}
                  </label>
                )}
              </div>
              {kind === "providers" && (
                <ProviderFields
                  config={config}
                  item={item as Provider | undefined}
                />
              )}
              {kind === "connections" && (
                <ConnectionFields
                  config={config}
                  parentId={props.parentId}
                  item={item as Connection | undefined}
                />
              )}
              {kind === "channels" && (
                <ChannelFields
                  item={item as Channel | undefined}
                  revision={config.revision}
                />
              )}
              {kind === "monitors" && (
                <MonitorFields
                  summary={summary}
                  config={config}
                  usageKey={props.usageKey}
                  item={draft as Monitor | undefined}
                  parentId={props.parentId}
                  copyId={props.copyId}
                  initialBatch={props.initialBatch}
                />
              )}
            </fieldset>
          )}
        </div>
        {error && (
          <div className="ce-error" role="alert">
            <CircleAlert size={17} />
            {error}
          </div>
        )}
        <footer>
          {kind === "monitors" && !missing && (
            <fieldset className="ce-summary" ref={setSummary} disabled={busy} />
          )}
          <div className="ce-actions">
            {item && (
              <button
                className="ce-delete"
                type="button"
                data-tip={t(`删除当前${title}`, `Delete this ${title}`)}
                aria-busy={pending === "delete"}
                disabled={busy}
                onClick={remove}
              >
                {pending === "delete" ? (
                  <LoaderCircle size={16} />
                ) : (
                  <Trash2 size={16} />
                )}
                {pending === "delete"
                  ? t("删除中…", "Deleting…")
                  : t("删除", "Delete")}
              </button>
            )}
            <button
              className="ce-cancel"
              type="button"
              data-tip={t(`取消${action}${title}`, "Close without saving")}
              disabled={busy}
              onClick={close}
            >
              {t("取消", "Cancel")}
            </button>
            <button
              className="ce-save"
              type="submit"
              data-tip={t(`保存${title}配置`, `Save ${title} settings`)}
              aria-busy={pending === "save"}
              disabled={
                busy ||
                missing ||
                (kind === "connections" && !config.providers.length) ||
                (kind === "monitors" &&
                  !config.connections.some((c) => c.id !== source?.connection))
              }
            >
              {pending === "save" ? (
                <LoaderCircle size={17} />
              ) : (
                <Check size={17} />
              )}
              {pending === "save" ? t("保存中…", "Saving…") : t("保存", "Save")}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
