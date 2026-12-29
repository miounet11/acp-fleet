import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ensureRuntimeConfig, loadFleetConfig } from "../dist/config.js";
import { tempDir } from "./helpers.mjs";

test("config loading merges machine-local overrides without losing defaults", () => {
  const home = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  fs.writeFileSync(
    path.join(home, "fleet.local.yaml"),
    [
      "workers:",
      "  grok-acp:",
      "    command: /Users/lu/.grok/bin/grok",
      "    concurrency: 5",
      "  grok-cli:",
      "    command: /Users/lu/.grok/bin/grok",
      "concurrency:",
      "  default: 4",
      "",
    ].join("\n"),
  );

  const config = loadFleetConfig(home);
  assert.equal(config.workers["grok-acp"].command, "/Users/lu/.grok/bin/grok");
  assert.equal(config.workers["grok-acp"].concurrency, 5);
  assert.deepEqual(config.workers["grok-acp"].args, ["agent", "stdio", "--always-approve"]);
  assert.equal(config.workers["clavue-acp"].command, "clavue-go");
  assert.equal(config.concurrency.default, 4);
  assert.equal(config.research.gappne.model, "neon");
  assert.equal(config.workers["claude-code"].enabled, true);
  assert.equal(config.workers["cursor-agent"].command, "cursor-agent");
  assert.equal(config.workers["codex-cli"].enabled, true);
  assert.ok(config.workers["grok-cli"].args.includes("-w"));
  assert.equal(config.research.gapphy.model, "hydrogen");
});

test("sync-style refresh of fleet.yaml does not clobber fleet.local.yaml", () => {
  const home = tempDir("fleet-home-");
  ensureRuntimeConfig({ home });
  const localPath = path.join(home, "fleet.local.yaml");
  fs.writeFileSync(localPath, "workers:\n  grok-cli:\n    command: /opt/grok\n");
  const before = fs.readFileSync(localPath, "utf8");
  ensureRuntimeConfig({ home, force: true });
  const after = fs.readFileSync(localPath, "utf8");
  assert.equal(after, before);
  const config = loadFleetConfig(home);
  assert.equal(config.workers["grok-cli"].command, "/opt/grok");
});
