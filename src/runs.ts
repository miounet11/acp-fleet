import fs from "node:fs";
import path from "node:path";
import { fleetPaths, runDir } from "./paths.js";
import type { RunRecord, TaskRecord } from "./types.js";
import { ensureDir, readJson, readTextBounded, writeJson } from "./util.js";

export function saveRun(run: RunRecord, home?: string): void {
  const dir = runDir(run.id, home);
  ensureDir(dir);
  writeJson(path.join(dir, "run.json"), run);
}

export function loadRun(runId: string, home?: string): RunRecord {
  const file = path.join(runDir(runId, home), "run.json");
  if (!fs.existsSync(file)) {
    throw new Error(`找不到 run: ${runId}`);
  }
  return readJson<RunRecord>(file);
}

export function listRuns(home?: string): RunRecord[] {
  const dir = fleetPaths(home).runsDir;
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((id) => {
      try {
        return loadRun(id, home);
      } catch {
        return null;
      }
    })
    .filter((item): item is RunRecord => Boolean(item))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function taskLogDir(runId: string, taskId: string, home?: string): string {
  const dir = path.join(runDir(runId, home), "tasks", taskId);
  ensureDir(dir);
  return dir;
}

export function readTaskLogs(runId: string, taskId: string, home?: string): Record<string, string> {
  const dir = path.join(runDir(runId, home), "tasks", taskId);
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isFile()) {
      out[name] = readTextBounded(file);
    }
  }
  return out;
}

export function summarizeRuns(runs: RunRecord[]) {
  const tasks = runs.flatMap((run) => run.tasks);
  return {
    runs: runs.length,
    running: runs.filter((run) => run.status === "running").length,
    succeeded: runs.filter((run) => run.status === "succeeded").length,
    failed: runs.filter((run) => run.status === "failed" || run.status === "partial").length,
    tasks: tasks.length,
    activeWorkers: tasks.filter((task) => task.status === "running").length,
    scopeViolations: tasks.filter((task) => task.status === "scope_violation").length,
  };
}

export function updateTask(run: RunRecord, taskId: string, patch: Partial<TaskRecord>, home?: string): RunRecord {
  run.tasks = run.tasks.map((task) => (task.id === taskId ? { ...task, ...patch } : task));
  saveRun(run, home);
  return run;
}
