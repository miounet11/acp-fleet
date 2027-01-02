import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { pruneStaleWorktrees } from "./cleanup.js";
import { activeCooldown, isQuotaError, tripProviderCooldown, workerRuntimeQuotaText } from "./cooldown.js";
import { loadFleetConfig, resolveWorker } from "./config.js";
import { computeWaves, findBlocker, normalizeDependsOn, validateDag } from "./dag.js";
import { reconcileStaleRuns } from "./reconcile.js";
import { getAdapterForWorker } from "./nodes/registry.js";
import { buildNodePrompt } from "./nodes/prompt.js";
import { fleetHome, runDir } from "./paths.js";
import { saveRun, taskLogDir, updateTask } from "./runs.js";
import { loadState, saveState, tryLoadState, updateTaskState } from "./state.js";
import type {
  AttemptRecord,
  DispatchManifest,
  FleetConfig,
  NodeTaskInput,
  RunRecord,
  RunState,
  RunStatus,
  TaskManifest,
  TaskRecord,
  TaskStatus,
  UpstreamResult,
  VerifyResult,
  WorkerConfig,
} from "./types.js";
import { clip, makeId, nowIso, readText, runCommand, which, writeText } from "./util.js";
import { diffPatch, ensureWorktree, listChangedFiles, resolveBaseBranch } from "./worktree.js";
import { validateWriteScope } from "./writescope.js";

export function loadManifest(file: string): DispatchManifest {
  const text = readText(file);
  const parsed = file.endsWith(".json") ? JSON.parse(text) : YAML.parse(text);
  return normalizeManifest(parsed);
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value.trim()) return [value];
  return [];
}

export function normalizeManifest(input: unknown): DispatchManifest {
  if (!input || typeof input !== "object") throw new Error("manifest 必须是对象");
  const raw = input as Record<string, unknown>;
  const repo = String(raw.repo ?? "");
  if (!repo) throw new Error("manifest.repo 必填");
  const tasksRaw = Array.isArray(raw.tasks) ? raw.tasks : [];
  if (tasksRaw.length === 0) throw new Error("manifest.tasks 不能为空");
  const tasks: TaskManifest[] = tasksRaw.map((item, index) => {
    const task = item as Record<string, unknown>;
    const writeScope = asStringArray(task.writeScope);
    const prompt = String(task.prompt ?? task.goal ?? "");
    const verify = [...asStringArray(task.verify), ...asStringArray(task.verifyCommand)];
    if (!prompt) throw new Error(`tasks[${index}].prompt/goal 必填`);
    if (writeScope.length === 0) throw new Error(`tasks[${index}].writeScope 必填`);
    return {
      id: String(task.id ?? `task-${index + 1}`),
      worker: task.worker ? String(task.worker) : undefined,
      prompt,
      goal: task.goal ? String(task.goal) : prompt,
      context: task.context ? String(task.context) : undefined,
      writeScope,
      verify,
      verifyCommand: task.verifyCommand as string | string[] | undefined,
      timeoutMs: task.timeoutMs ? Number(task.timeoutMs) : undefined,
      title: task.title ? String(task.title) : undefined,
      continuationId: task.continuationId ? String(task.continuationId) : undefined,
      revisionFeedback: task.revisionFeedback ? String(task.revisionFeedback) : undefined,
      maxRevisions: task.maxRevisions !== undefined ? Number(task.maxRevisions) : undefined,
      fallbackWorkerId: task.fallbackWorkerId ? String(task.fallbackWorkerId) : undefined,
      dependsOn: normalizeDependsOn(task),
    };
  });
  validateDag(tasks);
  return {
    repo: path.resolve(repo),
    baseBranch: raw.baseBranch ? String(raw.baseBranch) : undefined,
    concurrency: raw.concurrency ? Number(raw.concurrency) : undefined,
    timeoutMs: raw.timeoutMs ? Number(raw.timeoutMs) : undefined,
    tasks,
  };
}

