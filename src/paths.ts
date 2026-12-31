import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function fleetHome(): string {
  return process.env.ACP_FLEET_HOME
    ? path.resolve(process.env.ACP_FLEET_HOME)
    : path.join(os.homedir(), ".acp-fleet");
}

export function fleetPaths(home = fleetHome()) {
  return {
    home,
    fleetYaml: path.join(home, "fleet.yaml"),
    fleetLocalYaml: path.join(home, "fleet.local.yaml"),
    installJson: path.join(home, "install.json"),
    runsDir: path.join(home, "runs"),
    worktreesDir: path.join(home, "worktrees"),
    logsDir: path.join(home, "logs"),
    serviceDir: path.join(home, "service"),
    uiRuntimeJson: path.join(home, "ui-runtime.json"),
  };
}

export function packageRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, ".."),
    path.resolve(here, "../.."),
    process.cwd(),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "config", "fleet.default.yaml"))) {
      return candidate;
    }
  }
  return path.resolve(here, "..");
}

export function defaultSourceCheckoutPath(): string {
  return path.join(os.homedir(), "src", "acp-fleet");
}

export function isBundledAppCopy(repoPath: string): boolean {
  const normalized = path.resolve(repoPath).replace(/\\/g, "/");
  return /(?:^|\/)[^/]+\.app\/Contents\/Resources(?:\/|$)/i.test(normalized);
}

export function isPrimarySourceCheckout(repoPath: string | undefined | null): repoPath is string {
  if (!repoPath) return false;
  if (isBundledAppCopy(repoPath)) return false;
  try {
    return fs.existsSync(path.join(repoPath, "package.json")) && fs.existsSync(path.join(repoPath, ".git"));
  } catch {
    return false;
  }
}

export function defaultConfigPath(): string {
  return path.join(packageRoot(), "config", "fleet.default.yaml");
}

export function skillsRootDir(): string {
  return path.join(packageRoot(), "skills");
}

export function skillSourceDir(name = "cccc"): string {
  return path.join(skillsRootDir(), name);
}

export function webRoot(): string {
  return path.join(packageRoot(), "web");
}

export function fixturesRoot(): string {
  return path.join(packageRoot(), "fixtures");
}

export function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/")) return path.join(os.homedir(), input.slice(2));
  return input;
}

export function runDir(runId: string, home = fleetHome()): string {
  return path.join(fleetPaths(home).runsDir, runId);
}

export function worktreeRoot(runId: string, home = fleetHome()): string {
  return path.join(fleetPaths(home).worktreesDir, runId);
}
