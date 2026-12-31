import fs from "node:fs";
import path from "node:path";
import { fleetPaths } from "./paths.js";
import { readJson, writeJson } from "./util.js";

export interface CooldownRecord {
  until: string;
  reason: string;
  trippedAt: string;
}

export type CooldownMap = Record<string, CooldownRecord>;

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

export function isQuotaError(text: string | undefined): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return (
    /\b402\b/.test(text) ||
    lower.includes("balance exhausted") ||
    lower.includes("usage limit") ||
    lower.includes("quota")
  );
}
