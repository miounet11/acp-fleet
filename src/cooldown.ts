import fs from "node:fs";
import path from "node:path";
import { fleetPaths } from "./paths.js";
import type { FleetConfig, NodeTaskOutput, WorkerConfig } from "./types.js";
import { readJson, writeJson } from "./util.js";

export interface CooldownRecord {
  until: string;
  reason: string;
  trippedAt: string;
}

export type CooldownMap = Record<string, CooldownRecord>;

const KNOWN_PROVIDER_COMMANDS: Record<string, string> = {
  grok: "grok",
  "clavue-go": "clavue",
  clavue: "clavue",
  claude: "claude",
  "cursor-agent": "cursor-agent",
  agent: "cursor-agent",
  codex: "codex",
  opencode: "opencode",
};

export function cooldownPath(home?: string): string {
  return path.join(fleetPaths(home).home, "cooldowns.json");
}

export function readCooldowns(home?: string): CooldownMap {
  const file = cooldownPath(home);
  if (!fs.existsSync(file)) return {};
  try {
    return readJson<CooldownMap>(file);
  } catch {
    return {};
  }
}

export function activeCooldown(workerId: string, home?: string, now = Date.now()): CooldownRecord | null {
  const record = readCooldowns(home)[workerId];
  if (!record) return null;
  if (Date.parse(record.until) <= now) return null;
  return record;
}

export function tripCooldown(
  workerId: string,
  reason: string,
  home?: string,
  durationMs = 15 * 60 * 1000,
): CooldownRecord {
  const current = readCooldowns(home);
  const now = Date.now();
  const record: CooldownRecord = {
    trippedAt: new Date(now).toISOString(),
    until: new Date(now + durationMs).toISOString(),
    reason,
  };
  current[workerId] = record;
  writeJson(cooldownPath(home), current);
  return record;
}

export function inferCooldownGroup(worker: Pick<WorkerConfig, "id" | "command" | "cooldownGroup">): string {
  const explicit = worker.cooldownGroup?.trim();
  if (explicit) return explicit;
  const command = path
    .basename(worker.command ?? "")
    .replace(/\.(exe|cmd|bat)$/i, "")
    .toLowerCase();
  if (command && KNOWN_PROVIDER_COMMANDS[command]) return KNOWN_PROVIDER_COMMANDS[command];
  const family = worker.id.replace(/-(main|light|acp|cli|code|agent|mcp|bot)$/i, "");
  return family || worker.id;
}

export function siblingWorkerIds(
  workers: Record<string, WorkerConfig>,
  worker: WorkerConfig,
): string[] {
  const group = inferCooldownGroup(worker);
  return Object.values(workers)
    .filter((item) => inferCooldownGroup(item) === group)
    .map((item) => item.id);
}

export function tripProviderCooldown(
  worker: WorkerConfig,
  reason: string,
  home: string | undefined,
  config: FleetConfig,
): string[] {
  const share = config.cooldown?.shareProviderGroup !== false;
  const durationMs = config.cooldown?.durationMs ?? 15 * 60 * 1000;
  const ids = share ? siblingWorkerIds(config.workers, worker) : [worker.id];
  const unique = [...new Set(ids.length > 0 ? ids : [worker.id])];
  for (const id of unique) {
    const detail = id === worker.id ? reason : `shared provider cooldown from ${worker.id}: ${reason}`;
    tripCooldown(id, detail, home, durationMs);
  }
  return unique;
}

export function isQuotaError(text: string | undefined): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  if (/\b(?:http\s*)?402\b/.test(lower)) return true;
  if (lower.includes("payment required")) return true;
  if (lower.includes("balance exhausted")) return true;
  if (lower.includes("usage limit")) return true;
  if (lower.includes("insufficient_quota") || lower.includes("insufficient quota")) return true;
  if (/\bquota\b/.test(lower) && /(exhaust|exceed|limit|billing|credit|payment)/.test(lower)) return true;
  return false;
}

export function workerFailedInvocation(result: Pick<NodeTaskOutput, "ok" | "status" | "timedOut">): boolean {
  return !result.ok || result.status === "failed" || Boolean(result.timedOut);
}

export function workerRuntimeQuotaText(
  result: Pick<NodeTaskOutput, "ok" | "status" | "timedOut" | "error" | "summary">,
): string {
  if (!workerFailedInvocation(result)) return "";
  return [result.error, result.summary].filter(Boolean).join("\n");
}
