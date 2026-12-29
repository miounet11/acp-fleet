#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const promptIndex = args.findIndex((item) => item === "-p" || item === "--single");
const prompt = promptIndex >= 0 ? args[promptIndex + 1] ?? "" : args.join(" ");
const revising = /revisionFeedback|Previous attempt did not pass verification/i.test(prompt);
const file = path.resolve(process.cwd(), "src", "status.txt");
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, revising ? "good\n" : "bad\n", "utf8");
process.stdout.write(
  `${JSON.stringify({
    ok: true,
    text: revising ? "revised to good" : "wrote bad first attempt",
    continuationId: revising ? "cont-revise-2" : "cont-revise-1",
  })}\n`,
);
