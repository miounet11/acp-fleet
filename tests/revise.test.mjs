import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanupRuns } from "../dist/cleanup.js";
import { ensureRuntimeConfig } from "../dist/config.js";
import { dispatchManifest, resumeRun } from "../dist/dispatch.js";
import { loadState } from "../dist/state.js";
import { initGitRepo, repoRoot, tempDir, writeLocalFleet } from "./helpers.mjs";

function disableDefaults() {
  return {
    "clavue-acp": { enabled: false },
    "grok-acp": { enabled: false },
    "grok-cli": { enabled: false },
    "gappne-mcp": { enabled: false },
    "gappcar-mcp": { enabled: false },
  };
}

test("verify-revise loop retries in the same worktree and then passes", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "revise-cli": {
      id: "revise-cli",
      name: "Revise CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-revise-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
    },
    ...disableDefaults(),
  });

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "revise-task",
          worker: "revise-cli",
          prompt: "make status good",
          writeScope: ["src/**"],
          verify: ["grep -q good src/status.txt"],
          maxRevisions: 2,
        },
      ],
    },
    { home },
  );

  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  assert.equal(run.tasks[0].revisionCount, 1);
  assert.equal(run.tasks[0].attempts.length, 2);
  assert.equal(run.tasks[0].attempts[0].status, "verify_failed");
  assert.equal(run.tasks[0].attempts[1].status, "succeeded");
  const state = loadState(run.id, home);
  assert.equal(state.tasks["revise-task"].attempts.length, 2);
  assert.ok(fs.existsSync(path.join(run.tasks[0].worktreePath, "src", "status.txt")));
  await cleanupRuns({ runId: run.id, home });
});

test("fallbackWorkerId is used after the primary worker exhausts revisions", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "fail-cli": {
      id: "fail-cli",
      name: "Fail CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-fail-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
    },
    "ok-cli": {
      id: "ok-cli",
      name: "OK CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-cli-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
    },
    ...disableDefaults(),
  });

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "fallback-task",
          worker: "fail-cli",
          fallbackWorkerId: "ok-cli",
          prompt: "WRITE_FILE:src/fallback.txt",
          writeScope: ["src/**"],
          verify: ["test -f src/fallback.txt"],
          maxRevisions: 0,
        },
      ],
    },
    { home },
  );

  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  assert.equal(run.tasks[0].workerId, "ok-cli");
  assert.ok(run.tasks[0].attempts.some((item) => item.workerId === "fail-cli"));
  assert.ok(run.tasks[0].attempts.some((item) => item.workerId === "ok-cli" && item.status === "succeeded"));
  await cleanupRuns({ runId: run.id, home });
});

test("resume recovers a failed run from state.json without losing the worktree", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "revise-cli": {
      id: "revise-cli",
      name: "Revise CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-revise-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
    },
    ...disableDefaults(),
  });

  const failed = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "resume-task",
          worker: "revise-cli",
          prompt: "make status good",
          writeScope: ["src/**"],
          verify: ["grep -q good src/status.txt"],
          maxRevisions: 0,
        },
      ],
    },
    { home },
  );
  assert.equal(failed.status, "failed");
  const worktreePath = failed.tasks[0].worktreePath;
  assert.equal(fs.readFileSync(path.join(worktreePath, "src", "status.txt"), "utf8"), "bad\n");
  const state = loadState(failed.id, home);
  assert.equal(state.nextStep, "resume");

  const resumed = await resumeRun(failed.id, { home });
  assert.equal(resumed.status, "succeeded", JSON.stringify(resumed, null, 2));
  assert.equal(resumed.tasks[0].worktreePath, worktreePath);
  assert.equal(fs.readFileSync(path.join(worktreePath, "src", "status.txt"), "utf8"), "good\n");
  await cleanupRuns({ runId: failed.id, home });
});
