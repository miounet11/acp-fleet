import fs from "node:fs";
import path from "node:path";
import { runDir } from "./paths.js";
import type { RunState, TaskState } from "./types.js";
import { nowIso, readJson, writeJson } from "./util.js";

export function statePath(runId: string, home?: string): string {
  return path.join(runDir(runId, home), "state.json");
}

export function saveState(state: RunState, home?: string): void {
  state.updatedAt = nowIso();
  writeJson(statePath(state.runId, home), state);
}

export function loadState(runId: string, home?: string): RunState {
  const file = statePath(runId, home);
  if (!fs.existsSync(file)) {
    throw new Error(`找不到 run state: ${runId}`);
  }
  return readJson<RunState>(file);
}

export function tryLoadState(runId: string, home?: string): RunState | null {
  const file = statePath(runId, home);
  if (!fs.existsSync(file)) return null;
  return readJson<RunState>(file);
}

export function updateTaskState(state: RunState, taskId: string, patch: Partial<TaskState>, home?: string): RunState {
  const latest = tryLoadState(state.runId, home) ?? state;
  const current = latest.tasks[taskId] ?? state.tasks[taskId];
  if (!current) throw new Error(`state 中没有任务 ${taskId}`);
  latest.tasks[taskId] = { ...current, ...patch };
  latest.plan = state.plan.length ? state.plan : latest.plan;
  latest.previousStep = state.previousStep ?? latest.previousStep;
  latest.nextStep = state.nextStep ?? latest.nextStep;
  latest.status = state.status || latest.status;
  saveState(latest, home);
  state.tasks = latest.tasks;
  state.updatedAt = latest.updatedAt;
  state.status = latest.status;
  state.plan = latest.plan;
  state.previousStep = latest.previousStep;
  state.nextStep = latest.nextStep;
  return state;
}
