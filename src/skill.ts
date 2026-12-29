import fs from "node:fs";
import path from "node:path";
import { hostHome } from "./hosts.js";
import { writeInstallState, readInstallState } from "./init.js";
import { expandHome, skillSourceDir, skillsRootDir } from "./paths.js";
import { ensureDir } from "./util.js";

export const FLEET_SKILL_NAMES = ["acp-fleet", "fleet", "fleetgo", "fleetno", "plan-fleet", "rev-fleet"] as const;

export interface SkillFrontmatter {
  name: string;
  description: string;
}

export function defaultSkillRoots(home = hostHome()): string[] {
  return [
    path.join(home, ".agents", "skills"),
    path.join(home, ".clavue", "skills"),
    path.join(home, ".gemini", "antigravity-cli", "skills"),
    path.join(home, ".cursor", "skills"),
    path.join(home, ".claude", "skills"),
    path.join(home, ".codex", "skills"),
    path.join(home, ".grok", "skills"),
  ];
}

export function listSkillSources(): Array<{ name: string; source: string }> {
  const root = skillsRootDir();
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, "SKILL.md")))
    .map((entry) => ({ name: entry.name, source: path.join(root, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function readSkillFrontmatter(skillFile: string): SkillFrontmatter {
  const text = fs.readFileSync(skillFile, "utf8");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) throw new Error(`Skill 缺少 YAML frontmatter: ${skillFile}`);
  const block = match[1] ?? "";
  const name = block.match(/^name:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
  const description = block.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
  if (!name || !description) {
    throw new Error(`Skill frontmatter 需要非空 name 和 description: ${skillFile}`);
  }
  return { name, description };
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

function installOne(source: string, target: string, copy?: boolean): { target: string; mode: "link" | "copy" } {
  ensureDir(path.dirname(target));
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // ignore
  }
  if (!copy) {
    try {
      fs.symlinkSync(source, target, "dir");
      return { target, mode: "link" };
    } catch {
      // fall through to copy
    }
  }
  copyDir(source, target);
  return { target, mode: "copy" };
}

function resolveInstallRoots(target?: string): string[] {
  if (!target) return defaultSkillRoots();
  const resolved = expandHome(target);
  const base = path.basename(resolved);
  if (FLEET_SKILL_NAMES.includes(base as (typeof FLEET_SKILL_NAMES)[number]) || fs.existsSync(path.join(resolved, "SKILL.md"))) {
    return [path.dirname(resolved)];
  }
  return [resolved];
}

export function defaultSkillTargets(home = hostHome()): string[] {
  return defaultSkillRoots(home).flatMap((root) => listSkillSources().map((skill) => path.join(root, skill.name)));
}

export function installSkill(options: { target?: string; copy?: boolean; home?: string } = {}) {
  const skills = listSkillSources();
  if (skills.length === 0) {
    throw new Error(`找不到 Skill 源目录: ${skillsRootDir()}`);
  }
  for (const skill of skills) readSkillFrontmatter(path.join(skill.source, "SKILL.md"));

  const roots = resolveInstallRoots(options.target);
  const installed: Array<{ target: string; skill: string; mode: "link" | "copy" }> = [];
  for (const root of roots) {
    ensureDir(root);
    for (const skill of skills) {
      const result = installOne(skill.source, path.join(root, skill.name), options.copy);
      installed.push({ ...result, skill: skill.name });
    }
  }
  const previous = readInstallState(options.home);
  writeInstallState(
    {
      skillTargets: [...new Set([...(previous?.skillTargets ?? []), ...installed.map((item) => item.target)])],
    },
    options.home,
  );
  return { source: skillsRootDir(), skills: skills.map((item) => item.name), installed };
}

function targetState(target: string): "missing" | "linked" | "copied" | "broken" {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) return fs.existsSync(target) ? "linked" : "broken";
    if (stat.isDirectory() && fs.existsSync(path.join(target, "SKILL.md"))) return "copied";
  } catch {
    return "missing";
  }
  return "missing";
}

export function skillStatus(home?: string) {
  const skills = listSkillSources().map((skill) => {
    const frontmatter = readSkillFrontmatter(path.join(skill.source, "SKILL.md"));
    return { ...skill, ...frontmatter };
  });
  const roots = defaultSkillRoots();
  const targets = roots.flatMap((root) =>
    skills.map((skill) => {
      const target = path.join(root, skill.name);
      return {
        host: root,
        skill: skill.name,
        name: skill.name,
        target,
        state: targetState(target),
      };
    }),
  );
  return {
    source: skillsRootDir(),
    sourceExists: skills.every((skill) => fs.existsSync(path.join(skill.source, "SKILL.md"))),
    skills,
    roots,
    targets,
    recorded: readInstallState(home)?.skillTargets ?? [],
    legacySource: skillSourceDir(),
  };
}
