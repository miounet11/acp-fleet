---
name: ccc
description: 日常默认万金油。先低成本探仓切片，范围不清时自动对抗规划，并行编码后做跨厂商验收，质量不够就升级。
---

# /ccc

日常任务默认走这条命令。先省 Token，质量不够再升级，不靠主控通读仓库。

## 默认流程

第 1 轮把完整探仓、根因定位，以及正交 `brief_*.md` 和 manifest，通过 `gemini-app` MCP 交给 `gappne` / `gappcar`。它们只返回不超过 10 行的摘要和文件路径。

主控最多再核对 3 个关键契约或入口文件，例如 schema、接口、路由。不要通读仓库，不要把原始长日志拉进主会话。

## 自适应升级

范围大，或架构、接口、数据边界不清楚时，先做一轮短对抗规划：`clavue-5.6` + `gappne` / `gappcar`。规划只锁定契约和切片。

编码走 `acp-fleet` 并行派发：

- Light：`clavue-5.6-flash`、`grok-4.7-build-fast`，用于批量、测试、CRUD
- Main：`clavue-5.6`、`grok-4.7`、`claude-code`、`codex`、`cursor-agent`，用于核心逻辑

每个任务必须有 `writeScope`、`verifyCommand`、`fallbackWorkerId`。Verify → Revise 最多 2 轮。

跨模型接力用 `depends_on` 声明 DAG：

```yaml
tasks:
  - id: spec
    worker: gappne-mcp
    writeScope: ["docs/**"]
    prompt: 写出接口契约与切片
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
    prompt: 对照 diff 做交叉审查
```

无未满足依赖的任务立即并行启动。上游通过后自动把 `upstreamResults` 交给下游。上游在 Verify → Revise 和 fallback 之后仍失败或超时，下游记为 `blocked`。`acp-fleet resume` 会先重跑失败上游，通过后再按拓扑顺序解锁下游。

## 熔断

- 超过 2 轮仍失败，或出现跨层、并发问题：升级到 Main fallback
- 仍卡住：主控直接查看那 2–3 个核心文件并仲裁

## 收口

全部通过后，做只读跨厂商审查，评审模型不能与写代码的模型同属一个家族。主控输出不超过 20 行的摘要，并写 `HANDOFF.md`。
