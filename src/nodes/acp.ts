import { runAcpWorker } from "../runner/acp.js";
import type { NodeAdapter, NodeTaskInput, NodeTaskOutput, WorkerConfig } from "../types.js";
import { buildNodePrompt } from "./prompt.js";

export const acpStdioAdapter: NodeAdapter = {
  kind: "acp-stdio",
  category: "CLI",
  async execute(worker: WorkerConfig, input: NodeTaskInput): Promise<NodeTaskOutput> {
    const started = Date.now();
    const prompt = input.prompt || buildNodePrompt(input);
    const result = await runAcpWorker({
      worker,
      cwd: input.worktreePath,
      prompt,
      writeScope: input.writeScope,
      timeoutMs: input.timeoutMs,
      logDir: input.logDir,
      alwaysApprove: worker.alwaysApprove,
    });
    return {
      status: result.timedOut ? "timeout" : result.ok ? "passed" : "failed",
      summary: result.output || result.error || "",
      continuationId: input.continuationId,
      metrics: { durationMs: Date.now() - started, workerId: worker.id },
      error: result.error,
      timedOut: result.timedOut,
      ok: result.ok,
      pid: result.pid,
    };
  },
};
