import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function tempDir(prefix = "acp-fleet-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export function initGitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "fleet@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "ACP Fleet Test"], { cwd: dir });
  writeFile(path.join(dir, "README.md"), "demo\n");
  writeFile(path.join(dir, "src", ".keep"), "");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

export function writeLocalFleet(home, workers) {
  fs.mkdirSync(home, { recursive: true });
  const yaml = [
    "workers:",
    ...Object.entries(workers).flatMap(([id, worker]) => {
      const lines = [`  ${id}:`];
      for (const [key, value] of Object.entries(worker)) {
        if (Array.isArray(value)) lines.push(`    ${key}: [${value.map((item) => JSON.stringify(item)).join(", ")}]`);
        else if (typeof value === "string") lines.push(`    ${key}: ${JSON.stringify(value)}`);
        else if (value && typeof value === "object") {
          lines.push(`    ${key}:`);
          for (const [nestedKey, nestedValue] of Object.entries(value)) {
            lines.push(`      ${nestedKey}: ${JSON.stringify(nestedValue)}`);
          }
        } else lines.push(`    ${key}: ${value}`);
      }
      return lines;
    }),
    "",
  ].join("\n");
  fs.writeFileSync(path.join(home, "fleet.local.yaml"), yaml);
}
