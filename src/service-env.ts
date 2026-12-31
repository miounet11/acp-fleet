import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageRoot } from "./paths.js";

export function resolvedCliJs(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(packageRoot(), "dist", "cli.js"),
    path.join(here, "cli.js"),
    process.argv[1] ?? "",
  ];
  for (const candidate of candidates) {
    if (candidate && candidate.endsWith(".js") && fs.existsSync(candidate)) {
      return path.resolve(candidate);
    }
  }
  return path.resolve(path.join(packageRoot(), "dist", "cli.js"));
}

export function servicePathEnv(extraPath = process.env.PATH ?? ""): string {
  const home = os.homedir();
  const parts = [
    path.dirname(process.execPath),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".clavue", "bin"),
    "/usr/bin",
    "/bin",
    ...extraPath.split(path.delimiter),
  ];
  return [...new Set(parts.filter(Boolean))].join(path.delimiter);
}

export function fleetServiceCommand(args: string[]): { program: string; args: string[] } {
  return {
    program: process.execPath,
    args: [resolvedCliJs(), ...args],
  };
}

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
