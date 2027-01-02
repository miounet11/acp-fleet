import path from "node:path";
import { minimatch } from "minimatch";
import type { ChangedFile, ScopeReport } from "./types.js";
import { toPosix } from "./util.js";

const MATCH_OPTS = { dot: true, nocase: process.platform === "win32" } as const;

const IGNORED_DIR_NAMES = new Set([
  ".pnpm-store",
  "__pycache__",
  "node_modules",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".next",
  ".turbo",
  ".vite",
  ".cache",
  ".swift-tmp",
  ".dd",
]);

const IGNORED_FILE_NAMES = new Set([".ds_store"]);

export function isIgnoredWriteScopeDirName(name: string): boolean {
  if (!name) return false;
  if (IGNORED_DIR_NAMES.has(name)) return true;
  const lower = name.toLowerCase();
  if (IGNORED_DIR_NAMES.has(lower)) return true;
  return lower === ".npm-cache" || lower.startsWith(".npm-cache");
}

export function normalizeRepoPath(filePath: string, repoRoot?: string): string {
  let value = filePath.trim();
  if (!value) return "";
  if (repoRoot && path.isAbsolute(value)) {
    value = path.relative(repoRoot, value);
  }
  value = toPosix(value).replace(/^\.\//, "");
  if (value.startsWith("../") || value === "..") {
    return value;
  }
  return value.replace(/^\/+/, "");
}

export function isIgnoredWriteScopePath(filePath: string, repoRoot?: string): boolean {
  const normalized = normalizeRepoPath(filePath, repoRoot);
  if (!normalized) return false;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.some((part) => isIgnoredWriteScopeDirName(part))) return true;
  const base = parts[parts.length - 1] ?? "";
  if (IGNORED_FILE_NAMES.has(base.toLowerCase())) return true;
  if (base.endsWith(".pyc") || base.endsWith(".pyo")) return true;
  return false;
}

export function patternMatches(filePath: string, pattern: string): boolean {
  const file = normalizeRepoPath(filePath);
  const raw = pattern.trim();
  if (!file || !raw) return false;
  const glob = toPosix(raw).replace(/^\.\//, "");
  if (glob === "**" || glob === "**/*" || glob === "*") return true;
  if (!glob.includes("*") && !glob.includes("?") && !glob.includes("[") && !glob.includes("{")) {
    if (glob.endsWith("/")) return file === glob.slice(0, -1) || file.startsWith(glob);
    return file === glob || file.startsWith(`${glob}/`);
  }
  if (minimatch(file, glob, MATCH_OPTS)) return true;
  if (!glob.endsWith("/**") && minimatch(file, `${glob}/**`, MATCH_OPTS)) return true;
  return false;
}

export function isPathInside(parent: string, target: string): boolean {
  const root = path.resolve(parent);
  const resolved = path.resolve(target);
  const relative = path.relative(root, resolved);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function validateWriteScope(
  changed: ChangedFile[],
  writeScope: string[],
  repoRoot?: string,
): ScopeReport {
  const scopes = writeScope.map((item) => item.trim()).filter(Boolean);
  const normalized = changed.map((item) => ({
    ...item,
    path: normalizeRepoPath(item.path, repoRoot),
  }));
  if (scopes.length === 0) {
    const violations = normalized
      .filter((item) => item.path && !isIgnoredWriteScopePath(item.path))
      .map((item) => item.path);
    return {
      ok: violations.length === 0,
      writeScope: scopes,
      changed: normalized,
      violations,
    };
  }
  const violations = normalized
    .filter(
      (item) =>
        item.path &&
        !isIgnoredWriteScopePath(item.path) &&
        !scopes.some((pattern) => patternMatches(item.path, pattern)),
    )
    .map((item) => item.path);
  return {
    ok: violations.length === 0,
    writeScope: scopes,
    changed: normalized,
    violations,
  };
}

export function assertWriteAllowed(
  absPath: string,
  worktreeRoot: string,
  writeScope: string[],
): { ok: true; relative: string } | { ok: false; reason: string } {
  if (!isPathInside(worktreeRoot, absPath)) {
    return { ok: false, reason: `path escapes worktree: ${absPath}` };
  }
  const relative = normalizeRepoPath(absPath, worktreeRoot);
  if (isIgnoredWriteScopePath(relative)) {
    return { ok: true, relative };
  }
  if (!writeScope.some((pattern) => patternMatches(relative, pattern))) {
    return { ok: false, reason: `path outside writeScope: ${relative}` };
  }
  return { ok: true, relative };
}
