import type { NodeTaskInput } from "../types.js";

export function buildNodePrompt(input: NodeTaskInput): string {
  const lines = [
    "You are an ACP Fleet execution node running inside an isolated git worktree.",
    `taskId: ${input.taskId}`,
    `Worktree: ${input.worktreePath}`,
    "Modify only files matching these writeScope globs:",
    ...input.writeScope.map((item) => `- ${item}`),
    "Do not commit unless explicitly asked. Do not touch files outside writeScope.",
  ];
  if (input.continuationId) lines.push(`continuationId: ${input.continuationId}`);
  if (input.context) {
    lines.push("", "Context:", input.context);
  }
  lines.push("", "Goal:", input.goal);
  if (input.revisionFeedback) {
    lines.push("", "revisionFeedback:", input.revisionFeedback);
    lines.push("Fix the reported issues in this same worktree. Do not expand writeScope.");
  }
  return lines.join("\n");
}
