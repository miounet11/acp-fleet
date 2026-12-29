import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { loadFleetConfig, resolveWorker } from "./config.js";
import { fleetHome, runDir } from "./paths.js";
import { saveRun, taskLogDir, updateTask } from "./runs.js";
import { runAcpWorker } from "./runner/acp.js";
import { runCliWorker } from "./runner/cli.js";
import type {
  DispatchManifest,
  FleetConfig,
  RunRecord,
  RunStatus,
  TaskManifest,
  TaskRecord,
  TaskStatus,
} from "./types.js";
import { clip, makeId, mapPool, nowIso, readText, runCommand, writeText } from "./util.js";
import { createWorktree, diffPatch, listChangedFiles, resolveBaseBranch } from "./worktree.js";
import { validateWriteScope } from "./writescope.js";

export function loadManifest(file: string): DispatchManifest {
  const text = readText(file);
  const parsed = file.endsWith(".json") ? JSON.parse(text) : YAML.parse(text);
  return normalizeManifest(parsed);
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
    const writeScope = Array.isArray(task.writeScope)
      ? task.writeScope.map(String)
      : typeof task.writeScope === "string"
        ? [task.writeScope]
        : [];
    if (!task.prompt) throw new Error(`tasks[${index}].prompt 必填`);
    if (writeScope.length === 0) throw new Error(`tasks[${index}].writeScope 必填`);
    return {
      id: String(task.id ?? `task-${index + 1}`),
      worker: task.worker ? String(task.worker) : undefined,
      prompt: String(task.prompt),
      writeScope,
      verify: Array.isArray(task.verify) ? task.verify.map(String) : task.verify ? [String(task.verify)] : [],
      timeoutMs: task.timeoutMs ? Number(task.timeoutMs) : undefined,
      title: task.title ? String(task.title) : undefined,
    };
  });
  return {
    repo: path.resolve(repo),
    baseBranch: raw.baseBranch ? String(raw.baseBranch) : undefined,
    concurrency: raw.concurrency ? Number(raw.concurrency) : undefined,
    timeoutMs: raw.timeoutMs ? Number(raw.timeoutMs) : undefined,
    tasks,
  };
}

export function wrapPrompt(task: TaskManifest, worktreePath: string): string {
  return [
    "You are an ACP Fleet worker running inside an isolated git worktree.",
    `Worktree: ${worktreePath}`,
    "Modify only files matching these writeScope globs:",
    ...task.writeScope.map((item) => `- ${item}`),
    "Do not commit unless explicitly asked. Do not touch files outside writeScope.",
    "",
    "Task:",
    task.prompt,
  ].join("\n");
}

function finalRunStatus(tasks: TaskRecord[]): RunStatus {
  if (tasks.some((task) => task.status === "running" || task.status === "queued")) return "running";
  if (tasks.every((task) => task.status === "succeeded")) return "succeeded";
  if (tasks.every((task) => task.status !== "succeeded")) return "failed";
  return "partial";
}

