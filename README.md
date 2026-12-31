# ACP Fleet

面向多机复用的 ACP 编排器：用声明式资源池、隔离 `git worktree` 和全局 Skill，把 AGY 主控 Token 留给高杠杆环节。

公开仓库：[https://github.com/miounet11/acp-fleet](https://github.com/miounet11/acp-fleet)

## 一键安装（macOS / Linux，无需密码）

```bash
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash
```

默认一键安装会同时安装并启动后台服务，并在桌面环境自动打开管理面板。面板地址是 `http://127.0.0.1:4310`，重启后也会自动拉起。若 `4310` 已被占用，`acp-fleet ui` 会自动改用 `4311..4399` 的空闲端口。安装本地域名后，可以直接打开 **http://clavue**，不必记端口：

```bash
sudo acp-fleet domain install
```

若不想安装后台服务：

```bash
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --no-service
```

其他可选参数：

```bash
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --start-ui
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --setup-all
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --with-domain
curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --no-open
```

`acp-fleet ui` 和 `acp-fleet service install` 在桌面会话里会等面板就绪后自动打开浏览器。加上 `--no-open`，或设置 `ACP_FLEET_NO_OPEN=1`，即可关闭自动打开。CI、SSH 和无图形界面的环境不会弹窗。

`--service` 仍可用，效果与默认行为相同。容器或没有 `launchctl` / `systemctl --user` 的环境里，bootstrap 会给出警告并继续完成安装，此时请手动运行 `acp-fleet ui`。

bootstrap 结束后，如果 `/etc/hosts` 里还没有 `clavue`，会打印：

```bash
sudo acp-fleet domain install  # 开启 http://clavue 免端口直达
```

以 root 运行，或传入 `--with-domain` 时，会自动执行 `acp-fleet domain install`。该命令会写入 `127.0.0.1 clavue`，并安装系统级反向代理，把 `http://clavue` 转到当前面板端口。若 80 端口已被 Nginx / Caddy 占用，会给出可直接粘贴的反向代理片段。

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

浏览器打开 `http://clavue` 或 `http://127.0.0.1:4310`。也可以运行 `acp-fleet open`。默认 bootstrap 已经安装后台服务；如需手动重装：

```bash
acp-fleet service install
```

要求：Node.js 20+、Git。macOS 与 Linux 均可。

## 斜杠命令与四档路由

安装 Skill 后，clavue 和其他宿主可以直接使用。日常默认命令是 **`/ccc`**：

- `/ccc`：日常默认万金油。先低 Token 探仓切片，范围不清时自动对抗规划，并行编码后做跨厂商验收
- `/cc`：极致省流。主控不探仓、不重编码、不高频轮询，第一轮交给 gappne/gappcar 读仓切片，再由 ACP Fleet 并行执行
- `/cccc`：完整全形态编排说明，覆盖装机、探测、续跑和四步工作流
- `/ccp`：对抗规划，锁定接口契约、数据库边界和正交切片
- `/ccr`：异构交叉验收，给出红灯问题与合并结论

`acp-fleet install-skill`、`acp-fleet sync` 和 `bootstrap.sh` 升级时，会清理指向本仓库的旧 Skill 链接：`acp-fleet`、`fleet`、`fleetgo`、`fleetno`、`plan-fleet`、`rev-fleet`。

| 档位 | Worker | 模型 | 用途 |
| --- | --- | --- | --- |
| Main / Plan / Review | `clavue-main` | `clavue-5.6` | 主路径实现、规划、主审 |
| Light / Batch | `clavue-light` | `clavue-5.6-flash` | 批量小改，更高并发 |
| Main | `grok-main` | `grok-4.7` | 主路径实现与复杂重构 |
| Light / Batch | `grok-light` | `grok-4.7-build-fast` | 快速实现与轻量修补 |

既有 worker ID 保持兼容：`clavue-acp`、`grok-acp`、`grok-cli`、`cursor-agent`、`claude-code`、`codex-cli`、`gappne-mcp`、`gappcar-mcp`、`gapphy-mcp`、`grok-bot`、`muse-bridge`。

## 架构

v3 把 ACP Fleet 做成一键多机 **Dev Matrix**：先装机接线，再按 Neon / Carbon / Hydrogen 与异构 CLI/Bot 节点编排。

1. **调研评审层（MCP / GeminiDock）**：`gappne`（Neon）、`gappcar`（Carbon）、`gapphy`（Hydrogen），经 `gemini-app` MCP 的 `dispatch / followup / status`
2. **并行执行层（CLI + Bot）**：`clavue-go acp`、`grok agent stdio --always-approve`、`grok -p --output-format json -w`、`cursor-agent`、`claude -p --output-format json`、`codex exec --json`；云端/跨机/浏览器任务可委托 `grok-bot`，macOS 桌面任务可走可选 `muse-bridge`
3. **主控层**：需求澄清、任务切片与 `writeScope`、契约拍板、Verify → Revise、跨厂商 diff 审查与交付

始终显式调用 `clavue-go`、`grok`、`cursor-agent`，不要使用裸 `agent`。`probe` 会提示外部卷路径、重复二进制和 `agent` 别名冲突，并报告 6 个宿主是否已注册 `acp-fleet` 与 `gemini-app`。

这与 Gemini 4 的 Neon / Hydrogen / Carbon 分工同构：Neon 负责规划与最终验证，Hydrogen 负责并行执行指定步骤，Carbon 负责深度任务；在 ACP Fleet 里分别落到 MCP 调研节点、CLI/Bot 执行节点，以及主控验收闭环。

统一任务契约：

- 输入：`taskId`、`goal`、`context`、`writeScope`、`verifyCommand`、`continuationId`、`revisionFeedback`、`maxRevisions`、`fallbackWorkerId`、`dependsOn` / `depends_on`
- 输出：`status`（`passed` / `needs_revision` / `failed` / `timeout`）、`summary`、`diffSummary`、`verification`、`continuationId`、`metrics`

每个 run 把状态机写到 `~/.acp-fleet/runs/<runId>/state.json`，其中包含 `dependsOn`、`wave` 和 `blockedBy`。worker 结束后先校验 `writeScope` 再跑验收；失败则在同一 worktree 自动修订，默认最多 2 次。主节点耗尽重试或不可用时，可升级到 `fallbackWorkerId`。中断后执行 `acp-fleet resume <runId>`。

跨模型 DAG 用 `depends_on` 声明接力波次，覆盖 `gappne` / `gappcar`、`clavue-5.6` / `clavue-5.6-flash`、`grok-4.7` / `grok-4.7-build-fast`、`claude-code`、`codex`、`cursor-agent` 和 `bot-http`：

```yaml
tasks:
  - id: spec
    worker: gappne-mcp
    writeScope: ["docs/**"]
    prompt: 调研并写出接口契约
  - id: auth
    worker: clavue-main
    depends_on: [spec]
    writeScope: ["src/auth/**"]
    prompt: 按上游契约实现登录
  - id: billing
    worker: grok-main
    depends_on: [spec]
    writeScope: ["src/billing/**"]
    prompt: 按上游契约实现计费
  - id: review
    worker: claude-code
    depends_on: [auth, billing]
    writeScope: ["docs/**"]
    prompt: 交叉审查上游 diff
```

派发前会检查重复 id、未知依赖和循环依赖。无未满足依赖的任务立即并行，并遵守每个 worker 的 `maxConcurrency`。上游全部通过后，下游自动收到紧凑的 `upstreamResults`。上游在 Verify → Revise 与 fallback 之后仍 `failed` 或 `timeout` 时，传递下游标记为 `blocked`。`acp-fleet resume`、`fleet_resume` 和面板续跑会先重跑失败上游，通过后再按拓扑顺序解锁并执行原先被阻塞的下游。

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

默认一等节点：`clavue-acp`、`grok-acp`、`grok-cli`、`cursor-agent`、`claude-code`、`codex-cli`，以及四档预设 `clavue-main`、`clavue-light`、`grok-main`、`grok-light`。默认关闭模板：`opencode`、`custom-acp`、`grok-bot`、`muse-bridge`、`custom-bot`。

## 接入 AGY

1. `acp-fleet install-skill`  
   会把 `cc`、`ccc`、`cccc`、`ccp`、`ccr` 链接到 `~/.agents/skills`、`~/.clavue/skills`、`~/.gemini/antigravity-cli/skills`、`~/.cursor/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.grok/skills`，并清理指向本仓库的旧 Skill 链接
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
acp-fleet cleanup [--run <runId>] [--all-finished] [--older-than-hours 24]
acp-fleet mcp
acp-fleet ui [--port 4310] [--host 127.0.0.1] [--no-open]
acp-fleet open
acp-fleet proxy [--host 127.0.0.1] [--port 80] [--hostname clavue]
acp-fleet domain install|status|uninstall [--hostname clavue] [--dry-run]
acp-fleet service install|status|uninstall [--no-open]
acp-fleet install-skill [--target DIR]
acp-fleet sync
```

任务清单必须包含 `writeScope`、验收命令和基线分支。越界改动或验收失败的任务不会进入合并。

后台服务和 `http://clavue` 代理使用当前 Node 可执行文件的绝对路径启动 `dist/cli.js`，并写入包含 Homebrew、`~/.local/bin`、`~/.clavue/bin` 的 `PATH`，避免 launchd / systemd 因找不到 `node` 而反复退出。`acp-fleet status`、`resume` 和面板会把已死 PID 的 `running` 任务标成 `interrupted`，随后可以 `acp-fleet resume <runId>`。默认 `acp-fleet cleanup` 只清理结束超过 24 小时的 worktree；`--all-finished` 会立即清理全部已结束任务。派发前如果目标 Worker 缺失或处于 402 / 配额冷却，会改派到 `fallbackWorkerId` 或同一能力层的健康 Worker。

## 开发

```bash
npm install
npm test
npm run build
ACP_FLEET_HOME=/tmp/acp-fleet-dev node dist/cli.js ui
```
