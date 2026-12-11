---
status: accepted
---

# 双模式工作台（画布模式 / 会话模式）、共享边栏与工作区报表台架构

本决策修订 [ADR-0010](./0010-canvas-chrome-hierarchy-and-execution-channel.md) 第 1 条（顶栏主视图与身份区职责）、扩展 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md)（领域包清单新增只读**预设报表**与命名空间只读**舞台动作**），并衔接 [ADR-0001](./0001-dual-layer-canvas-truth-projection.md)、[ADR-0003](./0003-markdown-truth-store-and-view-separation.md)、[ADR-0005](./0005-offline-html-sandbox-and-host-only-wizard-secrets.md)、[ADR-0009](./0009-canvas-node-ergonomics-and-composed-views.md)、[ADR-0012](./0012-node-context-carry-output-citation-and-provenance.md) 及 [ADR-0015](./0015-thought-node-card-interactive-view.md)，确立 Phytory（禾络）在**画布模式**与三栏**会话模式**间零重挂载流畅切换的架构边界。关于**会话模式**独立于组件挂载的后台回合生命周期、离屏**舞台动作**延迟查询、宿主标题真源及跨模式统一活动指示，详见后续修订 [ADR-0026](./0026-headless-session-turns-and-unified-activity.md)。

既有实现中，点击外层左侧边栏会话会调用 `ctx.layout.selectPanel(null)` 跳出 `native-workbench` 进入 `dsh` 原生全宽聊天页，割裂工作台上下文与视觉体验；工作台内部残留的 `SessionsRoute` 仅承担只读轨迹查看且未接入顶栏主导航；左侧边栏把「工作区管理」折叠在顶部并将「画布 / 会话记录」拆为互斥双页，导致跨模式切换与按工作区组织心智割裂。我们决定确立以下五项结构性边界：

1. **双模式内建于 `native-workbench` 与宿主聊天兜底边界**：
   - 将**会话模式（Session Mode）**作为与**画布模式（Canvas Mode）**并列的一等主视图直接内建于 `native-workbench`（React 工作台），共享内存状态实现无闪烁、零重挂载瞬时切换。
   - 拦截外层左侧边栏对会话的常规点击，使其直接留在工作台内打开三栏**会话模式**，不再跳出至 `dsh` 原生聊天页；淘汰既有只读 `SessionsRoute`，仅在会话 `⋯` 菜单保留「在宿主原会话中打开」作为排障/兼容逃生口。
   - 延续 [ADR-0009](./0009-canvas-node-ergonomics-and-composed-views.md) 与 [ADR-0015](./0015-thought-node-card-interactive-view.md) 的无头渲染边界：前端继续无头复用 `<CopilotSurface>` 渲染桥接，`dsh` 保持唯一 Agent 执行循环与凭证边界，严禁接入外部 runtime 或向用户界面暴露 `CopilotKit` 等框架品牌词。

2. **三元实体模型、共享左侧边栏重构与顶栏修订（修订 ADR-0010）**：
   - 维持「**工作区（Workspace）** / **画布（Canvas）** / **会话（Session）**」三元模型，不引入第四层「项目」实体；画布与会话模式共享外层左侧边栏（避免双侧栏叠加）。
   - 外层左侧边栏（`workbench/dsh/client.js`）重构为「顶部常驻工作区切换器（单工作区或全部工作区 + 快速新建/管理）+ 下方同屏可折叠『画布』与『会话』双分区」，默认按当前工作区过滤（未绑定画布明确标示）；点击画布直达**画布模式**，点击会话直达**会话模式**。
   - 修订 ADR-0010 顶栏（`wb-header`）：主导航升级为 `画布 | 会话` 双模式切换（支持快捷键）+ 条件保留 `扩展面板`（仅在领域包声明重交互独立整页隔离面板时出现）+ `设置`。切换至**会话模式**时，顶栏原画布标题位平滑切换为「当前工作区选择器 + 激活领域包/报表视角指示」。
   - 双模式原地切换保持上下文连贯：从画布切入会话时自动对齐该画布绑定的工作区与最近关联会话；从会话切回画布时恢复原画布与既有视口不重置。

