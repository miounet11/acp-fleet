#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);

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
  try {
    const stdin = fs.readFileSync(0, "utf8");
    if (stdin) return stdin;
  } catch {
    // ignore missing stdin
  }
  return args.join(" ");
}

const prompt = readPrompt();
const match = /WRITE_FILE:([^\s]+)/.exec(prompt);
const relative = process.env.MOCK_WRITE_PATH || match?.[1] || "src/cli-out.txt";
const abs = path.resolve(process.cwd(), relative);
fs.mkdirSync(path.dirname(abs), { recursive: true });
fs.writeFileSync(abs, process.env.MOCK_WRITE_CONTENT || "written-by-mock-cli\n", "utf8");
if (process.env.MOCK_WRITE_CACHES === "1") {
  fs.mkdirSync(path.resolve(process.cwd(), ".pnpm-store", "v3"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), ".pnpm-store", "v3", "files.txt"), "cache\n");
  fs.mkdirSync(path.resolve(process.cwd(), "__pycache__"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), "__pycache__", "mod.cpython-312.pyc"), "pyc\n");
  fs.writeFileSync(path.resolve(process.cwd(), ".DS_Store"), "ds\n");
  fs.mkdirSync(path.resolve(process.cwd(), ".swift-tmp", "TemporaryDirectory.3Utwle"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), ".swift-tmp", "TemporaryDirectory.3Utwle", ".keep-directory"), "");
  fs.mkdirSync(path.resolve(process.cwd(), ".npm-cache-w1"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), ".npm-cache-w1", "index.json"), "{}\n");
  fs.mkdirSync(path.resolve(process.cwd(), "web", ".npm-cache"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), "web", ".npm-cache", "pkg.tgz"), "cache\n");
  fs.mkdirSync(path.resolve(process.cwd(), ".dd", "Logs"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), ".dd", "Logs", "build.log"), "xcode\n");
}
process.stdout.write(
  `${JSON.stringify({
    ok: true,
    text: process.env.MOCK_SUMMARY || `mock cli wrote ${relative}`,
    cwd: process.cwd(),
    argvHasPrompt: args.some((item) => item.includes("WRITE_FILE:") || item.length > 1024),
  })}\n`,
);
