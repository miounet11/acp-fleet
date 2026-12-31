export type WorkerKind = "acp-stdio" | "cli-json" | "mcp-external" | "mcp-research" | "bot-http";
export type NodeCategory = "CLI" | "MCP" | "Bot";
export type CostTier = "low" | "medium" | "high";
export type WorkerTier = "research" | "coding" | "orchestrator" | "main" | "plan" | "review" | "light" | "batch";
export type NodeResultStatus = "passed" | "needs_revision" | "failed" | "timeout";

export interface WorkerConfig {
  id: string;
  name: string;
  enabled: boolean;
  kind: WorkerKind;
  category?: NodeCategory;
  tier: WorkerTier;
  costTier: CostTier;
  command: string;
  args: string[];
  protocol?: string;
  protocolVersion?: number;
  concurrency: number;
  maxConcurrency?: number;
  routeTiers?: string[];
  alwaysApprove?: boolean;
  versionArgs?: string[];
  sessionMeta?: Record<string, unknown>;
  capabilities: string[];
  notes?: string;
  template?: boolean;
  promptMode?: "flag" | "trailing" | "stdin";
  promptFlag?: string;
  promptFileFlag?: string;
  promptOverflow?: "stdin" | "file";
  worktreeFlag?: string;
  fleetManagesWorktree?: boolean;
  env?: Record<string, string>;
  cwd?: string;
  fallbackWorkerId?: string;
  cooldownGroup?: string;
  maxRevisions?: number;
  mcp?: string;
  mcpTransport?: "stdio" | "http" | "descriptor";
  mcpUrl?: string;
  tools?: string[];
  model?: string;
  url?: string;
  method?: string;
  authHeaderEnv?: string;
  authHeaderName?: string;
  timeoutMs?: number;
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
  cooldown?: {
    shareProviderGroup?: boolean;
    durationMs?: number;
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
  status: "ready" | "missing" | "disabled" | "error" | "template" | "external" | "cooldown";
  detail: string;
  concurrency: number;
  costTier: CostTier;
  capabilities: string[];
  warnings?: string[];
  cooldownUntil?: string;
  cooldownReason?: string;
}

export interface MatrixToolStatus {
  id: string;
  name: string;
  command: string;
  resolvedPath: string | null;
  version: string | null;
  status: "ready" | "missing" | "skipped" | "template" | "external";
  detail: string;
  warnings: string[];
}

export interface HostMcpStatus {
  id: string;
  name: string;
  configPath: string;
  detected: boolean;
  exists: boolean;
  acpFleet: boolean;
  geminiApp: boolean;
}

export interface MachineProbe {
  hostname: string;
  platform: string;
  arch: string;
  node: string;
  git: ProbeResult;
  workers: ProbeResult[];
  research: ProbeResult[];
  matrix: MatrixToolStatus[];
  hosts: HostMcpStatus[];
  warnings: string[];
  probedAt: string;
}

export interface UpstreamResult {
  taskId: string;
  workerId: string;
  summary: string;
  diffSummary: string;
  branch: string;
}

export interface TaskManifest {
  id: string;
  worker?: string;
  prompt: string;
  goal?: string;
  context?: string;
  writeScope: string[];
  verify?: string[];
  verifyCommand?: string | string[];
  timeoutMs?: number;
  title?: string;
  continuationId?: string;
  revisionFeedback?: string;
  maxRevisions?: number;
  fallbackWorkerId?: string;
  dependsOn?: string[];
  depends_on?: string[];
  upstreamResults?: UpstreamResult[];
}

export interface NodeTaskInput {
  taskId: string;
  goal: string;
  context: string;
  writeScope: string[];
  verifyCommand?: string[];
  continuationId?: string;
  revisionFeedback?: string;
  maxRevisions?: number;
  fallbackWorkerId?: string;
  worktreePath: string;
  timeoutMs: number;
  logDir: string;
  prompt: string;
}

export interface NodeTaskOutput {
  status: NodeResultStatus;
  summary: string;
  artifacts?: string[];
  diffSummary?: string;
  verification?: VerifyResult[];
  continuationId?: string;
  metrics: {
    durationMs: number;
    workerId: string;
  };
  error?: string;
  timedOut: boolean;
  ok: boolean;
  pid?: number;
}

export interface NodeAdapter {
  kind: WorkerKind;
  category: NodeCategory;
  execute(worker: WorkerConfig, input: NodeTaskInput): Promise<NodeTaskOutput>;
}

export interface AttemptRecord {
  timestamp: string;
  workerId: string;
  status: string;
  verification?: VerifyResult[];
  writeScopeViolations?: string[];
  diffSummary?: string;
  continuationId?: string;
  revisionFeedback?: string;
  error?: string;
}

export interface TaskState {
  taskId: string;
  status: TaskStatus | NodeResultStatus;
  revisionCount: number;
  maxRevisions: number;
  continuationId?: string;
  activeWorkerId: string;
  fallbackWorkerId?: string;
  worktreePath?: string;
  branch?: string;
  attempts: AttemptRecord[];
  dependsOn?: string[];
  wave?: number;
  blockedBy?: string;
  upstreamResults?: UpstreamResult[];
  pid?: number;
  reroutedFrom?: string;
}

export interface RunState {
  runId: string;
  plan: string[];
  previousStep: string | null;
  nextStep: string | null;
  status: RunStatus;
  updatedAt: string;
  tasks: Record<string, TaskState>;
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
  | "cancelled"
  | "blocked"
  | "interrupted";

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "partial" | "cancelled" | "interrupted";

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
  revisionCount?: number;
  maxRevisions?: number;
  continuationId?: string;
  fallbackWorkerId?: string;
  attempts?: AttemptRecord[];
  nodeStatus?: NodeResultStatus;
  dependsOn?: string[];
  wave?: number;
  blockedBy?: string;
  upstreamResults?: UpstreamResult[];
  reroutedFrom?: string;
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
  pid?: number;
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
