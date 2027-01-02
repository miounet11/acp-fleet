import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanupRuns } from "../dist/cleanup.js";
import { inferCooldownGroup, isQuotaError, readCooldowns, workerRuntimeQuotaText } from "../dist/cooldown.js";
import { ensureRuntimeConfig, loadFleetConfig } from "../dist/config.js";
import { dispatchManifest } from "../dist/dispatch.js";
import { initFleet, readInstallState, writeInstallState } from "../dist/init.js";
import { isBundledAppCopy, isPrimarySourceCheckout, packageRoot } from "../dist/paths.js";
import { readTaskLogs } from "../dist/runs.js";
import { planCliInvocation, PROMPT_ARGV_SAFE_BYTES, runCliWorker, shouldOverflowPrompt } from "../dist/runner/cli.js";
import { resolveRepoPathForSync, syncFleet, unusableRepoWarning } from "../dist/sync.js";
import {
  BoundedCapture,
  clip,
  DEFAULT_CAPTURE_CHARS,
  readTextBounded,
  runCommand,
} from "../dist/util.js";
import { DIFF_CAPTURE_CHARS } from "../dist/util.js";
import { diffPatch } from "../dist/worktree.js";
import { assertWriteAllowed, isIgnoredWriteScopePath, validateWriteScope } from "../dist/writescope.js";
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

function writeInstallJson(home, repoPath) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, "install.json"),
    `${JSON.stringify({ repoPath, installedAt: new Date().toISOString(), skillTargets: [], version: "0.3.0" }, null, 2)}\n`,
  );
}

test("bundled .app copies never overwrite a valid git-checkout install.json", () => {
  const home = tempDir("fleet-install-");
  process.env.ACP_FLEET_HOME = home;
  const bundled = path.join(home, "Applications", "imux.app", "Contents", "Resources", "acp-fleet");
  fs.mkdirSync(path.join(bundled, "config"), { recursive: true });
  fs.writeFileSync(path.join(bundled, "config", "fleet.default.yaml"), "version: 3\n");

  assert.equal(isBundledAppCopy(bundled), true);
  assert.equal(isPrimarySourceCheckout(bundled), false);
  assert.equal(isPrimarySourceCheckout(repoRoot), true);

  writeInstallState({ repoPath: repoRoot }, home);
  assert.equal(readInstallState(home)?.repoPath, repoRoot);

  const afterBundledWrite = writeInstallState({ repoPath: bundled }, home);
  assert.equal(afterBundledWrite.repoPath, repoRoot);
  assert.equal(readInstallState(home)?.repoPath, repoRoot);

  writeInstallJson(home, bundled);
  const recovered = initFleet({ home });
  assert.equal(recovered.install.repoPath, packageRoot());
  assert.equal(readInstallState(home)?.repoPath, packageRoot());
  assert.notEqual(readInstallState(home)?.repoPath, bundled);
});

test("sync warns and falls back when install.json points at a bundled non-git copy", async () => {
  const home = tempDir("fleet-sync-fallback-");
  process.env.ACP_FLEET_HOME = home;
  const bundled = path.join(home, "Applications", "imux.app", "Contents", "Resources", "acp-fleet");
  fs.mkdirSync(bundled, { recursive: true });
  writeInstallJson(home, bundled);

  assert.match(unusableRepoWarning(bundled) ?? "", /imux\.app/);
  assert.equal(resolveRepoPathForSync(home), repoRoot);
  const synced = await syncFleet(home, { dryRun: true });
  assert.equal(synced.repoPath, repoRoot);
  assert.match(String(synced.warning ?? ""), /imux\.app|不是可同步/);
});

test("quota detection ignores verification summaries and only uses worker runtime failures", () => {
  assert.equal(
    workerRuntimeQuotaText({
      ok: true,
      status: "passed",
      timedOut: false,
      summary: "verification discussed HTTP 402 quota and usage limit",
    }),
    "",
  );
  assert.equal(
    isQuotaError("Previous attempt did not pass verification. worker summary: discussed 402 quota"),
    true,
  );
  assert.equal(
    Boolean(
      workerRuntimeQuotaText({
        ok: true,
        status: "passed",
        timedOut: false,
        error: undefined,
        summary: "HTTP 402 balance exhausted",
      }),
    ),
    false,
  );
  assert.equal(
    isQuotaError(
      workerRuntimeQuotaText({
        ok: false,
        status: "failed",
        timedOut: false,
        error: "HTTP 402 balance exhausted: usage limit / quota",
        summary: "",
      }),
    ),
    true,
  );
});

