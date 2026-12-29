import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCommand, which } from "./util.js";

export interface BinaryHit {
  name: string;
  path: string;
  realPath: string;
  version: string | null;
}

export interface BinaryInspection {
  name: string;
  preferred: string | null;
  hits: BinaryHit[];
  warnings: string[];
}

function volumePrefix(): string {
  return process.env.ACP_FLEET_VOLUME_PREFIX || "/Volumes/";
}

function pathDirs(): string[] {
  return (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile() || fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

export function findAllBinaries(name: string): string[] {
  if (!name) return [];
  if (name.includes("/") || name.includes("\\")) {
    return fs.existsSync(name) ? [path.resolve(name)] : [];
  }
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const dir of pathDirs()) {
    const candidate = path.join(dir, name);
    if (!isExecutable(candidate)) continue;
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    hits.push(resolved);
  }
  return hits;
}

export function realBinaryPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

export function isExternalVolumePath(file: string | null | undefined): boolean {
  if (!file) return false;
  const prefix = volumePrefix();
  const real = realBinaryPath(file);
  return file.startsWith(prefix) || real.startsWith(prefix) || file.includes(prefix) || real.includes(prefix);
}

function knownCandidates(name: string): string[] {
  const home = process.env.ACP_FLEET_HOST_HOME || os.homedir();
  const map: Record<string, string[]> = {
    "clavue-go": [path.join(home, ".clavue", "bin", "clavue-go"), path.join(home, ".local", "bin", "clavue-go")],
    grok: [path.join(home, ".grok", "bin", "grok"), path.join(home, ".local", "bin", "grok")],
    "cursor-agent": [path.join(home, ".local", "bin", "cursor-agent")],
    claude: [path.join(home, ".local", "bin", "claude"), path.join(home, ".npm-global", "bin", "claude")],
    codex: [path.join(home, ".npm-global", "bin", "codex"), path.join(home, ".local", "bin", "codex")],
    geminidock: [path.join(home, ".local", "bin", "geminidock")],
  };
  return (map[name] ?? []).filter((item) => isExecutable(item));
}

async function readVersion(file: string): Promise<string | null> {
  const result = await runCommand(file, ["--version"], { timeoutMs: 4000 });
  const text = `${result.stdout}\n${result.stderr}`.trim().split("\n")[0] ?? "";
  return text || null;
}

function compareVersion(a: string | null, b: string | null): number {
  const parse = (value: string | null) =>
    (value ?? "")
      .match(/\d+/g)
      ?.map(Number) ?? [];
  const left = parse(a);
  const right = parse(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const GENERIC_RUNTIMES = new Set(["node", "python", "python3", "bash", "sh"]);

export async function inspectBinary(
  name: string,
  options: { probeVersion?: boolean; warnDuplicates?: boolean } = {},
): Promise<BinaryInspection> {
  const paths = [...new Set([...knownCandidates(name), ...findAllBinaries(name)])];
  const hits: BinaryHit[] = [];
  for (const file of paths) {
    hits.push({
      name,
      path: file,
      realPath: realBinaryPath(file),
      version: options.probeVersion === false ? null : await readVersion(file),
    });
  }
  const warnings: string[] = [];
  const uniqueReal = [...new Set(hits.map((item) => item.realPath))];
  const warnDuplicates = options.warnDuplicates ?? !GENERIC_RUNTIMES.has(name);
  if (warnDuplicates && uniqueReal.length > 1) {
    warnings.push(
      `发现多个 ${name} 二进制: ${hits.map((item) => `${item.path}${item.version ? ` (${item.version})` : ""}`).join(" ; ")}`,
    );
  }
  for (const hit of hits) {
    if (isExternalVolumePath(hit.path) || isExternalVolumePath(hit.realPath)) {
      warnings.push(`${name} 位于外部卷或指向外部卷: ${hit.path} -> ${hit.realPath}`);
    }
  }

  let preferred = hits[0]?.path ?? which(name);
  if (name === "codex") {
    const npmGlobal = hits.find((item) => item.path.includes(`${path.sep}.npm-global${path.sep}bin${path.sep}codex`));
    if (npmGlobal) preferred = npmGlobal.path;
    else if (hits.length > 1) {
      preferred = [...hits].sort((a, b) => compareVersion(b.version, a.version))[0]?.path ?? preferred;
    }
  } else if (hits.length > 1) {
    preferred = [...hits].sort((a, b) => compareVersion(b.version, a.version))[0]?.path ?? preferred;
  }

  return { name, preferred: preferred ?? null, hits, warnings };
}

export async function resolveWorkerCommand(command: string): Promise<string> {
  if (!command) return command;
  if (command === "agent") {
    throw new Error("禁止使用裸命令 agent，请显式指定 clavue-go、grok 或 cursor-agent");
  }
  if (command.includes("/") || command.includes("\\")) return command;
  const inspected = await inspectBinary(command, { probeVersion: command === "codex" });
  return inspected.preferred ?? command;
}

export async function detectAgentAliasCollisions(): Promise<string[]> {
  const warnings: string[] = [];
  const agentHits = findAllBinaries("agent");
  if (agentHits.length === 0) return warnings;
  const clavue = (await inspectBinary("clavue-go", { probeVersion: false })).hits;
  const grok = (await inspectBinary("grok", { probeVersion: false })).hits;
  const cursor = (await inspectBinary("cursor-agent", { probeVersion: false })).hits;
  const owners = new Map<string, string>();
  for (const hit of [...clavue, ...grok, ...cursor]) owners.set(hit.realPath, hit.name);
  const resolved = agentHits.map((item) => ({ path: item, real: realBinaryPath(item), owner: owners.get(realBinaryPath(item)) }));
  const ownerNames = [...new Set(resolved.map((item) => item.owner).filter(Boolean))];
  if (ownerNames.length > 1 || (clavue.length > 0 && grok.length > 0)) {
    warnings.push(
      `检测到 agent 别名冲突: ${resolved
        .map((item) => `${item.path} -> ${item.real}${item.owner ? ` (${item.owner})` : ""}`)
        .join(" ; ")}。请始终使用 clavue-go / grok / cursor-agent，不要调用裸 agent。`,
    );
  } else if (agentHits.length > 0) {
    warnings.push(
      `检测到裸命令 agent (${agentHits.join(", ")})。clavue / grok / cursor 都可能占用该别名，Fleet 只调用显式二进制。`,
    );
  }
  return warnings;
}
