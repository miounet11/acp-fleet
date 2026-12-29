import { spawn } from "node:child_process";
import path from "node:path";
import { resolveWorkerCommand } from "../binaries.js";
import type { WorkerConfig } from "../types.js";
import { appendLog, safeJsonParse } from "../util.js";

export interface CliRunOptions {
  worker: WorkerConfig;
  cwd: string;
  prompt: string;
  timeoutMs: number;
  logDir: string;
}

export interface CliRunResult {
  ok: boolean;
  output: string;
  error?: string;
  pid?: number;
  timedOut: boolean;
  exitCode: number | null;
}

export function buildCliArgs(worker: WorkerConfig, prompt: string): { args: string[]; stdin?: string } {
  const args = [...(worker.args ?? [])].filter((arg) => arg !== worker.worktreeFlag);
  const mode = worker.promptMode ?? "flag";
  if (mode === "stdin") return { args, stdin: prompt };
  if (mode === "trailing") return { args: [...args, prompt] };
  const flag = worker.promptFlag ?? "-p";
  const flagIndex = args.indexOf(flag);
  if (flagIndex >= 0) {
    args.splice(flagIndex + 1, 0, prompt);
    return { args };
  }
  return { args: [...args, flag, prompt] };
}

export async function runCliWorker(options: CliRunOptions): Promise<CliRunResult> {
  const { args, stdin } = buildCliArgs(options.worker, options.prompt);
  const command = await resolveWorkerCommand(options.worker.command);
  const stdoutLog = path.join(options.logDir, "stdout.log");
  const stderrLog = path.join(options.logDir, "stderr.log");
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.worker.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1500).unref();
    }, options.timeoutMs);
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      stdout += text;
      appendLog(stdoutLog, text);
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      stderr += text;
      appendLog(stderrLog, text);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        output: stdout,
        error: error.message,
        pid: child.pid,
        timedOut,
        exitCode: 1,
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const parsed = safeJsonParse<Record<string, unknown>>(stdout.trim());
      const output =
        (parsed && typeof parsed.text === "string" && parsed.text) ||
        (parsed && typeof parsed.result === "string" && parsed.result) ||
        stdout;
      resolve({
        ok: !timedOut && code === 0,
        output,
        error: timedOut ? "CLI worker timed out" : code === 0 ? undefined : stderr.trim() || `exit ${code}`,
        pid: child.pid,
        timedOut,
        exitCode: code,
      });
    });
    if (stdin) child.stdin.write(stdin);
    child.stdin.end();
  });
}
