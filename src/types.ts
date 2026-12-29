export type WorkerKind = "acp-stdio" | "cli-json" | "mcp-research";
export type CostTier = "low" | "medium" | "high";
export type WorkerTier = "research" | "coding" | "orchestrator";

export interface WorkerConfig {
  id: string;
  name: string;
  enabled: boolean;
  kind: WorkerKind;
  tier: WorkerTier;
  costTier: CostTier;
  command: string;
  args: string[];
  protocol?: string;
  protocolVersion?: number;
  concurrency: number;
  alwaysApprove?: boolean;
  versionArgs?: string[];
  sessionMeta?: Record<string, unknown>;
  capabilities: string[];
  notes?: string;
  template?: boolean;
  promptMode?: "flag" | "trailing" | "stdin";
  promptFlag?: string;
  worktreeFlag?: string;
  fleetManagesWorktree?: boolean;
  env?: Record<string, string>;
  cwd?: string;
}

export interface ResearchResource {
  id: string;
  name: string;
  title: string;
  tier: "research";
  kind: "mcp-research";
  mcp: string;
  model: string;
  tools: string[];
  costTier: CostTier;
  capabilities: string[];
  enabled: boolean;
  notes?: string;
}

export interface OrchestratorMeta {
  id: string;
  name: string;
  title: string;
  tier: "orchestrator";
  costTier: CostTier;
  capabilities: string[];
  notes?: string;
}

export interface FleetConfig {
  version: number;
  homeHint?: string;
  concurrency: {
    default: number;
    max: number;
  };
  timeouts: {
    probeMs: number;
    taskMs: number;
    verifyMs: number;
    killGraceMs: number;
  };
  ui: {
    host: string;
    port: number;
  };
  routing: {
    research: string[];
    coding: string[];
    orchestrator: string;
  };
  research: Record<string, ResearchResource>;
  orchestrator: OrchestratorMeta;
  workers: Record<string, WorkerConfig>;
}

export interface ProbeResult {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  command: string;
  resolvedPath: string | null;
  version: string | null;
  status: "ready" | "missing" | "disabled" | "error" | "template" | "external";
  detail: string;
  concurrency: number;
  costTier: CostTier;
  capabilities: string[];
}

export interface MachineProbe {
  hostname: string;
  platform: string;
  arch: string;
  node: string;
  git: ProbeResult;
  workers: ProbeResult[];
  research: ProbeResult[];
  probedAt: string;
}

export interface TaskManifest {
  id: string;
  worker?: string;
  prompt: string;
  writeScope: string[];
  verify?: string[];
  timeoutMs?: number;
  title?: string;
}

export interface DispatchManifest {
  repo: string;
  baseBranch?: string;
  concurrency?: number;
  timeoutMs?: number;
  tasks: TaskManifest[];
}

export type TaskStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "timeout"
  | "scope_violation"
  | "verify_failed"
  | "cancelled";

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "partial" | "cancelled";

export interface ChangedFile {
  path: string;
  status: string;
}

export interface ScopeReport {
  ok: boolean;
  writeScope: string[];
  changed: ChangedFile[];
  violations: string[];
}

export interface VerifyResult {
  command: string;
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface TaskRecord {
  id: string;
  title?: string;
  workerId: string;
  status: TaskStatus;
  prompt: string;
  writeScope: string[];
  verify: string[];
  branch: string;
  worktreePath: string;
  pid?: number;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  error?: string;
  output?: string;
  scope?: ScopeReport;
  verifyResults?: VerifyResult[];
  logDir: string;
}

export interface RunRecord {
  id: string;
  status: RunStatus;
  repo: string;
  baseBranch: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  concurrency: number;
  tasks: TaskRecord[];
  error?: string;
}

export interface InstallState {
  repoPath: string;
  installedAt: string;
  skillTargets: string[];
  version: string;
}

export interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
