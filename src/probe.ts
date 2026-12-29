import os from "node:os";
import { loadFleetConfig } from "./config.js";
import type { FleetConfig, MachineProbe, ProbeResult, WorkerConfig } from "./types.js";
import { nowIso, runCommand, which } from "./util.js";

type ProbeExtra = Partial<ProbeResult> & { template?: boolean };

async function probeBinary(
  id: string,
  name: string,
  command: string,
  versionArgs: string[],
  timeoutMs: number,
  extra: ProbeExtra = {},
): Promise<ProbeResult> {
  const resolvedPath = which(command);
  if (!command) {
    return {
      id,
      name,
      kind: extra.kind ?? "binary",
      enabled: extra.enabled ?? false,
      command,
      resolvedPath: null,
      version: null,
      status: extra.template ? "template" : "missing",
      detail: "未配置 command",
      concurrency: extra.concurrency ?? 0,
      costTier: extra.costTier ?? "medium",
      capabilities: extra.capabilities ?? [],
    };
  }
  if (!resolvedPath) {
    return {
      id,
      name,
      kind: extra.kind ?? "binary",
      enabled: extra.enabled ?? false,
      command,
      resolvedPath: null,
      version: null,
      status: extra.enabled === false ? (extra.template ? "template" : "disabled") : "missing",
      detail: `未找到可执行文件: ${command}`,
      concurrency: extra.concurrency ?? 0,
      costTier: extra.costTier ?? "medium",
      capabilities: extra.capabilities ?? [],
    };
  }
  const result = await runCommand(resolvedPath, versionArgs, { timeoutMs });
  const versionText = `${result.stdout}\n${result.stderr}`.trim().split("\n")[0] ?? "";
  const ok = !result.timedOut && (result.exitCode === 0 || Boolean(versionText));
  let status: ProbeResult["status"] = ok ? "ready" : "error";
  if (extra.enabled === false) status = extra.template ? "template" : "disabled";
  return {
    id,
    name,
    kind: extra.kind ?? "binary",
    enabled: extra.enabled ?? true,
    command,
    resolvedPath,
    version: versionText || null,
    status: extra.enabled === false ? status : ok ? "ready" : "error",
    detail: ok ? "ready" : result.timedOut ? "version probe timed out" : result.stderr.trim() || "probe failed",
    concurrency: extra.concurrency ?? 1,
    costTier: extra.costTier ?? "medium",
    capabilities: extra.capabilities ?? [],
  };
}

function workerExtra(worker: WorkerConfig): ProbeExtra {
  return {
    kind: worker.kind,
    enabled: worker.enabled,
    template: worker.template,
    concurrency: worker.concurrency,
    costTier: worker.costTier,
    capabilities: worker.capabilities,
  };
}

export async function probeMachine(config: FleetConfig = loadFleetConfig()): Promise<MachineProbe> {
  const git = await probeBinary("git", "Git", "git", ["--version"], config.timeouts.probeMs, {
    kind: "tool",
    enabled: true,
    capabilities: ["worktree"],
    costTier: "low",
  });
  const workers: ProbeResult[] = [];
  for (const worker of Object.values(config.workers)) {
    if (worker.kind === "mcp-external" || worker.kind === "mcp-research") {
      workers.push({
        id: worker.id,
        name: worker.name,
        kind: worker.kind,
        enabled: worker.enabled,
        command: worker.mcp ?? worker.command,
        resolvedPath: worker.mcpUrl ?? worker.url ?? null,
        version: worker.model ?? null,
        status: worker.enabled ? "external" : worker.template ? "template" : "disabled",
        detail: `MCP ${worker.mcp ?? worker.id} · ${(worker.tools ?? []).join(" / ") || "descriptor"}`,
        concurrency: worker.concurrency,
        costTier: worker.costTier,
        capabilities: worker.capabilities,
      });
      continue;
    }
    if (worker.kind === "bot-http") {
      let status: ProbeResult["status"] = worker.enabled ? "ready" : worker.template ? "template" : "disabled";
      let detail = worker.url ? `Bot HTTP ${worker.method ?? "POST"} ${worker.url}` : "未配置 url";
      if (worker.enabled && worker.url) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), config.timeouts.probeMs);
          const response = await fetch(worker.url, { method: "GET", signal: controller.signal });
          clearTimeout(timer);
          detail = `Bot HTTP ${response.status} ${worker.url}`;
        } catch (error) {
          status = "ready";
          detail = `Bot URL 已配置，探测未完成: ${error instanceof Error ? error.message : String(error)}`;
        }
      } else if (!worker.url) {
        status = worker.template ? "template" : "missing";
      }
      workers.push({
        id: worker.id,
        name: worker.name,
        kind: worker.kind,
        enabled: worker.enabled,
        command: worker.url ?? "",
        resolvedPath: worker.url ?? null,
        version: null,
        status,
        detail,
        concurrency: worker.concurrency,
        costTier: worker.costTier,
        capabilities: worker.capabilities,
      });
      continue;
    }
    workers.push(
      await probeBinary(
        worker.id,
        worker.name,
        worker.command,
        worker.versionArgs ?? ["--version"],
        config.timeouts.probeMs,
        workerExtra(worker),
      ),
    );
  }
  const research: ProbeResult[] = Object.values(config.research).map((item) => ({
    id: item.id,
    name: item.title,
    kind: item.kind,
    enabled: item.enabled,
    command: item.mcp,
    resolvedPath: null,
    version: item.model,
    status: item.enabled ? "external" : "disabled",
    detail: `通过 ${item.mcp} MCP 调用 ${item.tools.join(" / ")}，模型 ${item.model}`,
    concurrency: 1,
    costTier: item.costTier,
    capabilities: item.capabilities,
  }));
  return {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    git,
    workers,
    research,
    probedAt: nowIso(),
  };
}

export function formatProbe(probe: MachineProbe): string {
  const lines = [
    `ACP Fleet probe  ${probe.hostname}  ${probe.platform}/${probe.arch}  node ${probe.node}`,
    `git: ${probe.git.status}  ${probe.git.resolvedPath ?? "-"}  ${probe.git.version ?? ""}`,
    "",
    "Workers:",
  ];
  for (const worker of probe.workers) {
    lines.push(
      `  [${worker.status.padEnd(9)}] ${worker.id.padEnd(14)} ${worker.resolvedPath ?? worker.command}  ${worker.version ?? ""}`.trimEnd(),
    );
  }
  lines.push("", "Research tier:");
  for (const item of probe.research) {
    lines.push(`  [${item.status.padEnd(9)}] ${item.id.padEnd(14)} ${item.detail}`);
  }
  return lines.join("\n");
}
