import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { inspectBinary } from "../dist/binaries.js";
import { probeMachine } from "../dist/probe.js";
import { ensureRuntimeConfig } from "../dist/config.js";
import { tempDir, writeFile } from "./helpers.mjs";

function writeBin(file, version) {
  writeFile(file, `#!/usr/bin/env bash\necho "${version}"\n`);
  fs.chmodSync(file, 0o755);
}

test("smart probe warns about external volume paths and duplicate binaries", async () => {
  const home = tempDir("fleet-home-");
  const hostHome = tempDir("fleet-host-");
  const binA = tempDir("fleet-bin-a-");
  const binB = tempDir("fleet-bin-b-");
  const volumeRoot = tempDir("fleet-volumes-");
  process.env.ACP_FLEET_HOME = home;
  process.env.ACP_FLEET_HOST_HOME = hostHome;
  process.env.ACP_FLEET_VOLUME_PREFIX = `${volumeRoot}${path.sep}`;
  ensureRuntimeConfig({ home });

  writeBin(path.join(binA, "codex"), "codex 0.40.0");
  writeBin(path.join(binB, "codex"), "codex 0.41.0");
  const volumeGrok = path.join(volumeRoot, "External", "bin", "grok");
  writeBin(volumeGrok, "grok 0.2.0");
  const linkDir = tempDir("fleet-link-");
  fs.symlinkSync(volumeGrok, path.join(linkDir, "grok"));

  const previousPath = process.env.PATH;
  process.env.PATH = [linkDir, binA, binB, previousPath].join(path.delimiter);
  try {
    const codex = await inspectBinary("codex", { probeVersion: true });
    assert.ok(codex.hits.length >= 2);
    assert.ok(codex.warnings.some((item) => item.includes("多个 codex")));

    const grok = await inspectBinary("grok", { probeVersion: false });
    assert.ok(grok.warnings.some((item) => item.includes("外部卷")));

    const probe = await probeMachine();
    assert.ok(probe.warnings.some((item) => item.includes("多个 codex") || item.includes("外部卷")));
    assert.ok(Array.isArray(probe.hosts));
    assert.equal(probe.hosts.length, 6);
    assert.ok(probe.matrix.some((item) => item.id === "cursor-agent"));
  } finally {
    process.env.PATH = previousPath;
  }
});
