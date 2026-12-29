import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadFleetConfig } from "./config.js";
import { fleetPaths } from "./paths.js";
import { ensureDir, runCommand, which } from "./util.js";

function cliPath(): string {
  return which("acp-fleet") ?? process.argv[1] ?? "acp-fleet";
}

function launchdPlist(host: string, port: number): string {
  const bin = cliPath();
  const program = bin.endsWith(".js") ? process.execPath : bin;
  const args = bin.endsWith(".js") ? [bin, "ui", "--host", host, "--port", String(port)] : ["ui", "--host", host, "--port", String(port)];
  const argXml = args.map((item) => `    <string>${item}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.acp-fleet.ui</string>
  <key>ProgramArguments</key>
  <array>
    <string>${program}</string>
${argXml}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(fleetPaths().logsDir, "ui.stdout.log")}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(fleetPaths().logsDir, "ui.stderr.log")}</string>
</dict>
</plist>
`;
}

function systemdUnit(host: string, port: number): string {
  const bin = cliPath();
  const exec = bin.endsWith(".js")
    ? `${process.execPath} ${bin} ui --host ${host} --port ${port}`
    : `${bin} ui --host ${host} --port ${port}`;
  return `[Unit]
Description=ACP Fleet management dashboard
After=network.target

[Service]
Type=simple
ExecStart=${exec}
Restart=on-failure
RestartSec=3
Environment=ACP_FLEET_HOME=${fleetPaths().home}

[Install]
WantedBy=default.target
`;
}

export async function serviceInstall() {
  const config = loadFleetConfig();
  ensureDir(fleetPaths().logsDir);
  ensureDir(fleetPaths().serviceDir);
  if (process.platform === "darwin") {
    const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", "com.acp-fleet.ui.plist");
    ensureDir(path.dirname(plistPath));
    fs.writeFileSync(plistPath, launchdPlist(config.ui.host, config.ui.port), "utf8");
    fs.writeFileSync(path.join(fleetPaths().serviceDir, "com.acp-fleet.ui.plist"), launchdPlist(config.ui.host, config.ui.port));
    await runCommand("launchctl", ["unload", plistPath], { timeoutMs: 8000 });
    const loaded = await runCommand("launchctl", ["load", plistPath], { timeoutMs: 8000 });
    return { platform: "darwin", unit: plistPath, loaded: loaded.exitCode === 0, detail: loaded.stderr || loaded.stdout };
  }
  const unitDir = path.join(os.homedir(), ".config", "systemd", "user");
  const unitPath = path.join(unitDir, "acp-fleet-ui.service");
  ensureDir(unitDir);
  fs.writeFileSync(unitPath, systemdUnit(config.ui.host, config.ui.port), "utf8");
  fs.writeFileSync(path.join(fleetPaths().serviceDir, "acp-fleet-ui.service"), systemdUnit(config.ui.host, config.ui.port));
  await runCommand("systemctl", ["--user", "daemon-reload"], { timeoutMs: 8000 });
  const enabled = await runCommand("systemctl", ["--user", "enable", "--now", "acp-fleet-ui.service"], { timeoutMs: 8000 });
  return {
    platform: "linux",
    unit: unitPath,
    loaded: enabled.exitCode === 0,
    detail: enabled.stderr || enabled.stdout || "unit written",
  };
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
