import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fleetHome, fleetPaths } from "./paths.js";
import { escapeXml, fleetServiceCommand, servicePathEnv } from "./service-env.js";
import { backendFromRuntime } from "./ui-runtime.js";
import { ensureDir, runCommand, which } from "./util.js";

export interface DomainOptions {
  hostname?: string;
  dryRun?: boolean;
  hostsFile?: string;
  home?: string;
}

export interface DomainInstallResult {
  ok: boolean;
  dryRun?: boolean;
  needsRoot?: boolean;
  portBusy?: boolean;
  front?: string;
  message?: string;
  snippet?: string;
  hostname: string;
  hostsFile: string;
  hostsLine: string;
  servicePath: string;
  command: string;
  url?: string;
  unit?: string;
  alreadyInstalled?: boolean;
  installed?: boolean;
  serviceLoaded?: boolean;
  serviceDetail?: string;
}

function hostsFile(options: DomainOptions): string {
  return options.hostsFile || process.env.ACP_FLEET_HOSTS_FILE || "/etc/hosts";
}

function hostnameOf(options: DomainOptions): string {
  return options.hostname || "clavue";
}

function invokingFleetHome(home?: string): string {
  if (home) return home;
  if (process.env.ACP_FLEET_HOME) return fleetHome();
  const sudoUser = process.env.SUDO_USER;
  if (sudoUser && typeof process.getuid === "function" && process.getuid() === 0) {
    const userHome = process.platform === "darwin" ? path.join("/Users", sudoUser) : path.join("/home", sudoUser);
    if (fs.existsSync(userHome)) return path.join(userHome, ".acp-fleet");
  }
  return fleetHome();
}

export function hostsHasDomain(hostname = "clavue", file = hostsFile({})): boolean {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  const pattern = new RegExp(`^\\s*127\\.0\\.0\\.1\\s+.*\\b${hostname}\\b`, "m");
  return pattern.test(text);
}

function hostsLine(hostname: string): string {
  return `127.0.0.1 ${hostname} # acp-fleet`;
}

function cliInvocation(hostname: string): { program: string; args: string[] } {
  return fleetServiceCommand(["proxy", "--port", "80", "--hostname", hostname]);
}

function proxyServicePath(): string {
  if (process.env.ACP_FLEET_PROXY_UNIT) return process.env.ACP_FLEET_PROXY_UNIT;
  if (process.platform === "darwin") return "/Library/LaunchDaemons/com.acp-fleet.proxy.plist";
  return "/etc/systemd/system/acp-fleet-proxy.service";
}

export function proxyLaunchdPlist(hostname: string, home: string): string {
  const cli = cliInvocation(hostname);
  const args = [cli.program, ...cli.args];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.acp-fleet.proxy</string>
  <key>ProgramArguments</key>
  <array>
${args.map((item) => `    <string>${escapeXml(item)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(servicePathEnv())}</string>
    <key>ACP_FLEET_HOME</key>
    <string>${escapeXml(home)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
`;
}

export function proxySystemdUnit(hostname: string, home: string): string {
  const cli = cliInvocation(hostname);
  const exec = [cli.program, ...cli.args].join(" ");
  return `[Unit]
Description=ACP Fleet local domain proxy
After=network.target

[Service]
Type=simple
ExecStart=${exec}
Restart=on-failure
RestartSec=3
Environment=ACP_FLEET_HOME=${home}
Environment=PATH=${servicePathEnv()}

[Install]
WantedBy=multi-user.target
`;
}

function proxyUnitContents(hostname: string, home: string): string {
  return process.platform === "darwin" ? proxyLaunchdPlist(hostname, home) : proxySystemdUnit(hostname, home);
}

export function nginxSnippet(hostname = "clavue", home?: string): string {
  const backend = backendFromRuntime(home);
  return `server {
  listen 80;
  server_name ${hostname};
  location / {
    proxy_pass ${backend.url};
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
  }
}`;
}

export function caddySnippet(hostname = "clavue", home?: string): string {
  const backend = backendFromRuntime(home);
  return `http://${hostname} {
  reverse_proxy ${backend.host}:${backend.port}
}`;
}

async function portInUse(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    socket.setTimeout(400);
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(false));
  });
}

async function detectFrontProxy(): Promise<"nginx" | "caddy" | "other" | null> {
  if (!(await portInUse(80))) return null;
  const probes = await Promise.all([
    runCommand("ss", ["-ltnp"], { timeoutMs: 3000 }),
    runCommand("lsof", ["-nP", "-iTCP:80", "-sTCP:LISTEN"], { timeoutMs: 3000 }),
    runCommand("ps", ["-eo", "comm"], { timeoutMs: 3000 }),
  ]);
  const text = probes.map((item) => `${item.stdout}\n${item.stderr}`).join("\n").toLowerCase();
  if (text.includes("acp-fleet") && text.includes("proxy")) return null;
  if (text.includes("nginx")) return "nginx";
  if (text.includes("caddy")) return "caddy";
  if (which("nginx")) return "nginx";
  if (which("caddy")) return "caddy";
  return "other";
}

function isRoot(): boolean {
  return typeof process.getuid === "function" ? process.getuid() === 0 : false;
}

