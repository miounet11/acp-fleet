# ACP Fleet 参考

## 配置位置

- 仓库默认：`config/fleet.default.yaml`
- 运行时共享：`~/.acp-fleet/fleet.yaml`
- 机器本地：`~/.acp-fleet/fleet.local.yaml`（`sync` 永不覆盖）
- 运行日志：`~/.acp-fleet/runs/<runId>/`
- 面板运行时：`~/.acp-fleet/ui-runtime.json`（当前 host/port/pid/url）

面板默认监听 `4310`；若被占用会自动改用 `4311..4399`。安装本地域名后打开 `http://clavue`：

```bash
sudo acp-fleet domain install
acp-fleet open
```

合并顺序：default → fleet.yaml → fleet.local.yaml。对象深合并，数组整体替换。

## 新增 ACP worker

只改本地覆盖，例如：

```yaml
workers:
  my-acp:
    id: my-acp
    name: My ACP
    enabled: true
    kind: acp-stdio
    command: /opt/my-agent
    args: [acp]
    concurrency: 1
    capabilities: [code, acp]
```

或在面板「添加新 ACP 资源」。

## 斜杠 Skill

`acp-fleet install-skill` 会安装：

- `cc`
- `ccc`
- `cccc`
- `ccp`
- `ccr`

升级时会清理指向本仓库的旧 Skill：`acp-fleet`、`fleet`、`fleetgo`、`fleetno`、`plan-fleet`、`rev-fleet`。

目标目录：

- `~/.agents/skills`
- `~/.clavue/skills`
- `~/.gemini/antigravity-cli/skills`
- `~/.cursor/skills`
- `~/.claude/skills`
- `~/.codex/skills`
- `~/.grok/skills`

`--target ~/.clavue/skills` 会把上述 5 个 Skill 都装进该目录。

## 矩阵装机

```bash
acp-fleet setup --all --dry-run
acp-fleet setup --with mcp-hosts
```

6 个宿主配置：

- Antigravity `~/.gemini/config/mcp_config.json`
- Cursor `~/.cursor/mcp.json`
- Claude Code `~/.claude.json`
- Codex `~/.codex/config.toml`
- Clavue `~/.clavue/mcp.json`
- Grok `~/.grok/config.toml`

## MCP 工具

- `fleet_probe`
- `fleet_list_workers`
- `fleet_dispatch`（任务可带 `dependsOn` / `depends_on`）
- `fleet_resume`
- `fleet_status`
- `fleet_collect`
- `fleet_cleanup`

注册：

```json
{
  "mcpServers": {
    "acp-fleet": {
      "command": "acp-fleet",
      "args": ["mcp"]
    }
  }
}
```

## writeScope

- 支持 `*`、`**`、目录前缀和普通 glob
- 空 `writeScope` 直接拒绝派发
- ACP `fs/write_text_file` 与任务结束后的 git 变更都会校验

## depends_on

- `dependsOn` 与 `depends_on` 都会规范化成任务依赖
- 循环依赖、未知依赖和重复 id 会在创建 worktree 之前失败
- `state.json` 记录 `dependsOn`、`wave`、`blockedBy`
- 上游通过后，下游上下文会注入 `upstreamResults`
