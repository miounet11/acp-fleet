import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

/** V8 throws RangeError above this many UTF-16 code units (`0x1fffffe8`). */
export const V8_MAX_STRING_LENGTH = 0x1fffffe8;

/** Default in-memory capture for process stdout/stderr and similar streams. */
export const DEFAULT_CAPTURE_CHARS = 1_048_576;

/** Capture budget for git name-status / porcelain listings used by writeScope. */
export const GIT_LIST_CAPTURE_CHARS = 8_388_608;

/** Capture budget for unified diffs and untracked file snapshots. */
export const DIFF_CAPTURE_CHARS = 2_097_152;

/** Max bytes loaded wholesale for JSON/YAML/state files. */
export const MAX_STRUCTURED_FILE_BYTES = 32 * 1024 * 1024;

/** Max incomplete ACP/JSON-RPC line held in memory while waiting for `\n`. */
export const MAX_LINE_BUFFER_CHARS = 8_388_608;

const BUFFER_SLICE_BYTES = 64 * 1024;

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function truncationMarker(omitted: number): string {
  return `\n…[truncated ${Math.max(0, omitted)} chars]…\n`;
}

export function clip(text: string, max = 8000): string {
  if (!text || text.length <= max) return text;
  const markerReserve = 48;
  const budget = Math.max(2, max - markerReserve);
  const headLen = Math.ceil(budget / 2);
  const tailLen = Math.floor(budget / 2);
  const omitted = Math.max(0, text.length - headLen - tailLen);
  return `${text.slice(0, headLen)}${truncationMarker(omitted)}${text.slice(text.length - tailLen)}`;
}

export function chunkToUtf8Slices(chunk: string | Buffer | Uint8Array): string[] {
  if (typeof chunk === "string") {
    if (chunk.length <= BUFFER_SLICE_BYTES) return chunk ? [chunk] : [];
    const slices: string[] = [];
    for (let offset = 0; offset < chunk.length; offset += BUFFER_SLICE_BYTES) {
      slices.push(chunk.slice(offset, offset + BUFFER_SLICE_BYTES));
    }
    return slices;
  }
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  if (buf.length === 0) return [];
  const slices: string[] = [];
  for (let offset = 0; offset < buf.length; offset += BUFFER_SLICE_BYTES) {
    slices.push(buf.subarray(offset, offset + BUFFER_SLICE_BYTES).toString("utf8"));
  }
  return slices;
}

export class BoundedCapture {
  private head = "";
  private tail = "";
  private totalChars = 0;
  private overflow = false;

  constructor(private readonly maxChars = DEFAULT_CAPTURE_CHARS) {}

  append(chunk: string | Buffer | Uint8Array): void {
    for (const slice of chunkToUtf8Slices(chunk)) this.appendText(slice);
  }

  private appendText(text: string): void {
    if (!text) return;
    this.totalChars += text.length;
    if (!this.overflow) {
      if (this.head.length + text.length <= this.maxChars) {
        this.head += text;
        return;
      }
      this.overflow = true;
      const combined = this.head + text;
      const headLen = Math.floor(this.maxChars / 2);
      const tailLen = this.maxChars - headLen;
      this.head = combined.slice(0, headLen);
      this.tail = combined.slice(-tailLen);
      return;
    }
    const tailLen = Math.max(1, this.maxChars - this.head.length);
    const combined = this.tail + text;
    this.tail = combined.length > tailLen ? combined.slice(combined.length - tailLen) : combined;
  }

  toString(): string {
    if (!this.overflow) return this.head;
    const omitted = Math.max(0, this.totalChars - this.head.length - this.tail.length);
    return `${this.head}${truncationMarker(omitted)}${this.tail}`;
  }

  get truncated(): boolean {
    return this.overflow;
  }

  get length(): number {
    return this.overflow ? this.head.length + this.tail.length : this.head.length;
  }

  get totalLength(): number {
    return this.totalChars;
  }
}

export function readText(file: string): string {
  const size = fs.statSync(file).size;
  if (size > MAX_STRUCTURED_FILE_BYTES) {
    throw new Error(`file too large to read as text: ${file} (${size} bytes)`);
  }
  return fs.readFileSync(file, "utf8");
}