async function enableProxyService(unit: string): Promise<{ loaded: boolean; detail: string }> {
  if (process.platform === "darwin") {
    await runCommand("launchctl", ["unload", unit], { timeoutMs: 8000 });
    const loaded = await runCommand("launchctl", ["load", "-w", unit], { timeoutMs: 8000 });
    return { loaded: loaded.exitCode === 0, detail: loaded.stderr || loaded.stdout };
  }
  await runCommand("systemctl", ["daemon-reload"], { timeoutMs: 8000 });
  const enabled = await runCommand("systemctl", ["enable", "--now", "acp-fleet-proxy.service"], { timeoutMs: 8000 });
  return { loaded: enabled.exitCode === 0, detail: enabled.stderr || enabled.stdout || "unit written" };
}

async function disableProxyService(unit: string): Promise<void> {
  if (process.platform === "darwin") {
    await runCommand("launchctl", ["unload", unit], { timeoutMs: 8000 });
    return;
  }
  await runCommand("systemctl", ["disable", "--now", "acp-fleet-proxy.service"], { timeoutMs: 8000 });
  await runCommand("systemctl", ["daemon-reload"], { timeoutMs: 8000 });
}

export async function domainStatus(options: DomainOptions = {}) {
  const hostname = hostnameOf(options);
  const file = hostsFile(options);
  const unit = proxyServicePath();
  const home = invokingFleetHome(options.home);
  return {
    hostname,
    url: `http://${hostname}`,
    hostsFile: file,
    hostsInstalled: hostsHasDomain(hostname, file),
    servicePath: unit,
    serviceInstalled: fs.existsSync(unit),
    backend: backendFromRuntime(home),
    port80Busy: await portInUse(80),
  };
}

export async function domainInstall(options: DomainOptions = {}): Promise<DomainInstallResult> {
  const hostname = hostnameOf(options);
  const file = hostsFile(options);
  const unit = proxyServicePath();
  const home = invokingFleetHome(options.home);
  const dryRun = Boolean(options.dryRun);
  const planned = {
    hostname,
    hostsFile: file,
    hostsLine: hostsLine(hostname),
    servicePath: unit,
    command: "sudo acp-fleet domain install",
  };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      ...planned,
      unit: proxyUnitContents(hostname, home),
      alreadyInstalled: hostsHasDomain(hostname, file),
      url: `http://${hostname}`,
    };
  }

  if (!isRoot() && file === "/etc/hosts") {
    const front = await detectFrontProxy();
    const snippet =
      front === "nginx" ? nginxSnippet(hostname, home) : front === "caddy" ? caddySnippet(hostname, home) : undefined;
    return {
      ok: false,
      needsRoot: true,
      portBusy: Boolean(front),
      front: front ?? undefined,
      message: "sudo acp-fleet domain install",
      snippet,
      ...planned,
    };
  }

  const front = await detectFrontProxy();
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (!hostsHasDomain(hostname, file)) {
    const next = `${current.endsWith("\n") || current.length === 0 ? current : `${current}\n`}${hostsLine(hostname)}\n`;
    fs.writeFileSync(file, next, "utf8");
  }

  if (front === "nginx" || front === "caddy" || front === "other") {
    return {
      ok: true,
      portBusy: true,
      front,
      message: `端口 80 已被占用，已写入 hosts。请把 http://${hostname} 反代到当前面板`,
      snippet: front === "caddy" ? caddySnippet(hostname, home) : nginxSnippet(hostname, home),
      installed: true,
      url: `http://${hostname}`,
      ...planned,
    };
  }

  ensureDir(path.dirname(unit));
  const unitText = proxyUnitContents(hostname, home);
  fs.writeFileSync(unit, unitText, "utf8");
  ensureDir(fleetPaths(home).serviceDir);
  fs.writeFileSync(path.join(fleetPaths(home).serviceDir, path.basename(unit)), unitText, "utf8");
  const service = await enableProxyService(unit);

  return {
    ok: true,
    dryRun: false,
    installed: true,
    url: `http://${hostname}`,
    serviceLoaded: service.loaded,
    serviceDetail: service.detail,
    ...planned,
  };
}

export async function domainUninstall(options: DomainOptions = {}) {
  const hostname = hostnameOf(options);
  const file = hostsFile(options);
  const unit = proxyServicePath();
  if (options.dryRun) {
    return { ok: true, dryRun: true, hostname, hostsFile: file, servicePath: unit, command: "sudo acp-fleet domain uninstall" };
  }
  if (!isRoot() && file === "/etc/hosts") {
    return { ok: false, needsRoot: true, message: "sudo acp-fleet domain uninstall" };
  }
  if (fs.existsSync(file)) {
    const next = fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !(line.includes("# acp-fleet") && line.includes(hostname)))
      .join("\n");
    fs.writeFileSync(file, next.endsWith("\n") ? next : `${next}\n`, "utf8");
  }
  await disableProxyService(unit);
  fs.rmSync(unit, { force: true });
  return { ok: true, removed: true, hostname };
}

export function resolveOpenUrl(options: { hostname?: string; home?: string; hostsFile?: string } = {}) {
  const hostname = options.hostname ?? "clavue";
  if (hostsHasDomain(hostname, hostsFile(options))) {
    return { url: `http://${hostname}`, source: "domain" as const };
  }
  const backend = backendFromRuntime(options.home);
  return { url: backend.url, source: "runtime" as const };
}

export function openBrowser(url: string): void {
  const opener = process.platform === "darwin" ? "open" : which("xdg-open") ? "xdg-open" : null;
  if (!opener) return;
  const child = spawn(opener, [url], { detached: true, stdio: "ignore" });
  child.unref();
}
