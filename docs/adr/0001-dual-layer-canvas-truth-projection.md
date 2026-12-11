---
status: accepted
---

# 同画布双层融合与本地真源确定性投影

Phytory 画布同时服务自由发散探索与结构化工作项推进。我们决定采用「同画布双层融合 + 本地真源确定性投影 + 非破坏性显式升格」，彻底淘汰旧版 `propose_canvas_drafts`、幽灵节点及主动创建型 `research-consultation.v1`：画布共存**思维节点**与**工作项投影节点**两类一等公民以及严格隔离的**思维分支边**与**工作项依赖边**；显式调用工作项技能后直接写入本地工作区真源并经文件监听实时投影上画布，仅在不可逆破坏或跨安全/学术边界操作时触发**边界确认**。

## Considered Options

- **全画布即工作项**：把所有提问与发散分支均落盘为真源工作项，会破坏轻快的自由探索体验，并让原始对话污染结构化决策与前沿计算。
- **双视图物理分离**：把思维导图画布与工作项 DAG 拆到独立页签，会割裂空间探索上下文与依赖前沿推进，违背思维导图原生融合目标。
- **保留幽灵节点提案中间态**：为每次结构化变更增加预览与确认草稿层，违背 Push right 低摩擦原则，且容易引发画布草稿与本地真源双轨漂移。

## Consequences

- **显式升格**默认保留原**思维节点**并新建**工作项投影节点**与非阻塞溯源引用边，支持单条发散讨论派生多张工作项且不污染真源正文。
- 彻底移除历史画布快照迁移与 `researchConsultation` / `researchOpportunity` 旧规划节点解码兼容（不做历史过渡），仅保留现行在用的冻结 `EvidenceRecord`、**科学预测**（`canvas-prediction.v1`）、`human-ledger-core.mjs` 账本与 `workbench-state.mjs` 宿主状态协议。
- 后续演进：工作项真源向画布的 `'projection-refresh'` 写入权、纪元防竞态守卫与三层 `409 ETAG_CONFLICT` 写回冲突裁决，由 [ADR-0027](./0027-guarded-canvas-graph-transaction-seam.md) 与 [ADR-0028](./0028-workspace-binding-coordinator-and-conflict-adjudication.md) 统一收口至受保护事务接缝与无头工作区绑定协调器。