export function wrapPrompt(task: TaskManifest, worktreePath: string): string {
  return buildNodePrompt({
    taskId: task.id,
    goal: task.goal ?? task.prompt,
    context: task.context ?? "",
    writeScope: task.writeScope,
    verifyCommand: task.verify,
    continuationId: task.continuationId,
    revisionFeedback: task.revisionFeedback,
    maxRevisions: task.maxRevisions,
    fallbackWorkerId: task.fallbackWorkerId,
    worktreePath,
    timeoutMs: task.timeoutMs ?? 0,
    logDir: "",
    prompt: "",
  });
}

function finalRunStatus(tasks: TaskRecord[]): RunStatus {
  if (tasks.some((task) => task.status === "running" || task.status === "queued")) return "running";
  if (tasks.every((task) => task.status === "succeeded")) return "succeeded";
  if (tasks.some((task) => task.status === "interrupted") && tasks.every((task) => task.status === "interrupted" || task.status === "blocked" || task.status === "succeeded")) {
    return tasks.every((task) => task.status === "succeeded") ? "succeeded" : "interrupted";
  }
  if (tasks.every((task) => task.status !== "succeeded")) return "failed";
  return "partial";
}

function statusMap(run: RunRecord): Record<string, string> {
  return Object.fromEntries(run.tasks.map((task) => [task.id, task.status]));
}

function blockedByMap(run: RunRecord): Record<string, string | undefined> {
  return Object.fromEntries(run.tasks.map((task) => [task.id, task.blockedBy]));
}

function buildUpstreamResults(task: TaskManifest, run: RunRecord): UpstreamResult[] {
  return (task.dependsOn ?? []).map((depId) => {
    const upstream = run.tasks.find((item) => item.id === depId);
    const lastAttempt = upstream?.attempts?.[upstream.attempts.length - 1];
    return {
      taskId: depId,
      workerId: upstream?.workerId ?? "",
      summary: clip(upstream?.output ?? "", 1200),
      diffSummary: clip(lastAttempt?.diffSummary ?? "", 1200),
      branch: upstream?.branch ?? "",
    };
  });
}

function withUpstreamHandoff(task: TaskManifest, run: RunRecord): TaskManifest {
  const upstreamResults = buildUpstreamResults(task, run);
  if (upstreamResults.length === 0) return { ...task, dependsOn: task.dependsOn ?? [] };
  const handoff = `upstreamResults:\n${JSON.stringify(upstreamResults, null, 2)}`;
  return {
    ...task,
    dependsOn: task.dependsOn ?? [],
    upstreamResults,
    context: [task.context, handoff].filter(Boolean).join("\n\n"),
  };
}

function persistDagFields(run: RunRecord, manifest: DispatchManifest, home: string): void {
  const waves = computeWaves(manifest.tasks);
  const state = loadState(run.id, home);
  for (const task of manifest.tasks) {
    const dependsOn = task.dependsOn ?? [];
    const wave = waves[task.id] ?? 0;
    updateTask(run, task.id, { dependsOn, wave }, home);
    updateTaskState(state, task.id, { dependsOn, wave }, home);
  }
}

function syncBlockedTasks(run: RunRecord, manifest: DispatchManifest, home: string): void {
  const state = loadState(run.id, home);
  for (const task of manifest.tasks) {
    const record = run.tasks.find((item) => item.id === task.id);
    if (!record || record.status === "succeeded" || record.status === "running") continue;
    const blocker = findBlocker(task, statusMap(run), blockedByMap(run));
    if (blocker) {
      if (record.status !== "blocked" || record.blockedBy !== blocker) {
        updateTask(
          run,
          task.id,
          {
            status: "blocked",
            blockedBy: blocker,
            error: `blocked by ${blocker}`,
          },
          home,
        );
        updateTaskState(state, task.id, { status: "blocked", blockedBy: blocker }, home);
      }
      continue;
    }
    if (record.status === "blocked") {
      updateTask(run, task.id, { status: "queued", blockedBy: undefined, error: undefined }, home);
      updateTaskState(state, task.id, { status: "queued", blockedBy: undefined }, home);
    }
  }
}

