---
name: acp-fleet
description: 用 Dev Matrix 节省主控 Token。先装机接线，再让 GeminiDock Neon/Carbon 调研，ACP Fleet 并行编码，最后交叉审查并按需委托 Grok Bot。
---

# ACP Fleet

主控先读本 Skill，再决定把任务派给哪一层。目标是把高耗 Token 留给高杠杆环节。

斜杠命令：

- `/fleetgo`：**日常默认**。低 Token 探仓切片，必要时升级规划，并行编码后做跨厂商验收
- `/acp-fleet`：完整编排说明
- `/plan-fleet`：架构规划，锁定契约后再拆任务
- `/fleet`：日常并行执行
- `/fleetno`：超低 Token 模式。主控禁止探仓、禁止重编码、禁止高频轮询，第一轮交给 gappne/gappcar 与 ACP Fleet
- `/rev-fleet`：跨厂商验收与合并结论

没有特别指定时，主控使用 `/fleetgo`。

## 四档路由

| 档位 | Worker | 模型 | 用途 |
| --- | --- | --- | --- |
| Main / Plan / Review | `clavue-main` | `clavue-5.6` | 主路径实现、规划、主审 |
| Light / Batch | `clavue-light` | `clavue-5.6-flash` | 批量小改与轻量任务 |
| Main | `grok-main` | `grok-4.7` | 主路径实现与复杂重构 |
| Light / Batch | `grok-light` | `grok-4.7-build-fast` | 快速实现与轻量修补 |

既有节点 `clavue-acp`、`grok-acp`、`grok-cli`、`cursor-agent`、`claude-code`、`codex-cli` 继续可用。

## 四步黄金流程

1. **主控澄清与切片**
   - 确认目标、基线分支、`writeScope`、验收命令
   - 本机未就绪时先跑 `acp-fleet setup --all --dry-run`，再 `acp-fleet setup --all`
2. **GeminiDock 调研评审**
   - `gappne` / Neon：规划、架构、对抗评审
   - `gappcar` / Carbon：长上下文深挖与定稿
   - `gapphy` / Hydrogen：并行步骤与快速复审
   - 通过 `gemini-app` MCP：`dispatch` / `followup` / `status`
3. **ACP Fleet 并行编码**
   - 日常执行走 `/fleet`
   - Light：`clavue-light`（`clavue-5.6-flash`）、`grok-light`（`grok-4.7-build-fast`）
   - Main：`clavue-main`（`clavue-5.6`）、`grok-main`（`grok-4.7`）、`cursor-agent`、`claude`、`codex`
   - 兼容入口仍可用：`clavue-go acp`、`grok agent stdio --always-approve`、`grok -p`
   - 禁止调用裸 `agent`，它会在 clavue / grok / cursor 之间冲突
   - Fleet 自动 Verify → Revise；主节点失败后按 `fallbackWorkerId` 升级到 Cursor / Claude / Codex
4. **交叉审查与委托**
   - 合并前走 `/rev-fleet`，用另一厂商或 Neon/Carbon 做只读 diff 审查
   - 云端、跨机、浏览器任务交给 `grok-bot`；macOS 桌面任务可走 `muse-bridge`

## 强制任务切片契约

每个编码任务必须同时具备：

- `writeScope`：允许改动的 glob，任务之间不得重叠
- 验收命令：`lint` / `test` / `build` 至少一条可在宿主机执行的命令
- 基线分支：`baseBranch`，默认当前分支

缺任何一项就先补齐，不要直接派发。

```yaml
repo: /path/to/repo
baseBranch: main
concurrency: 2
tasks:
  - id: auth-api
    worker: clavue-main
    fallbackWorkerId: grok-main
    writeScope: ["src/auth/**", "tests/auth/**"]
    verify: ["npm test -- auth"]
    prompt: 按已批准接口实现登录与会话刷新
```

## 调度步骤

1. `acp-fleet probe` 确认矩阵工具、重复二进制、外部卷路径和 6 宿主 MCP 状态
2. 强耦合功能保持单路完整上下文；仅接口已定稿且 `writeScope` 正交时才拆 2–4 路
3. 优先 MCP 工具 `fleet_dispatch`，否则 `acp-fleet dispatch --manifest task.yaml`
4. `acp-fleet status <runId>` / `acp-fleet logs <runId>` 跟踪
5. Fleet 在同一 worktree 内自动 Verify → Revise，默认最多 2 次
6. 主 worker 最终失败或不可用时升级到 `fallbackWorkerId`
7. 中断后用 `acp-fleet resume <runId>` / `fleet_resume` 续跑
8. 交叉审查通过后再 `acp-fleet collect <runId> --merge`
9. `acp-fleet cleanup --run <runId>` 回收 worktree

## 降级规则

- 首选 worker 未就绪：按 `routing.coding` 顺序换下一个已启用且 probe 为 ready 的 worker
- ACP stdio 失败：降级到同家族 CLI JSON worker（如 `grok-acp` → `grok-cli`）
- 继续失败：升级到 `cursor-agent` → `claude-code` → `codex-cli`
- 全部编码 worker 不可用：停止派发并报告 probe，不要改由主控亲自批量写代码
- 调研 MCP 不可用：主控只做最小必要澄清，并明确标注未完成双模型评审
- `writeScope` 违规或验收失败：先自动修订；修订与 fallback 都失败后该任务失败，不得合并

## 命令速查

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

更完整的 CLI / MCP / 配置说明见 [reference.md](reference.md)。
