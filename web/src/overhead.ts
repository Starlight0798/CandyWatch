export type Overhead = {
  base: number;
  source: string;
  delta: number;
  extraCny?: number;
  upperExtraCny?: number;
};

export type ContextRow = {
  id: number;
  round: number;
  at: number;
  ms: number;
  monitor: string;
  name: string;
  provider: string;
  groupId: string;
  model: string;
  protocol: string;
  effort: string;
  status: string;
  stream: boolean;
  input: number | null;
  cached: number | null;
  cny: number | null;
  upperCny: number | null;
  overhead?: Overhead;
  pattern?: string;
  change?: boolean;
};
