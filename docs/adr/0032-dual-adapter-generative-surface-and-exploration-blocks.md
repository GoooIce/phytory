---
status: accepted
---

# 双适配器生成式视图深模块、零依赖行式流式语法与生成式探索块边界

本决策修订 [ADR-0009](./0009-canvas-node-ergonomics-and-composed-views.md) 第 5 条、[ADR-0015](./0015-thought-node-card-interactive-view.md) 第 3 条、[ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md) 第 1 与第 3 条及 [ADR-0020](./0020-linked-report-stage-analysis-index-and-view-replay.md) 第 4 条中关于「无头 `<CopilotSurface>` 渲染桥接」的实现约定，并严格承接 [ADR-0005](./0005-offline-html-sandbox-and-host-only-wizard-secrets.md)（离线零遥测与沙箱边界）、[ADR-0008](./0008-minimal-local-domain-pack-kernel.md)（MIT 底座领域中立与零品牌泄露）、[ADR-0012](./0012-node-context-carry-output-citation-and-provenance.md)（已完成节点不可变、**输出引用**真源与非阻断**前提漂移**）及 [ADR-0026](./0026-headless-session-turns-and-unified-activity.md)（无头会话回合流），确立统一受控块目录、双适配器真实接缝与**生成式探索块（Generative Exploration Block）**的架构边界。

既有实现中，`workbench/src/lib/copilotkit-bridge.tsx` 引入了 `@copilotkit/react-core`，但 `WorkbenchCopilotProvider` 仅构造无人读取的空上下文壳，实际渲染完全由自研 `SurfaceProcessor` 承担；8 处视图调用方在已持有内存强类型对象的条件下，仍重复构造 `createSurface` / `updateDataModel` JSON Pointer 回环并另开平行 React Context 旁路传参，形成浅模块簇与单适配器假想接缝。与此同时，在**会话模式**开放数据探索中，若要求模型通过冗长 JSON 工具参数拼装临时多块摘要、筛选控件与对比表，不仅 token 开销高、流式首帧延迟大，也缺乏轻量的局部瞬态视图切换能力。我们决定确立以下六项结构性边界：

1. **退役空转 `@copilotkit/react-core` 与静态科研卡片退出伪接缝**：
   - 从 `workbench/package.json` 彻底移除 `@copilotkit/react-core` 及 `WorkbenchCopilotProvider` / `<CopilotSurface>` 命名桥接，消除为防范底层框架品牌词外泄而维护的间接层。
   - 6 类块拓扑在编译期固定的受控表面——**交付证据摘要**（`DeliveryBrief`）、文献审计与论文审阅（`AcademicCard`）、出版级统计图表（`AnalysisChart`）、**卡面交互视图**（`CardInteractiveSurface`）、画布核验读数（`CanvasResearchSurface`）与研究范围预览（`ResearchPreview`）——退出 `createSurface` / `updateDataModel` 消息总线回环，收敛为直接接收强类型校验结果与显式上下文的纯 React 投影（完整保留原有的 Zod schema 门禁、`createResearchPreviewSurface` 范围归属核验与 fail-closed 回退）。

2. **单一流式生成式视图深模块（`BlockCatalog` + `SurfaceActionSink`；原双适配器第 2 条修订）**：
   - **2026 修订（承接 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md) / Issue #263）**：因 ADR-0034 已退役 `.phytorypack` 扩展块，生产代码中仅剩的 2 处 `StructuredBlocksAdapter` 调用方（`ReportStageCard` 与 `CanvasComposedViewCard`）均不共享 `DEFAULT_EXPLORATION_CATALOG`，而是重复构造一次性空壳 `z.custom` 目录、合成扁平有向无环图与平行 React Context 旁路（`StageSurfaceContext` / `Owner` + `PairChoice`），并在 `generative_layout` 块中二次嵌套挂载 `<GenerativeSurface>`。我们正式退役 `StructuredBlocksAdapter` 与 `evaluateStructuredBlocks`：
     - **工作区报表台（`ReportStageCard`）与组合视图节点（`CanvasComposedViewCard`）**与第 1 条的 6 类静态表面保持一致，直接作为纯 React 投影通过强类型 props 渲染已经契约校验的结构化块/槽位，仅在遇到 `'generative_layout'`（`phytory-ui`）块时单次直接挂载 `<GenerativeSurface>`。
     - **`generative-surface` 深模块（`<GenerativeSurface>` + `evaluateSurface` + `BlockCatalog` + `SurfaceActionSink`）**收敛为专责流式 `phytory-ui` **生成式探索块**的单职责深模块：消费 `{ kind: 'phytory-ui', code, isStreaming }` 的紧凑行式位置参数声明流（语法兼容 OpenUI Lang 核心结构子集，如 `root = Stack([kpis, table, actions])`），在流式回合中按行增量解析、先出骨架再填数据，降低约半数以上的界面结构 token 开销。

