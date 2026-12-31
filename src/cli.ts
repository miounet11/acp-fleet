#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { cleanupRuns } from "./cleanup.js";
import { reconcileStaleRuns } from "./reconcile.js";
import { collectRun } from "./collect.js";
import { loadFleetConfig } from "./config.js";
import { dispatchManifest, loadManifest, normalizeManifest, resumeRun } from "./dispatch.js";
import { initFleet } from "./init.js";
import { formatSetup, runSetup } from "./setup.js";
import { mcpConfigSnippet, startMcpServer } from "./mcp.js";
import { formatProbe, probeMachine } from "./probe.js";
import { listRuns, loadRun, readTaskLogs } from "./runs.js";
import { serviceInstall, serviceStatus, serviceUninstall } from "./service.js";
import { installSkill, skillStatus } from "./skill.js";
import { syncFleet } from "./sync.js";
import { maybeAutoOpenDashboard } from "./auto-open.js";
import { domainInstall, domainStatus, domainUninstall, openBrowser, resolveOpenUrl } from "./domain.js";
import { startProxy } from "./proxy.js";
import { startUi } from "./ui/server.js";

interface Args {
  _: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const _: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) flags[key] = true;
      else {
        flags[key] = next;
        i += 1;
      }
    } else if (token.startsWith("-") && token !== "-") {
      flags[token.slice(1)] = true;
    } else {
      _.push(token);
    }
  }
  return { _, flags };
}

function flagString(flags: Args["flags"], key: string): string | undefined {
  const value = flags[key];
  return typeof value === "string" ? value : undefined;
}

