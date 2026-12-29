---
name: ccp
description: 对抗规划入口。并行拉起 clavue-5.6 与 gappne/gappcar，在编码前锁定接口契约、数据库边界和正交切片清单。
---

# /ccp

在动手实现前使用。先把方案、契约和切片锁死，再交给 `/ccc`。

## 何时使用

- 需求还在澄清，接口、表结构或模块边界未定
- 需要两套以上方案对照
- 准备拆成多路并行，但还没写出正交 `writeScope`

## 并行规划

同时启动：

1. `clavue-main`（`clavue-5.6`）：可落地的实现计划、文件边界和验收命令
2. `gappne` / Neon：架构规划与对抗评审
3. `gappcar` / Carbon：长上下文约束、风险和定稿意见

通过 `gemini-app` MCP 调用 gappne、gappcar。规划阶段不要直接改业务代码。

## 必须锁定

- 选定方案与明确不做什么
- 接口契约：路径、请求/响应、错误码、兼容策略
- 数据库边界：哪些表可写、哪些表只读
- 正交切片：每个子任务的 `writeScope`、`verifyCommand`、`brief_*.md`
- 升级与回滚条件

契约未锁定时继续 `/ccp`。锁定后交给 `/ccc` 执行，合并前走 `/ccr`。
