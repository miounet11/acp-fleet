---
name: cc
description: 极致省流模式。主控禁止探仓和重编码，第一轮把读仓、切片、编码和审查交给 gappne/gappcar 与 ACP Fleet。
---

# /cc

这是主控（尤其是 AGY）的硬性省 Token 模式。主会话只确认目标、派发和收口。

## 禁止探仓

- 禁止阅读超过 2 个文件
- 禁止对整个仓库做 grep / 全局搜索
- 禁止把原始长日志、完整 diff 或大段源码拉进主会话

## 第 1 轮

确认仓库绝对路径和目标后，马上通过 `gemini-app` MCP 交给 `gappne` / Neon 与 `gappcar` / Carbon。它们把 `brief_*.md` 和 manifest 写到磁盘，只返回不超过 10 行的摘要和文件路径。

## 编码与收口

立即 `acp-fleet dispatch`。Light 用 `clavue-5.6-flash` / `grok-4.7-build-fast`，Main 用 `clavue-5.6` / `grok-4.7` / `claude-code` / `codex` / `cursor-agent`。每个任务必须有 `writeScope`、`verifyCommand`，并自动 Verify → Revise。

多阶段接力在 manifest 里写 `depends_on`（或 `dependsOn`）。例如 Stage 1 `gappne-mcp` 调研出 spec，Stage 2 `clavue-main` / `grok-main` 并行编码，Stage 3 `claude-code` / `gappcar-mcp` 交叉审查。上游通过后自动注入 `upstreamResults`；上游失败则下游标记 `blocked`。

最终 diff 审查交给 `gappcar` 或异构评审。主控只写不超过 20 行的 `HANDOFF.md`，下一波用新会话继续。
