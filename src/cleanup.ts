import fs from "node:fs";
import path from "node:path";
import { fleetPaths } from "./paths.js";
import { listRuns, loadRun, saveRun } from "./runs.js";
import { runCommand } from "./util.js";
import { removeWorktree } from "./worktree.js";

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function cleanupRuns(options: {
  runId?: string;
  allFinished?: boolean;
  home?: string;
} = {}) {
  const home = options.home;
  const runs = options.runId ? [loadRun(options.runId, home)] : listRuns(home);
  const cleaned: Array<{ runId: string; taskId: string; worktreePath: string; killedPid?: number }> = [];
  for (const run of runs) {
    const finished = run.status !== "running" && run.status !== "queued";
    if (!options.runId && !options.allFinished && !finished) continue;
    if (!options.runId && options.allFinished && !finished) continue;
    for (const task of run.tasks) {
      if (task.pid && pidAlive(task.pid) && (finished || options.runId)) {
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
      if (task.worktreePath) {
        await removeWorktree(run.repo, task.worktreePath, undefined);
      }
    }
    await runCommand("git", ["-C", run.repo, "worktree", "prune"], { timeoutMs: 15000 });
    const worktreeDir = path.join(fleetPaths(home).worktreesDir, run.id);
    if (fs.existsSync(worktreeDir)) fs.rmSync(worktreeDir, { recursive: true, force: true });
    run.tasks = run.tasks.map((task) => ({ ...task, worktreePath: task.worktreePath ? `${task.worktreePath} (cleaned)` : "" }));
    saveRun(run, home);
  }
  return { cleaned, runs: runs.map((run) => run.id) };
}
