---
name: ccr
description: 异构交叉验收入口。禁止同一模型家族独自自审，把 diff 与测试报告交给其他厂商评审，并给出红灯问题与合并结论。
---

# /ccr

实现完成后使用。审查必须换厂商或换档，不能让写代码的同一模型家族独自放行。

## 何时使用

- `/ccc` 或 `/cc` 报告任务已通过本地验收
- 准备 `acp-fleet collect --merge` 之前
- 需要可执行的合并结论

## 评审路由

至少两路异构评审，且不得与实现主力同属一个模型家族：

| 角色 | 节点 | 看什么 |
| --- | --- | --- |
| 主审 | `clavue-main`（`clavue-5.6`） | 契约是否兑现、`writeScope` 是否越界、回归风险 |
| 对照 | `claude-code` 或 `codex` | 正确性、边界条件、测试是否覆盖失败路径 |
| 定稿 | `gappcar` / Carbon | 长上下文一致性、遗漏场景、是否达到合并标准 |

实现主力已是 clavue 时，对照改走 `claude-code` / `codex` / `gappcar`。实现主力是 Claude 或 Codex 时，主审改走 `clavue-main`。

## 输入与输出

只读提交任务契约、`brief_*.md`、`git diff`、验收输出和 Verify → Revise 记录。

每路评审给出红灯问题、黄灯问题和合并结论：`merge` / `revise` / `reject`。任一路红灯就回到 `/ccc` 修订。两路以上无红灯，主控才能执行 `acp-fleet collect <runId> --merge`。