function workerConcurrencyLimit(config: FleetConfig, workerId: string): number {
  try {
    const worker = resolveWorker(config, workerId || undefined);
    return Math.max(1, worker.maxConcurrency ?? worker.concurrency ?? 1);
  } catch {
    return 1;
  }
}

function resolveTaskWorkerId(config: FleetConfig, task: TaskManifest, record?: TaskRecord): string {
  try {
    return resolveWorker(config, record?.workerId || task.worker).id;
  } catch {
    return record?.workerId || task.worker || "";
  }
}

async function runDagScheduler(
  run: RunRecord,
  manifest: DispatchManifest,
  config: FleetConfig,
  home: string,
  resume: boolean,
): Promise<void> {
  persistDagFields(run, manifest, home);
  const globalLimit = Math.max(1, run.concurrency || config.concurrency.default);
  const inflight = new Map<string, Promise<void>>();
  const attempted = new Set<string>();

  const canLaunch = (task: TaskManifest): boolean => {
    const record = run.tasks.find((item) => item.id === task.id);
    if (!record || inflight.has(task.id) || attempted.has(task.id)) return false;
    if (record.status === "succeeded" || record.status === "blocked") return false;
    if (record.status === "running" && !resume) return false;
    if (!resume && record.status !== "queued") return false;
    if (resume && record.status === "interrupted") return (task.dependsOn ?? []).every((dep) => statusMap(run)[dep] === "succeeded");
    return (task.dependsOn ?? []).every((dep) => statusMap(run)[dep] === "succeeded");
  };

  while (true) {
    syncBlockedTasks(run, manifest, home);

    const runningByWorker = new Map<string, number>();
    for (const taskId of inflight.keys()) {
      const record = run.tasks.find((item) => item.id === taskId);
      const manifestTask = manifest.tasks.find((item) => item.id === taskId);
      const workerId = record?.workerId || manifestTask?.worker || "";
      runningByWorker.set(workerId, (runningByWorker.get(workerId) ?? 0) + 1);
    }

    for (const task of manifest.tasks) {
      if (inflight.size >= globalLimit) break;
      if (!canLaunch(task)) continue;
      const record = run.tasks.find((item) => item.id === task.id);
      const workerId = resolveTaskWorkerId(config, task, record);
      const used = runningByWorker.get(workerId) ?? 0;
      if (used >= workerConcurrencyLimit(config, workerId)) continue;

      const handoffTask = withUpstreamHandoff(task, run);
      updateTask(
        run,
        task.id,
        {
          status: "running",
          workerId,
          dependsOn: task.dependsOn ?? [],
          upstreamResults: handoffTask.upstreamResults,
          blockedBy: undefined,
          error: undefined,
        },
        home,
      );
      runningByWorker.set(workerId, used + 1);
      attempted.add(task.id);
      const promise = executeTask(run, handoffTask, config, home, resume)
        .then(() => undefined)
        .finally(() => {
          inflight.delete(task.id);
        });
      inflight.set(task.id, promise);
    }

    if (inflight.size === 0) {
      syncBlockedTasks(run, manifest, home);
      break;
    }

    await Promise.race([...inflight.values()]);
  }

  await Promise.all([...inflight.values()]);
  syncBlockedTasks(run, manifest, home);
}

async function runVerify(cwd: string, commands: string[], timeoutMs: number): Promise<VerifyResult[]> {
  const results: VerifyResult[] = [];
  for (const command of commands) {
    const started = Date.now();
    const result = await runCommand("bash", ["-lc", command], { cwd, timeoutMs });
    results.push({
      command,
      ok: result.exitCode === 0 && !result.timedOut,
      exitCode: result.exitCode,
      stdout: clip(result.stdout),
      stderr: clip(result.stderr),
      durationMs: Date.now() - started,
    });
    if (result.exitCode !== 0 || result.timedOut) break;
  }
  return results;
}