function print(value: unknown, asJson = false): void {
  if (asJson || typeof value !== "string") {
    process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${value}\n`);
}

function help(): string {
  return `ACP Fleet — 多机 ACP 编排器

用法:
  acp-fleet init [--force]
  acp-fleet setup [--all] [--with clavue,geminidock,mcp-hosts] [--dry-run] [--json]
  acp-fleet probe [--json]
  acp-fleet dispatch --manifest task.yaml
  acp-fleet dispatch --repo . --prompt "..." --write-scope "src/**" [--worker grok-cli] [--verify "npm test"] [--base main]
  acp-fleet resume <runId> [--json]
  acp-fleet status [runId] [--json]
  acp-fleet logs <runId> [--task id]
  acp-fleet collect <runId> [--merge] [--json]
  acp-fleet cleanup [--run id] [--all-finished] [--older-than-hours 24]
  acp-fleet mcp [--print-config]
  acp-fleet ui [--port 4310] [--host 127.0.0.1] [--no-open]
  acp-fleet open
  acp-fleet proxy [--host 127.0.0.1] [--port 80] [--hostname clavue]
  acp-fleet domain install|status|uninstall [--hostname clavue] [--dry-run]
  acp-fleet service install|status|uninstall [--no-open]
  acp-fleet install-skill [--target DIR] [--copy]
  acp-fleet sync
  acp-fleet workers [--json]
`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] ?? "help";
  const asJson = Boolean(args.flags.json);

  if (command === "help" || args.flags.help) {
    print(help());
    return;
  }

  if (command === "init") {
    print(initFleet({ force: Boolean(args.flags.force) }), true);
    return;
  }

  if (command === "setup") {
    initFleet();
    const result = await runSetup({
      all: Boolean(args.flags.all),
      with: flagString(args.flags, "with"),
      dryRun: Boolean(args.flags["dry-run"]),
    });
    print(asJson ? result : formatSetup(result), asJson);
    if (result.steps.some((step) => !step.ok)) process.exitCode = 1;
    return;
  }

  if (command === "probe") {
    initFleet();
    const probe = await probeMachine();
    print(asJson ? probe : formatProbe(probe), asJson);
    return;
  }

  if (command === "workers") {
    initFleet();
    const config = loadFleetConfig();
    print(asJson ? config.workers : Object.values(config.workers).map((worker) => `${worker.enabled ? "on " : "off"} ${worker.id} ${worker.kind} ${worker.command}`).join("\n"), asJson);
    return;
  }

  if (command === "dispatch") {
    initFleet();
    let manifest;
    const manifestFile = flagString(args.flags, "manifest");
    if (manifestFile) manifest = loadManifest(path.resolve(manifestFile));
    else {
      const writeScope = flagString(args.flags, "write-scope") ?? flagString(args.flags, "writeScope");
      manifest = normalizeManifest({
        repo: flagString(args.flags, "repo") ?? process.cwd(),
        baseBranch: flagString(args.flags, "base"),
        tasks: [
          {
            id: flagString(args.flags, "id") ?? "task-1",
            worker: flagString(args.flags, "worker"),
            prompt: flagString(args.flags, "prompt"),
            writeScope: writeScope ? writeScope.split(",").map((item) => item.trim()) : [],
            verify: flagString(args.flags, "verify") ? [flagString(args.flags, "verify")] : [],
            maxRevisions: flagString(args.flags, "max-revisions")
              ? Number(flagString(args.flags, "max-revisions"))
              : undefined,
            fallbackWorkerId: flagString(args.flags, "fallback"),
          },
        ],
      });
    }
    const run = await dispatchManifest(manifest);
    print(asJson ? run : `run ${run.id}  ${run.status}\n${run.tasks.map((task) => `  ${task.id} ${task.status} ${task.branch}`).join("\n")}`, asJson);
    if (run.status !== "succeeded") process.exitCode = 1;
    return;
  }

  if (command === "resume") {
    initFleet();
    reconcileStaleRuns();
    const runId = args._[1];
    if (!runId) throw new Error("需要 runId");
    const run = await resumeRun(runId);
    print(asJson ? run : `run ${run.id}  ${run.status}\n${run.tasks.map((task) => `  ${task.id} ${task.status} revisions=${task.revisionCount ?? 0}`).join("\n")}`, asJson);
    if (run.status !== "succeeded") process.exitCode = 1;
    return;
  }

  if (command === "status") {
    initFleet();
    reconcileStaleRuns();
    const runId = args._[1];
    if (runId) print(loadRun(runId), true);
    else print(asJson ? listRuns() : listRuns().map((run) => `${run.id}  ${run.status}  ${run.repo}`).join("\n") || "暂无运行记录", asJson);
    return;
  }

  if (command === "logs") {
    const runId = args._[1];
    if (!runId) throw new Error("需要 runId");
    const run = loadRun(runId);
    const taskId = flagString(args.flags, "task");
    const tasks = taskId ? run.tasks.filter((task) => task.id === taskId) : run.tasks;
    for (const task of tasks) {
      print(`== ${task.id} ${task.status} ==`);
      const logs = readTaskLogs(runId, task.id);
      for (const [name, content] of Object.entries(logs)) {
        print(`-- ${name} --`);
        print(content);
      }
    }
    return;
  }

  if (command === "collect") {
    const runId = args._[1];
    if (!runId) throw new Error("需要 runId");
    const collected = await collectRun(runId, { merge: Boolean(args.flags.merge) });
    print(asJson ? collected : collected.tasks.map((task) => `${task.id} verified=${task.verified} merged=${task.merged}\n${task.diff}`).join("\n\n"), asJson);
    return;
  }

  if (command === "cleanup") {
    const runId = flagString(args.flags, "run") ?? args._[1];
    const allFinished = Boolean(args.flags["all-finished"]);
    const olderThanHours = flagString(args.flags, "older-than-hours");
    const result = await cleanupRuns({
      runId,
      allFinished: allFinished || Boolean(runId),
      olderThanHours: olderThanHours ? Number(olderThanHours) : allFinished || runId ? undefined : 24,
    });
    print(result, true);
    return;
  }

  if (command === "mcp") {
    if (args.flags["print-config"]) {
      print(mcpConfigSnippet());
      return;
    }
    await startMcpServer();
    return;
  }

  if (command === "ui") {
    const started = await startUi({
      host: flagString(args.flags, "host"),
      port: flagString(args.flags, "port") ? Number(flagString(args.flags, "port")) : undefined,
    });
    print(`ACP Fleet dashboard: ${started.url}`);
    if (started.shifted) {
      print(`端口 ${started.requestedPort} 已被占用，已自动改用 ${started.port}`);
    }
    await maybeAutoOpenDashboard({
      noOpen: Boolean(args.flags["no-open"]),
      requireTty: true,
      waitMs: 1500,
    });
    return;
  }

  if (command === "open") {
    const resolved = resolveOpenUrl();
    print(resolved.url);
    openBrowser(resolved.url);
    return;
  }

  if (command === "proxy") {
    try {
      const started = await startProxy({
        host: flagString(args.flags, "host"),
        port: flagString(args.flags, "port") ? Number(flagString(args.flags, "port")) : undefined,
        hostname: flagString(args.flags, "hostname"),
      });
      print(`ACP Fleet proxy: ${started.url} -> ui-runtime.json`);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES") {
        print("监听 80 端口需要 root。请运行: sudo acp-fleet domain install");
        process.exitCode = 1;
        return;
      }
      throw error;
    }
    return;
  }

  if (command === "domain") {
    const action = args._[1] ?? "status";
    const options = {
      hostname: flagString(args.flags, "hostname"),
      dryRun: Boolean(args.flags["dry-run"]),
    };
    if (action === "install") {
      const result = await domainInstall(options);
      print(result, true);
      if (result.needsRoot) print(String(result.message ?? result.command));
      if (result.snippet) print(String(result.snippet));
      return;
    }
    if (action === "uninstall") {
      const result = await domainUninstall(options);
      print(result, true);
      if ("needsRoot" in result && result.needsRoot) print(String(result.message));
      return;
    }
    print(await domainStatus(options), true);
    return;
  }

  if (command === "service") {
    const action = args._[1] ?? "status";
    if (action === "install") print(await serviceInstall({ noOpen: Boolean(args.flags["no-open"]) }), true);
    else if (action === "uninstall") print(await serviceUninstall(), true);
    else print(await serviceStatus(), true);
    return;
  }

  if (command === "install-skill") {
    print(
      installSkill({
        target: flagString(args.flags, "target"),
        copy: Boolean(args.flags.copy),
      }),
      true,
    );
    return;
  }

  if (command === "skill-status") {
    print(skillStatus(), true);
    return;
  }

  if (command === "sync") {
    print(await syncFleet(), true);
    return;
  }

  if (command === "version") {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    print(pkg.version);
    return;
  }

  throw new Error(`未知命令: ${command}\n\n${help()}`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
