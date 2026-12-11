---
status: accepted
---

# 路由无关的画布工作区绑定协调器、唯一投影刷新接缝与三层 ETag 冲突裁决

本决策补充 [ADR-0001](./0001-dual-layer-canvas-truth-projection.md)、[ADR-0003](./0003-markdown-truth-store-and-view-separation.md)、[ADR-0011](./0011-canvas-reference-sources-and-source-reader.md) 与 [ADR-0027](./0027-guarded-canvas-graph-transaction-seam.md)，解决工作区绑定与落盘管道强耦合在 `CanvasRoute.tsx` React 生命周期内、多处重复冲刷或漏冲刷、切画布时在途异步请求引发 ABA 竞态、以及 409 冲突策略不统一的问题。

既有实现中，`CanvasRoute.tsx` 的 4 个 `useEffect` 同时承担首次引导、工作区绑定解析、投影 SSE 订阅、**导入副本**与**资料摘录**冲刷及路径探活：在**会话模式**或设置页切换/绑定画布时落盘管道不运行；`WorkspaceBindingChip` 与 `CanvasRoute` 双重冲刷而 `WorkspaceInitDialog` 漏刷**资料摘录**；14 个工作项面板存在 42 处直接调用 `applyPhytorySnapshot` 绕过纪元与只读校验；且工作项写回遇 `409 ETAG_CONFLICT` 时缺乏按操作语义区分的统一裁决机制。我们决定确立以下四项结构性边界：

1. **路由无关的实例级 `WorkspaceBindingCoordinator` 与单调 `bindingEpoch`**：
   - 将原 `CanvasRoute.tsx` 的 4 个副作用与模块全局 `lastActivatedDefaultWorkspaceId` 抽取为附着在 `createWorkbenchStore` 实例上的无头深模块 `workbench/src/lib/workspace-binding-coordinator.ts`。
   - `switchProject` 在异步加载目标画布前立即清空 `phytorySnapshot`、`phytoryWorkspaceId` 与 `workItemConflicts`；每次 `(projectId, workspaceId)` 绑定解析、重绑或画布切换均单调递增 `bindingEpoch`。
   - 工作区绑定解析与后绑定落盘管道独立于 `CanvasRoute` 是否挂载运行（在**会话模式**或设置页同样生效）；投影 SSE 订阅严格限定在 `route === 'canvas'` 可见期运行，离开画布立即退订，重返画布时自动重订并拉取最新快照。

2. **去重后绑定落盘管道与在途结果归属裁决**：
   - 将**资料摘录**冲刷、**导入副本**落盘与**工作区引用**路径探活收归协调器 `runPostBindPipeline(projectId, workspaceId)` 单一去重管道（按 `(projectId, workspaceId)` 复用在途 Promise），移除 `WorkspaceBindingChip`、`CanvasQuestionComposer` 与 `WorkspaceInitDialog` 中的重复或残缺落盘逻辑。
   - 对在途异步结果按读写性质严格区分处理：
     - **只读结果（工作项快照、路径探活）**：若 `bindingEpoch` 或当前 `(projectId, workspaceId)` 已失配（含 `A → B → A` ABA 往返），静默丢弃，绝不覆写当前画布状态。
     - **已完成落盘的写结果（已落盘的导入副本或资料摘录）**：对尚未开始的条目通过 `shouldContinue()` 立即中止；对已完成落盘的条目通过 `commitDiskWriteBack` 写回其原属 `projectId`（若仍为当前画布则走 `transactGraph`，若已切离为非活跃画布则排入 Store 实例的 `graphWrite` 串行队列经 `updateCanvasProject` 写回对应持久化画布），确保磁盘文件绝不成为孤儿、亦绝不串入当前活跃画布。

