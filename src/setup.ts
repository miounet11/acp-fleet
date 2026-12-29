import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostHome } from "./hosts.js";
import { wireMcpHosts, type McpWireChange } from "./mcp-hosts.js";
import { runCommand } from "./util.js";

export type SetupTarget = "clavue" | "geminidock" | "mcp-hosts";

export interface SetupStepResult {
  target: SetupTarget;
  ok: boolean;
  skipped?: boolean;
  dryRun: boolean;
  message: string;
  commands?: string[];
  changes?: McpWireChange[];
}

export interface SetupResult {
  dryRun: boolean;
  targets: SetupTarget[];
  steps: SetupStepResult[];
}

const CLAVUE_INSTALL = "https://raw.githubusercontent.com/mycode699/clavue-public/main/install.sh";
const GEMINIDOCK_REPO = "https://github.com/miounet11/geminidock.git";

export function parseSetupTargets(input: { all?: boolean; with?: string }): SetupTarget[] {
  if (input.all || !input.with) return ["clavue", "geminidock", "mcp-hosts"];
  const allowed = new Set<SetupTarget>(["clavue", "geminidock", "mcp-hosts"]);
  const targets = input.with
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean) as SetupTarget[];
  for (const target of targets) {
    if (!allowed.has(target)) throw new Error(`未知 setup 目标: ${target}`);
  }
  if (targets.length === 0) throw new Error("--with 不能为空");
  return targets;
}

async function runShell(command: string, dryRun: boolean, cwd?: string): Promise<{ ok: boolean; output: string }> {
  if (dryRun) return { ok: true, output: `[dry-run] ${command}` };
  const result = await runCommand("bash", ["-lc", command], { cwd, timeoutMs: 300000 });
  return {
    ok: result.exitCode === 0 && !result.timedOut,
    output: `${result.stdout}\n${result.stderr}`.trim(),
  };
}

async function setupClavue(dryRun: boolean): Promise<SetupStepResult> {
  const command = `curl -fsSL ${CLAVUE_INSTALL} | bash`;
  const result = await runShell(command, dryRun);
  return {
    target: "clavue",
    ok: result.ok,
    dryRun,
    message: result.ok
      ? dryRun
        ? `将安装/更新 clavue-go 到 ~/.clavue/bin/clavue-go`
        : "clavue-go 安装/更新完成"
      : result.output || "clavue 安装失败",
    commands: [command],
  };
}

function geminidockDir(home: string): string {
  return process.env.GEMINIDOCK_DIR || path.join(home, "src", "geminidock");
}

async function setupGeminidock(dryRun: boolean, home: string): Promise<SetupStepResult> {
  const platform = process.env.ACP_FLEET_SETUP_PLATFORM || process.platform;
  const arch = process.env.ACP_FLEET_SETUP_ARCH || process.arch;
  if (platform !== "darwin" || arch !== "arm64") {
    return {
      target: "geminidock",
      ok: true,
      skipped: true,
      dryRun,
      message: `跳过 geminidock：仅支持 macOS Apple Silicon，当前为 ${platform}/${arch}`,
    };
  }
  const dir = geminidockDir(home);
  const commands = [
    fs.existsSync(path.join(dir, ".git"))
      ? `git -C ${dir} pull --ff-only`
      : `git clone ${GEMINIDOCK_REPO} ${dir}`,
    `cd ${dir} && bash install.sh --add-path`,
    `cd ${dir} && bash scripts/setup-agent.sh --agent all`,
  ];
  if (dryRun) {
    return {
      target: "geminidock",
      ok: true,
      dryRun,
      message: `将安装 geminidock 到 ${dir}，并提醒检查 macOS 辅助功能权限`,
      commands,
    };
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  for (const command of commands) {
    const result = await runShell(command, false);
    if (!result.ok) {
      return { target: "geminidock", ok: false, dryRun, message: result.output || `${command} 失败`, commands };
    }
  }
  return {
    target: "geminidock",
    ok: true,
    dryRun,
    message:
      "geminidock 已安装并接入宿主。若 ax_helper.swift 被重新编译，请到「系统设置 → 隐私与安全性 → 辅助功能」重新勾选 gemini-ax-helper 与宿主应用。",
    commands,
  };
}

function setupMcpHosts(dryRun: boolean, home: string): SetupStepResult {
  const changes = wireMcpHosts({ home, dryRun, all: true });
  return {
    target: "mcp-hosts",
    ok: true,
    dryRun,
    message: dryRun
      ? `将向 6 个宿主写入 acp-fleet MCP（预览 ${changes.length} 项）`
      : `已接线 acp-fleet MCP：${changes.filter((item) => item.action !== "skip" && item.action !== "unchanged").length} 项更新`,
    changes,
    commands: changes.map((item) => `${item.action} ${item.configPath}${item.backupPath ? ` backup=${item.backupPath}` : ""}`),
  };
}

export async function runSetup(options: {
  all?: boolean;
  with?: string;
  dryRun?: boolean;
  home?: string;
} = {}): Promise<SetupResult> {
  const dryRun = Boolean(options.dryRun);
  const home = options.home ?? hostHome();
  const targets = parseSetupTargets({ all: options.all, with: options.with });
  const steps: SetupStepResult[] = [];
  for (const target of targets) {
    if (target === "clavue") steps.push(await setupClavue(dryRun));
    else if (target === "geminidock") steps.push(await setupGeminidock(dryRun, home === hostHome() ? os.homedir() : home));
    else steps.push(setupMcpHosts(dryRun, home));
  }
  return { dryRun, targets, steps };
}

export function formatSetup(result: SetupResult): string {
  const lines = [`ACP Fleet setup${result.dryRun ? " (dry-run)" : ""}`];
  for (const step of result.steps) {
    lines.push(`- [${step.ok ? (step.skipped ? "skip" : "ok") : "fail"}] ${step.target}: ${step.message}`);
    for (const command of step.commands ?? []) lines.push(`    ${command}`);
  }
  return lines.join("\n");
}