test("verify failure whose summary mentions 402/quota does not cool down a healthy worker", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "grok-main": {
      id: "grok-main",
      name: "Grok Main",
      enabled: true,
      kind: "cli-json",
      tier: "main",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-cli-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      env: {
        MOCK_SUMMARY: "verification notes: HTTP 402 quota usage limit balance exhausted",
      },
    },
    ...disableDefaults(),
  });

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "verify-quota-text",
          worker: "grok-main",
          prompt: "WRITE_FILE:src/verify.txt",
          writeScope: ["src/**"],
          verify: ["echo 'reviewing 402 quota in the summary' >&2; exit 1"],
          maxRevisions: 0,
        },
      ],
    },
    { home },
  );

  assert.equal(run.tasks[0].status, "verify_failed", JSON.stringify(run, null, 2));
  const cooldowns = fs.existsSync(path.join(home, "cooldowns.json"))
    ? JSON.parse(fs.readFileSync(path.join(home, "cooldowns.json"), "utf8"))
    : {};
  assert.equal(cooldowns["grok-main"], undefined);
  await cleanupRuns({ runId: run.id, home });
});

test("real 402 quota errors cool down sibling workers in the same provider family", async () => {
  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "clavue-main": {
      id: "clavue-main",
      name: "Clavue Main",
      enabled: true,
      kind: "cli-json",
      tier: "main",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-quota-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      cooldownGroup: "clavue",
      fallbackWorkerId: "ok-cli",
    },
    "clavue-acp": {
      id: "clavue-acp",
      name: "Clavue ACP",
      enabled: true,
      kind: "cli-json",
      tier: "coding",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-cli-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      cooldownGroup: "clavue",
    },
    "clavue-light": {
      id: "clavue-light",
      name: "Clavue Light",
      enabled: true,
      kind: "cli-json",
      tier: "light",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-cli-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      cooldownGroup: "clavue",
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
    "clavue-acp": {
      id: "clavue-acp",
      name: "Clavue ACP",
      enabled: true,
      kind: "cli-json",
      tier: "coding",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-cli-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      cooldownGroup: "clavue",
    },
  });

  const config = loadFleetConfig(home);
  assert.equal(inferCooldownGroup(config.workers["clavue-main"]), "clavue");
  assert.equal(inferCooldownGroup({ id: "clavue-light", command: "clavue-go" }), "clavue");
  assert.equal(inferCooldownGroup({ id: "grok-main", command: "grok" }), "grok");
  assert.notEqual(inferCooldownGroup(config.workers["ok-cli"]), "clavue");

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "shared-quota",
          worker: "clavue-main",
          fallbackWorkerId: "ok-cli",
          prompt: "WRITE_FILE:src/shared.txt",
          writeScope: ["src/**"],
          verify: ["test -f src/shared.txt"],
          maxRevisions: 0,
        },
      ],
    },
    { home },
  );

  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  assert.equal(run.tasks[0].workerId, "ok-cli");
  const cooldowns = readCooldowns(home);
  assert.ok(cooldowns["clavue-main"]);
  assert.ok(cooldowns["clavue-acp"]);
  assert.ok(cooldowns["clavue-light"]);
  assert.equal(cooldowns["ok-cli"], undefined);
  await cleanupRuns({ runId: run.id, home });
});

