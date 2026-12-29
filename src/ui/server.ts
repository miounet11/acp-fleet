import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { URL } from "node:url";
import { cleanupRuns } from "../cleanup.js";
import { collectRun } from "../collect.js";
import {
  configFileSummary,
  listCodingWorkers,
  loadFleetConfig,
  upsertLocalWorker,
  writeLocalOverride,
} from "../config.js";
import { dispatchManifest, normalizeManifest, startDispatch, startResume } from "../dispatch.js";
import { tryLoadState } from "../state.js";
import { initFleet } from "../init.js";
import { mcpConfigSnippet } from "../mcp.js";
import { fleetHome, webRoot } from "../paths.js";
import { probeMachine } from "../probe.js";
import { runSetup } from "../setup.js";
import { listRuns, loadRun, readTaskLogs, summarizeRuns } from "../runs.js";
import { skillStatus } from "../skill.js";
import type { WorkerConfig } from "../types.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": typeof body === "string" || Buffer.isBuffer(body) ? headers["content-type"] ?? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(payload);
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  return JSON.parse(text);
}

function demoMode(home = fleetHome()): boolean {
  return !fs.existsSync(path.join(home, "runs")) || listRuns(home).length === 0;
}

function onboardingPayload() {
  const repoGuess = process.cwd();
  const repoUrl = "https://github.com/miounet11/acp-fleet";
  const oneLiner =
    "curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash";
  return {
    repoUrl,
    bootstrap: oneLiner,
    bootstrapService: `${oneLiner} -s -- --service`,
    bootstrapStartUi: `${oneLiner} -s -- --start-ui`,
    bootstrapSetupAll: `${oneLiner} -s -- --setup-all`,
    setup: "acp-fleet setup --all",
    setupDryRun: "acp-fleet setup --all --dry-run",
    setupMcp: "acp-fleet setup --with mcp-hosts",
    bootstrapLocal: `cd ${repoGuess} && ./scripts/bootstrap.sh`,
    ui: "acp-fleet ui --port 4310",
    service: "acp-fleet service install",
    probe: "acp-fleet probe",
    skill: "acp-fleet install-skill",
    sync: "acp-fleet sync",
    mcp: JSON.parse(mcpConfigSnippet()),
    skillStatus: skillStatus(),
    config: configFileSummary(),
  };
}

