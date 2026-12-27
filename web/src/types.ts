export type Currency = "CNY" | "USD";
export type TimeSpan = {
  statsVersion: string;
  from: number;
  to: number;
  label: string;
  marks: { at: number; label: string }[];
};
export interface Price {
  id: string;
  model: string;
  vendor: string;
  aliases: string[];
  input: number;
  output: number;
  cached: number | null;
  updated: string;
}
export interface Provider {
  id: string;
  name: string;
  website: string;
  notes: string;
  baseURL: string;
  enabled: boolean;
  dailyBudget: number | null;
  paid: number;
  credits: number;
  budgetUnit: Currency;
}
export interface Connection {
  id: string;
  provider: string;
  name: string;
  protocol: "chat" | "responses" | "anthropic" | "gemini";
  stream: boolean;
  baseURL: string;
  key?: string;
  multiplier: number;
  assumeUncached?: boolean;
  enabled: boolean;
  dailyBudget: number | null;
  budgetUnit: Currency;
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  hasHeaders?: boolean;
  hasExtraBody?: boolean;
}
export interface Channel {
  id: string;
  name: string;
  kind: "dingtalk" | "bark" | "telegram" | "webhook";
  url?: string;
  secret?: string;
  bot?: boolean;
  reportTime?: string;
  aggregate?: boolean;
  startup?: boolean;
  siteURL?: string;
  remindAfter?: number;
  remindEvery?: number;
  budgetWarning?: boolean;
  budgetExhausted?: boolean;
  runsExhausted?: boolean;
  authFailed?: boolean;
  latencyMS?: number;
}
export interface Monitor {
  id: string;
  name: string;
  connection: string;
  protocol: Connection["protocol"] | "";
  stream: boolean | null;
  model: string;
  effort: "" | "low" | "medium" | "high";
  maxTokens: number;
  interval: number;
  schedule?: { start: string; end: string; interval: number };
  timeout: number;
  enabled: boolean;
  consecutive: number;
  window: number;
  failures: number;
  recovery: number;
  channels: string[];
  inputPrice: number | null;
  outputPrice: number | null;
  cachedPrice?: number | null;
  peerRatio?: number | null;
  driftRatio?: number | null;
  backoffFactor?: number | null;
  runLimit: number | null;
  dailyBudget: number | null;
  budgetUnit: Currency;
  priceId?: string;
  inputThreshold: number | null;
}
export interface Config {
  forecastSamples: number;
  revision: number;
  prices: Price[];
  providers: Provider[];
  connections: Connection[];
  channels: Channel[];
  monitors: Monitor[];
}
export type Verdict =
  "pass" | "wrong" | "format" | "timeout" | "incomplete" | "error";
export interface Run {
  overhead?: import("./overhead").Overhead;
  systemFingerprint?: string;
  serviceTier?: string;
  finishReason?: string;
  requestId?: string;
  responseId?: string;
  cacheWrite?: number;
  modelVersion?: string;
  id: number;
  round: number;
  at: number;
  monitor: string;
  name: string;
  model: string;
  effort: string;
  provider: string;
  status: Verdict;
  text: string;
  returnedModel: string;
  error: string;
  http: number;
  input: number | null;
  cached?: number | null;
  pricing?: {
    input: number;
    output: number;
    cached?: number;
    multiplier: number;
    paid?: number;
    credits?: number;
    model?: string;
  };
  baseline?: number;
  output: number | null;
  reasoning: number | null;
  ms: number;
  protocol?: Connection["protocol"];
  stream: boolean;
  ttftMs?: number;
  tps?: number;
  cost: number | null;
  baseCost?: number | null;
  upperCost?: number;
  upperCny?: number;
  assumedUncached?: boolean;
  backfilled?: boolean;
  cny?: number | null;
  question: {
    values: number[];
    candidates: number[];
    answer: number;
    strategy: number;
    prompt: string;
  } & (
    | { version: 1 | 2 }
    | { version: 3; scenario: string; scenarioName: string }
  );
}
export interface State {
  // Embedded Go Progress streaks use their original field names in the snapshot.
  Good: number;
  Bad: number;
  Up: number;
  Down: number;
  window: string;
  next: number;
  running: boolean;
  queued: boolean;
  quality: boolean;
  offline: boolean;
  inputHigh: boolean;
  peerHigh: boolean;
  driftHigh: boolean;
  slowed: boolean;
  baselineSamples: number;
  incidents?: Record<string, { Since: number; Reason: string; Until?: number }>;
  used: number;
  spent: number;
  spentCny: number;
  unknown: boolean;
  blocked: string;
  resetAt: number;
  last?: Run;
}
export interface EventRow {
  at: number;
  monitor: string;
  name: string;
  message: string;
  channel: string;
  error: string;
}
export interface Snapshot {
  config: Config;
  manualOrder: boolean;
  monitorOrder: string[] | null;
  states: Record<string, State>;
  ledgers: Record<
    string,
    Pick<State, "spent" | "spentCny" | "unknown" | "resetAt" | "blocked">
  >;
  recent: Run[];
  events: EventRow[];
}
export interface Bucket {
  previous?: boolean;
  hour: number;
  monitor: string;
  strategy: number;
  pass: number;
  wrong: number;
  format: number;
  error: number;
  timeout: number;
  incomplete: number;
  input: number | null;
  output: number | null;
  reasoning: number | null;
  reasoningCount: number;
  reasoningSum: number;
  inputCount: number;
  inputSum: number;
  completeCount: number;
  completeCached: number;
  cachedCount: number;
  completeInput: number;
  completeOutput: number;
  latency: number[];
  ms: number;
  streamCount: number;
  ttftCount: number;
  ttftSum: number;
  tpsCount: number;
  tpsSum: number;
  knownCost: number | null;
  knownCny: number | null;
  costCount: number;
  cnyCount: number;
  cost: number | null;
  cny: number | null;
}
export type Comparison = Pick<
  Bucket,
  | "monitor"
  | "pass"
  | "wrong"
  | "format"
  | "incomplete"
  | "timeout"
  | "error"
  | "ms"
  | "streamCount"
  | "ttftCount"
  | "ttftSum"
  | "tpsCount"
  | "tpsSum"
  | "inputCount"
  | "inputSum"
  | "reasoningCount"
  | "reasoningSum"
  | "knownCost"
  | "knownCny"
  | "costCount"
  | "cnyCount"
  | "cost"
  | "cny"
> & { at: number; failure: Run | null };
export interface History {
  rows: Run[];
  more: boolean;
}
