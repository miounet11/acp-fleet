import type { NodeAdapter, WorkerConfig, WorkerKind } from "../types.js";
import { acpStdioAdapter } from "./acp.js";
import { botHttpAdapter } from "./bot-http.js";
import { cliJsonAdapter } from "./cli.js";
import { mcpExternalAdapter } from "./mcp.js";

const ADAPTERS: Record<string, NodeAdapter> = {
  "acp-stdio": acpStdioAdapter,
  "cli-json": cliJsonAdapter,
  "mcp-external": mcpExternalAdapter,
  "mcp-research": mcpExternalAdapter,
  "bot-http": botHttpAdapter,
};

export function getAdapter(kind: WorkerKind | string): NodeAdapter {
  const adapter = ADAPTERS[kind];
  if (!adapter) throw new Error(`不支持的节点类型: ${kind}`);
  return adapter;
}

export function getAdapterForWorker(worker: WorkerConfig): NodeAdapter {
  return getAdapter(worker.kind);
}
