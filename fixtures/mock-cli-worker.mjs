#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const promptIndex = args.findIndex((item) => item === "-p" || item === "--single");
const prompt = promptIndex >= 0 ? args[promptIndex + 1] ?? "" : args.join(" ");
const match = /WRITE_FILE:([^\s]+)/.exec(prompt);
const relative = process.env.MOCK_WRITE_PATH || match?.[1] || "src/cli-out.txt";
const abs = path.resolve(process.cwd(), relative);
fs.mkdirSync(path.dirname(abs), { recursive: true });
fs.writeFileSync(abs, process.env.MOCK_WRITE_CONTENT || "written-by-mock-cli\n", "utf8");
process.stdout.write(
  `${JSON.stringify({
    ok: true,
    text: `mock cli wrote ${relative}`,
    cwd: process.cwd(),
  })}\n`,
);
