import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeInstallState, readInstallState } from "./init.js";
import { expandHome, skillSourceDir } from "./paths.js";
import { ensureDir } from "./util.js";

export function defaultSkillTargets(): string[] {
  return [
    path.join(os.homedir(), ".gemini", "antigravity-cli", "skills", "acp-fleet"),
    path.join(os.homedir(), ".cursor", "skills", "acp-fleet"),
    path.join(os.homedir(), ".claude", "skills", "acp-fleet"),
  ];
}

function copyDir(src: string, dest: string): void {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

export function installSkill(options: { target?: string; copy?: boolean; home?: string } = {}) {
  const source = skillSourceDir();
  if (!fs.existsSync(path.join(source, "SKILL.md"))) {
    throw new Error(`找不到 Skill 源目录: ${source}`);
  }
  const targets = options.target
    ? [path.basename(expandHome(options.target)) === "acp-fleet"
        ? expandHome(options.target)
        : path.join(expandHome(options.target), "acp-fleet")]
    : defaultSkillTargets();
  const installed: Array<{ target: string; mode: "link" | "copy" }> = [];
  for (const target of targets) {
    ensureDir(path.dirname(target));
    if (fs.existsSync(target) || fs.lstatSync(path.dirname(target), { throwIfNoEntry: false })) {
      try {
        fs.rmSync(target, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    if (!options.copy) {
      try {
        fs.symlinkSync(source, target, "dir");
        installed.push({ target, mode: "link" });
        continue;
      } catch {
        // fall through to copy
      }
    }
    copyDir(source, target);
    installed.push({ target, mode: "copy" });
  }
  const previous = readInstallState(options.home);
  writeInstallState(
    {
      skillTargets: [...new Set([...(previous?.skillTargets ?? []), ...installed.map((item) => item.target)])],
    },
    options.home,
  );
  return { source, installed };
}

export function skillStatus(home?: string) {
  const source = skillSourceDir();
  const targets = defaultSkillTargets().map((target) => {
    let state: "missing" | "linked" | "copied" | "broken" = "missing";
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        state = fs.existsSync(target) ? "linked" : "broken";
      } else if (stat.isDirectory() && fs.existsSync(path.join(target, "SKILL.md"))) {
        state = "copied";
      }
    } catch {
      state = "missing";
    }
    return { target, state };
  });
  return {
    source,
    sourceExists: fs.existsSync(path.join(source, "SKILL.md")),
    targets,
    recorded: readInstallState(home)?.skillTargets ?? [],
  };
}
