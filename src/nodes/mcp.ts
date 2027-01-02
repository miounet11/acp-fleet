import { spawn } from "node:child_process";
import path from "node:path";
import type { NodeAdapter, NodeTaskInput, NodeTaskOutput, WorkerConfig } from "../types.js";
import { appendLog, BoundedCapture, readStreamBounded, safeJsonParse } from "../util.js";
import { buildNodePrompt } from "./prompt.js";

async function callHttpMcp(worker: WorkerConfig, input: NodeTaskInput): Promise<NodeTaskOutput> {
  const started = Date.now();
  const url = worker.mcpUrl || worker.url;
  if (!url) {
    return descriptorResult(worker, input, started);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        taskId: input.taskId,
        goal: input.goal,
        context: input.context,
        writeScope: input.writeScope,
        continuationId: input.continuationId,
        revisionFeedback: input.revisionFeedback,
        worktreePath: input.worktreePath,
        model: worker.model,
        tools: worker.tools,
      }),
      signal: controller.signal,
    });
    const text = await readStreamBounded(response.body, {
      onChunk: (chunk) => appendLog(path.join(input.logDir, "mcp-http.json"), chunk),
    });
    appendLog(path.join(input.logDir, "mcp-http.json"), "\n");
    const parsed = safeJsonParse<Record<string, unknown>>(text) ?? {};
    const continuationId =
      typeof parsed.continuationId === "string" ? parsed.continuationId : input.continuationId;
    return {
      status: response.ok ? "passed" : "failed",
      summary: typeof parsed.summary === "string" ? parsed.summary : text,
      continuationId,
      metrics: { durationMs: Date.now() - started, workerId: worker.id },
      error: response.ok ? undefined : `HTTP ${response.status}`,
      timedOut: false,
      ok: response.ok,
    };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "AbortError";
    return {
      status: timedOut ? "timeout" : "failed",
      summary: "",
      error: timedOut ? "mcp-http timed out" : error instanceof Error ? error.message : String(error),
      timedOut,
      ok: false,
      metrics: { durationMs: Date.now() - started, workerId: worker.id },
    };
  } finally {
    clearTimeout(timer);
  }
}

function descriptorResult(worker: WorkerConfig, input: NodeTaskInput, started: number): NodeTaskOutput {
  const summary = [
    `MCP descriptor ${worker.id} (${worker.mcp ?? "mcp"} / ${worker.model ?? "default"})`,
    `tools: ${(worker.tools ?? []).join(", ") || "n/a"}`,
    "该节点由主控通过外部 MCP 调用，Fleet 记录契约但不代替 gemini-app dispatch。",
    input.revisionFeedback ? `revisionFeedback: ${input.revisionFeedback}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    status: "failed",
    summary,
    error: "mcp-external descriptor has no local stdio/http bridge; invoke the MCP from the orchestrator",
    timedOut: false,
    ok: false,
    continuationId: input.continuationId,
    metrics: { durationMs: Date.now() - started, workerId: worker.id },
  };
}

async function callStdioMcp(worker: WorkerConfig, input: NodeTaskInput): Promise<NodeTaskOutput> {
  const started = Date.now();
  const prompt = input.prompt || buildNodePrompt(input);
  return new Promise((resolve) => {
    const child = spawn(worker.command, worker.args ?? [], {
      cwd: input.worktreePath,
      env: { ...process.env, ...(worker.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutCapture = new BoundedCapture();
    const stderrCapture = new BoundedCapture();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, input.timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdoutCapture.append(chunk);
      appendLog(path.join(input.logDir, "mcp-stdio.log"), chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderrCapture.append(chunk);
      appendLog(path.join(input.logDir, "stderr.log"), chunk);
    });
    const send = (message: unknown) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        status: "failed",
        summary: stdoutCapture.toString(),
        error: error.message,
        timedOut,
        ok: false,
        metrics: { durationMs: Date.now() - started, workerId: worker.id },
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const stdout = stdoutCapture.toString();
      const stderr = stderrCapture.toString();
      const parsed = safeJsonParse<Record<string, unknown>>(stdout.trim());
      const continuationId =
        (parsed && typeof parsed.continuationId === "string" && parsed.continuationId) || input.continuationId;
      resolve({
        status: timedOut ? "timeout" : code === 0 ? "passed" : "failed",
        summary: (parsed && typeof parsed.summary === "string" && parsed.summary) || stdout || stderr,
        continuationId,
        metrics: { durationMs: Date.now() - started, workerId: worker.id },
        error: timedOut ? "mcp stdio timed out" : code === 0 ? undefined : stderr || `exit ${code}`,
        timedOut,
        ok: !timedOut && code === 0,
        pid: child.pid,
      });
    });
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: worker.tools?.[0] ?? "dispatch",
        arguments: {
          taskId: input.taskId,
          goal: input.goal,
          prompt,
          writeScope: input.writeScope,
          continuationId: input.continuationId,
          revisionFeedback: input.revisionFeedback,
          worktreePath: input.worktreePath,
        },
      },
    });
    child.stdin.end();
  });
}

export const mcpExternalAdapter: NodeAdapter = {
  kind: "mcp-external",
  category: "MCP",
  async execute(worker: WorkerConfig, input: NodeTaskInput): Promise<NodeTaskOutput> {
    if (worker.mcpTransport === "http" || worker.mcpUrl || (worker.url && !worker.command)) {
      return callHttpMcp(worker, input);
    }
    if (worker.command) return callStdioMcp(worker, input);
    return descriptorResult(worker, input, Date.now());
  },
};
