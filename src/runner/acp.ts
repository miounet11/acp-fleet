import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveWorkerCommand } from "../binaries.js";
import type { JsonRpcMessage, WorkerConfig } from "../types.js";
import { appendLog, BoundedCapture, chunkToUtf8Slices, MAX_LINE_BUFFER_CHARS, readTextBounded } from "../util.js";
import { assertWriteAllowed } from "../writescope.js";

export interface AcpRunOptions {
  worker: WorkerConfig;
  cwd: string;
  prompt: string;
  writeScope: string[];
  timeoutMs: number;
  logDir: string;
  alwaysApprove?: boolean;
}

export interface AcpRunResult {
  ok: boolean;
  output: string;
  stopReason?: string;
  error?: string;
  pid?: number;
  timedOut: boolean;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export async function runAcpWorker(options: AcpRunOptions): Promise<AcpRunResult> {
  const command = await resolveWorkerCommand(options.worker.command);
  const args = options.worker.args ?? [];
  const stdoutLog = path.join(options.logDir, "acp.jsonl");
  const stderrLog = path.join(options.logDir, "stderr.log");
  const transcript = new BoundedCapture();
  let nextId = 1;
  const pending = new Map<string | number, Pending>();
  let buffer = "";
  let droppingOversizedLine = false;
  let child: ChildProcess | null = null;
  let timedOut = false;
  let closed = false;

  const killChild = (signal: NodeJS.Signals) => {
    if (!child?.pid) return;
    try {
      child.kill(signal);
    } catch {
      // ignore
    }
  };

  const send = (message: JsonRpcMessage) => {
    if (!child?.stdin) throw new Error("ACP stdin is closed");
    const line = `${JSON.stringify(message)}\n`;
    child.stdin.write(line);
    appendLog(stdoutLog, `>> ${line}`);
  };

  const request = (method: string, params: unknown, timeoutMs: number) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ jsonrpc: "2.0", id, method, params });
    });
  };

  const respond = (id: string | number, result: unknown) => {
    send({ jsonrpc: "2.0", id, result });
  };

  const respondError = (id: string | number, message: string, code = -32000) => {
    send({ jsonrpc: "2.0", id, error: { code, message } });
  };

  const handleAgentRequest = async (message: JsonRpcMessage) => {
    if (message.id === undefined || message.id === null || !message.method) return;
    const params = (message.params ?? {}) as Record<string, unknown>;
    try {
      if (message.method === "session/request_permission") {
        const optionsList = Array.isArray(params.options) ? (params.options as Array<Record<string, unknown>>) : [];
        const allow =
          optionsList.find((item) => String(item.kind ?? item.optionId ?? "").includes("allow")) ??
          optionsList[0];
        if (options.alwaysApprove !== false) {
          respond(message.id, {
            outcome: {
              outcome: "selected",
              optionId: String(allow?.optionId ?? "allow-always"),
            },
          });
        } else {
          respond(message.id, { outcome: { outcome: "cancelled" } });
        }
        return;
      }
      if (message.method === "fs/read_text_file") {
        const target = path.resolve(String(params.path ?? ""));
        if (!target.startsWith(path.resolve(options.cwd))) {
          respondError(message.id, "read path escapes worktree");
          return;
        }
        const content = fs.existsSync(target) ? readTextBounded(target) : "";
        respond(message.id, { content });
        return;
      }
      if (message.method === "fs/write_text_file") {
        const target = path.resolve(String(params.path ?? ""));
        const allowed = assertWriteAllowed(target, options.cwd, options.writeScope);
        if (!allowed.ok) {
          respondError(message.id, allowed.reason);
          return;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, String(params.content ?? ""), "utf8");
        respond(message.id, {});
        return;
      }
      respondError(message.id, `unsupported client method: ${message.method}`, -32601);
    } catch (error) {
      respondError(message.id, error instanceof Error ? error.message : String(error));
    }
  };

  const onLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    appendLog(stdoutLog, `<< ${trimmed}\n`);
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      appendLog(path.join(options.logDir, "stdout.log"), `${trimmed}\n`);
      return;
    }
    if (message.method === "session/update") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const update = (params.update ?? {}) as Record<string, unknown>;
      const content = update.content as Record<string, unknown> | undefined;
      if (typeof content?.text === "string") transcript.append(content.text);
      if (typeof update.text === "string") transcript.append(String(update.text));
      return;
    }
    if (message.method && message.id !== undefined && message.id !== null) {
      void handleAgentRequest(message);
      return;
    }
    if (message.id !== undefined && message.id !== null && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result ?? {});
    }
  };

  child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...(options.worker.env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pid = child.pid;
  child.stderr?.on("data", (chunk) => appendLog(stderrLog, chunk));
  const ingestStdoutText = (text: string) => {
    if (droppingOversizedLine) {
      const newline = text.indexOf("\n");
      if (newline < 0) return;
      droppingOversizedLine = false;
      buffer = text.slice(newline + 1);
    } else {
      buffer += text;
    }
    if (buffer.length > MAX_LINE_BUFFER_CHARS && !buffer.includes("\n")) {
      appendLog(stderrLog, `ACP stdout line exceeded ${MAX_LINE_BUFFER_CHARS} chars; dropping until newline\n`);
      droppingOversizedLine = true;
      buffer = "";
      return;
    }
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      onLine(line);
      index = buffer.indexOf("\n");
    }
    if (buffer.length > MAX_LINE_BUFFER_CHARS) {
      appendLog(stderrLog, `ACP stdout line exceeded ${MAX_LINE_BUFFER_CHARS} chars; dropping until newline\n`);
      droppingOversizedLine = true;
      buffer = "";
    }
  };
  child.stdout?.on("data", (chunk) => {
    for (const slice of chunkToUtf8Slices(chunk)) ingestStdoutText(slice);
  });

  const exitPromise = new Promise<number | null>((resolve) => {
    child?.on("close", (code) => {
      closed = true;
      if (!droppingOversizedLine && buffer.trim()) onLine(buffer);
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("ACP process exited"));
      }
      pending.clear();
      resolve(code);
    });
    child?.on("error", (error) => {
      closed = true;
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      pending.clear();
      resolve(1);
    });
  });

  const timeout = setTimeout(() => {
    timedOut = true;
    killChild("SIGTERM");
    setTimeout(() => killChild("SIGKILL"), 1500).unref();
  }, options.timeoutMs);

  try {
    const init = (await request(
      "initialize",
      {
        protocolVersion: options.worker.protocolVersion ?? 1,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: false,
        },
        clientInfo: { name: "acp-fleet", title: "ACP Fleet", version: "0.1.0" },
      },
      Math.min(options.timeoutMs, 20000),
    )) as Record<string, unknown>;

    const authMethods = Array.isArray(init.authMethods)
      ? (init.authMethods as Array<Record<string, unknown>>)
      : [];
    const methodIds = new Set(authMethods.map((item) => String(item.id ?? "")));
    const methodId = process.env.XAI_API_KEY && methodIds.has("xai.api_key")
      ? "xai.api_key"
      : methodIds.has("cached_token")
        ? "cached_token"
        : null;
    if (methodId) {
      try {
        await request("authenticate", { methodId, _meta: { headless: true } }, 15000);
      } catch (error) {
        appendLog(stderrLog, `authenticate skipped: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }

    const session = (await request(
      "session/new",
      {
        cwd: path.resolve(options.cwd),
        mcpServers: [],
        _meta: {
          yoloMode: options.alwaysApprove !== false,
          ...(options.worker.sessionMeta ?? {}),
        },
      },
      20000,
    )) as Record<string, unknown>;
    const sessionId = String(session.sessionId ?? "");
    if (!sessionId) throw new Error("ACP session/new did not return sessionId");

    const promptResult = (await request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text: options.prompt }],
      },
      options.timeoutMs,
    )) as Record<string, unknown>;

    clearTimeout(timeout);
    killChild("SIGTERM");
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 1500))]);
    if (!closed) killChild("SIGKILL");

    return {
      ok: !timedOut,
      output: transcript.toString(),
      stopReason: typeof promptResult.stopReason === "string" ? promptResult.stopReason : undefined,
      pid,
      timedOut,
    };
  } catch (error) {
    clearTimeout(timeout);
    killChild("SIGTERM");
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 1500))]);
    if (!closed) killChild("SIGKILL");
    return {
      ok: false,
      output: transcript.toString(),
      error: timedOut ? "ACP worker timed out" : error instanceof Error ? error.message : String(error),
      pid,
      timedOut,
    };
  }
}
