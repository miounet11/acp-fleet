import fs from "node:fs";
import path from "node:path";
import { HOSTS, hostConfigPath, hostDetected, hostHome, type HostSpec } from "./hosts.js";
import { ensureDir, nowIso } from "./util.js";

export interface McpWireChange {
  host: string;
  configPath: string;
  backupPath: string | null;
  action: "create" | "update" | "unchanged" | "skip";
  preview: string;
}

const ACP_FLEET_JSON = {
  command: "acp-fleet",
  args: ["mcp"],
};

function backupFile(file: string, dryRun: boolean): string | null {
  if (!fs.existsSync(file)) return null;
  const stamp = nowIso().replace(/[:.]/g, "-");
  const backupPath = `${file}.bak-${stamp}`;
  if (!dryRun) fs.copyFileSync(file, backupPath);
  return backupPath;
}

function readJsonConfig(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`MCP 配置不是 JSON 对象: ${file}`);
  }
  return parsed as Record<string, unknown>;
}

function wireJson(host: HostSpec, file: string, dryRun: boolean): McpWireChange {
  const current = readJsonConfig(file);
  const servers =
    current.mcpServers && typeof current.mcpServers === "object" && !Array.isArray(current.mcpServers)
      ? { ...(current.mcpServers as Record<string, unknown>) }
      : {};
  const existing = servers["acp-fleet"];
  const nextServer = { ...(typeof existing === "object" && existing ? (existing as Record<string, unknown>) : {}), ...ACP_FLEET_JSON };
  const unchanged = JSON.stringify(existing) === JSON.stringify(nextServer);
  const next = { ...current, mcpServers: { ...servers, "acp-fleet": nextServer } };
  const preview = `${JSON.stringify(next, null, 2)}\n`;
  if (unchanged && fs.existsSync(file)) {
    return { host: host.id, configPath: file, backupPath: null, action: "unchanged", preview };
  }
  const existed = fs.existsSync(file);
  const backupPath = backupFile(file, dryRun);
  if (!dryRun) {
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, preview, "utf8");
  }
  return {
    host: host.id,
    configPath: file,
    backupPath,
    action: existed ? "update" : "create",
    preview,
  };
}

function tomlBlock(): string {
  return ['[mcp_servers.acp-fleet]', 'command = "acp-fleet"', 'args = ["mcp"]', "enabled = true", ""].join("\n");
}

function stripTomlServer(text: string, server: string): string {
  const escaped = server.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:^|\\n)\\[mcp_servers\\.${escaped}(?:\\.[^\\]]+)?\\][\\s\\S]*?(?=\\n\\[|$)`, "g");
  return text.replace(pattern, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function wireToml(host: HostSpec, file: string, dryRun: boolean): McpWireChange {
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const stripped = stripTomlServer(current, "acp-fleet");
  const next = `${stripped ? `${stripped}\n\n` : ""}${tomlBlock()}`;
  const unchanged = current.trim() === next.trim();
  if (unchanged && fs.existsSync(file)) {
    return { host: host.id, configPath: file, backupPath: null, action: "unchanged", preview: next };
  }
  const backupPath = backupFile(file, dryRun);
  if (!dryRun) {
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, next.endsWith("\n") ? next : `${next}\n`, "utf8");
  }
  return {
    host: host.id,
    configPath: file,
    backupPath,
    action: backupPath ? "update" : "create",
    preview: next,
  };
}

export function wireMcpHosts(options: { home?: string; dryRun?: boolean; all?: boolean } = {}): McpWireChange[] {
  const home = options.home ?? hostHome();
  const dryRun = Boolean(options.dryRun);
  const changes: McpWireChange[] = [];
  for (const host of HOSTS) {
    const detected = hostDetected(host, home);
    if (!options.all && !detected) {
      changes.push({
        host: host.id,
        configPath: hostConfigPath(host, home),
        backupPath: null,
        action: "skip",
        preview: `${host.name} 未检测到，跳过`,
      });
      continue;
    }
    const file = hostConfigPath(host, home);
    changes.push(host.format === "json" ? wireJson(host, file, dryRun) : wireToml(host, file, dryRun));
  }
  return changes;
}
