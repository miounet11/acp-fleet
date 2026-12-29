---
name: fleetno
description: 超低 Token 编排入口。主控禁止探仓、禁止重编码、禁止高频轮询，第一轮就把读仓、切片和审查交给 gappne/gappcar 与 ACP Fleet。
---

# /fleetno

这是主控（尤其是 AGY）的硬性省 Token 模式。主会话只做目标确认、派发和收口，不把仓库内容搬进上下文。

## NO：禁止探仓

- 禁止阅读超过 2 个文件
- 禁止对整个仓库做 grep / 全局搜索
- 禁止把原始长日志、完整 diff 或大段源码拉进主会话
- 需要看代码时，只把绝对路径和目标交给下游，不自己展开

## 第 1 轮：立刻交给 gappne / gappcar

确认仓库绝对路径和目标后，马上通过 `gemini-app` MCP 并行派发：

- `gappne` / Neon：读仓、定位根因、设计零冲突正交切片
- `gappcar` / Carbon：补长上下文约束，并复核切片是否可并行

它们必须把结果直接写到磁盘：

- `brief_*.md`：每个子任务一份，含目标、`writeScope`、`verifyCommand`、禁止改动边界
- ACP Fleet manifest：可直接 `acp-fleet dispatch --manifest`

返回给主控的内容只能是不超过 10 行的摘要，加上上述文件路径。不要把调研正文贴回主会话。

## NO：主会话禁止重编码

拿到磁盘上的 brief 和 manifest 后，立即并行派发，不要在主会话里改业务代码。

- Light / Batch：`clavue-light`（`clavue-5.6-flash`）、`grok-light`（`grok-4.7-build-fast`）
- Main：`clavue-main`（`clavue-5.6`）、`grok-main`（`grok-4.7`）、`claude-code`、`codex-cli`、`cursor-agent`
- 每个任务必须有 `writeScope`、`verifyCommand`、`fallbackWorkerId`
- Fleet 自动 Verify → Revise；失败后再按 fallback 升级
- 禁止调用裸 `agent`

```bash
acp-fleet dispatch --manifest /abs/path/to/fleet-manifest.yaml
```

## NO：禁止高频轮询和巨型 diff

- 不要反复 `status` / `logs` 刷主会话
- 只在需要收口时读一次短状态
- 最终 diff 审查交给 `gappcar`，或 `claude-code` / `codex-cli` 等异构评审，不要让实现模型自审
- 主控不把完整 diff 读进上下文

## 收口

本波结束时只写一份不超过 20 行的 `HANDOFF.md`，包含：

- 本波目标与结论
- 已完成 / 未完成的切片
- brief、manifest、评审结论的文件路径
- 下一波建议

然后结束本会话。下一波用新的低 Token 会话读取 `HANDOFF.md` 继续，不要在旧会话里续写长上下文。
