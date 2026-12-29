import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadDefaultConfig } from "../dist/config.js";
import { cleanupRuns } from "../dist/cleanup.js";
import { ensureRuntimeConfig } from "../dist/config.js";
import { dispatchManifest } from "../dist/dispatch.js";
import { buildCliArgs } from "../dist/runner/cli.js";
import { initGitRepo, repoRoot, tempDir, writeLocalFleet } from "./helpers.mjs";

test("cursor-agent, claude-code, and codex-cli build explicit CLI commands", () => {
  const config = loadDefaultConfig();
  const cursor = buildCliArgs(config.workers["cursor-agent"], "WRITE_FILE:src/cursor.txt");
  assert.equal(config.workers["cursor-agent"].command, "cursor-agent");
  assert.deepEqual(cursor.args.slice(0, 5), ["-p", "--force", "--trust", "--output-format", "json"]);
  assert.equal(cursor.args.at(-1), "WRITE_FILE:src/cursor.txt");

  const claude = buildCliArgs(config.workers["claude-code"], "WRITE_FILE:src/claude.txt");
  assert.equal(config.workers["claude-code"].command, "claude");
  assert.equal(claude.args[0], "-p");
  assert.equal(claude.args[1], "WRITE_FILE:src/claude.txt");
  assert.ok(claude.args.includes("--output-format"));
  assert.ok(claude.args.includes("json"));

  const codex = buildCliArgs(config.workers["codex-cli"], "WRITE_FILE:src/codex.txt");
  assert.equal(config.workers["codex-cli"].command, "codex");
  assert.deepEqual(codex.args.slice(0, 2), ["exec", "--json"]);
  assert.equal(codex.args.at(-1), "WRITE_FILE:src/codex.txt");
});

test("matrix CLI adapters invoke mock cursor-agent, claude, and codex workers", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  const mock = path.join(repoRoot, "fixtures", "mock-matrix-cli.mjs");
  const workers = {};
  for (const id of ["cursor-agent", "claude-code", "codex-cli"]) {
    const defaults = loadDefaultConfig().workers[id];
    workers[id] = {
      ...defaults,
      enabled: true,
      command: process.execPath,
      args: [mock, ...defaults.args],
    };
  }
  writeLocalFleet(home, {
    ...workers,
    "clavue-acp": { enabled: false },
    "grok-acp": { enabled: false },
    "grok-cli": { enabled: false },
  });

  for (const id of ["cursor-agent", "claude-code", "codex-cli"]) {
    const logFile = path.join(home, `${id}-argv.json`);
    process.env.MATRIX_ARGV_LOG = logFile;
    const run = await dispatchManifest(
      {
        repo,
        baseBranch: "main",
        tasks: [
          {
            id: `${id}-task`,
            worker: id,
            prompt: `WRITE_FILE:src/${id}.txt`,
            writeScope: ["src/**"],
            verify: [`test -f src/${id}.txt`],
            maxRevisions: 0,
          },
        ],
      },
      { home },
    );
    assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
    const argv = JSON.parse(fs.readFileSync(logFile, "utf8"));
    assert.ok(argv.some((item) => String(item).includes(`WRITE_FILE:src/${id}.txt`)));
    await cleanupRuns({ runId: run.id, home });
  }
});
