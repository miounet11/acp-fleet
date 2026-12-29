import fs from "node:fs";
import path from "node:path";
import { refreshSharedConfig } from "./config.js";
import { readInstallState, writeInstallState } from "./init.js";
import { packageRoot } from "./paths.js";
import { installSkill } from "./skill.js";
import { runCommand } from "./util.js";

export async function syncFleet(home?: string) {
  const install = readInstallState(home);
  const repoPath = install?.repoPath && fs.existsSync(install.repoPath) ? install.repoPath : packageRoot();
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