async function runVerify(cwd: string, commands: string[], timeoutMs: number) {
  const results = [];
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

async function executeTask(
  run: RunRecord,
  task: TaskManifest,
  config: FleetConfig,
  home: string,
): Promise<TaskRecord> {
  const worker = resolveWorker(config, task.worker);
  const logDir = taskLogDir(run.id, task.id, home);
  const startedAt = nowIso();
  updateTask(run, task.id, { status: "running", startedAt, workerId: worker.id, logDir }, home);

  let worktreePath = "";
  let branch = "";
  try {
    const created = await createWorktree({
      repo: run.repo,
      runId: run.id,
      taskId: task.id,
      baseBranch: run.baseBranch,
      home,
    });
    worktreePath = created.worktreePath;
    branch = created.branch;
    updateTask(run, task.id, { worktreePath, branch }, home);

    const prompt = wrapPrompt(task, worktreePath);
    writeText(path.join(logDir, "prompt.txt"), prompt);
    const timeoutMs = task.timeoutMs ?? config.timeouts.taskMs;
    const workerResult =
      worker.kind === "acp-stdio"
        ? await runAcpWorker({
            worker,
            cwd: worktreePath,
            prompt,
            writeScope: task.writeScope,
            timeoutMs,
            logDir,
            alwaysApprove: worker.alwaysApprove,
          })
        : await runCliWorker({
            worker,
            cwd: worktreePath,
            prompt,
            timeoutMs,
            logDir,
          });

    if (workerResult.pid) updateTask(run, task.id, { pid: workerResult.pid }, home);
    writeText(path.join(logDir, "output.txt"), workerResult.output || "");

    const changed = await listChangedFiles(worktreePath, run.baseBranch);
    const scope = validateWriteScope(changed, task.writeScope, worktreePath);
    writeText(path.join(logDir, "diff.patch"), await diffPatch(worktreePath, run.baseBranch));
    writeText(path.join(logDir, "scope.json"), `${JSON.stringify(scope, null, 2)}\n`);

    let status: TaskStatus = "succeeded";
    let error = workerResult.error;
    if (workerResult.timedOut) status = "timeout";
    else if (!workerResult.ok) status = "failed";
    else if (!scope.ok) {
      status = "scope_violation";
      error = `writeScope violation: ${scope.violations.join(", ")}`;
    }

    let verifyResults = undefined;
    if (status === "succeeded" && (task.verify?.length ?? 0) > 0) {
      verifyResults = await runVerify(worktreePath, task.verify ?? [], config.timeouts.verifyMs);
      writeText(path.join(logDir, "verify.json"), `${JSON.stringify(verifyResults, null, 2)}\n`);
      if (verifyResults.some((item) => !item.ok)) {
        status = "verify_failed";
        error = "verification command failed";
      }
    }

    const finishedAt = nowIso();
    const record: Partial<TaskRecord> = {
      status,
      error,
      output: clip(workerResult.output || "", 4000),
      scope,
      verifyResults,
      finishedAt,
      durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
      worktreePath,
      branch,
      pid: workerResult.pid,
    };
    updateTask(run, task.id, record, home);
    return run.tasks.find((item) => item.id === task.id) as TaskRecord;
  } catch (error) {
    const finishedAt = nowIso();
    updateTask(
      run,
      task.id,
      {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        finishedAt,
        worktreePath,
        branch,
      },
      home,
    );
    return run.tasks.find((item) => item.id === task.id) as TaskRecord;
  }
}

export async function dispatchManifest(
  manifest: DispatchManifest,
  options: { home?: string; config?: FleetConfig; runId?: string } = {},
): Promise<RunRecord> {
  const home = options.home ?? fleetHome();
  const config = options.config ?? loadFleetConfig(home);
  if (!fs.existsSync(manifest.repo)) throw new Error(`repo 不存在: ${manifest.repo}`);
  const gitDir = await runCommand("git", ["-C", manifest.repo, "rev-parse", "--is-inside-work-tree"]);
  if (gitDir.exitCode !== 0) throw new Error(`不是 git 仓库: ${manifest.repo}`);

  const baseBranch = await resolveBaseBranch(manifest.repo, manifest.baseBranch);
  const concurrency = Math.min(
    manifest.concurrency ?? config.concurrency.default,
    config.concurrency.max,
  );
  const runId = options.runId ?? makeId("run");
  const run: RunRecord = {
    id: runId,
    status: "running",
    repo: manifest.repo,
    baseBranch,
    createdAt: nowIso(),
    startedAt: nowIso(),
    concurrency,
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
    })),
  };
  saveRun(run, home);
  writeText(path.join(runDir(runId, home), "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  await mapPool(manifest.tasks, concurrency, async (task) => executeTask(run, task, config, home));
  run.status = finalRunStatus(run.tasks);
  run.finishedAt = nowIso();
  saveRun(run, home);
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

export function getInflight(runId: string): Promise<RunRecord> | undefined {
  return inflight.get(runId);
}