test("large prompts overflow off argv using grok --prompt-file or stdin conventions", async () => {
  const large = `WRITE_FILE:src/large.txt\n${"x".repeat(PROMPT_ARGV_SAFE_BYTES + 2048)}`;
  assert.equal(shouldOverflowPrompt("short"), false);
  assert.equal(shouldOverflowPrompt(large), true);

  const grok = planCliInvocation(
    {
      id: "grok-main",
      name: "Grok Main",
      enabled: true,
      kind: "cli-json",
      tier: "main",
      costTier: "medium",
      command: "grok",
      args: ["-p", "--model", "grok-4.7", "--output-format", "json"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      capabilities: [],
    },
    large,
    { promptFilePath: "/tmp/acp-fleet-prompt.txt" },
  );
  assert.equal(grok.args.includes("-p"), false);
  assert.equal(grok.args.includes("--prompt-file"), true);
  assert.equal(grok.args.includes("/tmp/acp-fleet-prompt.txt"), true);
  assert.equal(grok.args.some((item) => item.includes("WRITE_FILE:src/large.txt")), false);
  assert.equal(grok.stdin, undefined);

  const claude = planCliInvocation(
    {
      id: "claude-code",
      name: "Claude Code",
      enabled: true,
      kind: "cli-json",
      tier: "coding",
      costTier: "high",
      command: "claude",
      args: ["-p", "--output-format", "json"],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      capabilities: [],
    },
    large,
  );
  assert.equal(claude.args[0], "-p");
  assert.equal(claude.stdin, large);
  assert.equal(claude.args.includes(large), false);

  const cursor = planCliInvocation(
    {
      id: "cursor-agent",
      name: "Cursor Agent",
      enabled: true,
      kind: "cli-json",
      tier: "coding",
      costTier: "medium",
      command: "cursor-agent",
      args: ["-p", "--force", "--output-format", "json"],
      promptMode: "trailing",
      concurrency: 1,
      capabilities: [],
    },
    large,
  );
  assert.equal(cursor.stdin, large);
  assert.equal(cursor.args.at(-1) === large, false);

  const codex = planCliInvocation(
    {
      id: "codex-cli",
      name: "Codex CLI",
      enabled: true,
      kind: "cli-json",
      tier: "coding",
      costTier: "medium",
      command: "codex",
      args: ["exec", "--json"],
      promptMode: "trailing",
      concurrency: 1,
      capabilities: [],
    },
    large,
  );
  assert.equal(codex.args.at(-1), "-");
  assert.equal(codex.stdin, large);

  const cwd = initGitRepo(tempDir("fleet-prompt-"));
  const logDir = tempDir("fleet-prompt-log-");
  const argvLog = path.join(logDir, "argv.json");
  const result = await runCliWorker({
    worker: {
      id: "grok-main",
      name: "Grok Main",
      enabled: true,
      kind: "cli-json",
      tier: "main",
      costTier: "medium",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-prompt-worker.mjs"), "-p"],
      promptMode: "flag",
      promptFlag: "-p",
      promptFileFlag: "--prompt-file",
      concurrency: 1,
      capabilities: [],
      env: { PROMPT_ARGV_LOG: argvLog },
    },
    cwd,
    prompt: large,
    timeoutMs: 15000,
    logDir,
  });
  assert.equal(result.ok, true, result.error);
  const recorded = JSON.parse(fs.readFileSync(argvLog, "utf8"));
  assert.equal(recorded.maxArgBytes < 100_000, true);
  assert.equal(recorded.argv.includes("--prompt-file"), true);
  assert.equal(fs.existsSync(path.join(cwd, "src", "large.txt")), true);
  const leftovers = fs.readdirSync(logDir).filter((name) => name.startsWith("cli-prompt-"));
  assert.deepEqual(leftovers, []);
});

test("writeScope ignores dependency and tool caches while still rejecting source files", () => {
  assert.equal(isIgnoredWriteScopePath(".pnpm-store/v3/files.txt"), true);
  assert.equal(isIgnoredWriteScopePath("pkg/__pycache__/mod.cpython-312.pyc"), true);
  assert.equal(isIgnoredWriteScopePath("node_modules/left-pad/index.js"), true);
  assert.equal(isIgnoredWriteScopePath(".pytest_cache/v/cache/lastfailed"), true);
  assert.equal(isIgnoredWriteScopePath(".mypy_cache/3.12/foo.data.json"), true);
  assert.equal(isIgnoredWriteScopePath(".ruff_cache/CACHEDIR.TAG"), true);
  assert.equal(isIgnoredWriteScopePath(".next/cache/foo"), true);
  assert.equal(isIgnoredWriteScopePath(".turbo/cookies/1"), true);
  assert.equal(isIgnoredWriteScopePath(".vite/deps/chunk.js"), true);
  assert.equal(isIgnoredWriteScopePath(".cache/eslint/x"), true);
  assert.equal(isIgnoredWriteScopePath("src/mod.pyc"), true);
  assert.equal(isIgnoredWriteScopePath(".DS_Store"), true);
  assert.equal(isIgnoredWriteScopePath(".swift-tmp/TemporaryDirectory.3Utwle/.keep-directory"), true);
  assert.equal(isIgnoredWriteScopePath("Sources/.swift-tmp/TemporaryDirectory.xx/.keep-directory"), true);
  assert.equal(isIgnoredWriteScopePath(".npm-cache-w1/index.json"), true);
  assert.equal(isIgnoredWriteScopePath("web/.npm-cache/pkg.tgz"), true);
  assert.equal(isIgnoredWriteScopePath(".npm-cache-foo/blob"), true);
  assert.equal(isIgnoredWriteScopePath(".dd/Logs/build.log"), true);
  assert.equal(isIgnoredWriteScopePath("ios/.dd/Build/Intermediates.noindex/x"), true);
  assert.equal(isIgnoredWriteScopePath("src/cache.ts"), false);
  assert.equal(isIgnoredWriteScopePath("src/secret.ts"), false);
  assert.equal(isIgnoredWriteScopePath(".github/workflows/ci.yml"), false);
  assert.equal(isIgnoredWriteScopePath("src/other.ts"), false);

  const report = validateWriteScope(
    [
      { path: "src/auth/login.ts", status: "M" },
      { path: ".pnpm-store/v3/files.txt", status: "??" },
      { path: "__pycache__/mod.cpython-312.pyc", status: "??" },
      { path: "node_modules/.bin/tsc", status: "??" },
      { path: ".DS_Store", status: "??" },
      { path: ".swift-tmp/TemporaryDirectory.3Utwle/.keep-directory", status: "??" },
      { path: ".npm-cache-w1/index.json", status: "??" },
      { path: "web/.npm-cache/pkg.tgz", status: "??" },
      { path: ".dd/Logs/build.log", status: "??" },
    ],
    ["src/auth/**"],
  );
  assert.equal(report.ok, true);
  assert.deepEqual(report.violations, []);

  const bad = validateWriteScope(
    [
      { path: "src/auth/login.ts", status: "M" },
      { path: "src/secret.ts", status: "M" },
      { path: ".pnpm-store/v3/files.txt", status: "??" },
    ],
    ["src/auth/**"],
  );
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.violations, ["src/secret.ts"]);

  const allowed = assertWriteAllowed("/tmp/work/.pnpm-store/x", "/tmp/work", ["src/**"]);
  assert.equal(allowed.ok, true);
  assert.equal(assertWriteAllowed("/tmp/work/.swift-tmp/TemporaryDirectory.3Utwle/.keep-directory", "/tmp/work", ["src/**"]).ok, true);
  assert.equal(assertWriteAllowed("/tmp/work/.npm-cache-w1/index.json", "/tmp/work", ["src/**"]).ok, true);
  assert.equal(assertWriteAllowed("/tmp/work/web/.npm-cache/pkg.tgz", "/tmp/work", ["src/**"]).ok, true);
  assert.equal(assertWriteAllowed("/tmp/work/.dd/Logs/build.log", "/tmp/work", ["src/**"]).ok, true);
  assert.equal(assertWriteAllowed("/tmp/work/.github/workflows/ci.yml", "/tmp/work", ["src/**"]).ok, false);
  assert.equal(assertWriteAllowed("/tmp/work/src/other.ts", "/tmp/work", ["src/auth/**"]).ok, false);
});

