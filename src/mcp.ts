import { cleanupRuns } from "./cleanup.js";
import { collectRun } from "./collect.js";
import { loadFleetConfig } from "./config.js";
import { dispatchManifest, normalizeManifest, resumeRun } from "./dispatch.js";
import { probeMachine } from "./probe.js";
import { listRuns, loadRun } from "./runs.js";
import type { JsonRpcMessage } from "./types.js";

const TOOLS = [
  {
    name: "fleet_probe",
    description: "Probe local ACP/CLI workers and report ready status.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "fleet_list_workers",
    description: "List registered ACP workers and research-tier resources.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "fleet_dispatch",
    description: "Dispatch isolated worktree tasks from a manifest. Tasks may declare dependsOn or depends_on for DAG wave execution.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        baseBranch: { type: "string" },
        concurrency: { type: "number" },
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              worker: { type: "string" },
              prompt: { type: "string" },
              writeScope: { type: "array", items: { type: "string" } },
              dependsOn: { type: "array", items: { type: "string" } },
              depends_on: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
      required: ["repo", "tasks"],
    },
  },
  {
    name: "fleet_resume",
    description: "Resume an interrupted, timed-out, or failed run from saved state and continuationId.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" } },
      required: ["runId"],
    },
  },
  {
    name: "fleet_status",
    description: "Get one run or list recent runs.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" } },
    },
  },
  {
    name: "fleet_collect",
    description: "Collect diffs for a run. Set merge=true to merge verified branches.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" }, merge: { type: "boolean" } },
      required: ["runId"],
    },
  },
  {
    name: "fleet_cleanup",
    description: "Clean worktrees and stale processes for a run or all finished runs.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" }, allFinished: { type: "boolean" } },
    },
  },
];

export function mcpConfigSnippet(): string {
  return JSON.stringify(
    {
      mcpServers: {
        "acp-fleet": {
          command: "acp-fleet",
          args: ["mcp"],
        },
      },
    },
    null,
    2,
  );
}

async function callTool(name: string, args: Record<string, unknown>) {
  switch (name) {
    case "fleet_probe":
      return probeMachine();
    case "fleet_list_workers": {
      const config = loadFleetConfig();
      return { workers: config.workers, research: config.research, routing: config.routing };
    }
    case "fleet_dispatch":
      return dispatchManifest(normalizeManifest(args));
    case "fleet_resume":
      return resumeRun(String(args.runId));
    case "fleet_status": {
      const { reconcileStaleRuns } = await import("./reconcile.js");
      reconcileStaleRuns();
      return args.runId ? loadRun(String(args.runId)) : listRuns();
    }
    case "fleet_collect":
      return collectRun(String(args.runId), { merge: Boolean(args.merge) });
    case "fleet_cleanup":
      return cleanupRuns({
        runId: args.runId ? String(args.runId) : undefined,
        allFinished: Boolean(args.allFinished ?? !args.runId),
      });
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

function writeMessage(message: unknown): void {
  const json = JSON.stringify(message);
  const payload = `Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`;
  process.stdout.write(payload);
}

export async function startMcpServer(): Promise<void> {
  process.stderr.write(`ACP Fleet MCP server ready\n${mcpConfigSnippet()}\n`);
  const MAX_MCP_BUFFER_BYTES = 16 * 1024 * 1024;
  let buffer = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    const next = Buffer.concat([buffer, chunk as Buffer]);
    if (next.length > MAX_MCP_BUFFER_BYTES) {
      process.stderr.write(`ACP Fleet MCP dropped oversized stdin buffer (${next.length} bytes)\n`);
      buffer = Buffer.alloc(0);
      return;
    }
    buffer = next;
    void drain();
  });

  async function drain() {
    while (true) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        const newline = buffer.indexOf("\n");
        if (newline >= 0 && !buffer.slice(0, newline).toString("utf8").toLowerCase().includes("content-length")) {
          const line = buffer.slice(0, newline).toString("utf8").trim();
          buffer = buffer.slice(newline + 1);
          if (line) await handle(JSON.parse(line) as JsonRpcMessage);
          continue;
        }
        return;
      }
      const header = buffer.slice(0, headerEnd).toString("utf8");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        buffer = buffer.slice(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (!Number.isFinite(length) || length < 0 || length > MAX_MCP_BUFFER_BYTES) {
        buffer = buffer.slice(headerEnd + 4);
        continue;
      }
      if (buffer.length < start + length) return;
      const body = buffer.slice(start, start + length).toString("utf8");
      buffer = buffer.slice(start + length);
      await handle(JSON.parse(body) as JsonRpcMessage);
    }
  }

  async function handle(message: JsonRpcMessage) {
    if (!message.method) return;
    if (message.method === "notifications/initialized" || message.method === "initialized") return;
    if (message.id === undefined || message.id === null) return;
    try {
      if (message.method === "initialize") {
        writeMessage({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "acp-fleet", version: "0.1.0" },
          },
        });
        return;
      }
      if (message.method === "ping") {
        writeMessage({ jsonrpc: "2.0", id: message.id, result: {} });
        return;
      }
      if (message.method === "tools/list") {
        writeMessage({ jsonrpc: "2.0", id: message.id, result: { tools: TOOLS } });
        return;
      }
      if (message.method === "tools/call") {
        const params = (message.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        const result = await callTool(String(params.name ?? ""), params.arguments ?? {});
        writeMessage({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          },
        });
        return;
      }
      writeMessage({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `Method not found: ${message.method}` },
      });
    } catch (error) {
      writeMessage({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
      });
    }
  }
}