export function readTextBounded(file: string, maxChars = DEFAULT_CAPTURE_CHARS): string {
  const stat = fs.statSync(file);
  if (stat.size <= maxChars) {
    return fs.readFileSync(file, "utf8");
  }
  const headBytes = Math.floor(maxChars / 2);
  const tailBytes = maxChars - headBytes;
  const fd = fs.openSync(file, "r");
  try {
    const headBuf = Buffer.alloc(headBytes);
    const tailBuf = Buffer.alloc(tailBytes);
    fs.readSync(fd, headBuf, 0, headBytes, 0);
    const tailStart = Math.max(0, stat.size - tailBytes);
    fs.readSync(fd, tailBuf, 0, tailBytes, tailStart);
    const omitted = Math.max(0, stat.size - headBytes - tailBytes);
    return `${headBuf.toString("utf8")}${truncationMarker(omitted)}${tailBuf.toString("utf8")}`;
  } finally {
    fs.closeSync(fd);
  }
}

export function writeText(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const safe = content.length > V8_MAX_STRING_LENGTH - 1024 ? clip(content, DEFAULT_CAPTURE_CHARS) : content;
  fs.writeFileSync(file, safe, "utf8");
}

export function readJson<T>(file: string): T {
  return JSON.parse(readText(file)) as T;
}

export function writeJson(file: string, value: unknown): void {
  writeText(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function appendLog(file: string, chunk: string | Buffer | Uint8Array): void {
  ensureDir(path.dirname(file));
  if (typeof chunk === "string") {
    if (chunk.length <= BUFFER_SLICE_BYTES) {
      fs.appendFileSync(file, chunk, "utf8");
      return;
    }
    for (const slice of chunkToUtf8Slices(chunk)) fs.appendFileSync(file, slice, "utf8");
    return;
  }
  fs.appendFileSync(file, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
}

export async function readStreamBounded(
  stream: AsyncIterable<unknown> | Iterable<unknown> | ReadableStream<unknown> | null | undefined,
  options: {
    maxChars?: number;
    onChunk?: (chunk: string | Buffer) => void;
  } = {},
): Promise<string> {
  const capture = new BoundedCapture(options.maxChars ?? DEFAULT_CAPTURE_CHARS);
  if (!stream) return "";
  const iterable = stream as AsyncIterable<unknown>;
  for await (const raw of iterable) {
    const chunk = typeof raw === "string" || Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
    options.onChunk?.(chunk);
    capture.append(chunk);
  }
  return capture.toString();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function makeId(prefix: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "");
  return `${prefix}_${stamp}_${randomBytes(3).toString("hex")}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : (override as T));
  }
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const current = out[key];
    if (isPlainObject(current) && isPlainObject(value)) {
      out[key] = deepMerge(current, value);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

export function which(command: string): string | null {
  if (!command) return null;
  if (command.includes("/") || command.includes("\\")) {
    return fs.existsSync(command) ? path.resolve(command) : null;
  }
  const pathEnv = process.env.PATH ?? "";
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, command + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // continue
      }
    }
  }
  return null;
}

export interface CommandResult {
  command: string;
  args: string[];
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    input?: string;
    maxCaptureChars?: number;
  } = {},
): Promise<CommandResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutCapture = new BoundedCapture(options.maxCaptureChars ?? DEFAULT_CAPTURE_CHARS);
    const stderrCapture = new BoundedCapture(options.maxCaptureChars ?? DEFAULT_CAPTURE_CHARS);
    let timedOut = false;
    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            setTimeout(() => child.kill("SIGKILL"), 1500).unref();
          }, options.timeoutMs)
        : null;
    child.stdout.on("data", (chunk) => {
      stdoutCapture.append(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderrCapture.append(chunk);
    });
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      const stderr = stderrCapture.toString();
      resolve({
        command,
        args,
        exitCode: 1,
        stdout: stdoutCapture.toString(),
        stderr: stderr || error.message,
        timedOut,
        durationMs: Date.now() - started,
      });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        command,
        args,
        exitCode: code,
        stdout: stdoutCapture.toString(),
        stderr: stderrCapture.toString(),
        timedOut,
        durationMs: Date.now() - started,
      });
    });
    if (options.input) {
      child.stdin.write(options.input);
    }
    child.stdin.end();
  });
}

export function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export function safeJsonParse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, concurrency);
  const results: R[] = new Array(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index] as T, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}