test("dispatch succeeds when workers leave pnpm and pycache artifacts in the worktree", async () => {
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
      env: { MOCK_WRITE_CACHES: "1" },
    },
    ...disableDefaults(),
  });

  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "cache-scope",
          worker: "mock-cli",
          prompt: "WRITE_FILE:src/cache-ok.txt",
          writeScope: ["src/**"],
          verify: ["test -f src/cache-ok.txt"],
        },
      ],
    },
    { home },
  );
  assert.equal(run.status, "succeeded", JSON.stringify(run, null, 2));
  assert.equal(run.tasks[0].status, "succeeded");
  await cleanupRuns({ runId: run.id, home });
});

test("huge stdout/stderr streams stay bounded and still classify a tail 402 quota error", async () => {
  const capture = new BoundedCapture(4096);
  for (let i = 0; i < 200; i += 1) capture.append("n".repeat(1024));
  capture.append("\nHTTP 402 balance exhausted: usage limit / quota\n");
  const bounded = capture.toString();
  assert.equal(capture.truncated, true);
  assert.equal(bounded.length < 5000, true);
  assert.match(bounded, /truncated/);
  assert.match(bounded, /HTTP 402 balance exhausted/);
  assert.equal(isQuotaError(bounded), true);

  const clipped = clip(`${"a".repeat(20_000)}HTTP 402 quota exhausted`, 800);
  assert.equal(clipped.length < 900, true);
  assert.match(clipped, /HTTP 402 quota exhausted/);

  const noisy = await runCommand(process.execPath, [path.join(repoRoot, "fixtures", "mock-noisy-worker.mjs")], {
    timeoutMs: 20000,
    env: {
      ...process.env,
      MOCK_NOISE_BYTES: String(DEFAULT_CAPTURE_CHARS + 250_000),
      MOCK_TAIL_ERROR: "HTTP 402 balance exhausted: usage limit / quota",
      MOCK_EXIT_CODE: "1",
    },
  });
  assert.equal(noisy.exitCode, 1);
  assert.equal(noisy.stdout.length < DEFAULT_CAPTURE_CHARS + 200, true);
  assert.equal(noisy.stderr.length < DEFAULT_CAPTURE_CHARS + 200, true);
  assert.match(noisy.stdout, /TAIL_MARKER_END/);
  assert.match(noisy.stderr, /HTTP 402 balance exhausted/);
  assert.equal(isQuotaError(`${noisy.stderr}\n${noisy.stdout}`), true);

  const cwd = initGitRepo(tempDir("fleet-noisy-"));
  const logDir = tempDir("fleet-noisy-log-");
  const cli = await runCliWorker({
    worker: {
      id: "noisy-cli",
      name: "Noisy CLI",
      enabled: true,
      kind: "cli-json",
      tier: "main",
      costTier: "medium",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-noisy-worker.mjs")],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      capabilities: [],
      env: {
        MOCK_NOISE_BYTES: String(DEFAULT_CAPTURE_CHARS + 250_000),
        MOCK_TAIL_ERROR: "HTTP 402 balance exhausted: usage limit / quota",
        MOCK_EXIT_CODE: "1",
      },
    },
    cwd,
    prompt: "noop",
    timeoutMs: 20000,
    logDir,
  });
  assert.equal(cli.ok, false);
  assert.equal((cli.output || "").length < DEFAULT_CAPTURE_CHARS + 200, true);
  assert.match(cli.error ?? "", /HTTP 402 balance exhausted/);
  const diskStdout = fs.readFileSync(path.join(logDir, "stdout.log"), "utf8");
  assert.equal(diskStdout.length > DEFAULT_CAPTURE_CHARS, true);
  assert.match(diskStdout, /TAIL_MARKER_END/);

  const home = tempDir("fleet-home-");
  const repo = initGitRepo(tempDir("fleet-repo-"));
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  writeLocalFleet(home, {
    "noisy-cli": {
      id: "noisy-cli",
      name: "Noisy CLI",
      enabled: true,
      kind: "cli-json",
      command: process.execPath,
      args: [path.join(repoRoot, "fixtures", "mock-noisy-worker.mjs")],
      promptMode: "flag",
      promptFlag: "-p",
      concurrency: 1,
      env: {
        MOCK_NOISE_BYTES: String(DEFAULT_CAPTURE_CHARS + 250_000),
        MOCK_TAIL_ERROR: "HTTP 402 balance exhausted: usage limit / quota",
        MOCK_EXIT_CODE: "1",
      },
    },
    ...disableDefaults(),
  });
  const run = await dispatchManifest(
    {
      repo,
      baseBranch: "main",
      tasks: [
        {
          id: "noisy-quota",
          worker: "noisy-cli",
          prompt: "WRITE_FILE:src/noisy.txt",
          writeScope: ["src/**"],
          maxRevisions: 0,
        },
      ],
    },
    { home },
  );
  assert.equal(run.tasks[0].attempts?.length >= 1, true, JSON.stringify(run, null, 2));
  assert.match(String(run.tasks[0].error ?? ""), /402|quota/i);
  assert.doesNotMatch(String(run.tasks[0].error ?? ""), /Invalid string length|0x1fffffe8/);
  const logs = readTaskLogs(run.id, "noisy-quota", home);
  assert.equal((logs["stdout.log"] || "").length <= DEFAULT_CAPTURE_CHARS + 200, true);
  await cleanupRuns({ runId: run.id, home });
});

test("large untracked diffs and log files are read without RangeError", async () => {
  const repo = initGitRepo(tempDir("fleet-diff-"));
  const huge = path.join(repo, "blob.bin");
  fs.writeFileSync(huge, `${"Z".repeat(DIFF_CAPTURE_CHARS + 100_000)}\nTAIL_DIFF_MARKER\n`);
  const diff = await diffPatch(repo, "main");
  assert.equal(diff.length < DIFF_CAPTURE_CHARS + 200, true);
  assert.match(diff, /TAIL_DIFF_MARKER/);
  assert.match(diff, /truncated/);

  const logFile = path.join(tempDir("fleet-log-"), "stdout.log");
  fs.writeFileSync(logFile, `${"L".repeat(DEFAULT_CAPTURE_CHARS + 50_000)}\nTAIL_LOG_MARKER\n`);
  const boundedLog = readTextBounded(logFile);
  assert.equal(boundedLog.length < DEFAULT_CAPTURE_CHARS + 200, true);
  assert.match(boundedLog, /TAIL_LOG_MARKER/);
});