export function createUiServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const { pathname } = url;

      if (pathname === "/api/health") {
        send(res, 200, { ok: true, demo: demoMode(), home: fleetHome() });
        return;
      }
      if (pathname === "/api/overview" && req.method === "GET") {
        initFleet();
        const config = loadFleetConfig();
        const probe = await probeMachine(config);
        const runs = listRuns();
        send(res, 200, {
          demo: demoMode(),
          config: {
            routing: config.routing,
            research: config.research,
            orchestrator: config.orchestrator,
            concurrency: config.concurrency,
          },
          probe,
          metrics: summarizeRuns(runs),
          recentRuns: runs.slice(0, 8),
        });
        return;
      }
      if (pathname === "/api/probe" && (req.method === "GET" || req.method === "POST")) {
        send(res, 200, await probeMachine());
        return;
      }
      if (pathname === "/api/setup" && req.method === "GET") {
        send(res, 200, await probeMachine());
        return;
      }
      if (pathname === "/api/setup" && req.method === "POST") {
        const body = (await readBody(req)) as { dryRun?: boolean; with?: string; all?: boolean };
        send(
          res,
          200,
          await runSetup({
            dryRun: Boolean(body.dryRun),
            with: body.with,
            all: body.all ?? !body.with,
          }),
        );
        return;
      }
      if (pathname === "/api/workers" && req.method === "GET") {
        const config = loadFleetConfig();
        const probe = await probeMachine(config);
        send(res, 200, {
          workers: listCodingWorkers(config),
          research: Object.values(config.research),
          probe: probe.workers,
        });
        return;
      }
      if (pathname === "/api/workers" && req.method === "POST") {
        const body = (await readBody(req)) as Partial<WorkerConfig> & { id?: string };
        if (!body.id) {
          send(res, 400, { error: "id 必填" });
          return;
        }
        const config = upsertLocalWorker({
          id: body.id,
          name: body.name ?? body.id,
          enabled: body.enabled ?? true,
          kind: body.kind ?? "acp-stdio",
          tier: body.tier ?? "coding",
          costTier: body.costTier ?? "medium",
          command: body.command ?? "",
          args: body.args ?? [],
          concurrency: body.concurrency ?? 1,
          capabilities: body.capabilities ?? ["code", "acp"],
          protocol: body.protocol ?? "jsonrpc-2.0",
          protocolVersion: body.protocolVersion ?? 1,
          alwaysApprove: body.alwaysApprove ?? true,
          url: body.url,
          method: body.method ?? (body.kind === "bot-http" ? "POST" : undefined),
          authHeaderEnv: body.authHeaderEnv,
          authHeaderName: body.authHeaderName,
          timeoutMs: body.timeoutMs,
          mcp: body.mcp,
          mcpUrl: body.mcpUrl,
          mcpTransport: body.mcpTransport,
          fallbackWorkerId: body.fallbackWorkerId,
        });
        send(res, 200, { ok: true, worker: config.workers[body.id] });
        return;
      }
      const workerMatch = pathname.match(/^\/api\/workers\/([^/]+)$/);
      if (workerMatch && req.method === "PATCH") {
        const id = decodeURIComponent(workerMatch[1] ?? "");
        const body = (await readBody(req)) as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        for (const key of ["enabled", "command", "args", "concurrency", "name", "notes"]) {
          if (key in body) patch[key] = body[key];
        }
        const config = writeLocalOverride({ workers: { [id]: patch } });
        send(res, 200, { ok: true, worker: config.workers[id] });
        return;
      }
      if (pathname === "/api/runs" && req.method === "GET") {
        send(res, 200, {
          runs: listRuns().map((run) => ({ ...run, state: tryLoadState(run.id) })),
        });
        return;
      }
      const resumeMatch = pathname.match(/^\/api\/runs\/([^/]+)\/resume$/);
      if (resumeMatch && req.method === "POST") {
        const runId = decodeURIComponent(resumeMatch[1] ?? "");
        const wait = url.searchParams.get("wait") === "1";
        if (wait) {
          send(res, 200, await startResume(runId));
          return;
        }
        void startResume(runId);
        send(res, 202, { runId, status: "running" });
        return;
      }
      const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (runMatch && req.method === "GET") {
        const runId = decodeURIComponent(runMatch[1] ?? "");
        send(res, 200, { ...loadRun(runId), state: tryLoadState(runId) });
        return;
      }
      const logsMatch = pathname.match(/^\/api\/runs\/([^/]+)\/logs$/);
      if (logsMatch && req.method === "GET") {
        const run = loadRun(decodeURIComponent(logsMatch[1] ?? ""));
        const logs: Record<string, Record<string, string>> = {};
        for (const task of run.tasks) logs[task.id] = readTaskLogs(run.id, task.id);
        send(res, 200, { runId: run.id, logs });
        return;
      }
      const collectMatch = pathname.match(/^\/api\/runs\/([^/]+)\/collect$/);
      if (collectMatch && req.method === "POST") {
        const body = (await readBody(req)) as { merge?: boolean };
        send(res, 200, await collectRun(decodeURIComponent(collectMatch[1] ?? ""), { merge: Boolean(body.merge) }));
        return;
      }
      if (pathname === "/api/dispatch" && req.method === "POST") {
        const body = await readBody(req);
        const manifest = normalizeManifest(body);
        const wait = url.searchParams.get("wait") === "1";
        if (wait) {
          send(res, 200, await dispatchManifest(manifest));
          return;
        }
        const started = startDispatch(manifest);
        send(res, 202, { runId: started.runId, status: "running" });
        return;
      }
      if (pathname === "/api/cleanup" && req.method === "POST") {
        const body = (await readBody(req)) as { runId?: string; allFinished?: boolean };
        send(res, 200, await cleanupRuns({ runId: body.runId, allFinished: body.allFinished ?? !body.runId }));
        return;
      }
      if (pathname === "/api/onboarding" && req.method === "GET") {
        send(res, 200, onboardingPayload());
        return;
      }
      if (pathname === "/api/skill" && req.method === "GET") {
        send(res, 200, skillStatus());
        return;
      }

      let filePath = pathname === "/" ? "/index.html" : pathname;
      const abs = path.join(webRoot(), filePath);
      if (!abs.startsWith(webRoot()) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        send(res, 404, { error: "not found" });
        return;
      }
      const ext = path.extname(abs);
      send(res, 200, fs.readFileSync(abs), { "content-type": MIME[ext] ?? "application/octet-stream" });
    } catch (error) {
      send(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });
}

export async function startUi(options: { host?: string; port?: number } = {}) {
  initFleet();
  const config = loadFleetConfig();
  const host = options.host ?? config.ui.host;
  const port = options.port ?? config.ui.port;
  const server = createUiServer();
  await new Promise<void>((resolve) => server.listen(port, host, () => resolve()));
  return { server, host, port, url: `http://${host}:${port}` };
}
