---
name: wayfinder
description: 为跨会话大课题维护探索地图（map.md）、编号决策票（issues/01-*.md）、可收折迷雾区与超出范围边界，并按四类票严格分流 Fresh 顶层会话与并发调研子代理 (Multi-session Wayfinder exploration map and fog clearing).
disable-model-invocation: true
user-invocable: true
---

# `/wayfinder` — 大课题探索地图与破雾流程

面向跨多个会话、存在多个待调研或待验证子问题的开放课题，在 `.phytory/work/efforts/<effort-slug>/` 下维护唯一真源并投影为画布上的**探索地图**空间区域框。

## 目录与文件真源

- `map.md`：记录终点目标（`destination`）、已决指针（`## Decisions so far`）、**迷雾区**（`## Not yet specified`）与**超出范围**（`## Out of scope`）。
- `issues/01-<slug>.md`：按顺序号排布的正式**决策票**，每票带有不可变短 `id`、`decision_type`、`execution_mode`、`blocked_by` 与 `claimed_by`。
- `research/<name>.md`：由 Fresh 调研子代理产出的专题调研报告，结案后挂载回对应决策票并在 `map.md` 追加指针。

## 画布投影与破雾交互

1. 区域框顶部固定紧凑概览带，显示终点目标、已决指针数与当前活跃**前沿**数；工作档与概览档都高亮当前可执行前沿。
2. 框内只投影正式**决策票**与**工作项依赖边**；迷雾区与超出范围收在区域框底部的原生 `<details>` 可收折面板里，不渲染成游离的虚线假卡片。
3. 每条迷雾支持一键「毕业为决策票」（原子新建编号文件并同步从 `map.md` 雾区移出）或一键「划入超出范围」。
4. 挂在地图框内外的**思维节点**永远不进入阻塞依赖或前沿计算，必须由用户主动执行**显式升格**才写入地图真源。

## 四类决策票严格分流

- **`grilling`、`prototype` 与需要人工参与的 `task`（HITL）**：坚持「一票一个 Fresh 顶层会话」。认领即持久化 `claimed_by`；同一个顶层会话最多认领并收口一张非 `research` 票，避免长窗口污染判断。
- **`research` 与可自动执行的 `task`（AFK）**：建图或迷雾毕业后，经宿主子代理排队器并行派发 Fresh-Window 子代理。子代理不直接向人类提问，完成后自动把报告写入 `.phytory/work/efforts/<slug>/research/<name>.md`，挂载指针、将票结案为 `resolved`，并自动向 `map.md` 的 `Decisions so far` 追加索引。

## 边界约束

- **决策票**只产出决策结论或解阻事实，不直接承载实施代码交付；全部关键决策票收口后，新开 Fresh 会话运行 `/to-spec` 冻结规格。
- 严禁向 `/api/human-records` 或 `/api/human-decisions` 写入地图或决策票状态。
