---
name: fleetgo
description: 日常默认编排入口。先用低 Token 流程把探仓和切片交给 gappne/gappcar，范围不清时自动升级规划，并行编码后做跨厂商验收。
---

# /fleetgo

日常任务默认走这条命令。它沿用 `/fleetno` 的低 Token 节奏，并在质量不够时自动升级到 `/plan-fleet`、`/fleet`、`/rev-fleet` 的做法，不靠主控通读仓库。

## 默认低 Token 流程

第 1 轮把完整探仓、根因定位，以及正交 `brief_*.md` 和 manifest 的撰写，通过 `gemini-app` MCP 交给：

- `gappne` / Neon
- `gappcar` / Carbon

它们把文件写到磁盘，只返回不超过 10 行的摘要和文件路径。

主控最多再核对 2–3 个关键契约或入口文件，例如 schema、接口定义、路由。用来确认切片质量。不要通读仓库，不要把原始长日志拉进主会话。

## 自适应升级

范围大，或架构、接口、数据边界还不清楚时，先做一轮短对抗规划再编码：

- `clavue-main`（`clavue-5.6`）
- `gappne` / `gappcar`

规划只锁定契约、表边界和正交切片，不直接改业务代码。

编码一律走 `acp-fleet` 并行派发：

- Light：`clavue-light`（`clavue-5.6-flash`）、`grok-light`（`grok-4.7-build-fast`），用于批量、测试、CRUD
- Main：`clavue-main`（`clavue-5.6`）、`grok-main`（`grok-4.7`）、`claude-code`、`codex-cli`、`cursor-agent`，用于核心逻辑

每个任务必须有 `writeScope`、`verifyCommand`、`fallbackWorkerId`。Fleet 自动 Verify → Revise，最多 2 轮。禁止调用裸 `agent`。

## 熔断升级

- 2 轮修订后仍失败，或出现跨层、并发这类隐蔽问题：自动升级到 Main 档 `fallbackWorkerId`
- 升级后仍卡住：取消 2–3 个文件的阅读上限，由主控直接查看这几个核心文件并仲裁
- 仲裁只针对卡住的切片，不借机通读全仓

## 自动异构收口

全部切片验收通过后，做只读跨厂商 diff 审查。评审模型不能与写代码的模型同属一个家族。可选：

- `clavue-main`（`clavue-5.6`）
- `gappcar` / Carbon
- `claude-code`

有红灯就回到对应切片修订，不要合并。通过后主控只输出不超过 20 行的摘要，并写 `HANDOFF.md`。下一波用新的低 Token 会话继续。
