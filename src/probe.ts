import fs from "node:fs";
import os from "node:os";
import { detectAgentAliasCollisions, inspectBinary, isExternalVolumePath } from "./binaries.js";
import { loadFleetConfig } from "./config.js";
import { activeCooldown } from "./cooldown.js";
import { inspectHosts } from "./hosts.js";
import type { FleetConfig, MachineProbe, MatrixToolStatus, ProbeResult, WorkerConfig } from "./types.js";
import { nowIso, runCommand } from "./util.js";

type ProbeExtra = Partial<ProbeResult> & { template?: boolean };

async function probeBinary(
  id: string,
  name: string,
  command: string,
  versionArgs: string[],
  timeoutMs: number,
  extra: ProbeExtra = {},
): Promise<ProbeResult> {
  const inspected = command ? await inspectBinary(command, { probeVersion: false }) : null;
  const resolvedPath = inspected?.preferred ?? null;
  const warnings = [...(inspected?.warnings ?? [])];
  if (resolvedPath && isExternalVolumePath(resolvedPath)) {
    warnings.push(`${command} 解析到外部卷路径: ${resolvedPath}`);
  }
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
      warnings,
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
      warnings,
    };
  }
  const result = await runCommand(resolvedPath, versionArgs, { timeoutMs });
  const versionText = `${result.stdout}\n${result.stderr}`.trim().split("\n")[0] ?? "";
  const ok = !result.timedOut && (result.exitCode === 0 || Boolean(versionText));
  let status: ProbeResult["status"] = ok ? "ready" : "error";
  if (extra.enabled === false) status = extra.template ? "template" : "disabled";
  const detailParts = [ok ? "ready" : result.timedOut ? "version probe timed out" : result.stderr.trim() || "probe failed"];
  if (warnings.length) detailParts.push(warnings.join(" | "));
  return {
    id,
    name,
    kind: extra.kind ?? "binary",
    enabled: extra.enabled ?? true,
    command,
    resolvedPath,
    version: versionText || null,
    status: extra.enabled === false ? status : ok ? "ready" : "error",
    detail: detailParts.join(" · "),
    concurrency: extra.concurrency ?? 1,
    costTier: extra.costTier ?? "medium",
    capabilities: extra.capabilities ?? [],
    warnings,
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

async function probeMatrixTool(
  id: string,
  name: string,
  command: string,
  options: { optional?: boolean; macOnly?: boolean } = {},
): Promise<MatrixToolStatus> {
  if (options.macOnly && process.platform !== "darwin") {
    return {
      id,
      name,
      command,
      resolvedPath: null,
      version: null,
      status: "skipped",
      detail: "仅 macOS 可用",
      warnings: [],
    };
  }
  if (id === "muse") {
    const app = "/Applications/Muse.app";
    const present = fs.existsSync(app);
    return {
      id,
      name,
      command: app,
      resolvedPath: present ? app : null,
      version: null,
      status: present ? "ready" : options.optional ? "template" : "missing",
      detail: present ? "检测到 Muse.app" : "未安装 Muse.app，可通过 Grok Bot / 桌面桥接模板接入",
      warnings: [],
    };
  }
  if (id === "grok-bot") {
    const url = process.env.GROK_BOT_WEBHOOK || "";
    return {
      id,
      name,
      command: "bot-http",
      resolvedPath: url || null,
      version: null,
      status: url ? "ready" : "template",
      detail: url ? `Grok Bot webhook ${url}` : "待配置 GROK_BOT_WEBHOOK 或 fleet.local.yaml 中的 grok-bot.url",
      warnings: [],
    };
  }
  const inspected = await inspectBinary(command, { probeVersion: true });
  if (!inspected.preferred) {
    return {
      id,
      name,
      command,
      resolvedPath: null,
      version: null,
      status: options.optional ? "template" : "missing",
      detail: `未找到 ${command}`,
      warnings: inspected.warnings,
    };
  }
  return {
    id,
    name,
    command,
    resolvedPath: inspected.preferred,
    version: inspected.hits.find((item) => item.path === inspected.preferred)?.version ?? null,
    status: "ready",
    detail: inspected.warnings[0] ?? "ready",
    warnings: inspected.warnings,
  };
}

function applyCooldown(result: ProbeResult, home?: string): ProbeResult {
  const cooldown = activeCooldown(result.id, home);
  if (!cooldown) return result;
  return {
    ...result,
    status: "cooldown",
    cooldownUntil: cooldown.until,
    cooldownReason: cooldown.reason,
    detail: `cooldown until ${cooldown.until} · ${cooldown.reason}`,
  };
}

export async function probeMachine(config: FleetConfig = loadFleetConfig(), home?: string): Promise<MachineProbe> {
  const git = await probeBinary("git", "Git", "git", ["--version"], config.timeouts.probeMs, {
    kind: "tool",
    enabled: true,
    capabilities: ["worktree"],
    costTier: "low",
  });
  const workers: ProbeResult[] = [];
  for (const worker of Object.values(config.workers)) {
    if (worker.kind === "mcp-external" || worker.kind === "mcp-research") {
      workers.push(
        applyCooldown(
          {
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
          },
          home,
        ),
      );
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
      workers.push(
        applyCooldown(
          {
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
          },
          home,
        ),
      );
      continue;
    }
    workers.push(
      applyCooldown(
        await probeBinary(
          worker.id,
          worker.name,
          worker.command,
          worker.versionArgs ?? ["--version"],
          config.timeouts.probeMs,
          workerExtra(worker),
        ),
        home,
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

  const matrix = await Promise.all([
    probeMatrixTool("clavue-go", "clavue-go", "clavue-go"),
    probeMatrixTool("geminidock", "geminidock", "geminidock", { macOnly: true, optional: true }),
    probeMatrixTool("grok", "grok", "grok"),
    probeMatrixTool("cursor-agent", "cursor-agent", "cursor-agent"),
    probeMatrixTool("claude", "claude", "claude"),
    probeMatrixTool("codex", "codex", "codex"),
    probeMatrixTool("grok-bot", "Grok Bot", "bot-http", { optional: true }),
    probeMatrixTool("muse", "Muse", "muse", { optional: true, macOnly: true }),
  ]);
  const hosts = inspectHosts();
  const warnings = [
    ...(await detectAgentAliasCollisions()),
    ...matrix.flatMap((item) => item.warnings),
    ...workers.flatMap((item) => item.warnings ?? []),
  ];
  const uniqueWarnings = [...new Set(warnings)];

  return {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    git,
    workers,
    research,
    matrix,
    hosts,
    warnings: uniqueWarnings,
    probedAt: nowIso(),
  };
}

export function formatProbe(probe: MachineProbe): string {
  const lines = [
    `ACP Fleet probe  ${probe.hostname}  ${probe.platform}/${probe.arch}  node ${probe.node}`,
    `git: ${probe.git.status}  ${probe.git.resolvedPath ?? "-"}  ${probe.git.version ?? ""}`,
    "",
    "Matrix:",
  ];
  for (const item of probe.matrix ?? []) {
    lines.push(
      `  [${item.status.padEnd(9)}] ${item.id.padEnd(14)} ${item.resolvedPath ?? item.command}  ${item.version ?? ""}`.trimEnd(),
    );
    for (const warning of item.warnings) lines.push(`    ! ${warning}`);
  }
  lines.push("", "Workers:");
  for (const worker of probe.workers) {
    lines.push(
      `  [${worker.status.padEnd(9)}] ${worker.id.padEnd(14)} ${worker.resolvedPath ?? worker.command}  ${worker.version ?? ""}${worker.cooldownUntil ? `  cooldown until ${worker.cooldownUntil}` : ""}`.trimEnd(),
    );
  }
  lines.push("", "Research tier:");
  for (const item of probe.research) {
    lines.push(`  [${item.status.padEnd(9)}] ${item.id.padEnd(14)} ${item.detail}`);
  }
  lines.push("", "MCP hosts:");
  for (const host of probe.hosts ?? []) {
    lines.push(
      `  ${host.name.padEnd(12)} acp-fleet=${host.acpFleet ? "yes" : "no "}  gemini-app=${host.geminiApp ? "yes" : "no "}  ${host.configPath}`,
    );
  }
  if ((probe.warnings ?? []).length) {
    lines.push("", "Warnings:");
    for (const warning of probe.warnings) lines.push(`  ! ${warning}`);
  }
  return lines.join("\n");
}