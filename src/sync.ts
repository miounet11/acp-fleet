import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { refreshSharedConfig } from "./config.js";
import { readInstallState, writeInstallState } from "./init.js";
import { fleetPaths, packageRoot } from "./paths.js";
import { installSkill } from "./skill.js";
import { runCommand } from "./util.js";

function isUsableRepo(repoPath: string | undefined): repoPath is string {
  if (!repoPath) return false;
  return fs.existsSync(path.join(repoPath, "package.json")) && fs.existsSync(path.join(repoPath, ".git"));
}

function readLegacyInstallState(home?: string): { repoPath?: string } | null {
  const file = path.join(fleetPaths(home).home, "install-state.json");
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as { repoPath?: string };
  } catch {
    return null;
  }
}

export function resolveRepoPathForSync(home?: string): string {
  const recorded = [readInstallState(home)?.repoPath, readLegacyInstallState(home)?.repoPath];
  for (const candidate of recorded) {
    if (isUsableRepo(candidate)) return candidate;
  }
  const fallbacks = [packageRoot(), path.join(os.homedir(), "src", "acp-fleet")];
  for (const candidate of fallbacks) {
    if (isUsableRepo(candidate)) return candidate;
  }
  return packageRoot();
}

export async function syncFleet(home?: string, options: { dryRun?: boolean } = {}) {
  const repoPath = resolveRepoPathForSync(home);
  if (options.dryRun) {
    return {
      repoPath,
      pulled: false,
      pullOutput: "",
      skill: null,
      preservedLocalConfig: true,
      dryRun: true,
    };
  }
  const gitDir = path.join(repoPath, ".git");
  let pulled = false;
  let pullOutput = "";
  if (fs.existsSync(gitDir)) {
    const pull = await runCommand("git", ["-C", repoPath, "pull", "--ff-only"], { timeoutMs: 60000 });
    pulled = pull.exitCode === 0;
    pullOutput = `${pull.stdout}\n${pull.stderr}`.trim();
    if (pull.exitCode !== 0) {
      throw new Error(`git pull 失败: ${pullOutput}`);
    }
  }
  const installDeps = await runCommand("npm", ["install"], { cwd: repoPath, timeoutMs: 180000 });
  if (installDeps.exitCode !== 0) {
    throw new Error(`npm install 失败: ${installDeps.stderr || installDeps.stdout}`);
  }
  const build = await runCommand("npm", ["run", "build"], { cwd: repoPath, timeoutMs: 120000 });
  if (build.exitCode !== 0) {
    throw new Error(`npm run build 失败: ${build.stderr || build.stdout}`);
  }
  refreshSharedConfig(home);
  const skill = installSkill({ home });
  writeInstallState({ repoPath }, home);
  return {
    repoPath,
    pulled,
    pullOutput,
    skill,
    preservedLocalConfig: true,
  };
}
