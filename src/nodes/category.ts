import type { NodeCategory, WorkerConfig, WorkerKind } from "../types.js";

export function nodeCategory(kind: WorkerKind | string | undefined): NodeCategory {
  if (kind === "bot-http") return "Bot";
  if (kind === "mcp-external" || kind === "mcp-research") return "MCP";
  return "CLI";
}

export function withCategory(worker: WorkerConfig): WorkerConfig {
  return { ...worker, category: worker.category ?? nodeCategory(worker.kind) };
}
