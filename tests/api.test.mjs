import assert from "node:assert/strict";
import test from "node:test";
import { ensureRuntimeConfig } from "../dist/config.js";
import { createUiServer } from "../dist/ui/server.js";
import { tempDir } from "./helpers.mjs";

async function withServer(fn) {
  const home = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  const server = createUiServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("dashboard API endpoints respond for health, overview, workers, runs, and onboarding", async () => {
  await withServer(async (base) => {
    const health = await fetch(`${base}/api/health`).then((res) => res.json());
    assert.equal(health.ok, true);

    const overview = await fetch(`${base}/api/overview`).then((res) => res.json());
    assert.ok(overview.config.research.gappne);
    assert.ok(Array.isArray(overview.probe.workers));
    assert.ok(overview.metrics);

    const workers = await fetch(`${base}/api/workers`).then((res) => res.json());
    assert.ok(workers.workers.some((item) => item.id === "clavue-acp"));

    const patched = await fetch(`${base}/api/workers/grok-cli`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ concurrency: 3, command: "/tmp/grok" }),
    }).then((res) => res.json());
    assert.equal(patched.worker.concurrency, 3);
    assert.equal(patched.worker.command, "/tmp/grok");

    const created = await fetch(`${base}/api/workers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "custom-demo",
        command: "demo-acp",
        args: ["acp"],
        kind: "acp-stdio",
      }),
    }).then((res) => res.json());
    assert.equal(created.worker.id, "custom-demo");

    const runs = await fetch(`${base}/api/runs`).then((res) => res.json());
    assert.ok(Array.isArray(runs.runs));

    const onboarding = await fetch(`${base}/api/onboarding`).then((res) => res.json());
    assert.match(onboarding.ui, /acp-fleet ui/);
    assert.equal(onboarding.repoUrl, "https://github.com/miounet11/acp-fleet");
    assert.equal(
      onboarding.bootstrap,
      "curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash",
    );
    assert.equal(onboarding.bootstrapService, onboarding.bootstrap);
    assert.match(onboarding.bootstrapNoService, /--no-service/);
    assert.equal(onboarding.domainUrl, "http://clavue");
    assert.equal(onboarding.domainInstall, "sudo acp-fleet domain install");
    assert.equal(onboarding.open, "acp-fleet open");
    assert.ok(onboarding.mcp.mcpServers["acp-fleet"]);

    const skill = await fetch(`${base}/api/skill`).then((res) => res.json());
    assert.ok(skill.targets.some((item) => String(item.target).includes(".clavue")));
    assert.ok(skill.targets.some((item) => item.skill === "ccc"));
    assert.equal(skill.targets.length, 35);

    const html = await fetch(`${base}/`).then((res) => res.text());
    assert.match(html, /总览与算力分工矩阵/);
    assert.match(html, /快速开启与多机复用/);
  });
});
