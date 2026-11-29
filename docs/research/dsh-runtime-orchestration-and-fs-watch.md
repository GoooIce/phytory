# `dsh` 运行时并发会话、Fresh Window、多轮交互与本地文件监听能力现状调研

> 对应工单：[#24](https://github.com/GoooIce/phytory/issues/24)（基线延续 [#4](https://github.com/GoooIce/phytory/issues/4)）
> 核对基准：主仓 `origin/main`（`fce1fe9`）及锁定子模块 `vendor/deepseek-harness`（`687f282e86`，对应 `packaging/dsh-runtime/package.json` 中的 `@deepseek-ai/dsh@0.2.1-rc.2`）。
> 验证范围：本报告全部结论均来自本仓与 `vendor/deepseek-harness` 一手源码静态核对，未在打包桌面端执行端到端动态压测。

---

## 结论摘要

Phytory 桌面端通过 `apps/desktop/src/runtime-overlay.mjs` 直接装配 `@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-web-app` 两个上游 bundle，这意味着 **`dsh` 内核本身已具备远多于 Phytory 当前工作台桥接层所暴露的能力**；当前支撑全量 HL Skills 应用内编排的瓶颈主要集中在 **Phytory 桥接层（`workbench/dsh/`、`workbench/src/lib/`）与受控协议层（`packages/workbench-protocols/`）**，而非底层 `dsh` 完全缺失：

1. **并发会话与主/子代理**：`dsh` 原生支持多顶层会话并行、`session.create` 创建零历史 Fresh Session、`subagent`（`spawn` 全新上下文）与 `subagent_fork`（继承已完成回合前缀）进程内调度，默认限制为 `maxDepth = 1`、`maxActiveSubagents = 8`（超限时硬拒绝 `ACTIVATION_LIMIT_REACHED`，无排队器）且单 Agent 并行工具调用上限 `10`；但 Phytory 前端桥接 `workbench/dsh/client.js` 未暴露 `subagents` Remote，Link B 任务准入又锁定一次性会话与单条用户消息。
2. **多轮人机交互**：`dsh` 原生 `ask_user_question` 不限制单回合提问次数，且支持阻塞 `legacy` 与非阻塞 `timed` 双模式；但 `userQuestions` 硬性禁止子代理提问（`DELEGATED_CALLER`），`approval` 策略仅支持 `ask | never` 且授权仅限 `allowed-once`（无会话级白名单）。Phytory 侧 Link A 仅置状态为 `waiting` 却无问答/审批 UI，Link B 的 `CanvasExecution.questionReply` 与 `research-consultation.v1` 将提问硬锁为单条，且两条链路均用定时全量拉取会话日志替代实时事件流消费。
3. **本地文件监听与非 Git 大数据工作区隔离**：`dsh` 已内置 `workspaceFiles`（基于 WebSocket Gateway 流式推送的 `changes` 监听，但 `fs-local` 底层 `chokidar` 锁定 `depth: 0` 仅监听单文件或单层目录，且为纯只读接口）；Phytory 尚未挂载 `remote.workspaceFiles`。同时，`dsh-workspace-changes` 在非 Git 目录仅捕获 `tool-fs` 修改（漏掉 `bash`/Python 写入）、在 Git 含大文件目录存在 30s/8 MiB 快照失败风险且不记录子代理。但 `dsh` 的 OS 沙箱（macOS Seatbelt / Linux bwrap+Landlock / Windows ACL）天然遵循 **“读放行、写严格收敛于 `session.header.cwd`”**，因此可通过为执行会话指定 `<workspace>/.phytory/runs/<runId>` 作为独立 `cwd` 实现零拷贝读父工作区大数据 + 写隔离 + 宿主校验后原子回写。
4. **`.dsh/skills`、命令权限与 HTML 视图**：`dsh` 原生内置 5 级优先级的 `skill-filesystem` 发现与 `chokidar`（`depth: 1`）热重载，并在每步 `agent/pre-step` 自动向活跃会话下发更新后的技能目录；命令执行受 `sandbox-policy` + `approval` 双层约束。HTML 渲染方面，Phytory 工作台目前把 `.html` 材料当作纯文本去标签预览（无交互 HTML 视图），但 `dsh` 同进程已携带双模式隔离预览组件 `ui-sidebar-documentpreview`（静态 DOMPurify+严格 CSP `sandbox=""` / 交互 Blob+`packHtml` `sandbox="allow-scripts"`）及 `session.openWorkspacePath` 本机应用打开能力，Phytory 亦已有 `IsolatedDomainPanel` 的 `sandbox="allow-scripts"` + `postMessage` 容器范式。

---

## 一、并发会话、Fresh Session 与主/子代理调度

### 1.1 Phytory 实际挂载的 `dsh` 运行时栈

- 桌面端启动入口 `apps/desktop/src/host-entry.mjs:93-102` 通过 `ELECTRON_RUN_AS_NODE=1` 拉起独立 `dsh` 宿主子进程，加载 `apps/desktop/src/runtime-overlay.mjs:30-38` 生成的 profile，固定声明两个 bundle：`['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']`。
- Overlay 显式禁用了 `ui-sidebar`、`desktop-product-telemetry`、`product-analytics`、`deepseek-account`、`llm-deepseek-account`、`account-controller`、`credentials` 及生产态 `hmr`/`client-hmr`（`apps/desktop/src/runtime-overlay.mjs:46-59`），并注入 `phytory-credentials` 与 `thoughtdag`（`workbench/dsh/index.mjs`）。
- `dsh-web-app` 将模型侧工具全部迁入 Agent Preset 作用域，默认 preset 为 `standard`（`vendor/deepseek-harness/packages/bundle/web-app/cordis.patch.yml:460-589`）。`standard` preset 实际挂载了：`tool-bash`/`tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-schedule`、`skill-filesystem`、`tool-skill`、`command-goal`/`tool-goal`、`plan-mode`、`tool-ask-user`、`tool-present`，以及完整的委托组 `delegation`（`tool-subagent-control`、`tool-subagent-list-agents`、`tool-subagent`（`spawn`）、`tool-subagent-fork`（`fork`）、`workflow-ptc`、`tool-workflow`）（`vendor/deepseek-harness/packages/bundle/web-app/presets/standard.patch.yml:10-123`）。

### 1.2 顶层多会话并发与 Fresh Session 现状

| 能力项 | `dsh` 宿主现状 | Phytory 前端与桥接现状 | 缺口 |
| --- | --- | --- | --- |
| **多顶层会话并发** | `AgentRegistry` 以 `Map<SessionId, AgentEntry>` 管理任意数量活跃 `Agent`（`vendor/deepseek-harness/packages/core/agent/src/index.ts:245-246`）；`AgentLoop` 与 `ApiSessionAgentController` **无顶层最大并发会话数限制、无空闲会话自动回收（eviction）机制**（`packages/core/agent-loop/src/index.ts:345-355`、`packages/api/session-controller/src/agent.ts:170-175`）。 | Link A 的 `inFlightTurns` 按 `nodeId` 去重（`workbench/src/lib/dsh-canvas-session.ts:162, 484`），Link B 的 `jobs` 按 `[projectId, nodeId]` 映射（`workbench/src/lib/canvas-execution.ts:56-57`），**允许多个画布节点同时并发运行各自独立的 `dsh` 会话**。 | 缺少宿主/前端统一并发上限与空闲会话卸载策略，大批量并发技能调用会直接透传至内存与 LLM 限流。 |
| **Fresh Session（无历史污染）** | `SessionCommandController.create`（`packages/api/session-controller/src/commands.ts:111-150`）在不传 `sessionId` 时调用 `createMinted(cwd, composition)` 分配全新 UUID 会话，零历史事件；仅在显式传入 `sessionId` 且该会话尚未出现 `turn/start` 时才复用空白会话（`packages/api/session-controller/src/agent.ts:278-282, 488`）。 | `workbench/dsh/client.js:518-525` 的 `canvasExecution.create` 不传 `sessionId`，调用 `ctx.sessions.create({ workspaceId, agentPreset })`，**每次都生成干净的 Fresh Session**。Link B 进一步由 `workbench/dsh/research-tasks.mjs:364-370` 硬校 `turn.lastTurn === 0`、空 `inbox` 与磁盘排他标记（`openSync(..., 'wx')`）。 | `dsh` 的 `create` 默认受 `workspaceId` 或 `cwd` 二选一约束（`commands.ts:112-114`），但 `workbench/dsh/client.js:521-524` **只透传了 `workspaceId`，未透传自定义 `cwd`**，无法为隔离执行目录创建 Fresh Session。 |
| **单会话内队列与插队** | `ReactLoopInbox` 原生提供双持久化队列：`next-turn`（排队下一回合）与 `next-step`（`steer`，在当前回合下一步边界注入），支持 `append`/`prepend`/`replace`/`remove`/`clear`（`packages/core/agent-loop/src/inbox.ts:74-158`）。 | `workbench/dsh/client.js:668, 681` 硬编码 `mode: 'queue'`，且 Link A/B 均在前端禁止对运行中节点二次提交（`dsh-canvas-session.ts:484, 494`、`canvas-execution.ts:241`），未暴露 `steer` 或队列管理能力。 | 无法在运行中的长会话里向 Agent 发送 `steer` 纠偏指令或管理排队队列。 |
| **单会话取消** | `session.cancel` 触发 `agent.cancel(cause)`，中止当前回合（`packages/api/session-controller/src/commands.ts:513-515`、`packages/core/agent-loop/src/agent.ts:177-181`）。 | `workbench/dsh/client.js:526-555, 601-621` 已完整桥接 `cancel`；Link B 另有 `POST /thoughtdag/api/research-tasks/:taskId/cancel`（`workbench/dsh/research-tasks.mjs:395-406` -> `task-control.mjs:49-56`）。 | 取消已可用；但 Link B 的 `task-control.mjs:26-46` 仅通过 `WeakMap<agent, task>` 在进程内持有定时器与预算，进程重启后任务控制状态丢失。 |

### 1.3 主代理 / 子代理（Subagent）调度机制与硬限制

`dsh` 已在宿主平面实现完整的进程内子代理调度体系（`vendor/deepseek-harness/packages/subagent/subagent/`），关键实证参数如下：

- **两类进程内 Provider**（默认在 `dsh-base/cordis.patch.yml:362-370` 注册）：
  - **`spawn`**（`packages/subagent/subagent-spawn-in-process/src/index.ts:38-55`）：`inheritsParentContext = false`，启动全新子 `Agent`（独立 session、独立系统提示词、零父会话历史），支持独立 `agentPreset`、`agentOptions`、`outputSchema`、`depthLimit` 及自定义初始 `cwd`（`packages/subagent/tool-subagent/src/index.ts:221-241`）。
  - **`fork`**（`packages/subagent/subagent-fork-in-process/src/index.ts:46-79`）：`inheritsParentContext = true`，仅在创建时一次性截取父会话到最近 `turn/end` 的完整前缀作为 `seed`；`agentPreset: false`（强制继承父 preset），不可切换 preset。
- **控制与通信原语**：
  - 模型侧通过 `subagent` / `subagent_fork` 异步启动子代理并立即拿回 `childId`，完成后由运行时自动向父代理回传结果；通过 `send_message`（`packages/subagent/tool-subagent-control/src/index.ts:28-72`）在直接父子间双向通信（运行中按 `steer` 注入下一步，空闲时唤醒新回合）；通过 `interrupt_agent`（`tool-subagent-control/src/index.ts:74-111`）由任意祖先中止后代（**不级联中止后代自身派生的孙子代理**，见注释 L79）。
  - `standard` preset 同时挂载了 `workflow-ptc` + `tool-workflow`（`presets/standard.patch.yml:104-109`），可在单次工具调用中以脚本方式编排多个 `spawn` 子代理。
- **容量、深度、排队与超时约束**：
  - **并发上限与无队列**：`SubagentRuntime.Config` 默认 `maxActiveSubagents = 8`、`maxDepth = 1`（均为 `volatile` 可配置，`packages/subagent/subagent/src/index.ts:195-198`）。同一条连续可续接父子链共享一个 `ActivationPool`，`ActivationPool.reserve(capacity)` 在 `slots.size >= capacity` 时**直接抛 `SubagentError(..., 'ACTIVATION_LIMIT_REACHED')`，不提供等待队列**（`packages/subagent/subagent/src/activation.ts:16-36`、`manager.ts:743-744`）。
  - **递归深度防伪**：`delegationDepthOf` 取 `Math.max(session.header.delegationDepth ?? 0, runtime ?? 0)`（`packages/subagent/subagent/src/depth.ts:28-36`），持久化在会话头中不可在冷恢复后重置。
  - **单 Agent 并行工具数**：`AgentLoop` 默认 `maxParallelToolCalls = 10`（`packages/core/agent-loop/src/constants.ts:6`、`index.ts:346`）。
  - **超时机制缺口**：`dsh` 全局 `timeout-policy`（`packages/guard/timeout-policy/src/index.ts:56-59`）仅在工具自身声明 `timeoutMs` 时生效；**`AgentLoop` 与 `SubagentManager` 均没有内置会话级/子代理级 wall-clock 超时或工具调用次数预算**。当前仅 Phytory 的 `task-control.mjs` 为 Link B 任务提供了 `maxCalls`（默认 `12`，上限 `100`）与 `deadlineMs`（默认 `180000ms`，上限 `900000ms`，见 `research-tasks.mjs:334-335`），Link A 则仅在前端设置 `MAX_OBSERVE_WALL_MS = 20 min` 与 `8 min` 无活动停止轮询（不自动取消宿主会话，`dsh-canvas-session.ts:164, 729-738`）。
- **Phytory 前端与子代理路由隔离缺口**：
  - `ApiSessionAgentController` 明确拦截所有发往子代理会话的通用 `session.*` RPC（`hasApiSessionSubagentOwner` 返回 `session/agent-busy`: `"use subagent delivery for this child session"`，`packages/api/session-controller/src/agent.ts:110-133`）。
  - 子代理的浏览器侧控制必须走 `subagents` 命名空间上的 `@Remote('prompt')` 与 `@Remote('interruptByParent')`（`packages/subagent/subagent/src/index.ts:447-537`）。
  - **缺口**：`workbench/dsh/client.js:22` 仅注入 `['sessions', 'uiSession', 'uiWorkspace', 'workspaces', 'slots', 'locale', 'layout', 'remote', 'remote.session']`，**未接入 `subagents` Remote**，也未向 `window.__dshThoughtDagHost` 暴露子代理树观测、定向追问或中断接口。

---

## 二、多轮人机交互（`ask_user_question`、宿主审批与流式事件回执）

### 2.1 `ask_user_question` 在 `dsh` 原生层 vs Phytory 层的实际边界

| 层次 | 机制与出处 | 关键限制 |
| --- | --- | --- |
| **`dsh` 工具层** | `@deepseek-ai/dsh-tool-ask-user`（`vendor/deepseek-harness/packages/interaction/tool-ask-user/src/index.ts:16-118`） | 支持 `mode: 'legacy' \| 'timed'`（`standard` preset 默认未传参，即 `legacy` 阻塞模式，`presets/standard.patch.yml:110-111`）。每次调用可含多个 `questions[]`（`id`, `question`, `header`, `options[{label, description}]`, `multi_select`），返回 `{ answers: [{ id, selected, custom? }] }`。**原生无单回合提问次数限制**，Agent 可在同一回合连续多次调用形成多轮 grilling / wizard。 |
| **`dsh` 服务层** | `@deepseek-ai/dsh-user-questions`（`vendor/deepseek-harness/packages/interaction/user-questions/src/index.ts:131-260`） | 1. **仅限顶层根 Agent**：`assertLiveRoot` 强制校验 `agents.roots().includes(agent)`，**子代理调用 `ask_user_question` 必然报错 `DELEGATED_CALLER`**（L138-143）。<br>2. **`timed` 模式支持异步续答**：前景等待超时（默认 `120s`）返回 `{ pending: true, callId }` 后，前端可通过 `@Remote answer(agent, callId, answer)` 将 `user-question-reply` 以 `agent.steer(message)` 注入会话（L164-206）。 |
| **Phytory 客户端桥接** | `workbench/dsh/client.js:563-589, 697-709` | 1. `pending()` 仅读取 `ctx.uiSession.sessionStatus.getSnapshot().get(sessionId)?.pendingInteraction`（单槽位）。<br>2. **硬编码 `question.channel === 'waterfall'`**（L584, L703），不兼容 `timed` 模式的 `continued` 异步续答通道。<br>3. `answeredQuestions` 以 `Set<callId>` 本地防重，支持同一会话内多个不同 `callId` 依次作答（前提是上层消费方支持）。 |
| **Phytory Link A（单卡原生）** | `workbench/src/lib/dsh-canvas-session.ts:643-661` | 收到 `snapshot.interaction?.answerable` 时**只更新 `dshTurnState: 'waiting'`**，未将 `pendingInteraction` 存入状态，也未暴露 `observer.answerQuestion` / `observer.answerApproval` 给卡片 UI——用户无法在画布卡片内直接回答提问或审批。 |
| **Phytory Link B（受控任务）** | `workbench/src/lib/canvas-question.ts:22-145`、`packages/workbench-protocols/src/research-consultation*.mjs`、`workbench/dsh/research-tasks.mjs:86-104, 366-371` | 1. `CanvasExecution.questionReply` 为**单值对象**而非按 `callId` 索引的列表；`recordedQuestionCard`（L98-124）循环覆盖 `latest`，只保留最后一次提问。<br>2. `canvasQuestionCard`（L89-92）强制校对 `execution.questionReply?.callId !== pending.callId` 及 `execution.taskStatus?.status === 'active'`。<br>3. `research-consultation.v1` 围栏（`research-consultation-fence.mjs` + `research-tasks.mjs:97-103`）硬锁 `users.length === 1`（单用户消息）且只允许 1 次提问；`task-control.mjs:84-89` 亦要求会话内所有 `user` 消息的 `rpcId === task.requestId`，排斥多轮用户输入。 |

### 2.2 Runtime Host Approval 协议约束

- **策略与结果词表**（`vendor/deepseek-harness/packages/interaction/user-approval/src/index.ts:55-70, 215-234, 267-307`）：
  - `ApprovalPolicy` 仅包含 `'ask' | 'never'`（默认由 `dsh-base/cordis.patch.yml:262` 按 `DSH_PERMISSION_MODE` 决定：`danger-full-access` 为 `'never'`，其余为 `'ask'`）。
  - `ApprovalOutcome` 仅包含 `'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`。**`'allowed-once'` 是唯一放行语义**——`dsh` 审批服务本身**没有 `allowed-session` / 按命令前缀记忆的持久化放行机制**（注：仅权限预设可整会话切换至 `danger-full-access`）。
  - 每次 `approval.request()` 必须在打开的回合内（`hasOpenTurn(session)`，L217-223），成对写入持久化审计事件 `approval/asked` 与 `approval/decided`；无 UI 应答器或应答器抛错时 fail-closed 返回 `'unavailable'`。
  - 审批通过 `ctx.waterfall(scopeTarget(req.agent, req.agent), 'approval/request', ...)` 按 `req.agent` 路由；子代理若没有对应会话的 UI 挂载（或未将子代理接入观测），审批会直接 fail-closed 为 `'unavailable'`。
- **Phytory 侧审批实现**：
  - `workbench/dsh/client.js:686-696` 仅接受 `'allowed-once' | 'rejected'`。
  - `workbench/src/lib/canvas-approval.ts:36-91` 要求同时匹配 `host.interaction` 与从完整 JSONL 日志解析出的 `approval/asked` 审计记录（含完整 `arguments`），并等待日志出现匹配的 `approval/decided` 才清除本地决定。这意味着审批按钮启用强依赖日志轮询已拉到 `approval/asked`。

### 2.3 流式事件回执现状与多轮 grilling / `wizard` 改造面

- **`dsh` 原生传输层**：`@deepseek-ai/dsh-client-connection`（`packages/client/connection/src/client/index.ts:80`、`rpc-host.ts`）采用 **HTTP + 单复用 WebSocket Gateway**（Electron 主进程在 `apps/desktop/src/main.mjs:658-694` 为 `ws://127.0.0.1/*` 注入主进程独占的认证 Cookie）。`ctx.sessions.retain(sessionId)` 拿到的 `binding.eventSource` 已通过该 WebSocket 实时推送会话事件。
- **Phytory 当前反模式**：
  - Link B（`workbench/src/lib/canvas-execution.ts:110-125, 196, 208-211`）和 Link A（`workbench/src/lib/dsh-canvas-session.ts:695, 730`）均通过 **`GET /thoughtdag/api/sessions/<id>/log` 定时全量下载整个会话 JSONL 并全量重解析**（Link B 正常每秒 1 次，且流式回答每 150ms 触发一次全量读取）。
  - `vendor/thoughtdag/dsh/lib/index.js:199-203` 虽已实现增量切片辅助函数 `eventsJsonlSince(session, since)`，但工作台执行观察器未采用增量游标，更未直接消费 `binding.eventSource` 的结构化事件流。
- **面向多轮 grilling 与分步 `wizard` 的最小改造面**：
  1. **将交互主执行限定在根会话（或协议代理透传）**：因 `userQuestions.assertLiveRoot` 禁止子代理直接向人提问，`grilling` / `wizard` 交互必须由根 Agent 执行，或由子代理将待决问题结构化返回给父 Agent 代理发问。
  2. **升级前端问答与审批状态模型**：将 `CanvasExecution.questionReply` 演进为 `questionReplies: Record<callId, ResearchQuestionReply>`（或有序历史数组），并在 Link A（`dsh-canvas-session.ts`）与卡片组件中挂载与 Link B 共享的 `question` / `approval` 交互卡片。
  3. **放开多轮任务控制与增量事件流**：为 grilling/wizard 协议提供独立适配器（放开 `ask_user_question` 次数及多轮 `user/message` 校验，或在单回合内通过连续 `ask_user_question` 工具调用实现分步向导），并将 `workbench/dsh/client.js` 的 `observe` 扩展为直接推送 `tool/call`、`tool/result`、`approval/asked`、`approval/decided` 增量帧，消除 150ms–1s 全量日志拉取延迟（否则 `wizard` 高频步骤切换会出现明显卡顿与审批卡片延迟就绪）。

---

## 三、本地文件真源、热同步与非 Git / 大数据工作区隔离执行

### 3.1 本地文件读写权限边界现状

| 组件/路由 | 路径与符号 | 读写能力 | 边界与限制 |
| --- | --- | --- | --- |
| **Phytory 工作区文本读取** | `GET /thoughtdag/api/materials/workspace-read`（`workbench/dsh/materials.mjs:15-22, 168-242`） | 只读 | 严格限制在 `workspaceRegistry` 注册目录内、防符号链接逃逸（`host-utils.mjs:129-185`）、**单文件上限 `512 KiB`**、仅允许 14 个扩展名（`.md,.txt,.bib,.json,.csv,.tsv,.py,.r,.svg,.yaml,.yml,.tex,.html,.htm`）。 |
| **Phytory 摘录写入** | `POST /thoughtdag/api/materials/excerpts`（`workbench/dsh/materials.mjs:129-166, 244-280`） | 仅写 `.phytory/materials/excerpt-*.{md,png}` | 原子写（临时文件 + `fsync` + `rename` + 目录 `fsync`），请求体上限 `12 MiB`；不能写其他任意路径。 |
| **Phytory 宿主本地状态** | `/thoughtdag/api/workbench/state/*`（`workbench/dsh/workbench-state.mjs:181-250`）与 `/api/workbench/canvases*`（`workbench/dsh/shared-canvases.mjs:9-10, 171-206`） | 读写 `~/.phytory/data` | 仅管理 4 类固定状态 JSON/暂存材料与画布快照（SQLite 锁 + 原子写 + ETag 乐观锁），**不面向科研工作区业务文件**。 |
| **Electron Preload IPC** | `apps/desktop/src/preload.cjs:9-116` | **无通用文件读写/监听 IPC** | `window.phytoryDesktop` 仅暴露 `appInfo`、`runtime`、`credentials`、`recovery`、`drafts`、`domainPacks`、`updater` 7 组窄接口；Renderer 处于 `contextIsolation: true, sandbox: true, nodeIntegration: false`（`apps/desktop/src/main.mjs:539-546`）。 |
| **`dsh` 工作区文件 RPC** | `@deepseek-ai/dsh-api-workspace-files`（`vendor/deepseek-harness/packages/api/workspace-files/src/index.ts:183-344`） | **纯只读**（`read`, `readBytes`, `stat`, `list`, `changes`） | 随 `dsh-web-app` 默认挂载（`bundle/web-app/cordis.patch.yml:132-133`）。页读上限 `2 MiB / 5000 行`，整文件读上限 `32 MiB`，目录列出上限 `2000` 项；目录列表与监听限定在工作区内，单文件读取遵循底层 `fs` 读权限（可跨出工作区）；**不提供任何写操作**。 |
| **`dsh` Agent 文件工具** | `@deepseek-ai/dsh-fs-sandbox` + `@deepseek-ai/dsh-tool-fs`（`packages/fs/fs-sandbox/src/index.ts:55-145`） | 读写/编辑 | 所有模式允许读；写入受 `sandbox-policy` 约束：`read-only` 全拒绝、`workspace-write` 仅允许写 `session.header.cwd` 及平台临时目录、`danger-full-access` 不限制。写操作具备按 `targetKey` 串行锁与版本防竞态（`packages/fs/fs-local/src/index.ts:101-104`）。 |

### 3.2 文件系统监听与热同步能力现状

- **`dsh` 已有 WebSocket 推送链路，但监听深度仅限 `depth: 0`**：
  - `WorkspaceFiles.changes`（`vendor/deepseek-harness/packages/api/workspace-files/src/index.ts:340-343`）以 `@Remote({ mode: 'stream' })` 暴露为 Typert 流式接口，底层经由 `dsh` Gateway WebSocket 推送 `ready` 与 `change`（`{ absolutePath, version }` 或 `{ absent: true }`）帧。
  - `WorkspaceChangeFeed`（`packages/api/workspace-files/src/changes.ts:21-109`）同时汇聚两路信号：进程内 `fs/observed`（Agent 自身文件工具变更）与 `this.ctx.fs.watch(target, ...)`（外部编辑器/终端变更）。
  - **关键限制**：`LocalFileSystem.watch`（`packages/fs/fs-local/src/index.ts:69-90`）调用 `chokidar.watch(root, { ignoreInitial: true, depth: 0 })`——**只监听单个目标文件，或目录的直接一级子项，不支持递归监听整个子树**。
- **`dsh` 技能监听另有独立 `chokidar`（`depth: 1`）**：详见第四节（`packages/skill/skill-filesystem/src/index.ts:490-551`），仅服务于技能目录失效，不通用。
- **Phytory 侧推送空白**：
  - `workbench/dsh/client.js` 未注入 `remote.workspaceFiles`，也未注册任何自定义 SSE（`text/event-stream`）或 WebSocket 路由（尽管 `dsh-host-webserver` 原生支持 `text/event-stream` 禁用 gzip 缓冲与 `webServer.registerUpgrade` 精确路径升级，见 `packages/host/webserver/src/index.ts:227, 376-386`）。
  - 若要将工作区内本地 Markdown / 进度文档 / 研究真源文档（如 `docs/`、`.phytory/`、`GLOSSARY.md`）与前端实时热同步，需二选一：
    1. **复用 `remote.workspaceFiles.changes`**：在 `workbench/dsh/client.js` 桥接 `workspaceFiles`，面向少量已知文件路径或已知一级目录直接订阅（零新增宿主路由，但无法单订阅递归监听多层目录）；
    2. **在 `workbench/dsh/` 新增受控 SSE 或 Typert stream 路由**：基于已有依赖 `chokidar` 仅监听声明的白名单元目录（如 `.phytory/`、`docs/`），显式忽略大体积数据目录（`data/`、`raw/`、`.git/`、`node_modules/`），并复用 `host-utils.mjs` 的 `fence` 与 `resolveSafeWorkspaceFile` 安全校验。

### 3.3 非 Git 或含大体积数据文件的科研工作区：隔离执行与产物回写可行机制

1. **为什么不能依赖 Git worktree 或 `dsh-workspace-changes`**：
   - `dsh-workspace-changes`（`vendor/deepseek-harness/packages/deliverables/workspace-changes/src/index.ts:51-62, 145-182`、`recorder.ts:70-165`）存在三项硬局限：
     - **排除子代理**：`eligible()` 在 `origin === 'subagent' || delegationDepth > 0` 时直接返回 `undefined`（`index.ts:59-62`）。
     - **非 Git 目录漏追脚本写入**：无 Git 或不在仓库内时，仅通过 `fs/write-intent` / `fs/edit-intent` 捕获 `tool-fs` 变更，**`bash` / Python / R 脚本产生的文件改动完全不被记录**（`index.ts:8-9, 164-173`）。
     - **含大文件 Git 目录易失败**：每回合前后跑完整 `git` 树快照，受 `timeoutMs = 30_000`、`outputMaxBytes = 8 MiB`、`maxFiles = 500`、`maxFileBytes = 2 MiB` 限制，大文件未忽略时会触发 `baseline = 'failed'` 整回合放弃记录（`recorder.ts:139-145`）。
   - 科研工作区往往根本未初始化 Git，或包含数 GB–数十 GB 的影像/基因/表格原始数据；复制整个工作区或做 Git worktree 在 I/O 与磁盘上均不可行。
2. **基于 `dsh` 现有 OS 沙箱的零拷贝隔离执行 + 原子回写可行机制**：
   - 实证核对 `dsh-sandbox-local`（`packages/sandbox/sandbox-local/src/profiles.ts:16-58`、`index.ts:160-189`）与 `dsh-fs-sandbox`（`packages/fs/fs-sandbox/src/index.ts:7-24, 122-144`）：
     - **macOS (`seatbelt`)**：`(allow default) (deny file-write*) (allow file-write* (subpath <cwd>) ...)`，强制级别 `full`；
     - **Linux (`bwrap` / `landlock`)**：`--ro-bind / /` + `--bind <cwd> <cwd>`（或 Landlock `readOnly: ['/'], readWrite: ['/dev/null', '/tmp', <cwd>]`），强制级别 `full`；
     - **Windows (`windows-acl`)**：对 `<cwd>` 授予 `workspaceWriteSid`、对每会话随机私有临时目录授予 `tempWriteSid`，读取保持开放，强制级别 `partial`（注释显式说明 NTFS 硬链接可跨路径别名化已授权文件，且读取不封闭）。
   - **关键架构结论**：在默认 `workspace-write` 模式下，**所有平台的 `dsh` 沙箱都允许读取父工作区任意原始大数据文件（零拷贝、无需复制数据、无需 Git），同时把文件写入（无论是 `tool-fs` 还是 `bash`/Python/R 子进程）严格限制在 `session.header.cwd` 内**。
   - **可执行落地路径**：
     1. 宿主为隔离执行的技能/子任务创建运行目录 `<workspace>/.phytory/runs/<runId>/`（复用 `materials.mjs:104-127` 的防符号链接安全目录创建）。
     2. 通过 `session.create({ cwd: runDir, agentPreset })` 或 `subagent` 的 `cwd: runDir` 参数启动 Fresh Session / 子代理，并在提示词中以绝对或相对路径引用父工作区只读数据；需补充修改 `workbench/dsh/client.js:518-525` 允许按授权传递子目录 `cwd`（须经宿主校验该 `cwd` 严格位于已绑定 `workspace.path` 之下）。
     3. 产物回写（Promotion / Writeback）：执行结束后由宿主扫描 `<workspace>/.phytory/runs/<runId>/` 的声明产出清单（可结合 `present` 工具写入的 `deliverables/presented` 事件，`packages/deliverables/tool-present/src/index.ts:100-108`），经人工确认或协议校验后，使用与 `materials.mjs:129-166` / `workbench-state.mjs:83-103` 相同的**临时文件 + `fsync` + `rename` + 防符号链接**流程原子回写至目标工作区路径（回写前对已有目标留存备份或计算 SHA-256 冲突检测，避免覆盖用户在执行期间的并发修改）。
     4. **边界提示**：在 `workspace-write` 下，Agent 若经 `approval` 申请 `sandbox_permissions: 'danger-full-access'` 且用户点击 `allowed-once`，则该单次调用可写穿 `runDir`；受控隔离任务若不允许越界写，可在协议围栏或会话策略将 `approval` 设为 `'never'`（`user-approval/src/index.ts:63-66`），使其确定性拒绝任何沙箱提权。

---

## 四、`.dsh/skills` 加载、命令执行权限与 HTML 视图能力

### 4.1 `.dsh/skills` 发现、热重载与生效机制

- **发现优先级与根目录**（`vendor/deepseek-harness/packages/skill/skill-filesystem/src/index.ts:35-42, 48-88`）：
  1. 项目 `.dsh/skills`（`PROJECT_DSH_RANK = 100`）
  2. 项目 `.agents/skills`（`PROJECT_AGENTS_RANK = 200`）
  3. `customSkillDirs`（`CUSTOM_RANK = 300`）
  4. 用户 `~/.dsh/skills`（`USER_DSH_RANK = 400`）
  5. 用户 `~/.agents/skills`（`USER_AGENTS_RANK = 500`）
  6. 内置 `bundledSkillDir` / `$DSH_BUNDLED_SKILL_DIR`（`BUNDLED_SKILL_RANK`）
- **原生热重载已内置且对活跃会话生效**：
  - `SkillWatchManager`（`skill-filesystem/src/index.ts:455-599`）默认 `watch: true`，对尚未创建的技能目录使用 `fs.watchFile` 监听最近存在的祖先目录，目录存在后自动升级为 `chokidar.watch(anchor, { depth: 1, atomic: true, awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 } })`，最多同时维护 `watchMaxProjects = 128` 个项目根；且同时订阅 `fs/observed`（L142-145），Agent 自己新建或修改 `.dsh/skills/<name>/SKILL.md` 后立即失效缓存。
  - `tool-skill`（`vendor/deepseek-harness/packages/skill/tool-skill/src/index.ts:179-253`）在每一步 `agent/pre-step`：
    - 检测用户消息首行 `/<name>` 显式调用，直接以 `skill-invocation` 注入完整技能正文（包括 `disable-model-invocation` 技能）；
    - 重新拉取 `ctx.skills.snapshot`，对比 SHA-256 摘要（`digestCatalogEntries`，L330-337），若目录发生变化则**在当前活跃会话的下一步自动追加 `<available_skills>` 替换目录消息**（`renderCatalogUpdate`，L281-313），无需重启宿主或重开会话。
- **Phytory 侧现状与小缺口**：
  - `workbench/dsh/skills.mjs:96-193` 已提供 `GET /thoughtdag/api/skills?workspaceId=&sessionId=`，能在空白根节点（无会话）与已有会话下实时查询 `ctx.skills.list`，自动通过 `presets.acquireScope('standard')` 解析 preset 作用域下的 `skill-filesystem`。
  - 缺口：
    1. `workbench/src/lib/canvas-slash-skills.ts:23-30` 硬编码了 `PROJECT_SKILL_WORKFLOW_ORDER`（仅列 6 个既有学术技能），新增 HL Skills 虽会被发现但排在默认顺序之后；
    2. 前端斜杠补全缺少由宿主推送的技能变更事件，依赖重新请求 `/thoughtdag/api/skills`；
    3. `apps/desktop/src/domain-packs/controller.mjs:376, 396` 将领域包 `manifest.skills` 传给了包内 `dshPlugin.config`，但桌面端 overlay 尚未为领域包统一注入 `customSkillDirs` 挂载，依赖各包插件自行注册。

### 4.2 命令执行权限模型

- **双层组合**：`dsh-permission-presets`（`bundle/base/cordis.patch.yml:264-276`）将 `sandbox` 模式与 `approval` 策略组合为 3 个预设：
  - `read-only`：`sandbox: read-only` + `approval: ask`
  - `workspace-write`（默认）：`sandbox: workspace-write` + `approval: ask`
  - `danger-full-access`：`sandbox: danger-full-access` + `approval: never`
- **Shell 执行与提权流程**（`vendor/deepseek-harness/packages/shell/tool-bash/src/index.ts:37-179`、`bundle/base/cordis.patch.yml:249-254`）：
  - `bash-sandbox` 默认超时 `60000ms`（Windows 侧用 `pwsh-sandbox` + `tool-pwsh`），但 `tool-bash` 默认 `enableRunInBackground: true` 且 `promoteOnTimeout: true`（L56-59）——**前台命令超 60s 不会默认被杀掉，而是自动提升为 `ctx.jobs` 后台任务并返回 `jobId`**，由 `job_*` 工具继续追踪或终止。
  - 常规命令在当前 `sandboxMode` 下**直接运行、不弹窗审批**；仅当模型显式传 `sandbox_permissions` 申请更宽权限并附 `justification` 时，才经 `approveEscalation` 走 `ctx.approval.request()` 触发一次性人工审批（`allowed-once`）。
  - 注意：`apps/desktop/src/host-entry.mjs:49-61` 会在退出检查与更新安全窗口中汇总 `ctx.jobs.list()` 中所有 `running`/`stopping` 后台任务。

### 4.3 HTML 视图能力（面向 `teach` 交互课程与 `improve-codebase-architecture` 可视化报告）

| 能力通道 | 现状出处 | 沙箱 / CSP / 安全模型 | 对 `teach` & 架构报告 HTML 的适用性与缺口 |
| --- | --- | --- | --- |
| **Phytory 工作台材料预览** | `workbench/src/lib/materials/plugins/text.ts:16-58`、`workbench/src/canvas/materials/SafeMarkdownView.tsx` | **无 HTML iframe 渲染器**：`textMaterialPlugin` 用正则剥离 `<script>/<style>` 和全部 HTML 标签，降级为纯文本预览（上限 `120_000` 字符）。 | **完全不能渲染**交互式 HTML 课程或可视化架构图报告。 |
| **Phytory 隔离领域面板** | `workbench/src/evidence/IsolatedDomainPanel.tsx:23-117`、`apps/desktop/src/protocol-proxy.mjs:155-169` | `<iframe sandbox="allow-scripts">`（无 `allow-same-origin`，不透明 origin `'null'`）+ 严格校验 `event.source === iframeWindow` 的 `postMessage` 白名单桥；仅允许加载同源 `/domain-packs/<packId>/*` 静态资产，响应头带 `x-content-type-options: nosniff`、`cache-control: no-store`。 | 提供了**可直接复用的安全容器与消息桥范式**，但当前 URL 路由仅限已安装 Domain Pack，不能直接挂载工作区产出的任意 `.html` 文件。 |
| **`dsh` 内置 HTML 文档预览（同进程已加载）** | `vendor/deepseek-harness/packages/client/ui-sidebar-documentpreview/src/client/html/HtmlBody.tsx:35-103`、`basic-document.ts:10-22`、`bootstrap.ts:24-48`、`pack.ts:14-72` | 随 `dsh-web-app` 默认挂载（`cordis.patch.yml:292-293`），提供**双模式**：<br>1. **静态模式（默认）**：DOMPurify 清洗（禁用 `iframe/object/embed/link/meta/href`）+ 强注 `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; ...">` + `<iframe srcDoc sandbox="">`。<br>2. **交互模式（`interactivePreview = true`）**：`packHtml` 静态打包相对 `.js`/`.css`（单资源 `4 MiB`、总计 `32 MiB`、最多 `64` 个），通过 `Blob URL` + `<iframe sandbox="allow-scripts">` 渲染，不向 iframe 暴露 Host 回调。 | **非常适合单文件或静态打包的 `teach` 课程与架构报告**！但有两个限制：<br>① 它挂在 `dsh` 原生聊天侧边栏，Phytory 工作台画布主面板尚未直接调用/复用该组件；<br>② `packHtml`（`pack.ts:25-26, 48-55`）仅支持 classic `.js` 与 `.css`，**不支持 ES Module (`type="module"`)、相对图片/JSON `fetch` 或 CSS `url()`**，因此 `teach` / 架构报告应优先产出**单文件自包含 HTML（inline JS/CSS/SVG/data URI）**，或由 Phytory 宿主提供带严格 CSP 的单报告只读路由。 |
| **Electron 窗口与外部打开** | `apps/desktop/src/main.mjs:530-558, 720-725`、`vendor/deepseek-harness/packages/api/session-controller/src/index.ts:367-423`、`vendor/deepseek-harness/packages/host/open-in-app/src/index.ts:1-140` | 1. Electron 主窗口 `webPreferences`: `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, `webviewTag: false`（`main.mjs:539-546`）。<br>2. `setWindowOpenHandler`（`main.mjs:550-558`）仅对 `http:`/`https:` 调 `shell.openExternal` 并一律返回 `deny`（不拦截放行 `file:`）。<br>3. `dsh` 原生已提供 `session.openWorkspacePath({ path, action?, application? })`（验证 Host 路径后调 OS 原生打开或定位文件）与 `open-in-app`（仅限目录）。<br>4. Electron `preload.cjs` 未暴露打开工作区文件的 IPC。 | 外部用系统浏览器打开本地 `.html` **已有现成后端原语 `remote.session.openWorkspacePath`**（`dsh-api-session-controller` 已挂载），仅需在 `workbench/dsh/client.js` 桥接暴露并加前端二次确认；无需在 Electron 主进程重复造轮子（且在 Web 模式下同样可用）。 |

---

## 五、面向应用内全量 HL Skills 编排的缺口与最小改造面汇总

| 领域 | 可直接复用的现有底座 | 核心缺口 | 建议最小改造面 |
| --- | --- | --- | --- |
| **并发与 Fresh Session** | `dsh` 多 Agent 并行、`session.create` 零历史、`subagent` (`spawn`/`fork`)、`workflow-ptc` | `client.js` 未透传 `cwd`、未暴露 `subagents` Remote；`ActivationPool` 无等待队列（默认 8 槽满即报错）；顶层无并发/空闲回收与 wall-clock 超时 | 1. 扩展 `client.js` 暴露 `create({ workspaceId, cwd, agentPreset })` 与 `subagents`（`listDescendants`/`prompt`/`interruptByParent`）只读与控制面；<br>2. 在编排层引入并发信号量与排队器（对齐 `maxActiveSubagents`），并在任务元数据层补齐可配置超时与预算守卫。 |
| **多轮人机交互（Grilling / Wizard）** | `dsh-tool-ask-user`（不限次、`legacy`/`timed`）、`dsh-user-approval`、Gateway WebSocket 实时事件流 | 子代理不可调用 `ask_user_question`；无 `allowed-session` 审批；Link A 无问答/审批 UI；Link B `questionReply` 仅存单条且 `research-consultation.v1` 限单问单消息；前后端靠全量拉日志轮询 | 1. 交互式技能固定跑在根会话；<br>2. 将前端 `questionReply` 升级为按 `callId` 归档的多轮历史，并让 Link A 与 Link B 共享交互卡片；<br>3. `client.js` `observe` 直接转发结构化事件增量，逐步淘汰 150ms–1s 全量日志拉取；<br>4. 为多轮 grilling/wizard 注册新任务协议适配器，不再复用单问锁死的 `research-consultation.v1`。 |
| **本地文件监听与非 Git 隔离** | `dsh-api-workspace-files`（含 `changes` 流）、`dsh-sandbox-local`（全平台读放行+写限 `cwd`）、`materials.mjs` 原子写工具 | `fs-local.watch` 仅 `depth: 0`；前端未接 `workspaceFiles`；`workspace-changes` 排除子代理且非 Git 漏掉脚本写入；无隔离目录产物回写机制 | 1. 针对已知关键文档直接桥接 `remote.workspaceFiles.changes`，针对目录树在 `workbench/dsh/` 新增白名单 scoped `chokidar` SSE/stream（显式排除大体积数据目录）；<br>2. 采用 `<workspace>/.phytory/runs/<runId>` 作为隔离 `cwd` 零拷贝读大数据 + 写隔离，并补齐宿主校验+原子回写 API（配合 `approval: 'never'` 防止越界提权）。 |
| **技能加载与 HTML 视图** | `dsh-skill-filesystem`（5 级发现 + `chokidar` 热重载）、`dsh-tool-skill`（步间热更新）、`ui-sidebar-documentpreview`、`IsolatedDomainPanel`、`session.openWorkspacePath` | 工作台无 HTML 渲染器（`.html` 被去标签成纯文本）；外部打开本地 HTML 未桥接到前端；`packHtml` 不支持 ESM/外链资源 | 1. 在工作台新增基于 `IsolatedDomainPanel` / `HtmlBody` 范式的 `HtmlArtifactViewer`（静态默认严格 CSP `sandbox=""`，用户显式开启交互时切至不透明 origin `sandbox="allow-scripts"`，规范要求 `teach`/架构报告产出单文件自包含 HTML）；<br>2. 在 `client.js` 桥接 `remote.session.openWorkspacePath` 提供“在系统浏览器中打开”按钮。 |
