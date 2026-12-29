import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { domainInstall, domainStatus, resolveOpenUrl } from "../dist/domain.js";
import { writeUiRuntime } from "../dist/ui-runtime.js";
import { repoRoot, tempDir } from "./helpers.mjs";

test("acp-fleet domain install --dry-run plans hosts and proxy service without writing", async () => {
  const home = tempDir("fleet-domain-");
  const hostsFile = path.join(home, "hosts");
  fs.writeFileSync(hostsFile, "127.0.0.1 localhost\n", "utf8");
  process.env.ACP_FLEET_HOME = home;
  process.env.ACP_FLEET_HOSTS_FILE = hostsFile;
  process.env.ACP_FLEET_PROXY_UNIT = path.join(home, "acp-fleet-proxy.service");

  const result = await domainInstall({ dryRun: true, hostname: "clavue", hostsFile, home });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.equal(result.hostname, "clavue");
  assert.equal(result.hostsLine, "127.0.0.1 clavue # acp-fleet");
  assert.match(result.servicePath, /acp-fleet-proxy|com\.acp-fleet\.proxy/);
  assert.match(result.unit, /proxy/);
  assert.equal(fs.readFileSync(hostsFile, "utf8"), "127.0.0.1 localhost\n");
  assert.equal(fs.existsSync(process.env.ACP_FLEET_PROXY_UNIT), false);

  const status = await domainStatus({ hostname: "clavue", hostsFile, home });
  assert.equal(status.hostsInstalled, false);
  assert.equal(status.url, "http://clavue");

  const cli = execFileSync(process.execPath, [path.join(repoRoot, "dist", "cli.js"), "domain", "install", "--dry-run"], {
    encoding: "utf8",
    env: { ...process.env, ACP_FLEET_HOME: home, ACP_FLEET_HOSTS_FILE: hostsFile },
  });
  assert.match(cli, /clavue/);
  assert.match(cli, /127\.0\.0\.1 clavue # acp-fleet/);
  assert.equal(fs.readFileSync(hostsFile, "utf8"), "127.0.0.1 localhost\n");
});

test("acp-fleet open prefers http://clavue when the domain is installed", async () => {
  const home = tempDir("fleet-open-");
  const hostsFile = path.join(home, "hosts");
  writeUiRuntime({ host: "127.0.0.1", port: 4317, pid: process.pid }, home);

  fs.writeFileSync(hostsFile, "127.0.0.1 localhost\n", "utf8");
  assert.deepEqual(resolveOpenUrl({ home, hostsFile }), {
    url: "http://127.0.0.1:4317",
    source: "runtime",
  });

  fs.writeFileSync(hostsFile, "127.0.0.1 localhost\n127.0.0.1 clavue # acp-fleet\n", "utf8");
  assert.deepEqual(resolveOpenUrl({ home, hostsFile }), {
    url: "http://clavue",
    source: "domain",
  });
});
