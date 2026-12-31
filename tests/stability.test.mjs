import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanupRuns } from "../dist/cleanup.js";
import { tripCooldown } from "../dist/cooldown.js";
import { ensureRuntimeConfig, loadFleetConfig } from "../dist/config.js";
import { dispatchManifest } from "../dist/dispatch.js";
import { proxyLaunchdPlist, proxySystemdUnit } from "../dist/domain.js";
import { probeMachine } from "../dist/probe.js";
import { reconcileStaleRuns, STALE_PID_REASON } from "../dist/reconcile.js";
import { loadRun, saveRun } from "../dist/runs.js";
import { launchdPlist, systemdUnit } from "../dist/service.js";
import { loadState, saveState } from "../dist/state.js";
import { resolveRepoPathForSync, syncFleet } from "../dist/sync.js";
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

function assertServiceCommand(text, extra) {
  assert.match(text, new RegExp(process.execPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(text, /dist[/\\]cli\.js/);
  assert.doesNotMatch(text, /\/usr\/bin\/env node/);
  assert.match(text, /\/opt\/homebrew\/bin/);
  assert.match(text, /\/usr\/local\/bin/);
  assert.match(text, /\.local\/bin/);
  assert.match(text, /\.npm-global\/bin/);
  assert.match(text, /\.clavue\/bin/);
  assert.match(text, /\/usr\/bin/);
  assert.match(text, /\/bin/);
  if (extra) assert.match(text, extra);
}

test("launchd plist and systemd unit invoke absolute node, dist/cli.js, and a rich PATH", () => {
  const plist = launchdPlist("127.0.0.1", 4310);
  const unit = systemdUnit("127.0.0.1", 4310);
  assertServiceCommand(plist, /--no-open/);
  assertServiceCommand(unit, /ui --host 127\.0\.0\.1 --port 4310 --no-open/);
  assert.match(plist, /<key>EnvironmentVariables<\/key>/);
  assert.match(plist, /<key>PATH<\/key>/);
  assert.match(unit, /Environment=PATH=/);
  assert.equal(plist.includes(`<string>${process.execPath}</string>`), true);
  assert.equal(unit.startsWith("[Unit]"), true);
  assert.match(unit, new RegExp(`ExecStart=${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `));

  const proxyPlist = proxyLaunchdPlist("clavue", "/tmp/acp-fleet-home");
  const proxyUnit = proxySystemdUnit("clavue", "/tmp/acp-fleet-home");
  assertServiceCommand(proxyPlist, /proxy/);
  assertServiceCommand(proxyUnit, /proxy --port 80 --hostname clavue/);
});

test("syncFleet ignores a bogus repoPath that is missing package.json", async () => {
  const home = tempDir("fleet-sync-");
  process.env.ACP_FLEET_HOME = home;
  fs.mkdirSync(home, { recursive: true });
  const bogus = path.join(home, "Applications", "imux.app", "Contents", "Resources", "acp-fleet");
  fs.mkdirSync(bogus, { recursive: true });
  fs.writeFileSync(path.join(bogus, "README.md"), "bundled decoy\n");
  fs.writeFileSync(path.join(home, "install.json"), `${JSON.stringify({ repoPath: bogus, installedAt: new Date().toISOString(), skillTargets: [], version: "0.1.0" }, null, 2)}\n`);
  fs.writeFileSync(path.join(home, "install-state.json"), `${JSON.stringify({ repoPath: bogus }, null, 2)}\n`);

  const resolved = resolveRepoPathForSync(home);
  assert.equal(resolved, repoRoot);
  assert.equal(fs.existsSync(path.join(resolved, "package.json")), true);
  assert.equal(fs.existsSync(path.join(resolved, ".git")), true);

  const synced = await syncFleet(home, { dryRun: true });
  assert.equal(synced.repoPath, repoRoot);
  assert.notEqual(synced.repoPath, bogus);
});

test("reconcileStaleRuns marks dead-PID running runs as interrupted", () => {
  const home = tempDir("fleet-reconcile-");
  process.env.ACP_FLEET_HOME = home;
  const runId = "run-stale-pid";
  const startedAt = new Date().toISOString();
  saveRun(
    {
      id: runId,
      status: "running",
      repo: repoRoot,
      baseBranch: "main",
      createdAt: startedAt,
      startedAt,
      concurrency: 1,
      pid: 999999,
      tasks: [
        {
          id: "task-1",
          workerId: "mock-cli",
          status: "running",
          prompt: "stale",
          writeScope: ["src/**"],
          verify: [],
          branch: "",
          worktreePath: "",
          logDir: path.join(home, "runs", runId, "tasks", "task-1"),
          pid: 999999,
          startedAt,
        },
      ],
    },
    home,
  );
  saveState(
    {
      runId,
      plan: ["task-1"],
      previousStep: null,
      nextStep: "task-1",
      status: "running",
      updatedAt: startedAt,
      tasks: {
        "task-1": {
          taskId: "task-1",
          status: "running",
          revisionCount: 0,
          maxRevisions: 2,
          activeWorkerId: "mock-cli",
          attempts: [],
          pid: 999999,
        },
      },
    },
    home,
  );

  const result = reconcileStaleRuns(home);
  assert.deepEqual(result.interrupted, [runId]);
  const run = loadRun(runId, home);
  assert.equal(run.status, "interrupted");
  assert.equal(run.tasks[0].status, "interrupted");
  assert.equal(run.tasks[0].error, STALE_PID_REASON);
  assert.equal(loadState(runId, home).tasks["task-1"].status, "interrupted");
});

test("cleanup --older-than-hours prunes old finished worktrees and preserves active ones", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  process.env.ACP_FLEET_PRUNE_HOURS = "0";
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
    ...disableDefaults(),
  });

  const finished = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "old-task",
          worker: "mock-cli",
          prompt: "WRITE_FILE:src/old.txt",
          writeScope: ["src/**"],
        },
      ],
    },
    { home },
  );
  assert.equal(finished.status, "succeeded", JSON.stringify(finished, null, 2));
  const oldWorktree = finished.tasks[0].worktreePath;
  assert.equal(fs.existsSync(oldWorktree), true);
  const stale = loadRun(finished.id, home);
  stale.finishedAt = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  saveRun(stale, home);

  const recent = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "recent-task",
          worker: "mock-cli",
          prompt: "WRITE_FILE:src/recent.txt",
          writeScope: ["src/**"],
        },
      ],
    },
    { home },
  );
  const recentWorktree = recent.tasks[0].worktreePath;
  assert.equal(fs.existsSync(recentWorktree), true);

  const activeId = "run-active";
  const activeWorktree = path.join(home, "worktrees", activeId, "task-1");
  fs.mkdirSync(activeWorktree, { recursive: true });
  fs.writeFileSync(path.join(activeWorktree, "keep.txt"), "active\n");
  saveRun(
    {
      id: activeId,
      status: "running",
      repo,
      baseBranch: "main",
      createdAt: new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString(),
      startedAt: new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString(),
      concurrency: 1,
      pid: process.pid,
      tasks: [
        {
          id: "task-1",
          workerId: "mock-cli",
          status: "running",
          prompt: "active",
          writeScope: ["src/**"],
          verify: [],
          branch: "",
          worktreePath: activeWorktree,
          logDir: path.join(home, "runs", activeId, "tasks", "task-1"),
          pid: process.pid,
        },
      ],
    },
    home,
  );

  delete process.env.ACP_FLEET_PRUNE_HOURS;
  const cleaned = await cleanupRuns({ home, olderThanHours: 24 });
  assert.ok(cleaned.runs.includes(finished.id));
  assert.equal(cleaned.runs.includes(recent.id), false);
  assert.equal(cleaned.runs.includes(activeId), false);
  assert.equal(fs.existsSync(oldWorktree), false);
  assert.equal(fs.existsSync(recentWorktree), true);
  assert.equal(fs.existsSync(activeWorktree), true);

  await cleanupRuns({ runId: recent.id, home });
});

