---
name: plan-fleet
description: 架构与规划入口。并行拉起 clavue-5.6 与 gappne/gappcar，产出对抗方案，并在进入 /fleet 前锁定接口契约、数据库边界和正交切片清单。
---

# /plan-fleet

在动手实现前使用。先把方案、契约和切片锁死，再交给 `/fleet`。

## 何时使用

- 需求还在澄清，接口、表结构或模块边界未定
- 需要两套以上方案对照，避免单一模型直接开写
- 准备拆成多路并行，但还没写出正交 `writeScope`

## 并行规划

同时启动，不要串行等待：

1. `clavue-main`（`clavue-5.6`）：给出可落地的实现计划、文件边界和验收命令
2. `gappne` / Neon：做架构规划与对抗评审
3. `gappcar` / Carbon：补长上下文约束、风险和定稿意见

通过 `gemini-app` MCP 的 `dispatch` / `followup` / `status` 调用 gappne、gappcar。clavue 规划不要直接改业务代码。

## 必须锁定的产物

进入 `/fleet` 之前，主控要拿到并确认：

- 选定方案与明确不做什么
- 接口契约：路径、请求/响应、错误码、兼容策略
- 数据库边界：哪些表可写、哪些表只读、迁移是否独立
- 正交切片清单：每个子任务的 `writeScope`、`verifyCommand`、`brief_*.md`
- 升级与回滚条件

契约未锁定时，停止拆分，继续 `/plan-fleet`。

## 完成后

把锁定后的清单交给 `/fleet` 执行。规划阶段的模型不负责最终合并；合并前走 `/rev-fleet`。