function workerAvailable(worker: WorkerConfig): boolean {
  if (!worker.enabled) return false;
  if (worker.kind === "bot-http") return Boolean(worker.url);
  if (worker.kind === "mcp-external" || worker.kind === "mcp-research") {
    return Boolean(worker.command || worker.mcpUrl || worker.url || worker.mcp);
  }
  return Boolean(worker.command && (worker.command.includes("/") ? fs.existsSync(worker.command) : which(worker.command)));
}

function workerHealthy(worker: WorkerConfig, home: string): boolean {
  return workerAvailable(worker) && !activeCooldown(worker.id, home);
}

function sameTier(a: WorkerConfig, b: WorkerConfig): boolean {
  const left = new Set([...(a.routeTiers ?? []), a.tier]);
  const right = [...(b.routeTiers ?? []), b.tier];
  return right.some((tier) => left.has(tier));
}

function pickWorker(config: FleetConfig, workerId?: string): WorkerConfig {
  return resolveWorker(config, workerId);
}

function selectHealthyWorker(
  config: FleetConfig,
  preferred: WorkerConfig,
  task: TaskManifest,
  home: string,
  existingFallback?: string,
): { worker: WorkerConfig; reroutedFrom?: string } {
  if (workerHealthy(preferred, home)) return { worker: preferred };
  const candidateIds = [
    task.fallbackWorkerId,
    existingFallback,
    preferred.fallbackWorkerId,
    ...Object.values(config.workers)
      .filter((worker) => worker.id !== preferred.id && sameTier(preferred, worker))
      .map((worker) => worker.id),
  ].filter((item): item is string => Boolean(item));
  for (const id of [...new Set(candidateIds)]) {
    try {
      const candidate = pickWorker(config, id);
      if (workerHealthy(candidate, home)) return { worker: candidate, reroutedFrom: preferred.id };
    } catch {
      // try the next healthy worker
    }
  }
  return { worker: preferred, reroutedFrom: undefined };
}

function buildFeedback(options: {
  error?: string;
  violations: string[];
  verifyResults?: VerifyResult[];
  summary?: string;
}): string {
  const lines = ["Previous attempt did not pass verification."];
  if (options.error) lines.push(`error: ${options.error}`);
  if (options.violations.length) {
    lines.push("writeScope violations:");
    for (const file of options.violations) lines.push(`- ${file}`);
  }
  for (const item of options.verifyResults ?? []) {
    if (!item.ok) {
      lines.push(`verify failed: ${item.command}`);
      if (item.stdout) lines.push(item.stdout);
      if (item.stderr) lines.push(item.stderr);
    }
  }
  if (options.summary) lines.push(`worker summary: ${clip(options.summary, 2000)}`);
  return lines.join("\n");
}

function persistPlan(state: RunState, taskId: string, step: string, home: string): void {
  const latest = tryLoadState(state.runId, home) ?? state;
  latest.previousStep = latest.nextStep;
  latest.nextStep = step;
  latest.plan = [...latest.plan.filter((item) => item !== taskId), taskId];
  saveState(latest, home);
  state.previousStep = latest.previousStep;
  state.nextStep = latest.nextStep;
  state.plan = latest.plan;
  state.tasks = latest.tasks;
}

