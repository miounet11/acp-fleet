import type { NodeAdapter, NodeResultStatus, NodeTaskInput, NodeTaskOutput, WorkerConfig } from "../types.js";
import { appendLog, readStreamBounded, safeJsonParse } from "../util.js";
import path from "node:path";

function normalizeStatus(value: unknown, ok: boolean): NodeResultStatus {
  const status = String(value ?? "");
  if (status === "passed" || status === "needs_revision" || status === "failed" || status === "timeout") {
    return status;
  }
  return ok ? "passed" : "failed";
}

export const botHttpAdapter: NodeAdapter = {
  kind: "bot-http",
  category: "Bot",
  async execute(worker: WorkerConfig, input: NodeTaskInput): Promise<NodeTaskOutput> {
    const started = Date.now();
    const url = worker.url;
    if (!url) {
      return {
        status: "failed",
        summary: "",
        error: `bot-http node ${worker.id} 未配置 url`,
        timedOut: false,
        ok: false,
        metrics: { durationMs: Date.now() - started, workerId: worker.id },
      };
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (worker.authHeaderEnv) {
      const token = process.env[worker.authHeaderEnv];
      if (token) headers[worker.authHeaderName || "Authorization"] = token;
    }

    const body = {
      taskId: input.taskId,
      goal: input.goal,
      context: input.context,
      writeScope: input.writeScope,
      verifyCommand: input.verifyCommand ?? [],
      continuationId: input.continuationId,
      revisionFeedback: input.revisionFeedback,
      maxRevisions: input.maxRevisions,
      fallbackWorkerId: input.fallbackWorkerId,
      worktreePath: input.worktreePath,
    };
    appendLog(path.join(input.logDir, "bot-request.json"), `${JSON.stringify(body, null, 2)}\n`);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs);
    try {
      const response = await fetch(url, {
        method: worker.method || "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await readStreamBounded(response.body, {
        onChunk: (chunk) => appendLog(path.join(input.logDir, "bot-response.json"), chunk),
      });
      appendLog(path.join(input.logDir, "bot-response.json"), "\n");
      const parsed = safeJsonParse<Record<string, unknown>>(text) ?? {};
      const status = normalizeStatus(parsed.status, response.ok);
      const continuationId =
        typeof parsed.continuationId === "string" ? parsed.continuationId : input.continuationId;
      const summary = typeof parsed.summary === "string" ? parsed.summary : text;
      const ok = response.ok && (status === "passed" || status === "needs_revision");
      return {
        status: response.ok ? status : "failed",
        summary,
        artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts.map(String) : undefined,
        diffSummary: typeof parsed.diffSummary === "string" ? parsed.diffSummary : undefined,
        continuationId,
        metrics: { durationMs: Date.now() - started, workerId: worker.id },
        error: ok ? undefined : typeof parsed.error === "string" ? parsed.error : `HTTP ${response.status}`,
        timedOut: false,
        ok,
      };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "AbortError";
      return {
        status: timedOut ? "timeout" : "failed",
        summary: "",
        error: timedOut ? "bot-http timed out" : error instanceof Error ? error.message : String(error),
        timedOut,
        ok: false,
        continuationId: input.continuationId,
        metrics: { durationMs: Date.now() - started, workerId: worker.id },
      };
    } finally {
      clearTimeout(timer);
    }
  },
};
