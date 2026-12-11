---
status: accepted
---

# 受保护的画布图谱事务接缝、统一写锁谓词与实例级 Store 隔离

本决策补充 [ADR-0001](./0001-dual-layer-canvas-truth-projection.md)、[ADR-0009](./0009-canvas-node-ergonomics-and-composed-views.md)、[ADR-0013](./0013-canvas-and-node-semantic-titling.md) 与 [ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md)，针对工作台画布图谱写入路径分散、只读/展示态写锁逻辑多处漂移、以及模块级可变状态跨测试/多实例泄漏的问题，确立以下五项结构性边界：

1. **单一写锁谓词 `canWriteGraph(state, intent, options?)` 与 `recordPresentation` 术语消歧**：
   - 将原先分散在 `store.ts`、`node-action-policy.ts`、5 个私有写锁助手（`writableCanvas`、`isWritableProjectCanvas`、`isEditableProjectState`）及 42 处内联三元判断的写锁条件，统一收口到深模块 `workbench/src/lib/canvas-graph-transaction.ts` 的 `canWriteGraph(state, intent, options?)`。
   - 按写入意图分为三类明确语义：
     - `'graph-edit'`：当 `readOnly`、`recordPresentation`、`switchingProject`、`projectRecovery !== null`、`tutorialActive` 或目标节点 `archived`（除非显式声明 `allowArchivedMutation` 如解档/删节点/撤销重做）时拒绝写入；按需校验 `ready`、`source === 'project'` 及异步期待条件 `(projectId, workspaceId, bindingEpoch)`。
     - `'projection-refresh'`：允许在 `recordPresentation` 与只读项目画布（`source === 'project'`）上刷新本地真源投影；在 `switchingProject`、`projectRecovery !== null`、`tutorialActive`、不可绑定来源（`corpus` / `share`）或 `(projectId, workspaceId, bindingEpoch)` 失配时拒绝；刷新时保留单节点 `archived` 标志与 `hiddenWorkItemIds`。
     - `'persist'`：当 `!ready`、`readOnly`、`switchingProject`、`projectRecovery !== null` 或 `tutorialActive` 时拒绝持久化落盘。
   - 将画布内单条证据记录卡只读展示标志由 `presentation` 更名为 `recordPresentation`（对应设置接口 `saveRecordPresentation`），彻底区分于会话模式**工作区报表台**的**演示模式**（Stage Presentation Mode，ADR-0022）。`node-action-policy.ts` 的所有 UI 可编辑标志直接由 `canWriteGraph` 派生。

2. **受保护的图谱事务接缝 `transactGraph(intent, expect, recipe)` 与领域命令归位**：
   - `WorkbenchState.transactGraph(intent, expect, recipe)` 作为 `nodes` 与 `edges` 状态提交的唯一受保护入口，在提交时刻原子校验：`canWriteGraph`、异步前捕获的 `expect`（`projectId` / `workspaceId` / `bindingEpoch`，防止 `await` 之后过期写回污染新画布）、归档节点隐式修改拦截、ADR-0013 真源投影标题与 `cardInteractiveView` 规范不变量、撤销历史（`history`）、`revision` 与 `dirty` 标记。
   - 领域命令本身保留在各自领域模块（如 `materials/*`、`canvas-turn/*`、`figures/chart-node-projection.ts`、`research-excerpt.ts`、`pending-excerpts.ts`、`phytory-draft-spawn.ts`），不再将领域业务逻辑塞回 `store.ts`，而是把最终图谱状态提交收敛到 `transactGraph`。
   - 统一 5 处工作项面板的 40 字段原始 `WorkbenchNode` + 溯源边构造逻辑至 `workbench/src/lib/phytory-draft-spawn.ts`，消除节点字段漂移。

