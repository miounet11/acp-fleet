import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { which } from "./util.js";

export type HostId = "antigravity" | "cursor" | "claude" | "codex" | "clavue" | "grok";
export type HostFormat = "json" | "toml";

export interface HostSpec {
  id: HostId;
  name: string;
  format: HostFormat;
  relativePath: string;
  detectDirs: string[];
  detectBins: string[];
}

export interface HostMcpStatus {
  id: HostId;
  name: string;
  configPath: string;
  detected: boolean;
  exists: boolean;
  acpFleet: boolean;
  geminiApp: boolean;
}

export const HOSTS: HostSpec[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    format: "json",
    relativePath: path.join(".gemini", "config", "mcp_config.json"),
    detectDirs: [path.join(".gemini", "config"), ".gemini"],
    detectBins: [],
  },
  {
    id: "cursor",
    name: "Cursor",
    format: "json",
    relativePath: path.join(".cursor", "mcp.json"),
    detectDirs: [".cursor"],
    detectBins: ["cursor-agent"],
  },
  {
    id: "claude",
    name: "Claude Code",
    format: "json",
    relativePath: ".claude.json",
    detectDirs: [".claude"],
    detectBins: ["claude"],
  },
  {
    id: "codex",
    name: "Codex",
    format: "toml",
    relativePath: path.join(".codex", "config.toml"),
    detectDirs: [".codex"],
    detectBins: ["codex"],
  },
  {
    id: "clavue",
    name: "Clavue",
    format: "json",
    relativePath: path.join(".clavue", "mcp.json"),
    detectDirs: [".clavue"],
    detectBins: ["clavue-go", "clavue"],
  },
  {
    id: "grok",
    name: "Grok",
    format: "toml",
    relativePath: path.join(".grok", "config.toml"),
    detectDirs: [".grok"],
    detectBins: ["grok"],
  },
];

export function hostHome(): string {
  return process.env.ACP_FLEET_HOST_HOME ? path.resolve(process.env.ACP_FLEET_HOST_HOME) : os.homedir();
}

export function hostConfigPath(host: HostSpec, home = hostHome()): string {
  return path.join(home, host.relativePath);
}

export function hostDetected(host: HostSpec, home = hostHome()): boolean {
  if (host.detectDirs.some((dir) => fs.existsSync(path.join(home, dir)))) return true;
  if (fs.existsSync(hostConfigPath(host, home))) return true;
  return host.detectBins.some((bin) => Boolean(which(bin)));
}

function jsonHasServer(file: string, server: string): boolean {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8").trim();
  if (!text) return false;
  try {
    const data = JSON.parse(text) as { mcpServers?: Record<string, unknown> };
    return Boolean(data?.mcpServers && server in data.mcpServers);
  } catch {
    return false;
  }
}

function tomlHasServer(file: string, server: string): boolean {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  const pattern = new RegExp(`^\\[mcp_servers\\.${server.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`, "m");
  return pattern.test(text);
}

export function inspectHosts(home = hostHome()): HostMcpStatus[] {
  return HOSTS.map((host) => {
    const configPath = hostConfigPath(host, home);
    const exists = fs.existsSync(configPath);
    const has = host.format === "json" ? jsonHasServer : tomlHasServer;
    return {
      id: host.id,
      name: host.name,
      configPath,
      detected: hostDetected(host, home),
      exists,
      acpFleet: has(configPath, "acp-fleet"),
      geminiApp: has(configPath, "gemini-app"),
    };
  });
}
