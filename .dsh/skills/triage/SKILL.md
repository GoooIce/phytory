---
name: triage
description: 接诊池五步分诊与查重技能。将科研线索、审稿意见、合作者请求和程序异常收进 .phytory/work/triage/，按 bug/enhancement/research-lead 分类查重、维护排除记忆并完成出池流转 (5-step dual-domain triage inbox, dedup, out-of-scope memory, and exit transitions).
disable-model-invocation: true
user-invocable: true
---

# `/triage` — 接诊池与双栖五步分诊

把散落的科研线索、审稿意见、合作者请求和程序异常收进专门的接诊入口，先查重、核验和分诊，再决定交给哪条下游路径。这样既不会让未经核实的想法污染正式计划，也不会让已经拒绝过的方向反复被重提。

详细模板、四源查重细则和出池规则见 `references/triage-workflow.md`。

## 固定五步流程

执行 `/triage` 时按顺序完成这五步，不要跳过查重直接建正式规格或切片：

1. **收集上下文并四源查重**：调用 `phytory_triage_analyze`（或在本地核对）同时检索四类来源——现存代码与分析产物、活跃工作项（`.phytory/work/`）、排除记忆（`.phytory/out-of-scope/*.md`）以及状态为 `out_of_scope` 的决策票。
2. **双栖三分类与五态推荐**：把条目归入 `bug`（故障异常）、`enhancement`（功能增强）或 `research-lead`（科研线索），并结合查重结果推荐分诊状态（仅限 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix` 五态）。
3. **复现与事实核验**：对故障尽量确认最小复现线索；对科研线索或功能请求核对现存代码、数据路径与既有结论，不凭空猜测。
4. **按需原地展开 `grilling` 与 `domain-modeling`**：如果范围边界仍有歧义或出现新术语与硬约束，在当前接诊单内原地做轻量拷问和领域建模，不必额外拆碎节点。
5. **落盘状态与结构化 Brief**：调用 `phytory_triage_finalize` 把最终状态、分类与 `## Brief` 写入 `.phytory/work/triage/01-<slug>.md`。用户也可以随时手动快捷覆盖状态；如果此时缺少 Brief，只给非阻断提示询问是否补全。

## 收尾落盘与出池规则

- **拒绝并关闭为 `wontfix`**：当 `enhancement` 或 `research-lead` 因超出范围被拒绝时，按被拒概念写入或追加 `.phytory/out-of-scope/<concept-slug>.md`，保留 `## Prior requests` 历史诉求。如果关闭原因是「已经实现或已有覆盖」，绝不写入排除记忆，只在结案说明里标出现存实现位置。
- **信息不足（`needs-info`）**：在正文追加结构化 `## Triage Notes`（列出已确认事实和待补充问题），并提示用户可一键派生发现问卷（`.phytory/artifacts/questionnaires/`）。
- **单点清晰条目（`ready-for-agent` / `ready-for-human`）**：直接交给 `/implement` 执行，或一键转为故障诊断环交给 `/diagnosing-bugs`，不用硬套一层空壳规格。
- **范围较大或迷雾较重的条目**：通过显式升格派生出探索地图（`/wayfinder`）或进入 `/grill-with-docs`，关闭原接诊单（状态保持在五态分诊角色内）并连出非阻塞溯源引用边。

## 红线边界

- 接诊单状态严格限定在五态分诊角色内，严禁混入规划域或执行域状态。
- 严禁写入 `/api/human-records` 或 `/api/human-decisions` 账本。
