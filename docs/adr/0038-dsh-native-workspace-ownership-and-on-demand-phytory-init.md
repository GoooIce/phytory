---
status: accepted
---

# 对齐 dsh 原生工作区归属模型、工作区分组树与 `.phytory/` 按需落盘边界

本决策修订 [ADR-0025](./0025-shared-sidebar-workspace-scope-and-navigation.md) 第 1–2 条（废除「工作区视角」顶部筛选器与「全部工作区」中间态，改为 `dsh` 原生工作区分组树）、修订 [ADR-0010](./0010-canvas-chrome-hierarchy-and-execution-channel.md) 与 [ADR-0028](./0028-workspace-binding-coordinator-and-conflict-adjudication.md)（废除单画布自由解绑与首次自建引导弹窗，将画布升级为与会话同构的单一工作区强归属）、并修订 [ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md) 与 [ADR-0037](./0037-exploration-stage-single-surface-and-fast-decision-simplification.md) 中依赖「全部工作区视角」横幅及未绑定沙箱退化的条款。

既有实现中，Phytory 在 `dsh` 原生 `workspaceRegistry` / `workspaceController` 之上额外叠加了四层概念：（1）侧栏顶部维护「工作区视角（含全部工作区）」全局下拉，与单画布独立的「画布工作区绑定」和会话模式顶栏工作区三处并存；（2）独立维护 `phytory.default-workspace.v1` 与首次引导弹窗，未复用 `dsh` 原生 `workspace.initializeDefault`；（3）允许新建未绑定画布（`__unbound__`）并在未绑定态下退化探索舞台、常驻提示横幅、禁用「保存为工作区视图」；（4）将 `.phytory/` 初始化前置为草稿发送阻断门禁（`gateDraftSubmissionForWorkspace`），打断普通聊天与自由探索。我们决定确立以下五项结构性边界，将 Phytory 工作区行为与 `dsh` 原生心智完全对齐：

1. **单一工作区真源与零新建未绑定态**：
   - 直接复用 `dsh` 原生 `workspace.initializeDefault` 与宿主 `defaultWorkspaceId` 作为唯一默认工作区真源；首次启动自动落入 `dsh` 默认工作区，彻底淘汰 Phytory 自建的 `onboardingDismissed` 首次引导弹窗与 `phytory.default-workspace.v1` 持久化。
   - 所有新建**画布**与新建**会话**创建时即归属单一具体**工作区**，不再产生新建未绑定画布或「全部工作区」中间态。

2. **画布与会话同构的强工作区归属及显式迁移**：
   - 废除「工作区视角（Workspace Scope）」与「画布工作区绑定（Canvas Workspace Binding）」双套分裂概念，统一为一级容器**工作区（Workspace）**同时拥有其下的画布与会话。
   - 每张画布归属单一工作区且不可解绑；画布顶栏工作区芯片收敛为归属标识（不再提供解绑），如需变更归属，通过画布行 `⋯` 菜单或顶栏工作区菜单显式执行「移动到其他工作区」——仅变更归属关系并对画布内相对路径引用重新探活，绝不静默搬运原目录磁盘文件。

3. **`dsh` 原生工作区分组树侧边栏与 `未分组` 同构兜底**：
   - 移除侧边栏顶部工作区下拉筛选器与「全部工作区」视角，改为对齐 `dsh-client-ui-workspace` 的**工作区分组树**：各工作区作为顶层可折叠分组展示，工作区头栏提供悬停新建入口（随当前模式新建画布/会话）与 `⋯` 菜单（新建画布 / 新建会话 / 重命名 / 移除工作区登记），顶部保留「添加工作区」入口直连 `dsh` 目录选择流。
   - 每个展开的工作区分组内采用**轻分层排列**：画布在上、会话在下，任一类为空时不占空行亦不显空标题，各自沿用 5 条默认水印 +「显示更多」渐进展开（运行中/当前激活项自动抬高水印）。
   - **移除工作区登记与历史存量兼容**：执行移除工作区登记（对齐 `dsh` `workspace.delete`，仅删登记、保留磁盘文件与会话）时，原属该工作区的画布与会话一并落入侧栏底部 `未分组`（`Ungrouped`）；旧版遗留的未绑定画布（`__unbound__`）升级后同样落入 `未分组`，保留只读查看并提供一键归属到现有工作区，绝不静默篡改旧画布归属。

