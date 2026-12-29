# ACP Fleet

面向多机复用的 ACP 编排器：用声明式资源池、隔离 `git worktree` 和全局 Skill，把 AGY 主控 Token 留给高杠杆环节。

公开仓库：[https://github.com/miounet11/acp-fleet](https://github.com/miounet11/acp-fleet)

## 一键安装（macOS / Linux，无需密码）

```bash
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash
```

安装后打开面板：

```bash
acp-fleet ui
```

可选：安装时直接启用后台服务或立刻启动面板：

```bash
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --service
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --start-ui
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --setup-all
```

安装后可继续做矩阵装机与 6 宿主 MCP 接线：

```bash
acp-fleet setup --all --dry-run
acp-fleet setup --all
acp-fleet setup --with clavue,geminidock,mcp-hosts
```

`setup` 会安装/更新 `clavue-go`，在 macOS Apple Silicon 上安装 GeminiDock，并把 `acp-fleet mcp` 写入 Antigravity、Cursor、Claude Code、Codex、Clavue、Grok。写入前会备份原配置，空文件按 `{}` 处理。Linux / Intel Mac 会跳过 geminidock 并给出说明。

默认安装到 `~/src/acp-fleet`，可用 `ACP_FLEET_DIR` 覆盖。已 clone 时会 `git pull --ff-only` 后重装，可重复执行。

也可以在已有仓库里运行：

```bash
git clone https://github.com/miounet11/acp-fleet.git ~/src/acp-fleet
cd ~/src/acp-fleet
./scripts/bootstrap.sh
acp-fleet ui
```

浏览器打开 `http://127.0.0.1:4310`。后台常驻：

```bash
acp-fleet service install
```

要求：Node.js 20+、Git。macOS 与 Linux 均可。

## 架构

v3 把 ACP Fleet 做成一键多机 **Dev Matrix**：先装机接线，再按 Neon / Carbon / Hydrogen 与异构 CLI/Bot 节点编排。

1. **调研评审层（MCP / GeminiDock）**：`gappne`（Neon）、`gappcar`（Carbon）、`gapphy`（Hydrogen），经 `gemini-app` MCP 的 `dispatch / followup / status`
2. **并行执行层（CLI + Bot）**：`clavue-go acp`、`grok agent stdio --always-approve`、`grok -p --output-format json -w`、`cursor-agent`、`claude -p --output-format json`、`codex exec --json`；云端/跨机/浏览器任务可委托 `grok-bot`，macOS 桌面任务可走可选 `muse-bridge`
3. **主控层**：需求澄清、任务切片与 `writeScope`、契约拍板、Verify → Revise、跨厂商 diff 审查与交付

始终显式调用 `clavue-go`、`grok`、`cursor-agent`，不要使用裸 `agent`。`probe` 会提示外部卷路径、重复二进制和 `agent` 别名冲突，并报告 6 个宿主是否已注册 `acp-fleet` 与 `gemini-app`。

这与 Gemini 4 的 Neon / Hydrogen / Carbon 分工同构：Neon 负责规划与最终验证，Hydrogen 负责并行执行指定步骤，Carbon 负责深度任务；在 ACP Fleet 里分别落到 MCP 调研节点、CLI/Bot 执行节点，以及主控验收闭环。

统一任务契约：

- 输入：`taskId`、`goal`、`context`、`writeScope`、`verifyCommand`、`continuationId`、`revisionFeedback`、`maxRevisions`、`fallbackWorkerId`
- 输出：`status`（`passed` / `needs_revision` / `failed` / `timeout`）、`summary`、`diffSummary`、`verification`、`continuationId`、`metrics`

每个 run 把状态机写到 `~/.acp-fleet/runs/<runId>/state.json`。worker 结束后先校验 `writeScope` 再跑验收；失败则在同一 worktree 自动修订，默认最多 2 次。主节点耗尽重试或不可用时，可升级到 `fallbackWorkerId`。中断后执行 `acp-fleet resume <runId>`。

## 多机复用

每台机器执行同一条一键安装命令。共享策略放在仓库和 `~/.acp-fleet/fleet.yaml`，本机二进制路径与并发只写：

```yaml
# ~/.acp-fleet/fleet.local.yaml
workers:
  grok-acp:
    command: /Users/lu/.grok/bin/grok
  grok-cli:
    command: /Users/lu/.grok/bin/grok
concurrency:
  default: 4
```

更新：

```bash
acp-fleet sync
```

`sync` 会拉取仓库、重建、刷新 Skill 链接，并保留 `fleet.local.yaml`。

## 如何新增 ACP worker

1. 在面板「ACP 资源池管理」里添加，或编辑 `fleet.local.yaml`
2. `kind` 选 `acp-stdio` 或 `cli-json`
3. `acp-fleet probe` 确认路径与版本
4. 无需改 Skill；路由矩阵从注册表读取

默认一等节点：`clavue-acp`、`grok-acp`、`grok-cli`、`cursor-agent`、`claude-code`、`codex-cli`。默认关闭模板：`opencode`、`custom-acp`、`grok-bot`、`muse-bridge`、`custom-bot`。

## 接入 AGY

1. `acp-fleet install-skill`  
   会链接到 `~/.gemini/antigravity-cli/skills`、`~/.cursor/skills`、`~/.claude/skills`
2. 注册 MCP：

```bash
acp-fleet mcp --print-config
```

3. 之后主控按 Skill 切片任务，用 `fleet_dispatch` 或 `acp-fleet dispatch` 下发

## 常用命令

```bash
acp-fleet init
acp-fleet setup [--all] [--with clavue,geminidock,mcp-hosts] [--dry-run]
acp-fleet probe [--json]
acp-fleet dispatch --manifest task.yaml
acp-fleet resume <runId>
acp-fleet status [runId]
acp-fleet logs <runId>
acp-fleet collect <runId> [--merge]
acp-fleet cleanup [--run <runId>]
acp-fleet mcp
acp-fleet ui [--port 4310] [--host 127.0.0.1]
acp-fleet service install|status|uninstall
acp-fleet install-skill [--target DIR]
acp-fleet sync
```

任务清单必须包含 `writeScope`、验收命令和基线分支。越界改动或验收失败的任务不会进入合并。

## 开发

```bash
npm install
npm test
npm run build
ACP_FLEET_HOME=/tmp/acp-fleet-dev node dist/cli.js ui
```
