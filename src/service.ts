import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { maybeAutoOpenDashboard } from "./auto-open.js";
import { loadFleetConfig } from "./config.js";
import { fleetPaths } from "./paths.js";
import { escapeXml, fleetServiceCommand, servicePathEnv } from "./service-env.js";
import { ensureDir, runCommand } from "./util.js";

export function launchdPlist(host: string, port: number): string {
  const command = fleetServiceCommand(["ui", "--host", host, "--port", String(port), "--no-open"]);
  const args = [command.program, ...command.args];
  const argXml = args.map((item) => `    <string>${escapeXml(item)}</string>`).join("\n");
  const pathEnv = escapeXml(servicePathEnv());
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.acp-fleet.ui</string>
  <key>ProgramArguments</key>
  <array>
${argXml}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${pathEnv}</string>
    <key>ACP_FLEET_HOME</key>
    <string>${escapeXml(fleetPaths().home)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(fleetPaths().logsDir, "ui.stdout.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(fleetPaths().logsDir, "ui.stderr.log"))}</string>
</dict>
</plist>
`;
}

export function systemdUnit(host: string, port: number): string {
  const command = fleetServiceCommand(["ui", "--host", host, "--port", String(port), "--no-open"]);
  const exec = [command.program, ...command.args].join(" ");
  return `[Unit]
Description=ACP Fleet management dashboard
After=network.target

[Service]
Type=simple
ExecStart=${exec}
Restart=on-failure
RestartSec=3
Environment=ACP_FLEET_HOME=${fleetPaths().home}
Environment=PATH=${servicePathEnv()}

[Install]
WantedBy=default.target
`;
}

export async function serviceInstall(options: { noOpen?: boolean } = {}) {
  const config = loadFleetConfig();
  ensureDir(fleetPaths().logsDir);
  ensureDir(fleetPaths().serviceDir);
  let result: Record<string, unknown>;
  if (process.platform === "darwin") {
    const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", "com.acp-fleet.ui.plist");
    ensureDir(path.dirname(plistPath));
    fs.writeFileSync(plistPath, launchdPlist(config.ui.host, config.ui.port), "utf8");
    fs.writeFileSync(path.join(fleetPaths().serviceDir, "com.acp-fleet.ui.plist"), launchdPlist(config.ui.host, config.ui.port));
    await runCommand("launchctl", ["unload", plistPath], { timeoutMs: 8000 });
    const loaded = await runCommand("launchctl", ["load", plistPath], { timeoutMs: 8000 });
    result = { platform: "darwin", unit: plistPath, loaded: loaded.exitCode === 0, detail: loaded.stderr || loaded.stdout };
  } else {
    const unitDir = path.join(os.homedir(), ".config", "systemd", "user");
    const unitPath = path.join(unitDir, "acp-fleet-ui.service");
    ensureDir(unitDir);
    fs.writeFileSync(unitPath, systemdUnit(config.ui.host, config.ui.port), "utf8");
    fs.writeFileSync(path.join(fleetPaths().serviceDir, "acp-fleet-ui.service"), systemdUnit(config.ui.host, config.ui.port));
    await runCommand("systemctl", ["--user", "daemon-reload"], { timeoutMs: 8000 });
    const enabled = await runCommand("systemctl", ["--user", "enable", "--now", "acp-fleet-ui.service"], { timeoutMs: 8000 });
    result = {
      platform: "linux",
      unit: unitPath,
      loaded: enabled.exitCode === 0,
      detail: enabled.stderr || enabled.stdout || "unit written",
    };
  }
  const opened = await maybeAutoOpenDashboard({ noOpen: options.noOpen, waitMs: 5000 });
  return { ...result, opened: opened.opened, openUrl: opened.url ?? null };
}

export async function serviceStatus() {
  if (process.platform === "darwin") {
    const result = await runCommand("launchctl", ["list", "com.acp-fleet.ui"], { timeoutMs: 8000 });
    return {
      platform: "darwin",
      installed: fs.existsSync(path.join(os.homedir(), "Library", "LaunchAgents", "com.acp-fleet.ui.plist")),
      running: result.exitCode === 0,
      detail: result.stdout || result.stderr,
    };
  }
  const result = await runCommand("systemctl", ["--user", "status", "acp-fleet-ui.service"], { timeoutMs: 8000 });
  return {
    platform: "linux",
    installed: fs.existsSync(path.join(os.homedir(), ".config", "systemd", "user", "acp-fleet-ui.service")),
    running: result.exitCode === 0,
    detail: result.stdout || result.stderr,
  };
}

export async function serviceUninstall() {
  if (process.platform === "darwin") {
    const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", "com.acp-fleet.ui.plist");
    await runCommand("launchctl", ["unload", plistPath], { timeoutMs: 8000 });
    fs.rmSync(plistPath, { force: true });
    return { removed: plistPath };
  }
  await runCommand("systemctl", ["--user", "disable", "--now", "acp-fleet-ui.service"], { timeoutMs: 8000 });
  const unitPath = path.join(os.homedir(), ".config", "systemd", "user", "acp-fleet-ui.service");
  fs.rmSync(unitPath, { force: true });
  await runCommand("systemctl", ["--user", "daemon-reload"], { timeoutMs: 8000 });
  return { removed: unitPath };
}
