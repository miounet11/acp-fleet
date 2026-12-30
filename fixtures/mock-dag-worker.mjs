#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const promptIndex = args.findIndex((item) => item === "-p" || item === "--single");
const prompt = promptIndex >= 0 ? args[promptIndex + 1] ?? "" : args.join(" ");
const taskId = /taskId:\s*(\S+)/.exec(prompt)?.[1] || "unknown";
const logFile = process.env.MOCK_DAG_LOG;
const failFlag = process.env.MOCK_DAG_FAIL_FLAG;
const sleepMs = Number(process.env.MOCK_DAG_SLEEP_MS || /SLEEP_MS:(\d+)/.exec(prompt)?.[1] || 40);

function append(event) {
  if (!logFile) return;
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.appendFileSync(logFile, `${JSON.stringify({ taskId, event, at: Date.now() })}\n`);
}

append("start");
if (sleepMs > 0) {
  await new Promise((resolve) => setTimeout(resolve, sleepMs));
}

if (prompt.includes("FAIL_UNTIL_FIXED") && failFlag && fs.existsSync(failFlag)) {
  append("fail");
  process.stderr.write(`mock dag worker failed for ${taskId}\n`);
  process.exit(1);
}

const relative = `src/${taskId}.txt`;
const abs = path.resolve(process.cwd(), relative);
fs.mkdirSync(path.dirname(abs), { recursive: true });
fs.writeFileSync(abs, `${taskId}-ok\n`, "utf8");
append("end");
process.stdout.write(
  `${JSON.stringify({
    ok: true,
    text: `mock dag wrote ${relative}`,
    taskId,
    sawUpstream: prompt.includes("upstreamResults"),
  })}\n`,
);