3. **工作区报表台分层架构与双通道只读预设报表契约（扩展 ADR-0008）**：
   - **会话模式**采用三栏布局：左栏为共享导航侧栏，中栏为**工作区报表台（Workspace Report Stage）**，右栏为线性会话栏。
   - **工作区报表台**提供顶部分类筛选（`总览` / `预设报表` / `会话产物` / 多领域包独立视角）与「2 列紧凑总览网格 ⇄ 单卡聚焦展开」双态，统一通过无头 `<CopilotSurface>` 渲染 6 类领域中立块（`Summary`、`Table`、`Chart`、`Checklist`、`Source`、`DeliveryBrief`）、Flint 图表与领域扩展块；未选中工作区时展示最近会话产物与绑定工作区引导条。
   - 严守 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md) MIT 底座领域中立，以双通道只读声明式契约驱动**预设报表（Preset Report）**：
     - **领域包通道（`.phytorypack`）**：扩展 `manifest.json` 新增 `workbenchExtensions.reportPresets[]`（声明报表 ID、标题、适用工作区信号/数据集前提、筛选项 schema，以及受管只读 `sidecar` 的结构化 JSON 端点或只读隔离微面板）；sidecar 不可用或熔断时仅该报表卡降级，不阻塞会话模式。
     - **工作区本地通道（通用底座）**：支持在工作区 `.phytory/reports/*.json` 声明只读报表配置（绑定工作区内相对路径 `.sqlite / .duckdb / .parquet / .csv` + 静态参数化只读 `SELECT` + Flint 图表映射），由宿主在强制只读引擎（`query_only`、禁止写语句、超时与行数上限）下执行并缓存；无预设配置时，通用底座自动聚合历史会话图表、`.phytory/` 工作项进度/交付摘要以及 `db-probe` 发现的库表只读概览卡，并允许在右侧让 Agent 起草报表配置经人工确认后落盘。

4. **右侧一等会话栏与分层可扩展只读舞台动作**：
   - 右侧会话栏为一等完整对话界面：支持会话标题/新建/分叉、复用 ADR-0010 **执行通道**选择器（模式/模型/推理强度全局一致）、流式正文、折叠工具回执、内联**运行时宿主审批**卡、`/` 禾络技能与 `@` 文件引用，以及输入框上方显式挂载的「已引用报表芯片」。
   - 中栏与右栏执行受控双向协同：中栏任意卡片可一键「引用到右侧追问」（显式带入上下文，不静默打包整页）；右侧对话保持紧凑文字流与结果芯片，Agent 新产出的图表或组合视图实时推送并聚焦到中栏。
   - Agent 驱动中栏统一经受控声明式**舞台动作（Stage Action）**分层扩展：
     - **底座基础动作（4 项）**：`focus_report`（聚焦卡片）、`set_report_filters`（按预设 schema 调参刷新）、`emit_composed_report`（推送组合视图/Flint 图表，兼容 `emit_analysis_chart`）、`pin_report`（置顶对比）。
     - **领域包命名空间扩展动作**：允许 `.phytorypack` 在 `manifest.json` 声明 `<packId>:<actionName>` 及严格 JSON Schema 入参定义（纳入 ADR-0008 多包静态符号碰撞检测），路由至对应扩展报表组件或隔离微面板白名单通道。
     - **硬性只读安全边界**：所有舞台动作仅允许变更只读视图态或触发只读报表重查，严禁执行写文件、写库、写账本或绕过**运行时宿主审批**；任何写操作或重计算须走 `dsh` 工具（含 `dshPlugin.tools`）完成后再发只读舞台动作刷新中栏；未注册动作或非法载荷 fail-closed 回退普通消息，严禁执行模型直出的自由 HTML/JS。

5. **底层会话真源共享、画布显式互导与非阻断陈旧刷新**：
   - **画布模式**与**会话模式**共享同一套底层 `dsh` 会话真源，**严禁**将会话模式中的日常多轮追问自动追加为画布节点（避免零碎试错与线性链污染二维空间拓扑）。
   - 双向打通统一采用显式动作：在**会话模式**可将单条结论、多轮片段或中栏报表卡片一键「发送到当前画布」（生成带会话/产物溯源指针的**思维节点**或**组合视图节点**）；在**画布模式**的任意**思维节点**可一键「在会话模式继续」，保持上下文平滑接力。
   - **预设报表**采用按需加载与非阻断陈旧提示：切入工作区或进入会话模式时加载（带短期缓存）；当底层数据文件指纹变动或右侧工具写盘后，仅在用户手动点击刷新或 Agent 显式发出聚焦/调参舞台动作时重跑对应聚焦报表，其余后台预设卡仅轻标「数据已变更 · 点击刷新」（延续 ADR-0012 非阻断**前提漂移**原则，避免后台并发扫库或击穿 sidecar）。

