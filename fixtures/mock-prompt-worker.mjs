#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const logFile = process.env.PROMPT_ARGV_LOG;
if (logFile) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(
    logFile,
    `${JSON.stringify({
      argv: args,
      argvBytes: args.reduce((sum, item) => sum + Buffer.byteLength(item), 0),
      maxArgBytes: Math.max(0, ...args.map((item) => Buffer.byteLength(item))),
    })}\n`,
  );
}

if (args.some((item) => Buffer.byteLength(item) > 100_000)) {
  process.stderr.write("prompt leaked onto argv\n");
  process.exit(2);
}

function readPrompt() {
  const fileIndex = args.findIndex((item) => item === "--prompt-file");
  if (fileIndex >= 0 && args[fileIndex + 1]) {
    return fs.readFileSync(args[fileIndex + 1], "utf8");
  }
  const promptIndex = args.findIndex((item) => item === "-p" || item === "--single");
  if (promptIndex >= 0) {
    const next = args[promptIndex + 1] ?? "";
    if (next && !next.startsWith("-")) return next;
  }
  if (args.at(-1) === "-") {
    return fs.readFileSync(0, "utf8");
  }
  const trailing = args.at(-1) ?? "";
  if (trailing && !trailing.startsWith("-") && trailing !== "json" && trailing !== "exec") {
    const fromStdin = fs.readFileSync(0, "utf8");
    return fromStdin || trailing;
  }
  return fs.readFileSync(0, "utf8");
}

const prompt = readPrompt();
if (process.env.PROMPT_STDIN_LOG) {
  fs.writeFileSync(process.env.PROMPT_STDIN_LOG, prompt);
}
const match = /WRITE_FILE:([^\s]+)/.exec(prompt);
if (!match) {
  process.stderr.write("missing WRITE_FILE marker in delivered prompt\n");
  process.exit(1);
}
const abs = path.resolve(process.cwd(), match[1]);
fs.mkdirSync(path.dirname(abs), { recursive: true });
fs.writeFileSync(abs, `prompt-bytes:${Buffer.byteLength(prompt)}\n`, "utf8");
process.stdout.write(`${JSON.stringify({ ok: true, text: `delivered ${Buffer.byteLength(prompt)} bytes` })}\n`);
