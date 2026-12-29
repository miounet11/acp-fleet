---
name: fleet
description: 日常并行执行入口。把任务切成互不冲突的正交子任务，写独立 brief，并在 Light / Main 两档模型上并行派发，自动 Verify 到 Revise。
---

# /fleet

日常编码默认走这条命令。目标是把可并行的实现工作交给 Light 与 Main 两档节点，主控只保留切片、验收和交付。

## 何时使用

- 接口已经定稿，子任务可以按文件或数据表切开
- 需要同时推进 2 路以上实现、测试或文档
- 不要在 `/plan-fleet` 尚未锁定契约时直接开拆

## 切片规则

1. 每个子任务必须同时具备 `writeScope`、`verifyCommand`、基线分支
2. 子任务之间零文件冲突、零数据库表冲突
3. 为每个子任务写独立 `brief_*.md`，写明目标、`writeScope`、`verifyCommand`、禁止改动的边界
4. 强耦合改动保持单路，不要为了并行硬拆

## 四档路由

| 档位 | Worker | 模型 | 用途 |
| --- | --- | --- | --- |
| Light | `clavue-light` | `clavue-5.6-flash` | 批量小改、样板、测试补齐 |
| Light | `grok-light` | `grok-4.7-build-fast` | 快速实现与轻量修补 |
| Main | `clavue-main` | `clavue-5.6` | 主路径实现、跨文件改动 |
| Main | `grok-main` | `grok-4.7` | 主路径实现与复杂重构 |
| Main | `claude-code` / `codex-cli` / `cursor-agent` | 各宿主默认模型 | Main 失败后的升级节点 |

Light 任务优先 `clavue-light`、`grok-light`。主路径和跨模块改动走 Main。禁止调用裸 `agent`。

## 执行

1. `acp-fleet probe` 确认节点可用
2. 写 manifest，worker 按上表选择，并设置 `fallbackWorkerId`
3. `acp-fleet dispatch --manifest task.yaml` 或 MCP `fleet_dispatch`
4. Fleet 在同一 worktree 内自动 Verify → Revise，最多 2 次
5. 主节点耗尽后升级到 `cursor-agent` → `claude-code` → `codex-cli`
6. 全部通过后进入 `/rev-fleet`，不要让实现模型独自宣布可合并

```yaml
repo: .
baseBranch: main
concurrency: 4
tasks:
  - id: auth-api
    worker: clavue-main
    fallbackWorkerId: grok-main
    writeScope: ["src/auth/**", "tests/auth/**"]
    verify: ["npm test -- auth"]
    prompt: 按 brief_auth.md 实现登录与会话刷新
  - id: docs-copy
    worker: clavue-light
    fallbackWorkerId: grok-light
    writeScope: ["docs/auth.md"]
    verify: ["npm run lint"]
    prompt: 按 brief_docs.md 更新认证说明，不改代码
```
