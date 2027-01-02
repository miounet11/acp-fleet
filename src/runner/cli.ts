import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveWorkerCommand } from "../binaries.js";
import type { WorkerConfig } from "../types.js";
import { appendLog, BoundedCapture, ensureDir, safeJsonParse } from "../util.js";

export const PROMPT_ARGV_SAFE_BYTES = 32 * 1024;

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

export interface CliInvocation {
  args: string[];
  stdin?: string;
  promptFile?: string;
}

function commandBasename(command: string): string {
  return path
    .basename(command || "")
    .replace(/\.(exe|cmd|bat|mjs|js)$/i, "")
    .toLowerCase();
}

export function promptByteLength(prompt: string): number {
  return Buffer.byteLength(prompt, "utf8");
}

export function shouldOverflowPrompt(prompt: string, safeBytes = PROMPT_ARGV_SAFE_BYTES): boolean {
  return promptByteLength(prompt) > safeBytes;
}

export function promptFileFlagFor(worker: WorkerConfig): string | undefined {
  if (worker.promptFileFlag) return worker.promptFileFlag;
  if (worker.promptOverflow === "file") return worker.promptFileFlag ?? "--prompt-file";
  if (commandBasename(worker.command) === "grok") return "--prompt-file";
  return undefined;
}

function stripFlag(args: string[], flag: string): string[] {
  return args.filter((arg) => arg !== flag);
}

export function buildCliArgs(worker: WorkerConfig, prompt: string): { args: string[]; stdin?: string } {
  const planned = planCliInvocation(worker, prompt);
  return planned.stdin ? { args: planned.args, stdin: planned.stdin } : { args: planned.args };
}

export function planCliInvocation(
  worker: WorkerConfig,
  prompt: string,
  options: { promptFilePath?: string; safeBytes?: number } = {},
): CliInvocation {
  const args = [...(worker.args ?? [])].filter((arg) => arg !== worker.worktreeFlag);
  const mode = worker.promptMode ?? "flag";
  if (mode === "stdin") return { args, stdin: prompt };

  const overflow = shouldOverflowPrompt(prompt, options.safeBytes);
  if (!overflow) {
    if (mode === "trailing") return { args: [...args, prompt] };
    const flag = worker.promptFlag ?? "-p";
    const flagIndex = args.indexOf(flag);
    if (flagIndex >= 0) {
      args.splice(flagIndex + 1, 0, prompt);
      return { args };
    }
    return { args: [...args, flag, prompt] };
  }

  const fileFlag = promptFileFlagFor(worker);
  if (fileFlag && options.promptFilePath) {
    const flag = worker.promptFlag ?? "-p";
    const next = stripFlag(stripFlag(args, flag), "--single").filter((arg) => arg !== fileFlag);
    next.push(fileFlag, options.promptFilePath);
    return { args: next, promptFile: prompt };
  }

  if (mode === "trailing") {
    const base = commandBasename(worker.command);
    if (base === "codex" || args[0] === "exec") return { args: [...args, "-"], stdin: prompt };
    return { args, stdin: prompt };
  }

  return { args, stdin: prompt };
}

function cleanupPromptFile(file: string | undefined): void {
  if (!file) return;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // ignore cleanup failures
  }
}

export async function runCliWorker(options: CliRunOptions): Promise<CliRunResult> {
  const fileFlag = promptFileFlagFor(options.worker);
  const overflow = shouldOverflowPrompt(options.prompt) && (options.worker.promptMode ?? "flag") !== "stdin";
  let promptFilePath: string | undefined;
  if (overflow && fileFlag) {
    ensureDir(options.logDir);
    promptFilePath = path.join(options.logDir, `cli-prompt-${process.pid}-${Date.now()}.txt`);
    fs.writeFileSync(promptFilePath, options.prompt, { encoding: "utf8", mode: 0o600 });
  }
  const planned = planCliInvocation(options.worker, options.prompt, { promptFilePath });
  const command = await resolveWorkerCommand(options.worker.command);
  const stdoutLog = path.join(options.logDir, "stdout.log");
  const stderrLog = path.join(options.logDir, "stderr.log");
  return new Promise((resolve) => {
    const child = spawn(command, planned.args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.worker.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutCapture = new BoundedCapture();
    const stderrCapture = new BoundedCapture();
    let timedOut = false;
    let settled = false;
    const finish = (result: CliRunResult) => {
      if (settled) return;
      settled = true;
      cleanupPromptFile(promptFilePath);
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1500).unref();
    }, options.timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdoutCapture.append(chunk);
      appendLog(stdoutLog, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderrCapture.append(chunk);
      appendLog(stderrLog, chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({
        ok: false,
        output: stdoutCapture.toString(),
        error: error.message,
        pid: child.pid,
        timedOut,
        exitCode: 1,
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const stdout = stdoutCapture.toString();
      const stderr = stderrCapture.toString();
      const parsed = safeJsonParse<Record<string, unknown>>(stdout.trim());
      const output =
        (parsed && typeof parsed.text === "string" && parsed.text) ||
        (parsed && typeof parsed.result === "string" && parsed.result) ||
        stdout;
      finish({
        ok: !timedOut && code === 0,
        output,
        error: timedOut ? "CLI worker timed out" : code === 0 ? undefined : stderr.trim() || `exit ${code}`,
        pid: child.pid,
        timedOut,
        exitCode: code,
      });
    });
    child.stdin.on("error", () => {
      // Child may exit before a large stdin write finishes.
    });
    if (planned.stdin) {
      child.stdin.write(planned.stdin, () => {
        child.stdin.end();
      });
    } else {
      child.stdin.end();
    }
  });
}
