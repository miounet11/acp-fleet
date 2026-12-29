import { loadRun } from "./runs.js";
import { diffPatch, mergeBranch } from "./worktree.js";

export async function collectRun(runId: string, options: { merge?: boolean; home?: string } = {}) {
  const run = loadRun(runId, options.home);
  const tasks = [];
  for (const task of run.tasks) {
    const verified =
      task.status === "succeeded" && task.scope?.ok !== false && (task.verifyResults ?? []).every((item) => item.ok);
    let diff = "";
    if (task.worktreePath) {
      try {
        diff = await diffPatch(task.worktreePath, run.baseBranch);
      } catch (error) {
        diff = error instanceof Error ? error.message : String(error);
      }
    }
    let merged = false;
    let mergeError: string | undefined;
    if (options.merge && verified && task.branch) {
      try {
        await mergeBranch(run.repo, task.branch);
        merged = true;
      } catch (error) {
        mergeError = error instanceof Error ? error.message : String(error);
      }
    }
    tasks.push({
      id: task.id,
      status: task.status,
      branch: task.branch,
      worktreePath: task.worktreePath,
      verified,
      merged,
      mergeError,
      scope: task.scope,
      diff,
    });
  }
  return { runId, repo: run.repo, baseBranch: run.baseBranch, status: run.status, tasks };
}