test("missing worker binary reroutes to a healthy same-tier fallback before spawn", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "missing-cli": {
      id: "missing-cli",
      name: "Missing CLI",
      enabled: true,
      kind: "cli-json",
      tier: "main",
      command: "/no/such/cursor-agent",
      args: ["-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      fallbackWorkerId: "ok-cli",
    },
    "ok-cli": {
      id: "ok-cli",
      name: "OK CLI",
      enabled: true,
      kind: "cli-json",
      tier: "main",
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
          id: "reroute-task",
          worker: "missing-cli",
          prompt: "WRITE_FILE:src/reroute.txt",
          writeScope: ["src/**"],
          verify: ["test -f src/reroute.txt"],
        },
      ],
    },
    { home },
  );

  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  assert.equal(run.tasks[0].workerId, "ok-cli");
  assert.equal(run.tasks[0].reroutedFrom, "missing-cli");
  assert.equal(run.tasks[0].attempts.some((item) => String(item.error || "").includes("ENOENT")), false);
  await cleanupRuns({ runId: run.id, home });
});

test("402 quota exhaustion trips a cooldown and escalates to fallback immediately", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "quota-cli": {
      id: "quota-cli",
      name: "Quota CLI",
      enabled: true,
      kind: "cli-json",
      tier: "main",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-quota-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      fallbackWorkerId: "ok-cli",
    },
    "ok-cli": {
      id: "ok-cli",
      name: "OK CLI",
      enabled: true,
      kind: "cli-json",
      tier: "main",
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
          id: "quota-task",
          worker: "quota-cli",
          fallbackWorkerId: "ok-cli",
          prompt: "WRITE_FILE:src/quota.txt",
          writeScope: ["src/**"],
          verify: ["test -f src/quota.txt"],
          maxRevisions: 2,
        },
      ],
    },
    { home },
  );

  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  assert.equal(run.tasks[0].workerId, "ok-cli");
  assert.equal(run.tasks[0].attempts.filter((item) => item.workerId === "quota-cli").length, 1);
  const cooldowns = JSON.parse(fs.readFileSync(path.join(home, "cooldowns.json"), "utf8"));
  assert.ok(cooldowns["quota-cli"]);
  assert.match(cooldowns["quota-cli"].reason, /402|quota|balance exhausted|usage limit/i);

  tripCooldown("ok-cli", "quota", home);
  const probe = await probeMachine(loadFleetConfig(home), home);
  const cooled = probe.workers.find((item) => item.id === "ok-cli");
  assert.equal(cooled.status, "cooldown");
  assert.ok(cooled.cooldownUntil);
  await cleanupRuns({ runId: run.id, home });
});