async function executeTask(
  run: RunRecord,
  task: TaskManifest,
  config: FleetConfig,
  home: string,
  resume = false,
): Promise<TaskRecord> {
  const logDir = taskLogDir(run.id, task.id, home);
  const startedAt = nowIso();
  const state = tryLoadState(run.id, home) ?? loadState(run.id, home);
  const existing = state.tasks[task.id];
  const maxRevisions = task.maxRevisions ?? existing?.maxRevisions ?? 2;
  let workerId = existing?.activeWorkerId || task.worker || "";
  let worker: WorkerConfig;
  try {
    worker = pickWorker(config, workerId || task.worker);
  } catch (error) {
    const fallbackId = task.fallbackWorkerId ?? existing?.fallbackWorkerId;
    if (!fallbackId) throw error;
    worker = pickWorker(config, fallbackId);
  }
  const selected = selectHealthyWorker(config, worker, task, home, existing?.fallbackWorkerId);
  worker = selected.worker;
  const reroutedFrom = selected.reroutedFrom ?? existing?.reroutedFrom;

  updateTask(
    run,
    task.id,
    {
      status: "running",
      startedAt,
      workerId: worker.id,
      logDir,
      maxRevisions,
      pid: process.pid,
      reroutedFrom,
    },
    home,
  );
  updateTaskState(state, task.id, { status: "running", activeWorkerId: worker.id, pid: process.pid, reroutedFrom }, home);
  persistPlan(state, task.id, `execute:${task.id}`, home);

  let worktreePath = existing?.worktreePath || run.tasks.find((item) => item.id === task.id)?.worktreePath || "";
  let branch = existing?.branch || run.tasks.find((item) => item.id === task.id)?.branch || "";
  const attempts: AttemptRecord[] = [...(existing?.attempts ?? [])];
  try {
    const created = await ensureWorktree({
      repo: run.repo,
      runId: run.id,
      taskId: task.id,
      baseBranch: run.baseBranch,
      home,
      worktreePath: resume ? worktreePath : undefined,
      branch: resume ? branch : undefined,
    });
    worktreePath = created.worktreePath;
    branch = created.branch;
    updateTask(run, task.id, { worktreePath, branch }, home);
    updateTaskState(state, task.id, { worktreePath, branch, activeWorkerId: worker.id, status: "running", pid: process.pid }, home);

    let revisionCount = resume ? 0 : (existing?.revisionCount ?? 0);
    let continuationId = existing?.continuationId ?? task.continuationId;
    const lastAttempt = existing?.attempts?.[existing.attempts.length - 1];
    let revisionFeedback =
      task.revisionFeedback ??
      lastAttempt?.revisionFeedback ??
      (lastAttempt
        ? buildFeedback({
            error: lastAttempt.error,
            violations: lastAttempt.writeScopeViolations ?? [],
            verifyResults: lastAttempt.verification,
          })
        : undefined);
    let usedFallback = worker.id === (task.fallbackWorkerId ?? worker.fallbackWorkerId);
    const fallbackWorkerId = task.fallbackWorkerId ?? worker.fallbackWorkerId ?? existing?.fallbackWorkerId;

    while (true) {
      const adapter = getAdapterForWorker(worker);
      const input: NodeTaskInput = {
        taskId: task.id,
        goal: task.goal ?? task.prompt,
        context: task.context ?? "",
        writeScope: task.writeScope,
        verifyCommand: task.verify ?? [],
        continuationId,
        revisionFeedback,
        maxRevisions,
        fallbackWorkerId,
        worktreePath,
        timeoutMs: task.timeoutMs ?? worker.timeoutMs ?? config.timeouts.taskMs,
        logDir,
        prompt: "",
      };
      input.prompt = buildNodePrompt(input);
      writeText(path.join(logDir, `prompt-attempt-${attempts.length + 1}.txt`), input.prompt);

      const workerResult = await adapter.execute(worker, input);
      updateTask(run, task.id, { pid: process.pid }, home);
      updateTaskState(state, task.id, { pid: process.pid }, home);
      writeText(path.join(logDir, "output.txt"), clip(workerResult.summary || "", 16_000));
      if (workerResult.continuationId) continuationId = workerResult.continuationId;

      const changed = await listChangedFiles(worktreePath, run.baseBranch);
      const scope = validateWriteScope(changed, task.writeScope, worktreePath);
      const diff = await diffPatch(worktreePath, run.baseBranch);
      writeText(path.join(logDir, "diff.patch"), diff);
      writeText(path.join(logDir, "scope.json"), `${JSON.stringify(scope, null, 2)}\n`);

      let status: TaskStatus = "succeeded";
      let error = workerResult.error;
      if (workerResult.timedOut || workerResult.status === "timeout") status = "timeout";
      else if (!workerResult.ok || workerResult.status === "failed") status = "failed";
      else if (!scope.ok) {
        status = "scope_violation";
        error = `writeScope violation: ${scope.violations.join(", ")}`;
      }

      let verifyResults: VerifyResult[] | undefined;
      if (status === "succeeded" && (task.verify?.length ?? 0) > 0) {
        verifyResults = await runVerify(worktreePath, task.verify ?? [], config.timeouts.verifyMs);
        writeText(path.join(logDir, "verify.json"), `${JSON.stringify(verifyResults, null, 2)}\n`);
        if (verifyResults.some((item) => !item.ok)) {
          status = "verify_failed";
          error = "verification command failed";
        }
      } else if (status === "succeeded" && workerResult.status === "needs_revision") {
        status = "verify_failed";
        error = "node requested revision";
      }

      const quotaText = workerRuntimeQuotaText(workerResult);
      const quotaHit = Boolean(quotaText) && isQuotaError(quotaText);
      if (quotaHit) {
        tripProviderCooldown(worker, quotaText.slice(0, 240), home, config);
        error = `quota exhausted on ${worker.id}: ${quotaText.slice(0, 180)}`;
      }

      const attempt: AttemptRecord = {
        timestamp: nowIso(),
        workerId: worker.id,
        status,
        verification: verifyResults,
        writeScopeViolations: scope.violations,
        diffSummary: clip(diff, 2000),
        continuationId,
        revisionFeedback,
        error,
      };
      attempts.push(attempt);
      updateTaskState(
        state,
        task.id,
        {
          attempts,
          revisionCount,
          continuationId,
          activeWorkerId: worker.id,
          fallbackWorkerId,
          status,
        },
        home,
      );

      if (status === "succeeded") {
        const finishedAt = nowIso();
        updateTask(
          run,
          task.id,
          {
            status,
            error: undefined,
            output: clip(workerResult.summary || "", 4000),
            scope,
            verifyResults,
            finishedAt,
            durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
            worktreePath,
            branch,
            pid: workerResult.pid ?? process.pid,
            revisionCount,
            maxRevisions,
            continuationId,
            fallbackWorkerId,
            attempts,
            nodeStatus: "passed",
            workerId: worker.id,
            reroutedFrom,
          },
          home,
        );
        updateTaskState(state, task.id, { status: "succeeded", pid: workerResult.pid ?? process.pid }, home);
        return run.tasks.find((item) => item.id === task.id) as TaskRecord;
      }

      revisionFeedback = buildFeedback({
        error,
        violations: scope.violations,
        verifyResults,
        summary: workerResult.summary,
      });

      if (!quotaHit && revisionCount < maxRevisions) {
        revisionCount += 1;
        persistPlan(state, task.id, `revise:${task.id}:${revisionCount}`, home);
        updateTask(run, task.id, { revisionCount, attempts, continuationId, status: "running" }, home);
        continue;
      }

      let nextWorker: WorkerConfig | undefined;
      if (fallbackWorkerId && !usedFallback) {
        try {
          const fallback = pickWorker(config, fallbackWorkerId);
          if (workerHealthy(fallback, home)) nextWorker = fallback;
        } catch {
          // try same-tier fallback below
        }
      }
      if (!nextWorker && (quotaHit || !workerHealthy(worker, home))) {
        const fallbackChoice = selectHealthyWorker(
          config,
          worker,
          { ...task, fallbackWorkerId: fallbackWorkerId ?? task.fallbackWorkerId },
          home,
          fallbackWorkerId,
        );
        if (fallbackChoice.worker.id !== worker.id) nextWorker = fallbackChoice.worker;
      }
      if (nextWorker) {
        const fromId = worker.id;
        worker = nextWorker;
        usedFallback = true;
        revisionCount = 0;
        persistPlan(state, task.id, `fallback:${task.id}:${nextWorker.id}`, home);
        updateTask(
          run,
          task.id,
          {
            workerId: nextWorker.id,
            revisionCount,
            attempts,
            status: "running",
            reroutedFrom: fromId,
            pid: process.pid,
          },
          home,
        );
        updateTaskState(
          state,
          task.id,
          { activeWorkerId: nextWorker.id, reroutedFrom: fromId, pid: process.pid },
          home,
        );
        continue;
      }

      const finishedAt = nowIso();
      updateTask(
        run,
        task.id,
        {
          status,
          error,
          output: clip(workerResult.summary || "", 4000),
          scope,
          verifyResults,
          finishedAt,
          durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
          worktreePath,
          branch,
          pid: workerResult.pid ?? process.pid,
          revisionCount,
          maxRevisions,
          continuationId,
          fallbackWorkerId,
          attempts,
          nodeStatus: status === "timeout" ? "timeout" : "needs_revision",
          workerId: worker.id,
          reroutedFrom,
        },
        home,
      );
      updateTaskState(state, task.id, { status, revisionCount, attempts, continuationId }, home);
      return run.tasks.find((item) => item.id === task.id) as TaskRecord;
    }
  } catch (error) {
    const finishedAt = nowIso();
    const message = error instanceof Error ? error.message : String(error);
    if (attempts.length === (existing?.attempts ?? []).length) {
      attempts.push({
        timestamp: finishedAt,
        workerId: worker.id,
        status: "failed",
        error: message,
      });
    }
    updateTask(
      run,
      task.id,
      {
        status: "failed",
        error: message,
        finishedAt,
        worktreePath,
        branch,
        attempts,
      },
      home,
    );
    try {
      updateTaskState(state, task.id, { status: "failed", attempts }, home);
    } catch {
      // state.json may be unavailable if the run directory was removed
    }
    return run.tasks.find((item) => item.id === task.id) as TaskRecord;
  }
}

