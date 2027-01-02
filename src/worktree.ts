import fs from "node:fs";
import path from "node:path";
import { worktreeRoot } from "./paths.js";
import type { ChangedFile } from "./types.js";
import {
  BoundedCapture,
  DIFF_CAPTURE_CHARS,
  ensureDir,
  GIT_LIST_CAPTURE_CHARS,
  readTextBounded,
  runCommand,
  toPosix,
} from "./util.js";

export async function git(repo: string, args: string[], timeoutMs = 30000) {
  const result = await runCommand("git", ["-C", repo, ...args], { timeoutMs });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout.trim();
}

export async function resolveBaseBranch(repo: string, requested?: string): Promise<string> {
  if (requested) return requested;
  const current = await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (current && current !== "HEAD") return current;
  return "HEAD";
}

export async function createWorktree(options: {
  repo: string;
  runId: string;
  taskId: string;
  baseBranch: string;
  home?: string;
}): Promise<{ worktreePath: string; branch: string }> {
  const branch = `acp-fleet/${options.runId}/${options.taskId}`.replace(/[^A-Za-z0-9._/-]/g, "-");
  const worktreePath = path.join(worktreeRoot(options.runId, options.home), options.taskId);
  ensureDir(path.dirname(worktreePath));
  if (fs.existsSync(worktreePath)) {
    return { worktreePath, branch };
  }
  const existing = await runCommand("git", ["-C", options.repo, "rev-parse", "--verify", branch], { timeoutMs: 15000 });
  if (existing.exitCode === 0) {
    await git(options.repo, ["worktree", "add", worktreePath, branch], 60000);
    return { worktreePath, branch };
  }
  await git(options.repo, ["worktree", "add", "-b", branch, worktreePath, options.baseBranch], 60000);
  return { worktreePath, branch };
}

export async function ensureWorktree(options: {
  repo: string;
  runId: string;
  taskId: string;
  baseBranch: string;
  home?: string;
  worktreePath?: string;
  branch?: string;
}): Promise<{ worktreePath: string; branch: string }> {
  if (options.worktreePath && fs.existsSync(options.worktreePath)) {
    return {
      worktreePath: options.worktreePath,
      branch: options.branch || `acp-fleet/${options.runId}/${options.taskId}`.replace(/[^A-Za-z0-9._/-]/g, "-"),
    };
  }
  return createWorktree(options);
}

export async function removeWorktree(repo: string, worktreePath: string, branch?: string): Promise<void> {
  if (fs.existsSync(worktreePath)) {
    const result = await runCommand("git", ["-C", repo, "worktree", "remove", "--force", worktreePath], {
      timeoutMs: 30000,
    });
    if (result.exitCode !== 0 && fs.existsSync(worktreePath)) {
      fs.rmSync(worktreePath, { recursive: true, force: true });
      await runCommand("git", ["-C", repo, "worktree", "prune"], { timeoutMs: 15000 });
    }
  } else {
    await runCommand("git", ["-C", repo, "worktree", "prune"], { timeoutMs: 15000 });
  }
  if (branch) {
    await runCommand("git", ["-C", repo, "branch", "-D", branch], { timeoutMs: 15000 });
  }
}

export async function listChangedFiles(worktreePath: string, baseBranch: string): Promise<ChangedFile[]> {
  const files = new Map<string, string>();
  const committed = await runCommand(
    "git",
    ["-C", worktreePath, "diff", "--name-status", `${baseBranch}...HEAD`],
    { timeoutMs: 30000, maxCaptureChars: GIT_LIST_CAPTURE_CHARS },
  );
  if (committed.exitCode === 0) {
    for (const line of committed.stdout.split("\n")) {
      const parsed = parseNameStatus(line);
      if (parsed) files.set(parsed.path, parsed.status);
    }
  }
  const porcelain = await runCommand("git", ["-C", worktreePath, "status", "--porcelain", "-uall"], {
    timeoutMs: 30000,
    maxCaptureChars: GIT_LIST_CAPTURE_CHARS,
  });
  if (porcelain.exitCode !== 0) {
    throw new Error(`git status failed: ${porcelain.stderr}`);
  }
  for (const line of porcelain.stdout.split("\n")) {
    const parsed = parsePorcelain(line);
    if (parsed) files.set(parsed.path, parsed.status);
  }
  return [...files.entries()].map(([file, status]) => ({ path: toPosix(file), status }));
}

export async function diffPatch(worktreePath: string, baseBranch: string): Promise<string> {
  const committed = await runCommand("git", ["-C", worktreePath, "diff", `${baseBranch}...HEAD`], {
    timeoutMs: 30000,
    maxCaptureChars: DIFF_CAPTURE_CHARS,
  });
  const dirty = await runCommand("git", ["-C", worktreePath, "diff", "HEAD"], {
    timeoutMs: 30000,
    maxCaptureChars: DIFF_CAPTURE_CHARS,
  });
  const untracked = await runCommand(
    "git",
    ["-C", worktreePath, "ls-files", "--others", "--exclude-standard"],
    { timeoutMs: 30000, maxCaptureChars: GIT_LIST_CAPTURE_CHARS },
  );
  const capture = new BoundedCapture(DIFF_CAPTURE_CHARS);
  if (committed.stdout) capture.append(committed.stdout);
  if (dirty.stdout) {
    if (committed.stdout) capture.append("\n");
    capture.append(dirty.stdout);
  }
  for (const file of untracked.stdout.split("\n").map((item) => item.trim()).filter(Boolean)) {
    const abs = path.join(worktreePath, file);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
    const content = readTextBounded(abs, DIFF_CAPTURE_CHARS);
    capture.append(`\ndiff --git a/${file} b/${file}\nnew file\n--- /dev/null\n+++ b/${file}\n${content}`);
  }
  return capture.toString();
}

function parseNameStatus(line: string): ChangedFile | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const parts = trimmed.split("\t");
  if (parts.length < 2) return null;
  const status = parts[0] ?? "";
  const file = parts[parts.length - 1] ?? "";
  return { path: file, status };
}

function parsePorcelain(line: string): ChangedFile | null {
  if (!line.trim()) return null;
  const status = line.slice(0, 2).trim() || line.slice(0, 2);
  let file = line.slice(3);
  if (file.includes(" -> ")) {
    file = file.split(" -> ").pop() ?? file;
  }
  file = file.replace(/^"+|"+$/g, "");
  return { path: file, status };
}

export async function mergeBranch(repo: string, branch: string): Promise<string> {
  return git(repo, ["merge", "--no-ff", "--no-edit", branch], 60000);
}
