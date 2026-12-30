import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanupRuns } from "../dist/cleanup.js";
import { ensureRuntimeConfig } from "../dist/config.js";
import { computeWaves, readyTaskIds, validateDag } from "../dist/dag.js";
import { dispatchManifest, normalizeManifest, resumeRun } from "../dist/dispatch.js";
import { loadState } from "../dist/state.js";
import { worktreeRoot } from "../dist/paths.js";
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

function dagWorker(home, extras = {}) {
  writeLocalFleet(home, {
    "dag-cli": {
      id: "dag-cli",
      name: "DAG CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-dag-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 2,
      maxConcurrency: 2,
    },
    ...disableDefaults(),
    ...extras,
  });
}

test("DAG validator rejects missing deps, duplicate ids, and cycles", () => {
  assert.throws(
    () =>
      validateDag([
        { id: "a" },
        { id: "b", dependsOn: ["missing"] },
      ]),
    /不存在的任务 missing/,
  );
  assert.throws(
    () =>
      validateDag([
        { id: "a" },
        { id: "a", dependsOn: [] },
      ]),
    /重复的任务 id: a/,
  );
  assert.throws(
    () =>
      validateDag([
        { id: "a", dependsOn: ["c"] },
        { id: "b", dependsOn: ["a"] },
        { id: "c", dependsOn: ["b"] },
      ]),
    /检测到循环依赖: .*a -> c -> b -> a|检测到循环依赖: .*c -> b -> a -> c|检测到循环依赖: .*b -> a -> c -> b/,
  );
});

test("normalizeManifest accepts depends_on and diamond waves are topological", () => {
  const manifest = normalizeManifest({
    repo: "/tmp/demo",
    tasks: [
      { id: "a", prompt: "a", writeScope: ["src/**"] },
      { id: "b", prompt: "b", writeScope: ["src/**"], depends_on: ["a"] },
      { id: "c", prompt: "c", writeScope: ["src/**"], dependsOn: ["a"] },
      { id: "d", prompt: "d", writeScope: ["src/**"], depends_on: ["b", "c"] },
    ],
  });
  assert.deepEqual(manifest.tasks.find((task) => task.id === "b")?.dependsOn, ["a"]);
  assert.deepEqual(manifest.tasks.find((task) => task.id === "d")?.dependsOn, ["b", "c"]);
  const waves = computeWaves(manifest.tasks);
  assert.deepEqual(waves, { a: 0, b: 1, c: 1, d: 2 });
  assert.deepEqual(readyTaskIds(manifest.tasks, { a: "queued", b: "queued", c: "queued", d: "queued" }), ["a"]);
  assert.deepEqual(
    readyTaskIds(manifest.tasks, { a: "succeeded", b: "queued", c: "queued", d: "queued" }).sort(),
    ["b", "c"],
  );
  assert.deepEqual(
    readyTaskIds(manifest.tasks, { a: "succeeded", b: "succeeded", c: "succeeded", d: "queued" }),
    ["d"],
  );
});

test("dispatch rejects a cyclic manifest before creating any worktree", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  dagWorker(home);

  await assert.rejects(
    () =>
      dispatchManifest(
        {
          repo,
          baseBranch: "main",
          tasks: [
            { id: "a", worker: "dag-cli", prompt: "a", writeScope: ["src/**"], dependsOn: ["b"] },
            { id: "b", worker: "dag-cli", prompt: "b", writeScope: ["src/**"], depends_on: ["a"] },
          ],
        },
        { home, runId: "run_cycle_guard" },
      ),
    /检测到循环依赖/,
  );
  assert.equal(fs.existsSync(path.join(home, "runs", "run_cycle_guard")), false);
  assert.equal(fs.existsSync(worktreeRoot("run_cycle_guard", home)), false);
});