4. **聊天零阻断与 `.phytory/` 按需落盘边界**：
   - 彻底移除普通聊天、探索舞台生成与画布自由发散路径上的发送前工作区初始化阻断弹窗（`gateDraftSubmissionForWorkspace`）。
   - 对 `dsh` 自动创建的 `default-workspace`，首次触发需要 `.phytory/` 的持久化写入时静默自动初始化 `.phytory/`。
   - 对用户登记的外部本地目录（如已有 Git 仓库），聊天与探索舞台实时生成的**生成式探索块**与**生成式微应用**在会话期间仅存于宿主应用数据区（零污染外部目录）；仅当用户显式执行持久化写入动作（保存为工作区视图、创建工作项/存证、导入工作区外资料副本、`/to-spec`）且该目录尚未存在 `.phytory/` 时，弹出一次轻量确认，确认后初始化 `.phytory/` 并完成写入；若用户拒绝，仅取消本次持久化动作，聊天与只读浏览照常。

5. **协调器收口与旧态退役**：
   - [WorkspaceBindingCoordinator](./0028-workspace-binding-coordinator-and-conflict-adjudication.md) 保留路由无关投影 SSE、后绑定冲刷与三层 409 ETag 冲突裁决核心能力，输入简化为画布强归属的确定性 `(projectId, workspaceId)`，移除自建 onboarding 弹窗触发逻辑。
   - 探索舞台移除「当前为全部工作区视角」常驻横幅及对应降级分支；未绑定导致的「保存为工作区视图」禁用仅在极少见的 `未分组` 历史条目只读态出现并提示先归属工作区。

## Considered Options

- **保留顶部单选工作区切换器（仅删「全部工作区」）而非改为工作区分组树**：虽减少侧栏 DOM 重构量，但与 `dsh` 原生工作区树形导航视觉和心智仍存在割裂，跨工作区浏览需「先切顶部下拉、再找条目」两步操作。
- **工作区内将画布与会话按最近时间单列混排**：结构更贴近 `dsh` 纯会话列表，但画布属于长期研究课题容器、会话属于高频线性流，混排会导致高频对话迅速把核心画布冲沉到底部；采用「画布在上、会话在下且空时不占位」的轻分层兼顾极简与可寻址性。
- **所有外部目录一律静默自动创建 `.phytory/`**：实现最简单，但用户在自己的代码仓中仅仅问几个问题或点错保存就会被静默写入新目录污染工作树；区分 `default-workspace`（静默）与外部目录（首次显式写盘前轻量确认一次）既保顺滑又守边界。
- **升级或移除工作区登记时自动将画布静默迁回默认工作区**：虽可彻底省去画布的 `未分组` 逻辑，但会破坏原画布内的相对路径引用并与 `dsh` 对孤儿会话的 `Ungrouped` 语义不一致；统一落入 `未分组` 并提供一键归属更安全透明。

## Consequences

- **术语与文档**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 已同步新增统一**工作区（Workspace）**词条，退役「工作区视角」与「画布工作区绑定」，并更新**导入副本**与**探索舞台**定义。
- **历史票据收敛**：`#282`（F3）收敛为仅保留与工作区无关的「探索舞台单卡与多控件生成式探索块自动跨度」，原 Q3（全部工作区提示横幅）与 Q4（未绑定禁用保存视图）随本决策退役。
- **后续实施**：本决策涉及宿主侧边栏（`workbench/dsh/client-src/sidebar-shell.mjs`）、工作台 Store / `WorkspaceBindingCoordinator`、发送门禁（`workbench/src/lib/canvas-turn/gates.ts`）、`WorkspaceInitDialog` / `WorkspaceBindingChip` 与会话模式探索舞台的多模块联动，建议通过 `/to-spec` 收敛为完整规格后再按垂直切片落地。