3. **仓内零依赖只读子集解析器与领域中立载荷标识（不引入 `@openuidev/lang-core`）**：
   - 严禁引入带 `postinstall` 匿名遥测钩子、`zod/v4` 跨版本耦合及异步读写副作用原语的上游 `@openuidev/lang-core` / `@openuidev/react-lang` npm 包。
   - 在零第三方依赖的 `packages/workbench-protocols` 内实现纯 ESM 受限行式增量解析器、树校验器与系统提示词片段生成器，使 `workbench/dsh/` 宿主侧与浏览器渲染层共用完全一致的纯函数校验契约。
   - 对话流 Markdown 围栏统一采用领域中立标识 ```` ```phytory-ui ````，**工作区报表台**与**组合视图节点**受控块枚举（`COMPOSED_VIEW_BLOCK_KINDS`）新增 `'generative_layout'`；严禁在用户界面、落盘 Markdown 或会话 JSONL 中暴露 `OpenUI`、`CopilotKit`、`A2UI` 等外部框架名称。

4. **语法级裁剪副作用原语与单一受控意图汇点（守护 `dsh` 单一执行环与检查点后推）**：
   - `OpenUILangStreamAdapter` 在词法/语法解析阶段直接拒绝 `Query(...)`、`Mutation(...)`、`@Run(...)`、`@OpenUrl(...)` 等一切外部数据拉取、变更或任意外链跳转语句；`dsh` 保持唯一 Agent 执行循环、写只写凭证与**运行时宿主审批**宿主。
   - 块内用户交互统一收口至闭合的 `SurfaceActionSink`，仅允许派发四类非破坏性意图：
     - **局部瞬态状态切换（`@Set` / `@Reset`）**：修改 `$tab`、`$filter` 等块内局部变量，仅驻留当前视图瞬态内存，不写盘、不改写节点 `response` 或会话日志，亦不触发**前提漂移**；
     - **只读舞台动作（`@StageAction`）**：经既有 `validateStageAction` 严格校验后派发底座或已注册 `<packId>:<actionName>` 只读**舞台动作**；
     - **显式舞台上下文芯片（`@CiteEntity`）**：按 ADR-0020 规则在输入框上方挂载可单轮关闭的实体/条目引用芯片，绝不静默倾倒整表；
     - **追问草稿预填（`@PrefillFollowup`）**：预填**会话模式**输入框或派生子**思维节点**草稿；模型若输出上游习惯的 `@ToAssistant(prompt)`，在解析层强制降级映射为仅预填草稿，严禁未经用户点击确认自动发起对话回合（严守**检查点后推**）。

5. **流式容错与落定 Fail-Closed 双态门禁**：
   - **流式传输中（`isStreaming: true`）**：容忍末尾未闭合括号、未完字符串与尚未到达的前向子节点引用，对缺失子节点渲染轻量占位骨架，避免生成中途闪烁报错横幅。
   - **流结束落定（`isStreaming: false`）**：强制执行完整性与预算硬校验——`root` 节点必须存在、所有子节点引用闭合且有向无环、总节点数不超过单卡块预算上限（对齐 `MAX_STAGE_BLOCKS`）、无被禁原语且每个节点的实参通过对应块 Schema 校验。任一条件不满足即确定性 fail-closed 回退为可读原始文本/摘要与非阻断诊断提示，绝不白屏或渲染半截畸形树。

6. **正式科研存证防伪隔离与双模式承载边界**：
   - 凡绑定**实读回执**、**科学预测**、配对核验或 S/A 级**交付证据摘要**的正式科研存证块，一律不声明 `positionalArgs`（并保持 `provenanceLocked: true`）且不导出至生成式语法提示词目录，仅由宿主核验数据直接经强类型 React 投影实例化，严禁通过 `phytory-ui` 流式语法求值器实例化，防止模型在自由流式语法中伪造已核验科研存证徽章。
   - **会话模式**右侧回复流与节点详情/全屏抽屉支持实时流式渲染 ```` ```phytory-ui ```` **生成式探索块**，并提供一键「固定到**工作区报表台**」与「发送到当前画布（生成**组合视图节点**）」及后续**视角回放**；**画布模式** `408px` **思维节点**工作档卡面维持 ADR-0015 流式限高与最多 2 个确定性 AST 交互块预算，不在窄卡面直接铺开任意高度的**生成式探索块**（仅展示紧凑查看/派生入口）。当包含 ```` ```phytory-ui ```` 的节点作为**输出引用**向下游传递时，原样保留纯文本声明而不混入前端瞬态 `$var` 状态。

## Considered Options

- **继续保留 `@copilotkit/react-core` 与 `SurfaceProcessor`，再套一层 `@openuidev/a2ui` 转译器**：会把行式流式 DSL 先转译成扁平 `createSurface` / `updateDataModel` JSON Pointer 消息再递归回环，叠床架屋且既无法消除静态卡片的样板税，也无法在协议层干净拦截 `$state` 与 `Query`/`Mutation` 副作用。
- **直接安装上游 `@openuidev/lang-core` 与 `@openuidev/react-lang`**：上游包含默认 `postinstall` 安装遥测、依赖 `zod/v4` 子路径，且包含 `Query`/`Mutation`/`@OpenUrl`/`@ToAssistant` 自动发送语义，既破坏 `packages/workbench-protocols` 零依赖纯 ESM 宿主共享约束，也与 ADR-0005 离线隐私边界及 `dsh` 单一审批宿主冲突。
- **仅做纯进程内静态收敛（完全不支持行式流式探索语法）**：虽可清理 `@copilotkit/react-core` 技术债，但在**会话模式**开放式多指标对比、临时局部筛选与快速仪表盘草拟场景下，模型仍只能调用笨重的 JSON 工具参数，无法获得流式边生边显与低 token 组合能力。
- **允许 `phytory-ui` 在画布 `408px` 思维节点工作档卡面直接无约束展开，或开放正式存证块给流式语法**：前者会突破 ADR-0015 流式控高与单卡 2 块认知预算、撑爆二维思维导图；后者会让模型自拟文本与经**实读回执**核验的正式科研存证在视觉上混淆。

## Consequences

- **共享协议层（`packages/workbench-protocols/`）**：新增零依赖纯 ESM 的 `phytory-ui` 行式流式解析器、受限 AST/有向无环图与位置参数校验器、被禁原语（`Query` / `Mutation` / `@Run` / `@OpenUrl`）拦截器及系统提示词生成器；`COMPOSED_VIEW_BLOCK_KINDS` 与 `workspace-report-stage/2` 扩展支持 `'generative_layout'` 块契约。
- **工作台深模块与宿主重构（`workbench/src/`）**：保留并收敛 `generative-surface` 为专责流式 `phytory-ui` 的深模块（`BlockCatalog`、`SurfaceActionSink` 及纯函数 `evaluateSurface` 测试入口），由 `ReportStageCard.tsx`（`generative_layout` 块）、`CanvasComposedViewCard.tsx`（`generative_layout` 块）与 `SessionChatPane` / `SafeMarkdownView` 围栏渲染槽单次直接挂载；`ReportStageCard` 与 `CanvasComposedViewCard` 的确定性结构化块与 6 个静态表面一致收敛为纯 React 强类型投影（退役 `StructuredBlocksAdapter` 与 `evaluateStructuredBlocks`，删除空壳 `z.custom` 目录与旁路 React Context）；删除 `copilotkit-bridge.tsx` 与 `workbench/package.json` 中的 `@copilotkit/react-core`。
- **测试面迁移**：以跨 `evaluateSurface` 与协议层接口的行为测试（流式半截容错、落定 fail-closed、被禁原语拒绝、`@ToAssistant` 降级预填、存证块防伪、零品牌词门禁）替代针对旧 `SurfaceProcessor` 中间消息信封的浅层测试。
- **术语同步**：新术语**生成式探索块（Generative Exploration Block）**已录入根目录 [GLOSSARY.md](../../GLOSSARY.md)，并同步更新**组合视图节点**词条。
