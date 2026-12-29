import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanupRuns } from "../dist/cleanup.js";
import { ensureRuntimeConfig } from "../dist/config.js";
import { dispatchManifest } from "../dist/dispatch.js";
import { loadRun } from "../dist/runs.js";
import { initGitRepo, repoRoot, tempDir, writeLocalFleet } from "./helpers.mjs";

test("dispatch creates isolated worktrees, enforces writeScope, and cleanup removes them", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "mock-cli": {
      id: "mock-cli",
      name: "Mock CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-cli-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
    },
    "clavue-acp": { enabled: false },
    "grok-acp": { enabled: false },
    "grok-cli": { enabled: false },
  });

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "ok-task",
          worker: "mock-cli",
          prompt: "WRITE_FILE:src/ok.txt",
          writeScope: ["src/**"],
          verify: ["test -f src/ok.txt"],
        },
      ],
    },
    { home },
  );

  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  const task = run.tasks[0];
  assert.equal(task.status, "succeeded");
  assert.equal(task.scope.ok, true);
  assert.ok(fs.existsSync(task.worktreePath));
  assert.equal(fs.readFileSync(path.join(task.worktreePath, "src", "ok.txt"), "utf8"), "written-by-mock-cli\n");
  const branches = execFileSync("git", ["-C", repo, "branch", "--list", task.branch], { encoding: "utf8" });
  assert.match(branches, /acp-fleet/);

  const loaded = loadRun(run.id, home);
  assert.equal(loaded.tasks[0].verifyResults[0].ok, true);

  await cleanupRuns({ runId: run.id, home });
  assert.equal(fs.existsSync(task.worktreePath), false);
});

test("dispatch marks writeScope violations and does not treat them as success", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "mock-cli": {
      id: "mock-cli",
      name: "Mock CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-cli-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
    },
    "clavue-acp": { enabled: false },
    "grok-acp": { enabled: false },
    "grok-cli": { enabled: false },
  });

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "bad-task",
          worker: "mock-cli",
          prompt: "WRITE_FILE:outside.txt",
          writeScope: ["src/**"],
          maxRevisions: 0,
        },
      ],
    },
    { home },
  );

  assert.equal(run.tasks[0].status, "scope_violation");
  assert.equal(run.status, "failed");
  await cleanupRuns({ runId: run.id, home });
});
