#!/usr/bin/env node

function write(stream, data) {
  return new Promise((resolve, reject) => {
    stream.write(data, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

const bytes = Number(process.env.MOCK_NOISE_BYTES || 2_000_000);
const chunk = "n".repeat(64 * 1024);
let written = 0;
while (written < bytes) {
  const next = Math.min(chunk.length, bytes - written);
  await write(process.stdout, next === chunk.length ? chunk : chunk.slice(0, next));
  written += next;
}
const tailError = process.env.MOCK_TAIL_ERROR || "";
await write(process.stdout, `\nTAIL_MARKER_END\n${tailError}\n`);
if (tailError) {
  await write(process.stderr, `${"e".repeat(Math.min(bytes, 512_000))}\n${tailError}\n`);
}
process.exitCode = process.env.MOCK_EXIT_CODE ? Number(process.env.MOCK_EXIT_CODE) : 1;
