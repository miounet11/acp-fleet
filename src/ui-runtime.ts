import fs from "node:fs";
import { fleetPaths } from "./paths.js";
import { nowIso, readJson, writeJson } from "./util.js";

export interface UiRuntime {
  host: string;
  port: number;
  pid: number;
  startedAt: string;
  url: string;
}

export function uiRuntimePath(home?: string): string {
  return fleetPaths(home).uiRuntimeJson;
}

export function writeUiRuntime(runtime: Omit<UiRuntime, "startedAt" | "url"> & { startedAt?: string; url?: string }, home?: string): UiRuntime {
  const record: UiRuntime = {
    host: runtime.host,
    port: runtime.port,
    pid: runtime.pid,
    startedAt: runtime.startedAt ?? nowIso(),
    url: runtime.url ?? `http://${runtime.host}:${runtime.port}`,
  };
  writeJson(uiRuntimePath(home), record);
  return record;
}

export function readUiRuntime(home?: string): UiRuntime | null {
  const file = uiRuntimePath(home);
  if (!fs.existsSync(file)) return null;
  try {
    return readJson<UiRuntime>(file);
  } catch {
    return null;
  }
}

export function clearUiRuntime(home?: string, pid = process.pid): void {
  const current = readUiRuntime(home);
  if (!current || current.pid !== pid) return;
  fs.rmSync(uiRuntimePath(home), { force: true });
}

export function backendFromRuntime(home?: string): { host: string; port: number; url: string } {
  const runtime = readUiRuntime(home);
  if (runtime?.host && runtime.port) {
    return { host: runtime.host, port: runtime.port, url: runtime.url || `http://${runtime.host}:${runtime.port}` };
  }
  return { host: "127.0.0.1", port: 4310, url: "http://127.0.0.1:4310" };
}
