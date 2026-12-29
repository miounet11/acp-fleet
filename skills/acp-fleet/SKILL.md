---
name: acp-fleet
description: 用三层算力矩阵节省 AGY Token。调研评审走 gappne/gappcar，并行编码走 ACP Fleet worktree，AGY 只做切片、契约、验收与交付。
---

# ACP Fleet

主控（AGY）先读本 Skill，再决定把任务派给哪一层。目标是把高耗 Token 留给高杠杆环节。

## 三层算力分工

1. **调研 / 架构 / 对抗评审** → `gappne`（Neon）+ `gappcar`（Carbon）
   - 通过 `gemini-app` MCP：`dispatch` / `followup` / `status`
   - 长上下文、UI/交互复审、双模型对抗定稿，不消耗 AGY 额度
2. **并行编码 / 重构 / 测试** → ACP Fleet 统一执行节点
   - **CLI**：`acp-stdio`（`clavue-go acp` / `grok agent stdio`）、`cli-json`（`grok -p`）
   - **MCP**：`mcp-external`（`gappne`/`gappcar` descriptor，或 stdio/HTTP MCP bridge）
   - **Bot**：`bot-http` webhook（URL、method、`authHeaderEnv`、统一 JSON contract）
   - 新节点只改 `fleet.yaml` / `fleet.local.yaml`，不改本 Skill
3. **AGY 主控** → 只保留：需求澄清、任务切片与 `writeScope` 隔离、接口契约拍板、跨通道冲突裁决、关键视觉/线上验收、最终交付

禁止为普通重体力编码或批量迭代拉起高耗 AGY 原生多 worker。

## 强制任务切片契约

每个编码任务必须同时具备：

- `writeScope`：允许改动的 glob，任务之间不得重叠
- 验收命令：`lint` / `test` / `build` 至少一条可在宿主机执行的命令
- 基线分支：`baseBranch`，默认当前分支

缺任何一项就先补齐，不要直接派发。

推荐清单：

```yaml
repo: /path/to/repo
baseBranch: main
concurrency: 2
tasks:
  - id: auth-api
    worker: clavue-acp
    writeScope: ["src/auth/**", "tests/auth/**"]
    verify: ["npm test -- auth"]
    prompt: 按已批准接口实现登录与会话刷新
```

## 调度步骤

1. `acp-fleet probe` 确认本机 worker 就绪；路径差异只写 `~/.acp-fleet/fleet.local.yaml`
2. 强耦合功能保持单路完整上下文；仅接口已定稿且 `writeScope` 正交时才拆 2–4 路
3. 优先 MCP 工具 `fleet_dispatch`，否则：
   `acp-fleet dispatch --manifest task.yaml`
4. `acp-fleet status <runId>` / `acp-fleet logs <runId>` 跟踪
5. Fleet 在同一 worktree 内自动执行 Verify → Revise：`writeScope` 或验收失败时带上 `revisionFeedback` 重试，默认最多 2 次
6. 主 worker 最终失败或不可用时，若配置了 `fallbackWorkerId` 则自动升级到备用节点
7. 中断、超时或失败后用 `acp-fleet resume <runId>` / `fleet_resume` 续跑，保留 worktree 与 `continuationId`
8. `acp-fleet collect <runId>` 查看 diff；确认后再 `--merge`
9. `acp-fleet cleanup --run <runId>` 回收 worktree

## 合并前交叉审查

- 用调研层（Neon/Carbon）做只读 diff 审查，不要让编码 worker 自审自合
- 核对：改动文件 ⊆ `writeScope`、验收命令已绿、接口契约未被悄悄改写
- 两路结果冲突时由 AGY 裁决，禁止 worker 互相覆盖对方范围

## 降级规则

- 首选 worker 未就绪：按 `routing.coding` 顺序换下一个已启用且 probe 为 ready 的 worker
- ACP stdio 失败：降级到同家族 CLI JSON worker（如 `grok-acp` → `grok-cli`）
- 全部编码 worker 不可用：停止派发，向用户报告 probe 结果，不要改由 AGY 亲自批量写代码
- 调研 MCP 不可用：AGY 只做最小必要澄清，并明确标注未完成双模型评审
- `writeScope` 违规或验收失败：先自动修订；修订与 fallback 都失败后该任务失败，不得合并

## 命令速查

```bash
acp-fleet init
acp-fleet probe
acp-fleet dispatch --manifest task.yaml
acp-fleet resume <runId>
acp-fleet status
acp-fleet collect <runId>
acp-fleet cleanup --run <runId>
acp-fleet ui
acp-fleet mcp --print-config
acp-fleet install-skill
acp-fleet sync
```

更完整的 CLI / MCP / 配置说明见 [reference.md](reference.md)。
