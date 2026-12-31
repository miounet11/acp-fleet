import fs from "node:fs";
import path from "node:path";
import { ensureRuntimeConfig, loadFleetConfig } from "./config.js";
import {
  defaultSourceCheckoutPath,
  fleetPaths,
  isBundledAppCopy,
  isPrimarySourceCheckout,
  packageRoot,
} from "./paths.js";
import type { InstallState } from "./types.js";
import { nowIso, writeJson } from "./util.js";

export function readInstallState(home?: string): InstallState | null {
  const file = fleetPaths(home).installJson;
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as InstallState;
}

export function resolveInstallRepoPath(candidate?: string, home?: string): string {
  const current = readInstallState(home)?.repoPath;
  const ordered = [candidate, current, packageRoot(), defaultSourceCheckoutPath()];
  for (const item of ordered) {
    if (isPrimarySourceCheckout(item)) return path.resolve(item);
  }
  if (current && !isBundledAppCopy(current)) return current;
  return "";
}

export function writeInstallState(patch: Partial<InstallState>, home?: string): InstallState {
  const current = readInstallState(home);
  const requested = patch.repoPath ?? current?.repoPath ?? packageRoot();
  const next: InstallState = {
    repoPath: resolveInstallRepoPath(requested, home),
    installedAt: current?.installedAt ?? nowIso(),
    skillTargets: patch.skillTargets ?? current?.skillTargets ?? [],
    version: patch.version ?? current?.version ?? "0.1.0",
  };
  writeJson(fleetPaths(home).installJson, next);
  return next;
}

export function initFleet(options: { force?: boolean; home?: string } = {}) {
  const result = ensureRuntimeConfig(options);
  const install = writeInstallState({ repoPath: packageRoot() }, options.home);
  const config = loadFleetConfig(options.home);
  return {
    home: result.home,
    created: result.created,
    install,
    workers: Object.keys(config.workers),
    research: Object.keys(config.research),
  };
}