test("DAG execution runs A then parallel B/C then D and hands upstream results to D", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  const logFile = path.join(home, "dag-order.jsonl");
  process.env.ACP_FLEET_HOME = home;
  process.env.MOCK_DAG_LOG = logFile;
  process.env.MOCK_DAG_SLEEP_MS = "80";
  ensureRuntimeConfig({ home });
  dagWorker(home);

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      concurrency: 3,
      tasks: [
        { id: "a", worker: "dag-cli", prompt: "stage a", writeScope: ["src/**"] },
        { id: "b", worker: "dag-cli", prompt: "stage b", writeScope: ["src/**"], depends_on: ["a"] },
        { id: "c", worker: "dag-cli", prompt: "stage c", writeScope: ["src/**"], dependsOn: ["a"] },
        { id: "d", worker: "dag-cli", prompt: "stage d", writeScope: ["src/**"], dependsOn: ["b", "c"] },
      ],
    },
    { home },
  );

  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  const byId = Object.fromEntries(run.tasks.map((task) => [task.id, task]));
  assert.equal(byId.a.wave, 0);
  assert.equal(byId.b.wave, 1);
  assert.equal(byId.c.wave, 1);
  assert.equal(byId.d.wave, 2);
  assert.deepEqual(byId.d.dependsOn, ["b", "c"]);

  const events = fs
    .readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const stamp = (taskId, event) => events.find((item) => item.taskId === taskId && item.event === event)?.at;
  assert.ok(stamp("a", "end") <= stamp("b", "start"));
  assert.ok(stamp("a", "end") <= stamp("c", "start"));
  assert.ok(stamp("b", "end") <= stamp("d", "start"));
  assert.ok(stamp("c", "end") <= stamp("d", "start"));
  assert.ok(stamp("b", "start") < stamp("c", "end"));
  assert.ok(stamp("c", "start") < stamp("b", "end"));

  const prompt = fs.readFileSync(path.join(home, "runs", run.id, "tasks", "d", "prompt-attempt-1.txt"), "utf8");
  assert.match(prompt, /upstreamResults/);
  assert.match(prompt, /"taskId": "b"/);
  assert.match(prompt, /"taskId": "c"/);
  assert.match(prompt, /"branch":/);
  assert.equal(byId.d.upstreamResults?.length, 2);
  assert.deepEqual(
    byId.d.upstreamResults?.map((item) => item.taskId).sort(),
    ["b", "c"],
  );

  const state = loadState(run.id, home);
  assert.deepEqual(state.tasks.d.dependsOn, ["b", "c"]);
  assert.equal(state.tasks.d.wave, 2);
  await cleanupRuns({ runId: run.id, home });
  delete process.env.MOCK_DAG_LOG;
  delete process.env.MOCK_DAG_SLEEP_MS;
});

test("failed upstream blocks dependents and resume unlocks them after the upstream passes", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  const failFlag = path.join(home, "fail-a");
  process.env.ACP_FLEET_HOME = home;
  process.env.MOCK_DAG_FAIL_FLAG = failFlag;
  process.env.MOCK_DAG_SLEEP_MS = "10";
  fs.writeFileSync(failFlag, "fail\n");
  ensureRuntimeConfig({ home });
  dagWorker(home);

  const failed = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "a",
          worker: "dag-cli",
          prompt: "FAIL_UNTIL_FIXED stage a",
          writeScope: ["src/**"],
          maxRevisions: 0,
        },
        { id: "b", worker: "dag-cli", prompt: "stage b", writeScope: ["src/**"], dependsOn: ["a"] },
        { id: "c", worker: "dag-cli", prompt: "stage c", writeScope: ["src/**"], depends_on: ["a"] },
      ],
    },
    { home },
  );

  assert.equal(failed.status, "failed", JSON.stringify(failed, null, 2));
  const failedById = Object.fromEntries(failed.tasks.map((task) => [task.id, task]));
  assert.equal(failedById.a.status, "failed");
  assert.equal(failedById.b.status, "blocked");
  assert.equal(failedById.c.status, "blocked");
  assert.equal(failedById.b.blockedBy, "a");
  assert.equal(failedById.c.blockedBy, "a");
  assert.equal(failedById.b.worktreePath, "");
  assert.equal(failedById.c.worktreePath, "");

  const blockedState = loadState(failed.id, home);
  assert.equal(blockedState.tasks.b.status, "blocked");
  assert.equal(blockedState.tasks.b.blockedBy, "a");
  assert.equal(blockedState.tasks.c.blockedBy, "a");

  fs.rmSync(failFlag);
  const resumed = await resumeRun(failed.id, { home });
  assert.equal(resumed.status, "succeeded", JSON.stringify(resumed, null, 2));
  const resumedById = Object.fromEntries(resumed.tasks.map((task) => [task.id, task]));
  assert.equal(resumedById.a.status, "succeeded");
  assert.equal(resumedById.b.status, "succeeded");
  assert.equal(resumedById.c.status, "succeeded");
  assert.equal(resumedById.b.blockedBy, undefined);
  assert.ok(fs.existsSync(path.join(resumedById.b.worktreePath, "src", "b.txt")));
  assert.ok(fs.existsSync(path.join(resumedById.c.worktreePath, "src", "c.txt")));

  const resumedState = loadState(failed.id, home);
  assert.equal(resumedState.tasks.b.status, "succeeded");
  assert.equal(resumedState.tasks.c.status, "succeeded");
  await cleanupRuns({ runId: failed.id, home });
  delete process.env.MOCK_DAG_FAIL_FLAG;
  delete process.env.MOCK_DAG_SLEEP_MS;
});
