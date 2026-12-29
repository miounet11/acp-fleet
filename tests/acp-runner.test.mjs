import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { runAcpWorker } from "../dist/runner/acp.js";
import { repoRoot, tempDir } from "./helpers.mjs";

test("ACP JSON-RPC 2.0 runner talks to a mock stdio worker", async () => {
  const cwd = tempDir("acp-cwd-");
  const logDir = tempDir("acp-log-");
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  const result = await runAcpWorker({
    worker: {
      id: "mock-acp",
      name: "Mock ACP",
      enabled: true,
      kind: "acp-stdio",
      tier: "coding",
      costTier: "low",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-acp-agent.mjs")],
      concurrency: 1,
      capabilities: ["acp"],
      protocolVersion: 1,
    },
    cwd,
    prompt: "WRITE_FILE:src/from-acp.txt\nplease write the file",
    writeScope: ["src/**"],
    timeoutMs: 15000,
    logDir,
    alwaysApprove: true,
  });

  assert.equal(result.ok, true, result.error);
  assert.match(result.output, /mock acp wrote src\/from-acp.txt/);
  assert.equal(fs.readFileSync(path.join(cwd, "src", "from-acp.txt"), "utf8"), "written-by-mock-acp\n");
  const transcript = fs.readFileSync(path.join(logDir, "acp.jsonl"), "utf8");
  assert.match(transcript, /"method":"initialize"/);
  assert.match(transcript, /"method":"session\/new"/);
  assert.match(transcript, /"method":"session\/prompt"/);
  assert.match(transcript, /"jsonrpc":"2.0"/);
});
