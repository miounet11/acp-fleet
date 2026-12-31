import fs from "node:fs";
import path from "node:path";
import { fleetPaths } from "./paths.js";
import { pidAlive } from "./reconcile.js";
import { listRuns, loadRun, saveRun } from "./runs.js";
import type { RunRecord } from "./types.js";
import { runCommand } from "./util.js";
import { removeWorktree } from "./worktree.js";

const FINISHED = new Set(["succeeded", "failed", "partial", "cancelled", "interrupted"]);

function runAgeMs(run: RunRecord, now: number): number {
  const stamp = run.finishedAt || run.startedAt || run.createdAt;
  const parsed = Date.parse(stamp);
  return Number.isFinite(parsed) ? now - parsed : 0;
}

function isActive(run: RunRecord): boolean {
  return run.status === "running" || run.status === "queued" || run.tasks.some((task) => task.status === "running");
}

export async function cleanupRuns(options: {
  runId?: string;
  allFinished?: boolean;
  olderThanHours?: number;
  home?: string;
  now?: number;
} = {}) {
  const home = options.home;
  const now = options.now ?? Date.now();
  const runs = options.runId ? [loadRun(options.runId, home)] : listRuns(home);
  const cleaned: Array<{ runId: string; taskId: string; worktreePath: string; killedPid?: number }> = [];
  const pruned: string[] = [];
  for (const run of runs) {
    if (!options.runId) {
      if (isActive(run)) continue;
      if (!FINISHED.has(run.status) && !options.allFinished) continue;
      if (!options.allFinished) {
        const hours = options.olderThanHours ?? 24;
        if (runAgeMs(run, now) < hours * 60 * 60 * 1000) continue;
      }
    }
    for (const task of run.tasks) {
      const orchestratorPid = run.pid;
      if (
        task.pid &&
        task.pid !== process.pid &&
        task.pid !== orchestratorPid &&
        pidAlive(task.pid) &&
        (options.runId || !isActive(run))
      ) {
        try {
          process.kill(task.pid, "SIGTERM");
          cleaned.push({
            runId: run.id,
            taskId: task.id,
            worktreePath: task.worktreePath,
            killedPid: task.pid,
          });
        } catch {
          // ignore
        }
      }
      if (task.worktreePath && !task.worktreePath.endsWith(" (cleaned)")) {
        await removeWorktree(run.repo, task.worktreePath, undefined);
      }
    }
    await runCommand("git", ["-C", run.repo, "worktree", "prune"], { timeoutMs: 15000 });
    const worktreeDir = path.join(fleetPaths(home).worktreesDir, run.id);
    if (fs.existsSync(worktreeDir)) fs.rmSync(worktreeDir, { recursive: true, force: true });
    run.tasks = run.tasks.map((task) => ({
      ...task,
      worktreePath: task.worktreePath && !task.worktreePath.endsWith(" (cleaned)") ? `${task.worktreePath} (cleaned)` : task.worktreePath,
    }));
    saveRun(run, home);
    pruned.push(run.id);
  }
  return { cleaned, runs: pruned };
}

export function configuredPruneHours(): number {
  const raw = process.env.ACP_FLEET_PRUNE_HOURS;
  if (raw === undefined || raw === "") return 24;
  const hours = Number(raw);
  return Number.isFinite(hours) ? hours : 24;
}

export async function pruneStaleWorktrees(home?: string, olderThanHours = configuredPruneHours()): Promise<void> {
  if (olderThanHours <= 0) return;
  try {
    await cleanupRuns({ home, olderThanHours });
  } catch {
    // opportunistic cleanup must not block dispatch
  }
}
