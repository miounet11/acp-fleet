import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ensureRuntimeConfig, loadFleetConfig } from "../dist/config.js";
import { writeInstallState } from "../dist/init.js";
import { installSkill, listSkillSources, readSkillFrontmatter, skillStatus } from "../dist/skill.js";
import { repoRoot, tempDir } from "./helpers.mjs";

const SKILL_NAMES = ["cc", "ccc", "cccc", "ccp", "ccr"];
const LEGACY_SKILL_NAMES = ["acp-fleet", "fleet", "fleetgo", "fleetno", "plan-fleet", "rev-fleet"];
const HOST_ROOTS = [
  [".agents", "skills"],
  [".clavue", "skills"],
  [".gemini", "antigravity-cli", "skills"],
  [".cursor", "skills"],
  [".claude", "skills"],
  [".codex", "skills"],
  [".grok", "skills"],
];

test("all five cc skills have clavue-compatible frontmatter", () => {
  const sources = listSkillSources();
  assert.deepEqual(
    sources.map((item) => item.name),
    SKILL_NAMES,
  );
  for (const name of SKILL_NAMES) {
    const frontmatter = readSkillFrontmatter(path.join(repoRoot, "skills", name, "SKILL.md"));
    assert.equal(frontmatter.name, name);
    assert.ok(frontmatter.description.length > 8);
    assert.match(frontmatter.description, /[\u4e00-\u9fff]/);
  }
  assert.equal(fs.existsSync(path.join(repoRoot, "skills", "cccc", "reference.md")), true);
  for (const name of LEGACY_SKILL_NAMES) {
    assert.equal(fs.existsSync(path.join(repoRoot, "skills", name)), false, name);
  }
});

test("install-skill writes all five cc skills into clavue, agents, and the other host roots", () => {
  const hostHome = tempDir("fleet-host-");
  const fleetHome = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOST_HOME = hostHome;
  process.env.ACP_FLEET_HOME = fleetHome;
  ensureRuntimeConfig({ home: fleetHome });

  const result = installSkill({ home: fleetHome });
  assert.equal(result.installed.length, 35);
  assert.equal(SKILL_NAMES.length * HOST_ROOTS.length, 35);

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
  assert.equal(status.targets.length, 35);
  assert.equal(status.targets.every((item) => item.state === "linked" || item.state === "copied"), true);
  assert.ok(status.targets.some((item) => item.target.includes(`${path.sep}.clavue${path.sep}skills${path.sep}ccc`)));
  assert.ok(status.targets.some((item) => item.target.includes(`${path.sep}.clavue${path.sep}skills${path.sep}cc`)));
  assert.ok(status.targets.some((item) => item.target.includes(`${path.sep}.agents${path.sep}skills${path.sep}ccp`)));
});

test("install-skill --target installs all five cc skills into one host root", () => {
  const hostHome = tempDir("fleet-host-");
  const fleetHome = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOST_HOME = hostHome;
  process.env.ACP_FLEET_HOME = fleetHome;
  const target = path.join(hostHome, ".clavue", "skills");
  const result = installSkill({ target, home: fleetHome });
  assert.equal(result.installed.length, 5);
  for (const name of SKILL_NAMES) {
    assert.equal(fs.existsSync(path.join(target, name, "SKILL.md")), true);
  }
  assert.equal(fs.existsSync(path.join(hostHome, ".cursor", "skills", "ccc", "SKILL.md")), false);
});

test("install-skill removes legacy repo symlinks and recorded copies, and keeps unrelated skills", () => {
  const hostHome = tempDir("fleet-host-");
  const fleetHome = tempDir("fleet-home-");
  process.env.ACP_FLEET_HOST_HOME = hostHome;
  process.env.ACP_FLEET_HOME = fleetHome;
  ensureRuntimeConfig({ home: fleetHome });

  const clavueRoot = path.join(hostHome, ".clavue", "skills");
  const cursorRoot = path.join(hostHome, ".cursor", "skills");
  const claudeRoot = path.join(hostHome, ".claude", "skills");
  fs.mkdirSync(clavueRoot, { recursive: true });
  fs.mkdirSync(cursorRoot, { recursive: true });
  fs.mkdirSync(claudeRoot, { recursive: true });

  const legacyLink = path.join(clavueRoot, "fleetgo");
  fs.symlinkSync(path.join(repoRoot, "skills", "ccc"), legacyLink, "dir");

  const brokenLegacy = path.join(clavueRoot, "fleetno");
  fs.symlinkSync(path.join(repoRoot, "skills", "fleetno"), brokenLegacy, "dir");

  const unrelated = path.join(cursorRoot, "fleet");
  fs.mkdirSync(unrelated, { recursive: true });
  fs.writeFileSync(
    path.join(unrelated, "SKILL.md"),
    "---\nname: fleet\ndescription: unrelated local skill kept on purpose\n---\n\n# fleet\n",
  );

  const foreignLink = path.join(cursorRoot, "plan-fleet");
  const foreignSource = tempDir("foreign-skill-");
  fs.writeFileSync(
    path.join(foreignSource, "SKILL.md"),
    "---\nname: plan-fleet\ndescription: foreign skill that does not belong to this repo\n---\n\n# plan-fleet\n",
  );
  fs.symlinkSync(foreignSource, foreignLink, "dir");

  const recordedCopy = path.join(claudeRoot, "rev-fleet");
  fs.mkdirSync(recordedCopy, { recursive: true });
  fs.writeFileSync(
    path.join(recordedCopy, "SKILL.md"),
    "---\nname: rev-fleet\ndescription: previously installed copy recorded by acp-fleet\n---\n\n# rev-fleet\n",
  );
  writeInstallState({ repoPath: repoRoot, skillTargets: [recordedCopy] }, fleetHome);

  const result = installSkill({ home: fleetHome });
  assert.ok(result.removedLegacy.includes(legacyLink));
  assert.ok(result.removedLegacy.includes(brokenLegacy));
  assert.ok(result.removedLegacy.includes(recordedCopy));
  assert.equal(fs.existsSync(legacyLink), false);
  assert.equal(fs.existsSync(brokenLegacy), false);
  assert.equal(fs.existsSync(recordedCopy), false);
  assert.equal(fs.existsSync(path.join(unrelated, "SKILL.md")), true);
  assert.equal(fs.lstatSync(foreignLink).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(clavueRoot, "ccc", "SKILL.md")), true);
  for (const name of LEGACY_SKILL_NAMES) {
    assert.equal(fs.existsSync(path.join(clavueRoot, name)), false, name);
  }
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
