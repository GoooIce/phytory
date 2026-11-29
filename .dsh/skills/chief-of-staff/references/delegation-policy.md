# 长程主控台委派权限与滚动接续细则

## 允许自动委派的只读 AFK 任务

| 任务类型 | 说明 | 产出形式 |
|---|---|---|
| `fact-research` | 查阅一手源码、文档或数据元数据 | 紧凑**决策简报**（附文件与百科指针） |
| `wiki-lint` | 巡检 `.phytory/wiki/` 锚点漂移与工作项解析异常 | 紧凑**决策简报**（列出过期页与建议） |
| `retro-readonly` | 针对出错会话或约每 5 次子代理会话做只读复盘分析 | **复盘改进项**草案简报，绝不直接回写文件 |

## 必须停在人类点击批准的事项

- `after-friction`：遭遇流程或环境摩擦后起草的规则、导航或脚本改良建议。
- `retro-writeback`：将复盘改进项实际回写到 `.phytory/checks/` 或工作区规范文档。
- `workflow-advance`：推进 `/to-spec`、`/to-tickets`、`/implement-spec`、`/implement`、`/lit-review`、`/paper-draft` 等 `user-only` 或写态流程。
- `schedule-loop` / `schedule-factory`：发现重复工作需要周期化或无人值守化时，只读巡检提议转入 `/loop-me`，写态或批量流水线提议转入 `/software-factory`。

## 超区滚动接续步骤（`≥ 150k` tokens）

1. 将当前阶段的耐久共识写入 `.phytory/wiki/<topic>.md`（倒序日期段落 `## YYYY-MM-DD — <摘要>`，Git 仓记录 `git_commit` 锚点，非 Git 目录记录 `work_item_ids` 与关键文件 SHA-256），并更新 `.phytory/wiki/index.md`。
2. 调用 `/handoff` 生成脱敏指针信封落在 `.phytory/runtime/handoffs/`。
3. 原地拉起干净的 Fresh 主控会话，把旧会话 ID、超区 token 数、百科锚点与交接路径收进历史指针列表。
