import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ensureRuntimeConfig, loadFleetConfig } from "../dist/config.js";
import { installSkill, listSkillSources, readSkillFrontmatter, skillStatus } from "../dist/skill.js";
import { repoRoot, tempDir } from "./helpers.mjs";

const SKILL_NAMES = ["acp-fleet", "fleet", "fleetgo", "fleetno", "plan-fleet", "rev-fleet"];
const HOST_ROOTS = [
  [".agents", "skills"],
  [".clavue", "skills"],
  [".gemini", "antigravity-cli", "skills"],
  [".cursor", "skills"],
  [".claude", "skills"],
  [".codex", "skills"],
  [".grok", "skills"],
];

test("all six fleet skills have clavue-compatible frontmatter", () => {
  const sources = listSkillSources();
  assert.deepEqual(
    sources.map((item) => item.name).sort(),
    [...SKILL_NAMES].sort(),
  );
  for (const name of SKILL_NAMES) {
    const frontmatter = readSkillFrontmatter(path.join(repoRoot, "skills", name, "SKILL.md"));
    assert.equal(frontmatter.name, name);
    assert.ok(frontmatter.description.length > 8);
  }
  const fleetno = readSkillFrontmatter(path.join(repoRoot, "skills", "fleetno", "SKILL.md"));
  assert.match(fleetno.description, /[\u4e00-\u9fff]/);
  const fleetgo = readSkillFrontmatter(path.join(repoRoot, "skills", "fleetgo", "SKILL.md"));
  assert.match(fleetgo.description, /[\u4e00-\u9fff]/);
});

test("install-skill writes all six skills into clavue, agents, and the other host roots", () => {
  const hostHome = tempDir("fleet-host-");
  const fleetHome = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOST_HOME = hostHome;
  process.env.ACP_FLEET_HOME = fleetHome;
  ensureRuntimeConfig({ home: fleetHome });

  const result = installSkill({ home: fleetHome });
  assert.equal(result.installed.length, 42);
  assert.equal(SKILL_NAMES.length * HOST_ROOTS.length, 42);

  for (const parts of HOST_ROOTS) {
    for (const name of SKILL_NAMES) {
      const skillFile = path.join(hostHome, ...parts, name, "SKILL.md");
      assert.equal(fs.existsSync(skillFile), true, skillFile);
      const frontmatter = readSkillFrontmatter(skillFile);
      assert.equal(frontmatter.name, name);
      assert.ok(frontmatter.description);
    }
  }

  const status = skillStatus(fleetHome);
  assert.equal(status.targets.length, 42);
  assert.equal(status.targets.every((item) => item.state === "linked" || item.state === "copied"), true);
  assert.ok(status.targets.some((item) => item.target.includes(`${path.sep}.clavue${path.sep}skills${path.sep}fleetgo`)));
  assert.ok(status.targets.some((item) => item.target.includes(`${path.sep}.clavue${path.sep}skills${path.sep}fleetno`)));
  assert.ok(status.targets.some((item) => item.target.includes(`${path.sep}.agents${path.sep}skills${path.sep}plan-fleet`)));
});

test("install-skill --target installs all six skills into one host root", () => {
  const hostHome = tempDir("fleet-host-");
  const fleetHome = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOST_HOME = hostHome;
  process.env.ACP_FLEET_HOME = fleetHome;
  const target = path.join(hostHome, ".clavue", "skills");
  const result = installSkill({ target, home: fleetHome });
  assert.equal(result.installed.length, 6);
  for (const name of SKILL_NAMES) {
    assert.equal(fs.existsSync(path.join(target, name, "SKILL.md")), true);
  }
  assert.equal(fs.existsSync(path.join(hostHome, ".cursor", "skills", "fleet", "SKILL.md")), false);
});

test("default config loads four-tier presets alongside existing workers", () => {
  const home = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOME = home;
  ensureRuntimeConfig({ home });
  const config = loadFleetConfig(home);

  assert.equal(config.workers["clavue-main"].command, "clavue-go");
  assert.equal(config.workers["clavue-main"].model, "clavue-5.6");
  assert.deepEqual(config.workers["clavue-main"].routeTiers, ["main", "plan", "review"]);
  assert.ok(config.workers["clavue-main"].args.includes("clavue-5.6"));

  assert.equal(config.workers["clavue-light"].model, "clavue-5.6-flash");
  assert.ok(config.workers["clavue-light"].concurrency > config.workers["clavue-main"].concurrency);
  assert.ok((config.workers["clavue-light"].maxConcurrency ?? 0) >= config.workers["clavue-light"].concurrency);

  assert.equal(config.workers["grok-main"].model, "grok-4.7");
  assert.ok(config.workers["grok-main"].args.includes("grok-4.7"));
  assert.equal(config.workers["grok-light"].model, "grok-4.7-build-fast");
  assert.ok(config.workers["grok-light"].args.includes("grok-4.7-build-fast"));
  assert.ok(config.workers["grok-light"].concurrency > config.workers["grok-main"].concurrency);

  for (const id of [
    "clavue-acp",
    "grok-acp",
    "grok-cli",
    "cursor-agent",
    "claude-code",
    "codex-cli",
    "gappne-mcp",
    "gappcar-mcp",
    "gapphy-mcp",
    "grok-bot",
    "muse-bridge",
  ]) {
    assert.ok(config.workers[id], id);
  }
});
