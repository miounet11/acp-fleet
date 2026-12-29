import { runCliWorker } from "../runner/cli.js";
import type { NodeAdapter, NodeTaskInput, NodeTaskOutput, WorkerConfig } from "../types.js";
import { safeJsonParse } from "../util.js";
import { buildNodePrompt } from "./prompt.js";

export const cliJsonAdapter: NodeAdapter = {
  kind: "cli-json",
  category: "CLI",
  async execute(worker: WorkerConfig, input: NodeTaskInput): Promise<NodeTaskOutput> {
    const started = Date.now();
    const prompt = input.prompt || buildNodePrompt(input);
    const result = await runCliWorker({
      worker,
      cwd: input.worktreePath,
      prompt,
      timeoutMs: input.timeoutMs,
      logDir: input.logDir,
    });
    const parsed = safeJsonParse<Record<string, unknown>>(result.output.trim());
    const continuationId =
      (parsed && typeof parsed.continuationId === "string" && parsed.continuationId) || input.continuationId;
    return {
      status: result.timedOut ? "timeout" : result.ok ? "passed" : "failed",
      summary: result.output || result.error || "",
      continuationId,
      metrics: { durationMs: Date.now() - started, workerId: worker.id },
      error: result.error,
      timedOut: result.timedOut,
      ok: result.ok,
      pid: result.pid,
    };
  },
};
