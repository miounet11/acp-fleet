import fs from "node:fs";
import { ensureRuntimeConfig, loadFleetConfig } from "./config.js";
import { fleetPaths, packageRoot } from "./paths.js";
import type { InstallState } from "./types.js";
import { nowIso, writeJson } from "./util.js";

export function readInstallState(home?: string): InstallState | null {
  const file = fleetPaths(home).installJson;
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as InstallState;
}

export function writeInstallState(patch: Partial<InstallState>, home?: string): InstallState {
  const current = readInstallState(home);
  const next: InstallState = {
    repoPath: patch.repoPath ?? current?.repoPath ?? packageRoot(),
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
