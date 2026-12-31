import fs from "node:fs";
import path from "node:path";
import { refreshSharedConfig } from "./config.js";
import { readInstallState, writeInstallState } from "./init.js";
import {
  defaultSourceCheckoutPath,
  fleetPaths,
  isPrimarySourceCheckout,
  packageRoot,
} from "./paths.js";
import { installSkill } from "./skill.js";
import { runCommand } from "./util.js";

function readLegacyInstallState(home?: string): { repoPath?: string } | null {
  const file = path.join(fleetPaths(home).home, "install-state.json");
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as { repoPath?: string };
  } catch {
    return null;
  }
}

export function unusableRepoWarning(repoPath: string | undefined): string | undefined {
  if (!repoPath) return undefined;
  if (isPrimarySourceCheckout(repoPath)) return undefined;
  return `install.json repoPath 不是可同步的 git 源仓库: ${repoPath}（需要同时存在 .git 与 package.json，且不能是 .app 内捆绑副本）`;
}

export function missingSyncRepoError(recorded?: string): string {
  const fallback = defaultSourceCheckoutPath();
  return [
    "无法同步：找不到可用的 git 源仓库。",
    recorded ? `install.json 当前指向 ${recorded}。` : "install.json 未记录有效 repoPath。",
    `请把完整仓库放到 ${fallback}，或在 git checkout 中运行 acp-fleet init 后再执行 acp-fleet sync。`,
  ].join(" ");
}

export function resolveRepoPathForSync(home?: string): string {
  const recorded = [readInstallState(home)?.repoPath, readLegacyInstallState(home)?.repoPath];
  for (const candidate of recorded) {
    if (isPrimarySourceCheckout(candidate)) return candidate;
  }
  const fallbacks = [packageRoot(), defaultSourceCheckoutPath()];
  for (const candidate of fallbacks) {
    if (isPrimarySourceCheckout(candidate)) return candidate;
  }
  throw new Error(missingSyncRepoError(readInstallState(home)?.repoPath));
}

export async function syncFleet(home?: string, options: { dryRun?: boolean } = {}) {
  const recorded = readInstallState(home)?.repoPath;
  const warning = unusableRepoWarning(recorded);
  const repoPath = resolveRepoPathForSync(home);
  if (warning) {
    process.stderr.write(`${warning}；已改用 ${repoPath}\n`);
  }
  if (options.dryRun) {
    return {
      repoPath,
      pulled: false,
      pullOutput: "",
      skill: null,
      preservedLocalConfig: true,
      dryRun: true,
      warning,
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
    warning,
  };
}
