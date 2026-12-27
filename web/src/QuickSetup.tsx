import { useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  LoaderCircle,
  Settings2,
} from "lucide-react";
import { t } from "./i18n";
import { newId } from "./newId";
import type { Config, Connection, Snapshot } from "./types";
import "./quick-setup.css";

type Props = {
  snapshot: Snapshot;
  save: (config: Config) => Promise<void>;
  run: (id: string) => Promise<unknown>;
  go: (page: number, id: string) => void;
  openAdvanced: () => void;
};

const protocols = {
  chat: "OpenAI · Chat Completions",
  responses: "OpenAI · Responses",
  anthropic: "Anthropic · Messages",
  gemini: "Gemini · GenerateContent",
} satisfies Record<Connection["protocol"], string>;

export function QuickSetup({ snapshot, save, go, run, openAdvanced }: Props) {
  const { config } = snapshot;
  const [protocol, setProtocol] = useState<Connection["protocol"]>("chat");
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dismissed, dismiss] = useState(false);
  const submitting = useRef(false);
  const monitor = config.monitors.find((m) => m.id === id);
  const result = snapshot.states[id]?.last;
  const suffix = protocol === "gemini" ? "/v1beta" : "/v1";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const baseURL = value("baseURL").replace(/\/$/, "");
    if (!baseURL.endsWith(suffix)) {
      setError(
        t(
          `请填写以 ${suffix} 结尾的基础地址。`,
          `Use a base URL ending in ${suffix}.`,
        ),
      );
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const provider = newId(),
        connection = newId(),
        monitorID = newId(),
        model = value("model");
      const budget = { dailyBudget: null, budgetUnit: "CNY" } as const;
      // No scheduler race: only the explicit POST can spend the first request.
      await save({
        ...config,
        providers: [
          ...config.providers,
          {
            ...budget,
            id: provider,
            name: value("provider"),
            website: "",
            notes: "",
            baseURL,
            enabled: true,
            paid: 100,
            credits: 100,
          },
        ],
        connections: [
          ...config.connections,
          {
            ...budget,
            id: connection,
            provider,
            name: model,
            protocol,
            stream: data.has("stream"),
            baseURL: "",
            key: value("key"),
            multiplier: 1,
            enabled: true,
          },
        ],
        monitors: [
          ...config.monitors,
          {
            ...budget,
            id: monitorID,
            connection,
            model,
            name: `${value("provider")} · ${model}`,
            protocol: "",
            stream: null,
            effort: "",
            maxTokens: 1024,
            interval: 300,
            timeout: 90,
            enabled: false,
            consecutive: 1,
            window: 3,
            failures: 3,
            recovery: 1,
            channels: [],
            inputPrice: null,
            outputPrice: null,
            runLimit: 1,
            inputThreshold: null,
          },
        ],
      });
      setId(monitorID);
      await run(monitorID);
    } catch (err) {
      setError(String(err));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function enable() {
    if (!monitor || busy || monitor.enabled) return;
    setBusy(true);
    setError("");
    try {
      await save({
        ...config,
        monitors: config.monitors.map((m) =>
          m.id === id ? { ...m, enabled: true, runLimit: null } : m,
        ),
      });
      dismiss(true);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  if (dismissed || (!id && config.providers.length && !busy)) return null;
  if (id) {
    const pass = result?.status === "pass";
    const waiting = !result && !error && (busy || monitor);
    return (
      <section className="qs-result" aria-live="polite">
        <div className={pass ? "qs-result-icon good" : "qs-result-icon"}>
          {waiting ? (
            <LoaderCircle className="qs-spin" />
          ) : pass ? (
            <CheckCircle2 />
          ) : (
            <AlertTriangle />
          )}
        </div>
        <h2>
          {waiting
            ? t("正在等待首次结果", "Waiting for the first result")
            : pass
              ? t("首次检测通过", "First check passed")
              : result
                ? t("首次检测未通过", "First check did not pass")
                : t("请核实首次检测状态", "Check the request status")}
        </h2>
        {result && (
          <div className="qs-run-detail">
            <b className={result.status}>
              {result.status.toUpperCase()} · {result.ms} ms
            </b>
            <span>
              Token · {result.input ?? "—"} ↑ / {result.output ?? "—"} ↓
            </span>
            {result.error && <code>{result.error}</code>}
            {result.text && <p>{result.text}</p>}
          </div>
        )}
        {error && (
          <p className="qs-error" role="alert">
            {error}
          </p>
        )}
        <p>
          {t(
            "不会自动重试。开启持续监控将解除次数上限，每 5 分钟调用一次模型，可能产生费用。",
            "No automatic retry. Continuous monitoring removes the limit and makes a potentially billable call every 5 minutes.",
          )}
        </p>
        <div className="qs-actions">
          {result && monitor && !monitor.enabled && (
            <button className="primary" disabled={busy} onClick={enable}>
              {t("开启持续监控", "Enable continuous monitoring")}
            </button>
          )}
          {monitor && (
            <button onClick={() => go(1, id)}>
              {t("查看监控详情", "Open monitor details")}
            </button>
          )}
          <button onClick={() => dismiss(true)}>{t("关闭", "Dismiss")}</button>
        </div>
      </section>
    );
  }
  return (
    <section className="qs-card">
      <header className="qs-header">
        <div>
          <p className="qs-kicker">CandyWatch · V3 · {t("快速接入", "QUICK START")}</p>
          <h2>{t("开始首次检测", "Run your first check")}</h2>
          <p>
            {t(
              "一次创建供应商、分组和监控。先看一次结果，再决定是否持续检测。",
              "Create a provider, group and monitor together. Review one result before scheduling checks.",
            )}
          </p>
        </div>
      </header>
      <form className="qs-form" onSubmit={submit} autoComplete="off">
        <label>
          {t("供应商名称", "Provider name")}
          <input name="provider" required />
        </label>
        <div className="qs-grid">
          <label>
            {t("协议", "Protocol")}
            <select
              value={protocol}
              onChange={(e) =>
                setProtocol(e.target.value as Connection["protocol"])
              }
            >
              {Object.entries(protocols).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="qs-toggle">
            {t("流式请求", "Streaming")}
            <input type="checkbox" name="stream" />
          </label>
        </div>
        <label>
          {t("API 基础地址", "API base URL")}
          <input
            type="url"
            name="baseURL"
            placeholder={`https://api.example.com${suffix}`}
            required
          />
          <small>
            {t(
              `以 ${suffix} 结尾，不要附加接口路径。`,
              `End with ${suffix}, without the endpoint path.`,
            )}
          </small>
        </label>
        <label>
          {t("API 密钥", "API key")}
          <input
            type="password"
            name="key"
            autoComplete="new-password"
            required
          />
        </label>
        <label>
          {t("模型 ID", "Model ID")}
          <input name="model" placeholder="gpt-4o-mini" required />
        </label>
        <div className="qs-billing">
          <AlertTriangle size={16} />
          {t(
            "保存后发出 1 次可能计费的请求，定时检测默认关闭。预估按 ¥100 = $100、倍率 1 计算，可在供应商中调整。",
            "Saving sends one potentially billable request. Scheduling stays off. Estimates assume ¥100 for $100 at 1×; adjust in Providers.",
          )}
        </div>
        {error && (
          <div className="qs-error" role="alert">
            {error}
          </div>
        )}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? <LoaderCircle className="qs-spin" /> : <ChevronRight />}
          {t("保存并进行首次检测", "Save and run first check")}
        </button>
      </form>
      <button className="qs-advanced" disabled={busy} onClick={openAdvanced}>
        <Settings2 size={16} />
        {t("进入高级接入", "Use advanced setup")}
      </button>
    </section>
  );
}
