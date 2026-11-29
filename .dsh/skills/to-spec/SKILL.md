---
name: to-spec
description: 把收口后的立题会话或探索地图无损折叠为冻结规格（spec.md），围绕最高层验证接缝发起唯一一轮确认后从 draft 转为 locked，并向源地图挂出已交接规格指针 (Freeze spec & confirm highest-level verification seam).
disable-model-invocation: true
user-invocable: true
---

# `/to-spec` — 无损折叠规格与验证接缝锁稿

将已经收口的 `/grill-with-docs` 单会话立题或**探索地图（Wayfinder Map）**整理成冻结的**规格（Spec）**真源（`.phytory/work/specs/<feature-slug>/spec.md`），作为后续切片与复核的唯一验收基准。

## 双入口与无损通读规则

1. **单会话立题直连**：在 `/grill-with-docs` 收口后的同一连续会话里可直接运行 `/to-spec`。若中途拉过 `/prototype` 旁路，请通过**便携交接包**或溯源引用边带回精简的原型决策片段；只有极小范围的单会话任务才允许跳过规格直接进入 `/implement`。
2. **探索地图 Fresh 交接（`/to-spec <map>`）**：必须在新开的 Fresh 会话中执行，并逐一通读 `Decisions so far` 指向的全部已结案**决策票**全文、关联调研报告（`.phytory/work/efforts/<slug>/research/*.md`）以及原型片段。严禁只看 `map.md` 的单行摘要拼凑规格。
3. **未关决策票默认硬阻断**：如果探索地图里仍有 `state: open` 的**决策票**，默认阻断生成规格并完整列出未收口清单。只有在用户明确确认「仅就已定子集产出局部规格」后才放行，同时把全部未结案决策票和剩余迷雾项写入规格的 `## Out of Scope`。

## 唯一一轮验证接缝确认与锁稿

1. `/to-spec` 不重新采访需求，只在锁稿前围绕最高层**验证接缝（Verification Seam）**向用户发起唯一一轮内联确认（明确从哪条公开边界验收行为、会捕获什么、会漏掉什么）。
2. 用户确认后，宿主将 `.phytory/work/specs/<feature-slug>/spec.md` 从 `draft` 原子转为 `locked`，在画布上投影**规格**空间区域框，并向源地图或立题**思维节点**连出非阻塞溯源引用边。
3. **源探索地图保持打开**：绝不自动关闭源地图，只在地图顶部概览带挂出「已交接规格」指针芯片，方便后续围绕其余未决子集继续推进。

## 边界约束

- 规格定稿与状态流转属于本地 `.phytory/work/specs/` 真源，严禁写入 `/api/human-records` 或 `/api/human-decisions`。
- 锁稿后若上下文宽裕，优先在同窗继续 `/to-tickets`；否则在阶段边界新开 Fresh 会话通读完整 `spec.md` 后再切分切片。