3. **静态棘轮守卫 `scripts/check_graph_write_seam.mjs` 接入 CI**：
   - 在 `scripts/verify.mjs` 的 `check-compliance`（及 `make check-fast`）接入静态守卫 `scripts/check_graph_write_seam.mjs`，强制执行：
     - `workbench/src/store.ts` 之外的生产代码中直接通过 `useWorkbench.setState` 写入 `nodes` / `edges` 的调用数严格为 `0`；
     - 外部非测试 `useWorkbench.setState` 调用总量不得超过棘轮上限（`MAX_EXTERNAL_SET_STATE_CALLS`）；
     - 生产代码中零残留旧版 `applyPhytorySnapshot`、零越权 `transactGraph('projection-refresh', ...)` 调用、零旧私有写锁助手定义。

4. **实例级 Store 作用域与可释放生命周期（`createWorkbenchStore`）**：
   - 将原先散落在 `workbench/src/store.ts` 模块顶层的 15 项可变状态与句柄（`loadedDecoded`、`workspaceScopeExplicitlySet`、`hydrateWorkspaceUnsub`、`hydration`、`persistenceStarted`、`persistenceDisposers`、`saveTimer`、`sharedSyncInterval`、`browserReadingSnapshot`、`restoringBrowserReading`、`graphWrite` 串行写队列、`cardSizes`、`sessionIdsInFlight`、`canvasProjectWriteListeners`、`canvasViews`）全部收归 `createWorkbenchStore(options)` 实例闭包。
   - 支持注入 `persistence`、`sharedCanvas`、`coordinator`、`saveDelayMs` 与 `sharedSyncIntervalMs` 适配器，并提供确定性的 `dispose()` 清理全部定时器、事件监听与协调器订阅；默认单例 `useWorkbench` 及既有导出函数保持向后兼容。

5. **只读门禁测试分层取代堆叠**：
   - 重构 `workbench/src/lib/archived-readonly-gate.test.ts`：保留全部 UI 服务端渲染（SSR）禁用态套件并收敛为表驱动锁模式检查；将原先 4 个混合套件拆分归位；用统一的 `transactGraph` / `canWriteGraph` 事务接缝矩阵（覆盖 `readOnly`、`recordPresentation`、`switchingProject`、`projectRecovery`、`tutorialActive` 与 `archived`）和 `scanGraphWriteSeam()` 静态棘轮断言替代逐调用方重复的 fail-closed 循环，同时由 `canvas-graph-transaction.test.ts` 覆盖多实例隔离与事务核心不变量。

## Considered Options

- **继续在每个调用方手写内联只读判断与 `useWorkbench.setState`**：每次新增写锁条件（如 `tutorialActive` 或 `projectRecovery`）都必须手工巡检数十个文件与上千行逐点单测，漏改即产生静默越权写入或归档节点被污染。
- **把全部外部领域写入动作搬进 `store.ts` 成为巨型 Store 方法**：会进一步膨胀 `store.ts` 体积并耦合材料、图表、工作项与对话领域逻辑；通过 `transactGraph` 事务接缝即可在不耦合领域逻辑的前提下统一执行提交门禁。
- **在原测试文件之上继续叠加新接缝测试**：会令 `archived-readonly-gate.test.ts` 超过万行且长期维护两套重复断言，按「UI 禁用态保留 + 事务接缝矩阵 + 静态棘轮」替换能同时提升覆盖率与可维护性。

## Consequences

- **核心模块与调用方**：新增 `workbench/src/lib/canvas-graph-transaction.ts` 与 `workbench/src/lib/phytory-draft-spawn.ts`；`workbench/src/store.ts` 暴露 `transactGraph`、`createWorkbenchStore` 及 `recordPresentation`（短期保留镜像兼容别名 `presentation` 供未改动的会话域文件无缝过渡，待集成验收移除）。
- **验证与合规**：`scripts/check_graph_write_seam.mjs` 纳入 `scripts/verify.mjs` `check-compliance` 阶段，`workbench/src/lib/canvas-graph-transaction.test.ts` 与重构后的 `archived-readonly-gate.test.ts` 作为回归基线。
- **协同边界**：`'projection-refresh'` 权限令牌由 `createWorkbenchStore` 铸造并专供 [ADR-0028](./0028-workspace-binding-coordinator-and-conflict-adjudication.md) 定义的工作区绑定协调器持有。
