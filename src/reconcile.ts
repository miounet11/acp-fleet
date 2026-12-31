import { listRuns, loadRun, saveRun } from "./runs.js";
import { saveState, tryLoadState } from "./state.js";
import type { RunRecord, TaskRecord } from "./types.js";
import { nowIso } from "./util.js";

export const STALE_PID_REASON = "worker process exited unexpectedly (stale PID)";
const STALE_NO_PID_MS = 30 * 60 * 1000;

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    return code !== "ESRCH";
  }
}

function taskUpdatedAt(run: RunRecord, task: TaskRecord, stateUpdatedAt?: string): number {
  const stamps = [task.startedAt, run.startedAt, run.createdAt, stateUpdatedAt]
    .map((item) => (item ? Date.parse(item) : Number.NaN))
    .filter((item) => Number.isFinite(item));
  return stamps.length ? Math.max(...stamps) : 0;
}

function shouldInterrupt(task: TaskRecord, run: RunRecord, statePid: number | undefined, stateUpdatedAt: string | undefined, now: number): boolean {
  if (task.status !== "running" && run.status !== "running") return false;
  if (task.status !== "running") return false;
  const pid = task.pid ?? statePid ?? run.pid;
  if (pid) return !pidAlive(pid);
  return now - taskUpdatedAt(run, task, stateUpdatedAt) > STALE_NO_PID_MS;
}

export function reconcileStaleRuns(home?: string, now = Date.now()): { interrupted: string[] } {
  const interrupted: string[] = [];
  for (const run of listRuns(home)) {
    const state = tryLoadState(run.id, home);
    let changed = false;
    for (const task of run.tasks) {
      const stateTask = state?.tasks[task.id];
      if (!shouldInterrupt(task, run, stateTask?.pid ?? run.pid, state?.updatedAt, now)) continue;
      task.status = "interrupted";
      task.error = STALE_PID_REASON;
      task.finishedAt = task.finishedAt ?? nowIso();
      if (stateTask) {
        stateTask.status = "interrupted";
      }
      changed = true;
    }
    const stillRunning = run.tasks.some((task) => task.status === "running");
    const runPidDead = Boolean(run.pid && !pidAlive(run.pid));
    const noPidStale =
      !run.pid &&
      run.status === "running" &&
      now - Date.parse(run.startedAt || run.createdAt || state?.updatedAt || "") > STALE_NO_PID_MS;
    if (run.status === "running" && !stillRunning && (changed || runPidDead || noPidStale)) {
      run.status = run.tasks.every((task) => task.status === "succeeded") ? "succeeded" : "interrupted";
      run.finishedAt = run.finishedAt ?? nowIso();
      run.error = run.status === "interrupted" ? STALE_PID_REASON : run.error;
      saveRun(run, home);
      if (state) {
        state.status = run.status;
        state.nextStep = run.status === "succeeded" ? null : "resume";
        saveState(state, home);
      }
      interrupted.push(run.id);
    } else if (changed) {
      if (!stillRunning && run.status === "running") {
        run.status = "interrupted";
        run.error = STALE_PID_REASON;
      }
      saveRun(run, home);
      if (state) saveState(state, home);
      interrupted.push(run.id);
    }
  }
  return { interrupted };
}

export function reconcileRun(runId: string, home?: string): RunRecord {
  reconcileStaleRuns(home);
  return loadRun(runId, home);
}
