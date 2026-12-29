import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { startProxy } from "../dist/proxy.js";
import { startUi } from "../dist/ui/server.js";
import { readUiRuntime, writeUiRuntime } from "../dist/ui-runtime.js";
import { tempDir } from "./helpers.mjs";

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function occupyFleetPort() {
  for (let port = 4380; port <= 4390; port += 1) {
    const blocker = net.createServer();
    try {
      await listen(blocker, port);
      return { blocker, port };
    } catch (error) {
      blocker.close();
      if (error.code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("无法占用 4380-4390 测试端口");
}

test("acp-fleet ui falls back to the next free port and writes ui-runtime.json", async () => {
  const home = tempDir("fleet-ui-");
  process.env.ACP_FLEET_HOME = home;
  const { blocker, port } = await occupyFleetPort();
  let started;
  try {
    started = await startUi({ host: "127.0.0.1", port, home });
    assert.equal(started.shifted, true);
    assert.ok(started.port > port);
    assert.ok(started.port <= 4399);
    assert.equal(started.url, `http://127.0.0.1:${started.port}`);

    const runtime = JSON.parse(fs.readFileSync(path.join(home, "ui-runtime.json"), "utf8"));
    assert.equal(runtime.host, "127.0.0.1");
    assert.equal(runtime.port, started.port);
    assert.equal(runtime.pid, process.pid);
    assert.equal(runtime.url, started.url);
    assert.ok(runtime.startedAt);

    const health = await fetch(`${started.url}/api/health`).then((res) => res.json());
    assert.equal(health.ok, true);
    assert.equal(readUiRuntime(home)?.port, started.port);
  } finally {
    if (started) await close(started.server);
    await close(blocker);
  }
});

test("acp-fleet proxy forwards to the dynamic backend port from ui-runtime.json", async () => {
  const home = tempDir("fleet-proxy-");
  process.env.ACP_FLEET_HOME = home;

  const backendA = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("backend-a");
  });
  const backendB = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("backend-b");
  });
  const portA = await listen(backendA);
  const portB = await listen(backendB);
  writeUiRuntime({ host: "127.0.0.1", port: portA, pid: process.pid }, home);

  const proxy = await startProxy({ host: "127.0.0.1", port: 0, hostname: "clavue", home });
  try {
    const first = await fetch(`http://127.0.0.1:${proxy.port}/panel`).then((res) => res.text());
    assert.equal(first, "backend-a");

    writeUiRuntime({ host: "127.0.0.1", port: portB, pid: process.pid }, home);
    const second = await fetch(`http://127.0.0.1:${proxy.port}/panel`).then((res) => res.text());
    assert.equal(second, "backend-b");
  } finally {
    await close(proxy.server);
    await close(backendA);
    await close(backendB);
  }
});
