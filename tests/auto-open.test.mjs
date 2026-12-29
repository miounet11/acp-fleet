import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { shouldAutoOpen, waitForDashboard } from "../dist/auto-open.js";
import { launchdPlist, systemdUnit } from "../dist/service.js";
import { writeUiRuntime } from "../dist/ui-runtime.js";
import { tempDir } from "./helpers.mjs";

test("auto-open guard allows desktop sessions and blocks headless, CI, SSH, and --no-open", () => {
  assert.equal(
    shouldAutoOpen({
      platform: "linux",
      env: { DISPLAY: ":1" },
      isTty: true,
    }),
    true,
  );
  assert.equal(
    shouldAutoOpen({
      platform: "linux",
      env: { WAYLAND_DISPLAY: "wayland-0" },
    }),
    true,
  );
  assert.equal(
    shouldAutoOpen({
      platform: "darwin",
      env: {},
    }),
    true,
  );
  assert.equal(
    shouldAutoOpen({
      platform: "linux",
      env: {},
    }),
    false,
  );
  assert.equal(
    shouldAutoOpen({
      platform: "linux",
      env: { DISPLAY: ":1", CI: "true" },
    }),
    false,
  );
  assert.equal(
    shouldAutoOpen({
      platform: "darwin",
      env: { SSH_CONNECTION: "1 2 3 4" },
    }),
    false,
  );
  assert.equal(
    shouldAutoOpen({
      platform: "linux",
      env: { DISPLAY: ":1", ACP_FLEET_NO_OPEN: "1" },
    }),
    false,
  );
  assert.equal(
    shouldAutoOpen({
      noOpen: true,
      platform: "linux",
      env: { DISPLAY: ":1" },
    }),
    false,
  );
  assert.equal(
    shouldAutoOpen({
      requireTty: true,
      isTty: false,
      platform: "linux",
      env: { DISPLAY: ":1" },
    }),
    false,
  );
  assert.equal(
    shouldAutoOpen({
      requireTty: true,
      isTty: true,
      platform: "linux",
      env: { DISPLAY: ":1" },
    }),
    true,
  );
});

test("launchd and systemd service definitions pass --no-open", () => {
  const plist = launchdPlist("127.0.0.1", 4310);
  const unit = systemdUnit("127.0.0.1", 4310);
  assert.match(plist, /--no-open/);
  assert.match(unit, /--no-open/);
  assert.match(plist, /<string>ui<\/string>/);
  assert.match(unit, /ui --host 127\.0\.0\.1 --port 4310 --no-open/);
});

test("waitForDashboard polls ui-runtime.json until the active UI responds", async () => {
  const home = tempDir("fleet-open-");
  const server = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  writeUiRuntime({ host: "127.0.0.1", port, pid: process.pid }, home);
  try {
    const ready = await waitForDashboard({ home, timeoutMs: 1500, intervalMs: 50, hostsFile: `${home}/missing-hosts` });
    assert.equal(ready, `http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
