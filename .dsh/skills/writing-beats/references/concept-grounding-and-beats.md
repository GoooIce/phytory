# 概念接地（Concept Grounding）与候选节拍收束参考

## 1. 概念接地台账模型

- `Prerequisites`：这篇长文默认读者在阅读第一段之前已经熟悉的概念。
- `Introduced`：已经在前文段落中交代清楚、读者当前可以安全理解的新概念。
- **可达性规则**：设当前已接地集合为 `G = Prerequisites ∪ Introduced`。任何候选节拍的 `requiredConcepts` 必须满足 `requiredConcepts ⊆ G`，否则读者读到这里会突然遇到陌生概念而跟不上。

## 2. 候选节拍分支的画布投影与收束

- 每轮只提供 **2 到 3 个**彼此有明显推进差异的候选节拍，展示：
  1. 节拍标题与推进意图；
  2. 将要新建立的概念（`introducesConcepts`）；
  3. 选定后解锁的后续方向（`unlocksDirections`）。
- 用户选定某个分支后：
  - 通过宿主写门面（`POST /thoughtdag/api/phytory/writing/beats/select`）完成 `etag` 校验与追加落盘；
  - 将 `introducesConcepts` 合并进 `.phytory/runtime/writing/<slug>.json` 的 `Introduced` 列表；
  - 未选中的候选卡标记为 `dimmed` 并折叠收起，主线继续停留在原 `writing-beats` 节点上，不把正文逐段拆成一堆碎节点。
