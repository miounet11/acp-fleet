---
name: rev-fleet
description: 跨厂商验收入口。禁止同一模型家族独自自审，把 diff 与测试报告交给异构评审节点，并给出红灯问题与合并结论。
---

# /rev-fleet

实现完成后使用。审查必须换厂商或换档，不能让写代码的同一模型家族独自给自己放行。

## 何时使用

- `/fleet` 报告任务已通过本地验收
- 准备 `acp-fleet collect --merge` 之前
- 需要一份可执行的合并结论，而不是笼统的“看起来没问题”

## 评审路由

至少两路异构评审，且不得与实现主力同属一个模型家族：

| 角色 | 节点 | 看什么 |
| --- | --- | --- |
| 主审 | `clavue-main`（`clavue-5.6`） | 契约是否兑现、`writeScope` 是否越界、回归风险 |
| 对照 | `claude-code` 或 `codex-cli` | 正确性、边界条件、测试是否真的覆盖失败路径 |
| 定稿 | `gappcar` / Carbon | 长上下文一致性、遗漏场景、是否达到合并标准 |

如果实现主力已经是 clavue，对照评审改走 `claude-code` / `codex-cli` / `gappcar`。如果实现主力是 Claude 或 Codex，主审改走 `clavue-main`。

## 输入

把这些材料原样交给评审节点，只读，不改代码：

- 任务契约与 `brief_*.md`
- `git diff` 与变更文件列表
- 验收命令输出
- Verify → Revise 记录

## 输出

每路评审必须给出：

- 红灯问题：阻塞合并的缺陷、越界改动、缺失测试
- 黄灯问题：可合并但需记录的风险
- 合并结论：`merge` / `revise` / `reject`

任一路给出红灯，就回到 `/fleet` 修订，不要合并。两路以上无红灯，主控才能执行 `acp-fleet collect <runId> --merge`。