function createInitialState(run: RunRecord, manifest: DispatchManifest, config: FleetConfig): RunState {
  const tasks: RunState["tasks"] = {};
  for (const task of manifest.tasks) {
    let workerId = task.worker ?? "";
    let fallbackWorkerId = task.fallbackWorkerId;
    try {
      const worker = resolveWorker(config, task.worker);
      workerId = worker.id;
      fallbackWorkerId = fallbackWorkerId ?? worker.fallbackWorkerId;
    } catch {
      // resolved later
    }
    tasks[task.id] = {
      taskId: task.id,
      status: "queued",
      revisionCount: 0,
      maxRevisions: task.maxRevisions ?? 2,
      continuationId: task.continuationId,
      activeWorkerId: workerId,
      fallbackWorkerId,
      attempts: [],
      dependsOn: task.dependsOn ?? [],
    };
  }
  return {
    runId: run.id,
    plan: manifest.tasks.map((task) => task.id),
    previousStep: null,
    nextStep: manifest.tasks[0]?.id ?? null,
    status: "running",
    updatedAt: nowIso(),
    tasks,
  };
}

export async function dispatchManifest(
  manifestInput: DispatchManifest | unknown,
  options: { home?: string; config?: FleetConfig; runId?: string } = {},
): Promise<RunRecord> {
  const manifest = normalizeManifest(manifestInput);
  const home = options.home ?? fleetHome();
  const config = options.config ?? loadFleetConfig(home);
  reconcileStaleRuns(home);
  await pruneStaleWorktrees(home);
  if (!fs.existsSync(manifest.repo)) throw new Error(`repo 不存在: ${manifest.repo}`);
  const gitDir = await runCommand("git", ["-C", manifest.repo, "rev-parse", "--is-inside-work-tree"]);
  if (gitDir.exitCode !== 0) throw new Error(`不是 git 仓库: ${manifest.repo}`);

  const baseBranch = await resolveBaseBranch(manifest.repo, manifest.baseBranch);
  const concurrency = Math.min(
    manifest.concurrency ?? config.concurrency.default,
    config.concurrency.max,
  );
  const runId = options.runId ?? makeId("run");
  const waves = computeWaves(manifest.tasks);
  const run: RunRecord = {
    id: runId,
    status: "running",
    repo: manifest.repo,
    baseBranch,
    createdAt: nowIso(),
    startedAt: nowIso(),
    concurrency,
    pid: process.pid,
    tasks: manifest.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      workerId: task.worker ?? "",
      status: "queued",
      prompt: task.prompt,
      writeScope: task.writeScope,
      verify: task.verify ?? [],
      branch: "",
      worktreePath: "",
      logDir: taskLogDir(runId, task.id, home),
      maxRevisions: task.maxRevisions ?? 2,
      fallbackWorkerId: task.fallbackWorkerId,
      revisionCount: 0,
      attempts: [],
      dependsOn: task.dependsOn ?? [],
      wave: waves[task.id] ?? 0,
    })),
  };
  saveRun(run, home);
  writeText(path.join(runDir(runId, home), "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  saveState(createInitialState(run, manifest, config), home);

  await runDagScheduler(run, manifest, config, home, false);
  run.status = finalRunStatus(run.tasks);
  run.finishedAt = nowIso();
  saveRun(run, home);
  const state = loadState(runId, home);
  state.status = run.status;
  state.previousStep = state.nextStep;
  state.nextStep = run.status === "succeeded" ? null : "resume";
  saveState(state, home);
  return run;
}

export async function resumeRun(runId: string, options: { home?: string; config?: FleetConfig } = {}): Promise<RunRecord> {
  const home = options.home ?? fleetHome();
  const config = options.config ?? loadFleetConfig(home);
  reconcileStaleRuns(home);
  const run = (await import("./runs.js")).loadRun(runId, home);
  const manifestFile = path.join(runDir(runId, home), "manifest.json");
  if (!fs.existsSync(manifestFile)) throw new Error(`缺少 manifest.json，无法 resume ${runId}`);
  const manifest = normalizeManifest(JSON.parse(fs.readFileSync(manifestFile, "utf8")));
  const state = tryLoadState(runId, home) ?? createInitialState(run, manifest, config);
  saveState(state, home);

  run.status = "running";
  run.finishedAt = undefined;
  saveRun(run, home);

  await runDagScheduler(run, manifest, config, home, true);
  run.status = finalRunStatus(run.tasks);
  run.finishedAt = nowIso();
  saveRun(run, home);
  const latest = loadState(runId, home);
  latest.status = run.status;
  latest.previousStep = "resume";
  latest.nextStep = run.status === "succeeded" ? null : "resume";
  saveState(latest, home);
  return run;
}

const inflight = new Map<string, Promise<RunRecord>>();

export function startDispatch(manifest: DispatchManifest, home?: string): { runId: string; promise: Promise<RunRecord> } {
  const runId = makeId("run");
  const promise = dispatchManifest(manifest, { home, runId }).finally(() => {
    inflight.delete(runId);
  });
  inflight.set(runId, promise);
  return { runId, promise };
}

export function startResume(runId: string, home?: string): Promise<RunRecord> {
  const promise = resumeRun(runId, { home }).finally(() => {
    inflight.delete(runId);
  });
  inflight.set(runId, promise);
  return promise;
}

export function getInflight(runId: string): Promise<RunRecord> | undefined {
  return inflight.get(runId);
}