3. **唯一 `projection-refresh` 权限与零直调 `applyPhytorySnapshot`**：
   - 移除 `store.ts` 上公开的 `applyPhytorySnapshot` 方法。由 `createWorkbenchStore` 铸造私有 `Symbol` 权限令牌并仅交付本实例的 `WorkspaceBindingCoordinator`，使协调器的 `applyProjectionSnapshot` / `adoptWorkItemSnapshot` 成为全工作台唯一有权执行 `transactGraph('projection-refresh', ...)` 的入口（由 `scripts/check_graph_write_seam.mjs` 静态强制）。
   - `mergeWorkItemProjection` 在投影刷新时保留已有工作项节点的 `archived` 标志与 `hiddenWorkItemIds`，并在 `recordPresentation` 与只读项目画布上允许只读投影刷新。全部 14 个工作项面板统一经协调器采纳写回快照。

4. **三层 `409 ETAG_CONFLICT` 冲突裁决策略与宿主可选 `expectedEtag`**：
   - 在协调器 `runWorkItemWrite` 统一裁决工作项写回遇到的 `409 ETAG_CONFLICT`（宿主 `phytory-wayfinder`、`phytory-spec-tickets`、`phytory-execution`、`phytory-retro` 路由新增向后兼容的可选 `expectedEtag` 参数；缺省时保持既有行为）：
     - **意图类（`'intent'`）**：如节点拖拽归属（`handleNodeDragDrop`）、思维升格（`promoteThoughtNode`）、分诊流转、探索地图模糊项升格/移出范围、决策票认领/派发、执行切片启动/恢复、诊断循环推进——拉取最新快照并调用 `reverifyOnConflict` 复核前提（含锁/认领归属未变）后最多自动重试一次；若前提已失效则终止重试并向用户提示当前锁/状态归属。
     - **内容类（`'content'`）**：如工作项标题/正文编辑（`updateWorkItemTruth`）、分诊定稿、规格验证接缝锁定与切片提交、复盘提案应用——绝不自动重试，进入 `workItemConflicts` 显式冲突裁决态，由用户选择「采用磁盘最新」或「以本地草稿覆盖」（携带最新 `diskEtag` 重试）。
     - **破坏性类（`'destructive'`）**：如工作项物理删除/关闭（`confirmWorkItemDeleteBoundary`）——绝不自动重试，立即刷新最新快照并重新打开**边界确认**以呈现最新受影响范围，待用户重新核对确认。

## Considered Options

- **保留 `CanvasRoute.tsx` 内 React `useEffect` 并靠 `useRef` 守卫竞态**：组件卸载（切换至会话模式或设置页）仍会中断绑定与落盘，且无法阻止其他路由组件各自调用不完整的冲刷函数。
- **切画布时直接丢弃所有在途落盘写回**：虽简化状态管理，但会使已写入 `.phytory/runtime/imports/` 或 `.phytory/runtime/excerpts/` 的文件与原画布节点脱节，下次切回原画布时重复落盘并产生孤儿副本。
- **对所有 `409 ETAG_CONFLICT` 统一自动重试或统一弹窗阻塞**：前者在内容编辑与破坏性删除场景会静默覆盖外部改动或扩大误删范围；后者在轻量状态推进场景制造高频打断。按操作语义划分三层策略兼顾安全与低摩擦。

## Consequences

- **协调器与画布路由**：`workbench/src/lib/workspace-binding-coordinator.ts` 承接绑定、SSE 可见期管理、后绑定冲刷与三层冲突裁决；`CanvasRoute.tsx` 不再持有绑定/冲刷/SSE 副作用，仅确保协调器随持久化生命周期启动。
- **宿主与客户端协议**：`workbench/dsh/phytory-{wayfinder,spec-tickets,execution,retro}.mjs` 与对应客户端/协议类型补齐可选 `expectedEtag` 校验（冲突返回 `409` + `code: 'ETAG_CONFLICT'` + `diskEtag` 等标准详情）。
- **测试覆盖**：`workbench/src/lib/workspace-binding-coordinator.test.ts` 与 `workbench/dsh/phytory-{wayfinder,spec-tickets,execution,retro}.test.mjs` 完整验证路由无关绑定、SSE 可见期切换、ABA 过期丢弃、非活跃画布序列化写回、独家 `projection-refresh` 与三层 409 冲突裁决。