## Considered Options

- **在 `dsh` 宿主层替换原生聊天槽位而非内建于 `native-workbench`**：每次在画布与会话间切换都会卸载/重挂载工作台 Shadow DOM，破坏流畅切换并割裂样式、快捷键与共享状态。
- **新增第四层「项目（Project）」实体或在会话模式另绘独立左侧边栏**：前者与 `GLOSSARY.md` 既有三元模型冲突并增加维护层级；后者会导致双侧栏嵌套或切换时丢失侧栏筛选与滚动状态。
- **会话模式每轮对话自动同步写入画布节点，或与画布彻底隔离会话池**：自动同步会迅速用「改下配色 / 去掉离群点重算」等过程噪音冲垮手工编排的空间思维导图；彻底隔离则割断画布深挖与三栏看报表的接力链路。
- **底座不提供本地数据库预设报表（全靠领域包 sidecar），或开放无约束自由 SQL / 模型直出 HTML 看板**：前者会让未安装领域包的普通工作区无法开箱预览本地 SQLite/DuckDB 预设图表；后者会击穿只读查询安全边界与 ADR-0005/0009 受控组件白名单。
- **禁止领域包扩展舞台动作，或允许舞台动作执行写盘副作用**：前者会限制学科专属可视化卡片（如区域高亮、队列对照）与右侧对话的联动表达；后者会与 `dsh` 工具审批体系形成双轨冲突。
- **文件变更时后台全量并发重跑所有预设报表**：在大型 DuckDB/Parquet 或重计算 Python sidecar 场景下会造成持续 CPU/锁竞争并干扰当前阅读，因此采用聚焦刷新 + 后台轻标陈旧态。

## Consequences

- **宿主与侧栏壳层（`workbench/dsh/client.js` & `sidebar-bridge.ts`）**：左侧边栏需重构为「顶部工作区切换器 + 同屏可折叠画布/会话分区」，点击会话经桥接切入工作台 `route === 'session'` 而不再默认调用 `ctx.layout.selectPanel(null)`；原有 `openSession` 降级保留在会话 `⋯` 菜单中作为「在宿主原会话中打开」。
- **工作台路由与前端视图（`workbench/src/`）**：`App.tsx` 顶栏主导航与身份区按 ADR-0010 修订升级；新增三栏 `SessionModeRoute`（中栏**工作区报表台** + 右栏一等对话栏，复用 `ExecutionChannelPicker`、`<CopilotSurface>`、`AnalysisChartSurface` 与审批/流式组件）；正式退役旧 `SessionsRoute.tsx` 并更新对应路由与 E2E 契约测试。
- **协议与宿主只读报表引擎（`packages/workbench-protocols/` & `workbench/dsh/`）**：需新增**预设报表**清单 schema（覆盖 `.phytorypack` `reportPresets[]` 与 `.phytory/reports/*.json`）、只读参数化 SQLite/DuckDB/Parquet/CSV 执行与缓存服务（严格只读、防注入与超时/行数护栏）、以及**舞台动作**校验与分发契约（底座 4 项 + `<packId>:<actionName>` 命名空间扩展）。
- **领域包校验与运行时（`apps/desktop/src/domain-packs/`）**：`manifest-validator.mjs` 与 `controller.mjs` 需扩展校验 `workbenchExtensions.reportPresets[]` 与 `workbenchExtensions.stageActions[]`，并将扩展舞台动作纳入多包静态符号碰撞检查及 sidecar 代理/隔离微面板 `postMessage` 白名单。
- **设计系统与术语同步**：实施前须按 `.agents/rules/stitch-workflow.md` 在 Stitch 补齐**会话模式**与新版左侧边栏原型（同步更新 `.stitch/SITE.md`），再进入编码与 `ego-browser` 实机验收；核心术语（**画布模式**、**会话模式**、**工作区报表台**、**预设报表**、**舞台动作**）已同步录入根目录 [GLOSSARY.md](../../GLOSSARY.md)。
