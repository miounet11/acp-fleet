#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const logFile = process.env.MATRIX_ARGV_LOG;
if (logFile) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, `${JSON.stringify(process.argv.slice(2))}\n`, "utf8");
}

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("mock-matrix-cli 1.2.3\n");
  process.exit(0);
}

const prompt = args[args.length - 1] ?? "";
const match = /WRITE_FILE:([^\s]+)/.exec(prompt);
if (match) {
  const target = path.resolve(process.cwd(), match[1]);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "written-by-matrix-cli\n", "utf8");
}
process.stdout.write(`${JSON.stringify({ ok: true, result: "matrix-cli-ok", text: "matrix-cli-ok" })}\n`);
