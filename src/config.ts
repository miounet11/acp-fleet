import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { defaultConfigPath, fleetPaths } from "./paths.js";
import { nodeCategory } from "./nodes/category.js";
import type { FleetConfig, WorkerConfig } from "./types.js";
import { deepMerge, ensureDir, isPlainObject, readText, writeText } from "./util.js";

const LOCAL_TEMPLATE = `# 机器本地覆盖。git pull / acp-fleet sync 不会改写此文件。
# 只写需要覆盖的字段，例如：
# workers:
#   grok-acp:
#     command: /Users/lu/.grok/bin/grok
#     concurrency: 3
#   grok-cli:
#     command: /Users/lu/.grok/bin/grok
# concurrency:
#   default: 4
`;

export function parseYamlFile(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const parsed = YAML.parse(readText(file));
  if (parsed == null) return {};
  if (!isPlainObject(parsed)) {
    throw new Error(`YAML root must be a mapping: ${file}`);
  }
  return parsed;
}

export function loadDefaultConfig(): FleetConfig {
  return normalizeConfig(parseYamlFile(defaultConfigPath()) as unknown as FleetConfig);
}

export function loadFleetConfig(home?: string): FleetConfig {
  const paths = fleetPaths(home);
  const defaults = parseYamlFile(defaultConfigPath());
  const shared = parseYamlFile(paths.fleetYaml);
  const local = parseYamlFile(paths.fleetLocalYaml);
  const merged = deepMerge(deepMerge(defaults, shared), local);
  return normalizeConfig(merged as unknown as FleetConfig);
}

export function normalizeConfig(input: FleetConfig): FleetConfig {
  const workers: Record<string, WorkerConfig> = {};
  for (const [id, worker] of Object.entries(input.workers ?? {})) {
    workers[id] = {
      ...worker,
      id: worker.id || id,
      name: worker.name || id,
      enabled: Boolean(worker.enabled),
      kind: worker.kind || "acp-stdio",
      category: worker.category ?? nodeCategory(worker.kind || "acp-stdio"),
      tier: worker.tier || "coding",
      costTier: worker.costTier || "medium",
      command: worker.command ?? "",
      args: Array.isArray(worker.args) ? worker.args.map(String) : [],
      concurrency: Number(worker.concurrency ?? input.concurrency?.default ?? 1),
      capabilities: Array.isArray(worker.capabilities) ? worker.capabilities.map(String) : [],
      versionArgs: worker.versionArgs ?? ["--version"],
    };
  }
  return {
    version: Number(input.version ?? 3),
    homeHint: input.homeHint,
    concurrency: {
      default: Number(input.concurrency?.default ?? 3),
      max: Number(input.concurrency?.max ?? 8),
    },
    timeouts: {
      probeMs: Number(input.timeouts?.probeMs ?? 8000),
      taskMs: Number(input.timeouts?.taskMs ?? 1_800_000),
      verifyMs: Number(input.timeouts?.verifyMs ?? 600_000),
      killGraceMs: Number(input.timeouts?.killGraceMs ?? 4000),
    },
    ui: {
      host: input.ui?.host ?? "127.0.0.1",
      port: Number(input.ui?.port ?? 4310),
    },
    cooldown: {
      shareProviderGroup: input.cooldown?.shareProviderGroup !== false,
      durationMs: Number(input.cooldown?.durationMs ?? 15 * 60 * 1000),
    },
    routing: {
      research: input.routing?.research ?? ["gappne", "gappcar", "gapphy"],
      coding: input.routing?.coding ?? Object.keys(workers),
      orchestrator: input.routing?.orchestrator ?? "agy",
    },
    research: input.research ?? {},
    orchestrator: input.orchestrator,
    workers,
  };
}

export function writeLocalOverride(patch: Record<string, unknown>, home?: string): FleetConfig {
  const paths = fleetPaths(home);
  ensureDir(paths.home);
  const current = parseYamlFile(paths.fleetLocalYaml);
  const next = deepMerge(current, patch);
  writeText(paths.fleetLocalYaml, `${YAML.stringify(next)}\n`);
  return loadFleetConfig(home);
}

