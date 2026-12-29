import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { botHttpAdapter } from "../dist/nodes/bot-http.js";
import { tempDir } from "./helpers.mjs";

test("BotHttpAdapter round-trips continuationId against a local mock server", async () => {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    seen.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        status: "passed",
        summary: `handled ${body.taskId}`,
        continuationId: body.continuationId ? `${body.continuationId}-next` : "cont-1",
        diffSummary: "bot diff",
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const first = await botHttpAdapter.execute(
      {
        id: "mock-bot",
        name: "Mock Bot",
        enabled: true,
        kind: "bot-http",
        tier: "coding",
        costTier: "low",
        command: "",
        args: [],
        concurrency: 1,
        capabilities: ["bot"],
        url: `http://127.0.0.1:${port}/hook`,
        method: "POST",
      },
      {
        taskId: "bot-task",
        goal: "write docs",
        context: "ctx",
        writeScope: ["src/**"],
        worktreePath: tempDir("bot-wt-"),
        timeoutMs: 5000,
        logDir: tempDir("bot-log-"),
        prompt: "",
      },
    );
    assert.equal(first.ok, true);
    assert.equal(first.status, "passed");
    assert.equal(first.continuationId, "cont-1");

    const second = await botHttpAdapter.execute(
      {
        id: "mock-bot",
        name: "Mock Bot",
        enabled: true,
        kind: "bot-http",
        tier: "coding",
        costTier: "low",
        command: "",
        args: [],
        concurrency: 1,
        capabilities: ["bot"],
        url: `http://127.0.0.1:${port}/hook`,
        method: "POST",
      },
      {
        taskId: "bot-task",
        goal: "write docs",
        context: "ctx",
        writeScope: ["src/**"],
        continuationId: first.continuationId,
        revisionFeedback: "please revise",
        worktreePath: tempDir("bot-wt-"),
        timeoutMs: 5000,
        logDir: tempDir("bot-log-"),
        prompt: "",
      },
    );
    assert.equal(second.continuationId, "cont-1-next");
    assert.equal(seen[1].continuationId, "cont-1");
    assert.equal(seen[1].revisionFeedback, "please revise");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
