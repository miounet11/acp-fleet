---
name: cccc
description: 完整 Dev Matrix 编排说明。覆盖装机、探测、派发、续跑、域名和四步工作流，允许主控深入检查并全程掌控。
---

# /cccc

需要完整掌控时使用。主控可以深入检查仓库，并按四步流程调度。日常默认仍优先 `/ccc`；极致省流用 `/cc`。

斜杠命令：

- `/ccc`：日常默认
- `/cc`：极致省流
- `/ccp`：对抗规划
- `/ccr`：异构交叉验收
- `/cccc`：完整全形态

## 四档路由

| 档位 | Worker | 模型 | 用途 |
| --- | --- | --- | --- |
| Main / Plan / Review | `clavue-main` | `clavue-5.6` | 主路径实现、规划、主审 |
| Light / Batch | `clavue-light` | `clavue-5.6-flash` | 批量小改与轻量任务 |
| Main | `grok-main` | `grok-4.7` | 主路径实现与复杂重构 |
| Light / Batch | `grok-light` | `grok-4.7-build-fast` | 快速实现与轻量修补 |

既有节点 `clavue-acp`、`grok-acp`、`grok-cli`、`cursor-agent`、`claude-code`、`codex-cli` 继续可用。禁止调用裸 `agent`。

## 四步黄金流程

1. **主控澄清与切片**：确认目标、基线分支、`writeScope`、验收命令。本机未就绪时先跑 `acp-fleet setup --all --dry-run`，再 `acp-fleet setup --all`
2. **GeminiDock 调研评审**：`gappne` / Neon、`gappcar` / Carbon、`gapphy` / Hydrogen，经 `gemini-app` MCP 的 `dispatch` / `followup` / `status`
3. **ACP Fleet 并行编码**：按四档路由派发，自动 Verify → Revise，失败后按 `fallbackWorkerId` 升级。多阶段任务用 `depends_on` 组成 DAG 波次
4. **交叉审查与委托**：合并前走 `/ccr`。云端、跨机、浏览器任务交给 `grok-bot`；macOS 桌面任务可走 `muse-bridge`

## 强制任务切片契约

每个编码任务必须同时具备 `writeScope`、验收命令和基线分支。缺任何一项就先补齐。

```yaml
repo: /path/to/repo
baseBranch: main
tasks:
  - id: spec
    worker: gappne-mcp
    writeScope: ["docs/**"]
    verify: ["test -f docs/auth-spec.md"]
    prompt: 调研并写出登录接口契约
  - id: auth-api
    worker: clavue-main
    fallbackWorkerId: grok-main
    depends_on: [spec]
    writeScope: ["src/auth/**", "tests/auth/**"]
    verify: ["npm test -- auth"]
    prompt: 按已批准接口实现登录与会话刷新
  - id: review
    worker: claude-code
    depends_on: [auth-api]
    writeScope: ["docs/**"]
    verify: ["test -f docs/auth-review.md"]
    prompt: 对照上游 diff 做交叉审查
```

`dependsOn` 与 `depends_on` 等价。调度器按波次执行：无依赖任务立即并行，上游通过后注入 `upstreamResults`（taskId、workerId、summary、diffSummary、branch）。上游失败或超时后，传递下游标记 `blocked` 并记录 `blockedBy`。`resume` 会重跑失败上游，通过后自动解锁下游。

## 调度与运维

```bash
acp-fleet setup --all --dry-run
acp-fleet setup --all
acp-fleet probe
acp-fleet dispatch --manifest task.yaml
acp-fleet resume <runId>
acp-fleet status
acp-fleet collect <runId>
acp-fleet cleanup --run <runId>
acp-fleet ui
acp-fleet open
acp-fleet domain install --dry-run
acp-fleet mcp --print-config
acp-fleet install-skill
acp-fleet sync
```

中断后用 `acp-fleet resume <runId>`。交叉审查通过后再 `acp-fleet collect <runId> --merge`。

更完整的 CLI / MCP / 配置说明见 [reference.md](reference.md)。
