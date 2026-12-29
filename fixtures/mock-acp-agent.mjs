#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });
let sessionId = "sess_mock_1";

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function writeFromPrompt(promptText, cwd) {
  const match = /WRITE_FILE:([^\s]+)/.exec(promptText);
  const relative = process.env.MOCK_WRITE_PATH || match?.[1] || "src/acp-out.txt";
  const abs = path.resolve(cwd, relative);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, process.env.MOCK_WRITE_CONTENT || "written-by-mock-acp\n", "utf8");
  return relative;
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: false },
        agentInfo: { name: "mock-acp-agent", version: "0.1.0" },
        authMethods: [],
      },
    });
    return;
  }
  if (message.method === "session/new") {
    send({ jsonrpc: "2.0", id: message.id, result: { sessionId } });
    return;
  }
  if (message.method === "session/prompt") {
    const cwd = process.cwd();
    const prompt = Array.isArray(message.params?.prompt)
      ? message.params.prompt.map((item) => item.text || "").join("\n")
      : String(message.params?.prompt ?? "");
    const written = writeFromPrompt(prompt, cwd);
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `mock acp wrote ${written}` },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { stopReason: "end_turn" },
    });
    return;
  }
  if (message.method === "authenticate") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: `unknown method ${message.method}` },
    });
  }
});
