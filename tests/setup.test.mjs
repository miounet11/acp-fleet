import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { inspectHosts } from "../dist/hosts.js";
import { wireMcpHosts } from "../dist/mcp-hosts.js";
import { runSetup } from "../dist/setup.js";
import { tempDir, writeFile } from "./helpers.mjs";

function seedHostHome(home) {
  writeFile(path.join(home, ".gemini", "config", "mcp_config.json"), "");
  writeFile(
    path.join(home, ".cursor", "mcp.json"),
    `${JSON.stringify({ mcpServers: { other: { command: "echo" } } }, null, 2)}\n`,
  );
  writeFile(path.join(home, ".claude.json"), `${JSON.stringify({ theme: "dark" }, null, 2)}\n`);
  writeFile(path.join(home, ".codex", "config.toml"), "model = \"gpt-5\"\n");
  writeFile(path.join(home, ".clavue", "mcp.json"), "{}\n");
  writeFile(path.join(home, ".grok", "config.toml"), "");
}

test("setup --with mcp-hosts --dry-run previews all 6 host formats without writing", async () => {
  const home = tempDir("fleet-hosts-");
  seedHostHome(home);
  const before = fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8");
  const result = await runSetup({ with: "mcp-hosts", dryRun: true, home });
  assert.equal(result.dryRun, true);
  assert.equal(result.steps[0].changes.length, 6);
  assert.equal(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"), before);
  assert.equal(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"), "");
  assert.equal(inspectHosts(home).every((host) => host.acpFleet === false), true);
});

test("mcp-hosts wiring injects acp-fleet into JSON/TOML configs and writes backups", () => {
  const home = tempDir("fleet-hosts-");
  seedHostHome(home);
  const changes = wireMcpHosts({ home, dryRun: false, all: true });
  assert.equal(changes.length, 6);

  const cursor = JSON.parse(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
  assert.equal(cursor.mcpServers["acp-fleet"].command, "acp-fleet");
  assert.deepEqual(cursor.mcpServers["acp-fleet"].args, ["mcp"]);
  assert.equal(cursor.mcpServers.other.command, "echo");

  const antigravity = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"));
  assert.equal(antigravity.mcpServers["acp-fleet"].command, "acp-fleet");

  const claude = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
  assert.equal(claude.theme, "dark");
  assert.equal(claude.mcpServers["acp-fleet"].args[0], "mcp");

  const clavue = JSON.parse(fs.readFileSync(path.join(home, ".clavue", "mcp.json"), "utf8"));
  assert.equal(clavue.mcpServers["acp-fleet"].command, "acp-fleet");

  const codex = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
  assert.match(codex, /model = "gpt-5"/);
  assert.match(codex, /\[mcp_servers\.acp-fleet\]/);
  assert.match(codex, /command = "acp-fleet"/);

  const grok = fs.readFileSync(path.join(home, ".grok", "config.toml"), "utf8");
  assert.match(grok, /\[mcp_servers\.acp-fleet\]/);

  const backups = changes.filter((item) => item.backupPath);
  assert.ok(backups.length >= 4);
  for (const item of backups) {
    assert.equal(fs.existsSync(item.backupPath), true);
  }

  const status = inspectHosts(home);
  assert.equal(status.every((host) => host.acpFleet), true);
});

test("geminidock setup is skipped with a clear message on Linux", async () => {
  const result = await runSetup({ with: "geminidock", dryRun: true, home: tempDir("fleet-hosts-") });
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    assert.equal(result.steps[0].skipped, true);
    assert.match(result.steps[0].message, /Apple Silicon|跳过 geminidock/);
  }
});