export function upsertLocalWorker(worker: Partial<WorkerConfig> & { id: string }, home?: string): FleetConfig {
  return writeLocalOverride(
    {
      workers: {
        [worker.id]: worker,
      },
    },
    home,
  );
}

export function ensureRuntimeConfig(options: { force?: boolean; home?: string } = {}): {
  created: string[];
  home: string;
} {
  const paths = fleetPaths(options.home);
  ensureDir(paths.home);
  ensureDir(paths.runsDir);
  ensureDir(paths.worktreesDir);
  ensureDir(paths.logsDir);
  const created: string[] = [];
  if (options.force || !fs.existsSync(paths.fleetYaml)) {
    fs.copyFileSync(defaultConfigPath(), paths.fleetYaml);
    created.push(paths.fleetYaml);
  }
  if (!fs.existsSync(paths.fleetLocalYaml)) {
    writeText(paths.fleetLocalYaml, LOCAL_TEMPLATE);
    created.push(paths.fleetLocalYaml);
  }
  return { created, home: paths.home };
}

export function refreshSharedConfig(home?: string): void {
  const paths = fleetPaths(home);
  ensureDir(paths.home);
  fs.copyFileSync(defaultConfigPath(), paths.fleetYaml);
}

export function listCodingWorkers(config: FleetConfig, onlyEnabled = false): WorkerConfig[] {
  return Object.values(config.workers).filter((worker) => (onlyEnabled ? worker.enabled : true));
}

function workerRunnable(worker: WorkerConfig | undefined): worker is WorkerConfig {
  if (!worker?.enabled) return false;
  if (worker.kind === "bot-http") return Boolean(worker.url);
  if (worker.kind === "mcp-external" || worker.kind === "mcp-research") {
    return Boolean(worker.command || worker.mcpUrl || worker.url || worker.mcp);
  }
  return Boolean(worker.command);
}

export function resolveWorker(config: FleetConfig, workerId?: string): WorkerConfig {
  if (workerId) {
    const worker = config.workers[workerId];
    if (!worker) throw new Error(`未知 worker: ${workerId}`);
    if (!worker.enabled) throw new Error(`worker 未启用: ${workerId}`);
    return worker;
  }
  for (const id of config.routing.coding) {
    const worker = config.workers[id];
    if (workerRunnable(worker)) return worker;
  }
  const fallback = Object.values(config.workers).find((worker) => workerRunnable(worker));
  if (!fallback) throw new Error("没有可用的已启用 ACP worker");
  return fallback;
}

export function configFileSummary(home?: string) {
  const paths = fleetPaths(home);
  return {
    home: paths.home,
    defaultConfig: defaultConfigPath(),
    fleetYaml: paths.fleetYaml,
    fleetLocalYaml: paths.fleetLocalYaml,
    fleetYamlExists: fs.existsSync(paths.fleetYaml),
    fleetLocalYamlExists: fs.existsSync(paths.fleetLocalYaml),
    localBytes: fs.existsSync(paths.fleetLocalYaml) ? fs.statSync(paths.fleetLocalYaml).size : 0,
    localMtime: fs.existsSync(paths.fleetLocalYaml)
      ? fs.statSync(paths.fleetLocalYaml).mtime.toISOString()
      : null,
  };
}

export function readLocalRaw(home?: string): string {
  const file = fleetPaths(home).fleetLocalYaml;
  return fs.existsSync(file) ? readText(file) : "";
}

export function writeLocalRaw(content: string, home?: string): void {
  const file = fleetPaths(home).fleetLocalYaml;
  YAML.parse(content);
  writeText(file, content.endsWith("\n") ? content : `${content}\n`);
}

export function relativeToHome(file: string, home?: string): string {
  return path.relative(fleetPaths(home).home, file);
}
