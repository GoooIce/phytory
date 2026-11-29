# 当前画布会话结构、上下文拼装与 dsh 控制协议现状调研

> 对应工单：[#4](https://github.com/GoooIce/phytory/issues/4)（归属 Map [#1](https://github.com/GoooIce/phytory/issues/1)）
> 核对范围：基于当前仓库源码静态核对（`workbench/src/lib/`、`workbench/src/canvas/`、`workbench/dsh/`、`packages/workbench-protocols/src/`）。

## 结论摘要

当前画布存在**两条相互独立的 `dsh` 执行链路**：
1. **单卡原生 `dsh` 回合链路（ADR 0035）**：支持线性 `continue` 与分叉 `fork`，但**不接入**受控协议准入与结构化控制回执；
2. **受控研究任务链路（`CanvasExecutionPanel` + `research-tasks.mjs`）**：接入 `research-consultation.v1`、`canvas-view.v1`、`canvas-prediction.v1` 等协议并支持确定性画布投影，但**强制每请求新建一次性 `dsh` 会话**、锁定单条 `user/message`、并将 `research-consultation.v1` 的澄清提问（`ask_user_question`）硬性限制为**最多 1 次**，且所有现有控制协议均**不具备自动物化下游草稿节点与依赖边的能力**。

要支持应用内 Wayfinder 多轮 grilling 上下文与自动生成下游草稿节点，现有架构已提供可复用的协议注册表、宿主提问通道、DAG 上下文编译器与确定性图投影模式，但在**多轮 grilling 协议与问答历史模型、会话路由统一、下游草稿 DAG 提案协议与投影器、以及项目级 Wayfinder 状态持久化**四层存在明确缺口。

---

## 一、画布节点/边与 `dsh` 会话的绑定关系

### 1.1 两条并行执行链路对比

| 维度 | 链路 A：单卡原生 Q+A（ADR 0035） | 链路 B：受控研究任务 / 草稿执行 |
| --- | --- | --- |
| 入口实现 | `sendDshTurn` (`workbench/src/lib/dsh-canvas-session.ts:477-650`) | `dispatchCanvasRequest` (`workbench/src/lib/canvas-execution.ts:219-400`)、`requestBranchSend` (`workbench/src/lib/canvas-branch-send.ts:53-208`) |
| 会话路由策略 | `resolveTurnSessionStrategy` (`dsh-canvas-session.ts:61-115`)：`continue` / `fork` / `create` | **恒定 `adapter.create(...)`** (`canvas-execution.ts:293`)，不复用也不分叉会话 |
| 宿主任务准入 | 不调用 `/api/research-tasks/admit` | 有 `draft.researchGoal` 时调用 `POST /thoughtdag/api/research-tasks/admit` (`client.js:670-680`, `research-tasks.mjs:324-383`) |
| 节点绑定字段 | `dshPreset`, `dshSessionId`, `dshTurnSeq`, `dshTurnState`, `dshTurnError` (`workbench/src/lib/model.ts:130-133`) | `questionDraft` (`CanvasQuestionDraft`), `canvasExecution` (`CanvasExecution`), `answeredByNodeId`, `consultationNodeId` (`model.ts:95-106`, `canvas-execution-state.ts:17-37`) |
| 产物投影方式 | 回复直接回写当前节点，满足条件时自动投影图表节点 `projectAnswerChartsToGraph` (`dsh-canvas-session.ts:458-473`) | 保留请求草稿节点作锚点，另建下游投影节点（`attachCanvasAnswer`、`attachCanvasConsultation`、`attachResearchOpportunity`、`attachInvestigationArtifacts`、`attachCanvasViews`）(`canvas-execution.ts:159-175`) |

### 1.2 线性追问链与分叉机制

- **链路 A 路由规则** (`workbench/src/lib/dsh-canvas-session.ts:54-115`)：
  - **线性续接 (`continue`)**：单父节点（`uniqueSources.length === 1`）、非内容类节点、同 `dshPreset`、无额外 `isCrossLink` 交叉引用边、且无其他非归档兄弟节点已占用 `parentSessionId`（且 `forceFork !== true`）时，直接复用 `parentSessionId`，`compileContext: false`，由原生 `dsh` 会话历史保留上下文。
  - **原生分叉 (`fork`)**：满足同 preset 单父条件，但 `forceFork === true` 或检测到兄弟节点已使用 `parentSessionId` 时，调用 `adapter.fork({ sessionId: parentSessionId, atSeq })`（`workbench/dsh/client.js:507-517` -> `ctx.sessions.fork`），`atSeq = parent.data.dshTurnSeq ?? parent.data.canvasExecution?.endSeq`。
    - *细节隐患*：若 `adapter.fork` 抛错，`dsh-canvas-session.ts:628-631` 降级为 `adapter.create(...)`，但此前 `strategy.compileContext` 为 `false`，降级后的新会话不会补编上游上下文。
  - **新建会话 (`create`)**：根节点、`uniqueSources.length > 1`（fan-in 合流）、内容类父节点、preset 切换或存在额外 `isCrossLink` 时创建新会话，并在 `sourceNodeIds.length > 0` 时调用 `compileExecutionContext` 拼装显式文本上下文。
- **链路 B 分叉与排队追问** (`workbench/src/lib/canvas-branch-lifecycle.ts:5-21`, `workbench/src/lib/canvas-branch-send.ts:26-208`)：
  - `supportsBranchFollowUp` 排除 `root`、修订（`researchRevision`）、`hypothesisScope` 与 `research-opportunity.v1`。
  - `branchParentWaiting` 要求主父轮达到 `execution.observation === 'completed'` 且完成图投影（`!canvasExecutionReading(...)`）后才允许派发。
  - `requestBranchSend` 将草稿持久化 `branchSendIntent`（`waiting` -> `dispatching`），所有来源就绪后重编 `prepareCanvasDraft` 并调用 `dispatchCanvasRequest`——底层仍创建全新 `dsh` 会话而非 `continue`/`fork`。

### 1.3 上下文拼装与来源展示（`execution-context.ts` / `CanvasContextSources.tsx` / `canvas-drafts.ts`）

- **DAG 上下文编译** (`workbench/src/lib/execution-context.ts:60-223`)：
  - 边过滤：`isExecutionContextEdge` 仅保留非 `isWatch`、非 `isEvidenceLineage`、非 `isRelationOverlay` 的边。
  - 拓扑遍历：对主来源（若有 `branchParentNodeId` 则仅取 `selected[0]`，否则全部 `selected`）沿非 `isCrossLink` 父边递归 `walk`（按 `contextOrder` 排序），跳过 `archived`、`frame` 和 `canvasResearchView` 节点。
  - 交叉引用与单轮引用：收集进入已访问集合的 `isCrossLink` 边（`contextDepth === 'full'` 优先，祖先节点按 `trail` 仅取问题文本），以及 `branchParentNodeId` 之后的额外 `selected.slice(1)`（仅取单轮 `reference`/`material`，不递归其上游历史）。
  - 节点序列化：支持 `file`（`@path` + 摘要）、`researchExcerpt`（图表/文件摘录）、`researchConsultation`（通过 `consultationContext` 格式化为“未经科学校验”的历史咨询文本，`research-consultation-record.ts:26-37`）、`researchOpportunity`、以及普通 `Q: / A:`（支持 `highlightMode === 'filter'` 与 `branchContext` 选段）。
  - **未纳入编译的数据**：`compileExecutionContext` 不读取 `canvasExecution.questionReply` 或原生 JSONL 中的 `ask_user_question` 澄清问答记录。
- **发送前严格对账** (`workbench/src/lib/canvas-drafts.ts:138-164`)：
  - `inspectCanvasDraft` 实时重跑 `compileDraftContext`，校验 `incoming` 边与 `draft.sourceNodeIds` 一致、`compilation.sources` 与 `draft.sourceSnapshots` 一致、`compilation.text` 与 `draft.contextText` 一致；任何漂移都会产出 `reconciliation` 告警并阻止 `CanvasExecutionPanel` 发送（`CanvasExecutionPanel.tsx:258, 445`）。
- **只读来源展示** (`workbench/src/canvas/CanvasContextSources.tsx:36-80`)：
  - 直接消费编译器输出的 `sources`（草稿期）或保存的 `draft.sourceSnapshots`（执行后），核对节点身份与原生出处后分层展示（`材料`/`上下文链`/`引用`/`上游问题`），不重走图也不改写内容。

### 1.4 宿主持久化（`workbench-state.mjs` 与 `research-tasks.mjs`）

- **ADR 0039 宿主本地状态** (`workbench/dsh/workbench-state.mjs:181-388`, `packages/workbench-protocols/src/workbench-state-contract.mjs:3-39`)：
  - 挂载于 `/thoughtdag/api/workbench/state/*`，落盘目录默认为 `~/.phytory/data`（或 `PHYTORY_DATA_DIR`），具备同源 Origin 校验、防符号链接、串行文件锁（`withLock`）和原子写（临时文件 + `fsync` + `rename`）。
  - 当前严格限定为 **4 类资源**：
    1. `session-associations.json`：`{ schemaVersion: 1, associations: [], projects: [] }`（前端 `workbench/src/lib/session-associations.ts` 以 `localStorage` + 异步 `PUT` 同步，按 `[projectId, sessionId]` 索引，仅记录导航与执行关联身份）。
    2. `workspace-bindings.json`：`{ schemaVersion: 1, bindings: {} }`。
    3. `role-library.json`：`{ schemaVersion: 1, custom: [], hidden: [] }`。
    4. `staging-materials/`：`index.json` + `.md`/`.png` 暂存材料。
  - **边界**：不包含画布项目图本身，也无任何面向多轮 grilling 状态、决策账本或待物化草稿队列的持久化资源。
- **宿主任务准入持久化** (`workbench/dsh/research-tasks.mjs:67-82, 324-383`)：
  - 在 `~/.phytory/research-task-admissions/{sessions,tasks}/<sha256>.json` 写入排他标记文件（`wx` + `fsync`），强保证**一个 `sessionId` 与一个 `taskId` 终生仅能准入一次**；且准入前强制检查 `turnBoundary.lastTurn === 0 && turnBoundary.openTurnStartSeq === null`（`session is not fresh` -> HTTP 409）。
  - 协议适配层通过 `registerResearchTaskProtocol(protocolId, adapter)` (`research-tasks.mjs:113-125`) 开放插拔注册，内置 `research-consultation.v1`、`research-opportunity.v1` 与 `__default__`。

---

## 二、`packages/workbench-protocols/` 现有控制协议的能力边界

### 2.1 原生画布控制基础层（`canvas-native-control.mjs`）

- `buildNativeCanvasTool` (`packages/workbench-protocols/src/canvas-native-control.mjs:7-58`) 是 `declare_canvas_view` 与 `publish_canvas_prediction` 的共同底座：
  - 强制根级原生工具调用（无 `exec.parent`、`rootCallId === callId`）；
  - 强制处于活跃单回合（存在 `turn/start` 且无后续 `turn/end`）；
  - 强制当前回合内**恰好 1 条** `user/message`（`users.length === 1`）；
  - 若回合内已出现未报错的 `submit_answer` / `end_research` 则拒绝调用；
  - 返回带强绑定身份（`session_id`, `request_id`, `user_message_id`, `turn`, `turn_seq`, `call_id`, `call_seq`）的 JSON 回执。

### 2.2 `canvas-view-control.mjs` 与 `canvas-view.mjs`（`canvas-view.v1`）

- **注册工具**：`declare_canvas_view` (`canvas-view.mjs:6-15`)。
- **Schema 边界** (`canvas-view-control.mjs:2-53`)：
  - 顶层仅允许 `{ view_id, layout: 'row'|'column', components: [1..64] }`（`additionalProperties: false`）。
  - `component.kind` 仅限 `'criterion' | 'quote' | 'reading' | 'answer' | 'source' | 'figure' | 'status' | 'preset'`；`preset` 仅限 7 个预置视图名。
  - `source` 仅可引用已有实体：`{ type: 'node', node_id }`、`{ type: 'publication'|'prediction', call_id }`、`{ type: 'verification'|'request' }`。
  - `actions` 仅限 `['source', 'select_pair', 'quote', 'draft_verification']`。
- **能力边界**：纯展示引用编排，**不能携带正文、问题草稿、节点坐标或新建节点/边指令**。前端 `attachCanvasViews` (`workbench/src/lib/canvas-composed-view.ts`) 仅投影只读视图卡（`canvas-research-view:*`），且 `execution-context.ts:79, 90` 禁止将其用作下游上下文来源。

### 2.3 `canvas-prediction.mjs`（`canvas-prediction.v1`）

- **注册工具**：`publish_canvas_prediction` (`canvas-prediction.mjs:53-75`)。
- **Schema 边界** (`canvas-view-control.mjs:55-104`)：
  - 仅允许 `{ prediction_id, text (1..16000), target_condition, supersedes_call_id? }`。
  - 校验同 `prediction_id` 的修订链（必须精确引用前一次成功的 `call_id` 且 `target_condition` 一致），并在回执中记录相对目标条件首次读取的 `first_science_read_seq` (`canvas-prediction.mjs:16-51`)。
- **能力边界**：仅用于在读取科学数据前/后存证预测文本；前端 `attachCanvasPredictions` (`workbench/src/lib/canvas-view-prediction.ts:76-98`) 仅将回执追加到请求节点的 `data.canvasPublicPredictions` 数组，不生成下游节点。

### 2.4 `research-consultation*.mjs`（`research-consultation.v1`）

涉及 `research-consultation.mjs`、`research-consultation-schema.mjs`、`research-consultation-state.mjs`、`research-consultation-fence.mjs` 与前端 `research-consultation.ts` / `canvas-consultation.ts` / `ResearchConsultationPanel.tsx`：

- **工具围栏（Fail-closed）** (`research-consultation-state.mjs:4`, `research-consultation-fence.mjs:1-24`)：
  - 系统提示工具列表与执行守卫均严格限定为 `CONSULTATION_TOOLS = ['ask_user_question', 'finish_consultation']`，彻底屏蔽科学、网络、文件、代码工具。
- **核心硬限制**：
  1. **单回合单用户消息**：`nativeTrace` (`research-consultation.mjs:29-36`) 与 `projectResearchConsultation` (`workbench/src/lib/research-consultation.ts:60-64`) 强制整个会话内 `starts.length === 1` 且 `users.length === 1`，并精确校验 `rpcId === requestId` 与 `promptText`。
  2. **澄清提问最多 1 次**：`beforeConsultationDispatch` (`research-consultation.mjs:121-124`) 与 `finish_consultation` (`research-consultation.mjs:144`) 双重限制 `ask_user_question` 只能调用 **1 次**（`one clarification call maximum`），且不可与终结调用并发。
  3. **固定终结载荷**：`finish_consultation` (`research-consultation.mjs:130-165`, `research-consultation-schema.mjs:24-66`) 调用 `exec.concludeTurn()` 并置 `state.closed = true`，输出：
     - `summary`: 1–12000 字符；
     - `limitations`: 1–8 条（每条 ≤1000 字符）；
     - `nextSteps`: 0–3 条，每条仅 `{ kind: 'consultation' | 'local_evidence' | 'public_source', label (≤80), goal (≤24000) }`。
  4. **无自动下游草稿物化**：`attachCanvasConsultation` (`workbench/src/lib/canvas-consultation.ts:9-56`) 仅在画布上创建 1 个咨询结果节点（`consultation:<sessionId>:<publicationCallId>`）及 `isConsultationOrigin: true` 边，并在请求节点写入 `consultationNodeId` 作防重账本。`nextSteps` 仅在 `ResearchConsultationPanel.tsx:18-22` 渲染为按钮，点击后经 `CanvasExecutionPanel.tsx:337-346` 的 `prepareFollowup` -> `compose(...)` 打开人工编辑器，**不会自动创建草稿节点或连接下游依赖边**。

---

## 三、支持应用内 Wayfinder 多轮 grilling 与自动生成下游草稿节点：现状与缺口

### 3.1 现有架构已支持到哪一步（可直接复用的底座）

1. **宿主提问瀑布流与画布内交互通道**：`dsh` 原生 `ask_user_question` 已通过 `client.js:697-709`、`canvas-question.ts`、`ResearchQuestionPanel.tsx` 打通画布内结构化单选/多选/自定义回复与 JSONL 日志回执对账。
2. **原生 `dsh` 多轮续接与分叉能力**：`dsh-canvas-session.ts` + `client.js:507-517` 已有 `continue` / `fork` 路由与宿主 `ctx.sessions.fork` 集成。
3. **可插拔受控协议架构**：`research-tasks.mjs:113-125` 的 `registerResearchTaskProtocol` 允许新增协议适配器（如 `wayfinder-grill.v1`），无需侵入核心宿主即可复用预算控制（`task-control.mjs`）和 fail-closed 围栏模式。
4. **基于日志回执的确定性画布投影**：`canvas-execution.ts:159-176`、`attachCanvasConsultation`（含 `consultationNodeId` 删后不重建防重机制）以及 `projectAnswerChartsToGraph` 已验证“控制回执 -> 幂等创建下游节点/边 + 自动布局 `placeNewNodes`”的工程闭环。
5. **显式 DAG 上下文编译与防漂移对账**：`execution-context.ts` + `canvas-drafts.ts` + `CanvasContextSources.tsx` 完整覆盖草稿预览、来源核对与未授权不执行边界。

### 3.2 关键缺口清单

| # | 缺口类别 | 精确代码定位 | 现状限制 | 面向 Wayfinder 的补齐方向 |
| --- | --- | --- | --- | --- |
| 1 | **多轮 grilling 被单次提问 + 单回合锁死** | `research-consultation.mjs:29-36, 121-124, 144`；`task-control.mjs:84-89`；`research-tasks.mjs:364-370` | `research-consultation.v1` 硬限制 1 次 `ask_user_question`；受控任务强制单 `user/message`、`lastTurn === 0`、单次准入 | 新增 Wayfinder grilling 协议适配器（允许回合内多轮 `ask_user_question`，如上限可配 N 轮，或在协议层显式支持多回合续接），同时放宽/区分 `maxCalls` 预算 |
| 2 | **前端问答历史仅存单条** | `canvas-execution-state.ts:35`；`canvas-question.ts:98-124`；`CanvasExecutionPanel.tsx:463-465, 517-523` | `CanvasExecution.questionReply` 是单对象而非数组；`recordedQuestionCard` 只取日志中最后一次 `ask_user_question` | 将 `questionReply` 升级为历史数组（或按 `callId` 索引的问答时间线），使画布面板可完整回看多轮 grilling 问答与当前待答提问 |
| 3 | **两条执行链路割裂** | `canvas-execution.ts:293`；`dsh-canvas-session.ts:61-115, 628-631` | 链路 B 永不 `continue`/`fork`；链路 A 不走协议准入与回执投影，且 `fork` 降级 `create` 漏编上下文 | 明确 Wayfinder grilling 挂在链路 B（新增协议，单会话多轮 `ask_user_question`）还是扩展链路 A 接入受控协议；并修复链路 A `fork` 降级时的上下文补编 |
| 4 | **缺少“草稿节点/边提案”控制协议与自动投影器** | `canvas-view-control.mjs:15-22`；`research-consultation-schema.mjs:52-66`；`canvas-consultation.ts:9-56`；`CanvasExecutionPanel.tsx:337-346` | `declare_canvas_view` 仅限展示引用；`finish_consultation.nextSteps` 限于 0–3 条固定枚举且仅触发人工弹窗，不能声明节点间依赖边、preset、上下文来源或直接物化为画布草稿节点 | 定义结构化草稿图提案 schema（节点列表：临时 key、角色/preset、目标/问题、来源引用、依赖边、是否可并行；严禁包含执行授权），并在 `canvas-execution.ts` 投影阶段新增幂等投影器（将提案物化为未发送的 `CanvasQuestionDraft` 节点 + 边，配合账本 ID 防止删除后重复生成） |
| 5 | **grilling 上下文未注入下游编译器，且缺少项目级决策账本持久化** | `execution-context.ts:159-176`；`workbench-state-contract.mjs:7-12`；`workbench-state.mjs:190-220` | `compileExecutionContext` 不采集 `ask_user_question` 历史问答；`workbench-state.mjs` 仅 4 类资源，无项目级 Wayfinder 决策/Fog/grilling 状态 | 在 Wayfinder 终结回执中产出结构化“已确认决策摘要 + 遗留 Fog”，由节点捕获并纳入 `compileExecutionContext`；若需跨画布会话/重启恢复 grilling 进度，在 `workbench-state.mjs` 扩展版本化资源（如 `wayfinder-state`）或写入画布项目图元数据 |
| 6 | **自动生成草稿与“未授权不执行”及对账机制衔接** | `canvas-drafts.ts:105-164`；`canvas-branch-send.ts:42-51` | 自动创建的下游草稿若包含多级依赖边，需通过 `prepareCanvasDraft` 生成合法 `sourceSnapshots` 与 `contextText`，否则 `inspectCanvasDraft` 会报对账失败 | 自动投影生成下游节点时统一调用 `prepareCanvasDraft` 初始化 `questionDraft`（不写入 `canvasExecution` 与 `branchSendIntent`），确保节点停留在可编辑草稿态；若上游为未完成节点，借助既有 `branchParentWaiting` / `requestBranchSend` 顺序约束 |
