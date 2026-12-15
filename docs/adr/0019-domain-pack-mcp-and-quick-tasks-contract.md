---
status: superseded
superseded_by: 0034-generative-exploration-artifacts-and-domain-pack-retirement.md
---

# 领域包 MCP 服务、受管运行时白名单与领域快捷任务契约

本决策补充 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md)（MIT 底座零学科硬编码、零未授权外连与本地最小领域包内核）、[ADR-0014](./0014-model-connection-and-credential-boundary.md)（写只写宿主凭证库）、[ADR-0017](./0017-domain-pack-local-kernel-wiring-contract.md)（`hostContractVersion 2.0.0` 本地内核接线）及 [ADR-0018](./0018-domain-mode-dynamic-skill-mounting.md)（**领域模式**与**技能动态挂载**），在尚未对外发布 `2.0.0` 生产领域包的前提下，将领域中立的**领域包 MCP 服务（Domain Pack MCP Server）**与**领域快捷任务（Domain Quick Task）**声明契约直接并入 `hostContractVersion 2.0.0` 基线。

外部学科**领域包**除静态 `SKILL.md` 外，通常还需要两类能力：（1）通过标准 MCP 协议查询公开领域数据库或工具服务，避免每个数据源都重写 `dshPlugin` 包装代码；（2）面向科研新手提供按子域组织的起手任务模板及对应技能路由提示。但直接把外部 MCP 接入底座存在四项硬约束风险：随包允许任意 `command` 会破坏 `integrity.sha256` 供应链闭环；远端 `https://` 端点随包静默连接会违背 `ADR-0008`；上游 `@deepseek-ai/dsh-mcp-client` 默认不挂载 `tools/pre-execute` 审批且会把全部工具 schema 注入每轮请求（而 `dsh-llm-pi-ai` 不支持跨模型通用 `deferLoading`，逐轮增删工具又会破坏 `dsh-tools` 的 KV Cache 前缀）。为此，我们决定确立以下四项契约边界：

1. **`manifest.mcpServers` 声明槽位与受管运行时白名单**：
   - MIT 底座在 `.phytorypack` 的 `manifest.json` 中新增纯领域中立的 `mcpServers` 声明数组，由宿主桥接内置的 `@deepseek-ai/dsh-mcp-client` 与 `dsh-mcp-resources`。
   - **本地优先与受管运行时白名单**：默认仅允许两类本地传输——随包本地 `stdio` 与本机回环 `http://127.0.0.1`。随包 `stdio` 服务**严禁**声明任意 shell `command`（禁止 `bash`、`npx`、`curl` 等脱离验签链的外部命令），仅允许声明宿主受管运行时枚举 `runtime: "node" | "python"` 与归档内经 `integrity.sha256` 验签的相对路径 `entry`（由宿主映射为 `ELECTRON_RUN_AS_NODE=1` 或受管 Python `-I -B` 启动）。同步修订 [ADR-0017](./0017-domain-pack-local-kernel-wiring-contract.md)：仅声明 `sidecar` 或 `runtime: "python"` MCP 服务的领域包才强制校验 `pythonMinor`，仅含 Node `stdio` MCP 或纯技能的领域包免除 `pythonMinor` 耦合。
   - **远端 `https://` 显式二次授权与写只写凭证**：指向非 `127.0.0.1` 的 `streamable-http`（`https://`）服务禁止随包静默激活，必须经用户在设置页或领域模式面板显式二次授权开启；任何可选第三方 API Key（如高配额公开数据库密钥）通过 `optionalCredentials` 声明，由宿主按 [ADR-0014](./0014-model-connection-and-credential-boundary.md) 写只写凭证库（`ctx.credentials`）在启动子进程时经 `config.env` 注入经 `scrubbedParentEnv()` 清洗的环境（自动剥离凭证类变量与 `DSH_*` 并保留 `HTTPS_PROXY`/`NO_PROXY`），严禁明文落盘至清单、日志或渲染进程，未配置密钥时须支持零密钥公开限额降级运行。
   - **静态工具声明与符号碰撞检测**：`serverName` 必须符合 `dsh-mcp-client` 命名约束 `/^[A-Za-z0-9_-]{1,32}$/` 并纳入 `manifest-validator.mjs` 的多包静态碰撞检测，防止跨包 `mcp__<serverName>__*` 命名空间冲突或覆盖底座保留工具。凡声明 `readOnly: true` 的本地 `stdio` MCP 服务，须在 `manifest.mcpServers[]` 静态列出 `declaredTools: [{ name, readOnly, summary }]`，供导入期静态工具数预算告警（单包 `> 15` 触发告警）与模式选择器零进程静态展示工具计数。

2. **`agentPreset` 隔离作用域生命周期与读写分级宿主审批**：
   - **包级重启与 preset 作用域按需激活分离**：领域包的安装、升级、启用与停用仍沿用 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md) 的 `pendingRestart: true` 语义；已启用包内声明的 `mcpServers` 挂载在该包对应的 `dsh` **领域模式** `agentPreset` 独立 Cordis 隔离作用域中，仅在会话/节点进入该领域 preset 时懒启动并暴露工具，使用内置 `standard` / `ptc` / `minimal` / `cordis` 模式时不加载该包工具（零工具、零上下文 token 占用），且当该领域 preset 无活跃 Agent 引用时由宿主按生命周期回收子进程；已有非空会话沿用 `dsh-agent-preset-registry` 语义锁定原 preset 以保护 KV Cache，无需重启桌面宿主。
   - **读写分级审批边界**：因上游 `dsh-mcp-client` 不自动注册工具审批守卫，由 Phytory 宿主通过 `tools/pre-execute` 统一执行分级策略：仅当工具归属随包本地 `stdio`、服务端声明 `readOnly: true` **且该工具名静态存在于 `declaredTools` 并标为 `readOnly: true`** 时才默认静默放行，并全部计入**实读回执（Tool-Read Receipt）**与脱敏审计；任何未在 `declaredTools` 静态声明或服务端动态新增的工具、非只读（写/副作用）MCP 工具及远端 `https://` MCP 工具一律 **fail-closed** 强制触发 `dsh` **运行时宿主审批（Runtime Host Approval）**。全部外部查库结果严格标注为 `external / not_evidence`，严禁写入冻结数据集或科研存证账本。

3. **上下文防膨胀与 KV Cache 稳态预算**：
   - 领域模式开启后不采用逐轮增删 `ctx.tools` 或依赖非跨模型通用的 `deferLoading`，以保证 `dsh-tools` 在整段领域模式会话内的工具定义前缀稳定、不打断 KV Cache 复用，并兼容 DeepSeek 官方通道与 Magpie OpenAI 兼容网关。
   - 领域包数据服务应按实体域聚合为粗粒度强类型工具（推荐单包直接暴露 8–15 个核心工具，固定上下文开销约 1.5K–2.5K token），而非 1:1 暴露数十上百个细粒度微服务接口。底座对单包直接暴露的 MCP 工具总数实施静态预算告警并提供单服务独立开关。需要与画布组合视图或**舞台动作**深度联动的工具仍通过 `dshPlugin` 承载。

4. **`manifest.quickTasks` 领域快捷任务与窄池路由提示契约**：
   - MIT 底座在 `manifest.json` 中新增纯领域中立的 `quickTasks`（小包内联数组）或验签索引指针 `quickTasksIndex`（如 `indexes/quick-tasks.json`，推荐大包采用）声明槽位（含子域分组、标题、`displayPrompt`、`inputMode: "topic" | "data"`，以及可选路由提示 `entrySkill`、`conditionalSkills[]`、`dataRequirements`、`deliverables`、`stopConditions`）。`manifest-validator.mjs` 静态校验所有引用的 `entrySkill` 与 `conditionalSkills` 均存在于该包已声明技能目录中。
   - **无预显填充 + 窄池精判**：仅在画布工具栏/草稿卡或会话输入栏的 `dsh` 执行模式选择器选中对应**领域模式** `agentPreset` 时展示**领域快捷任务**入口，切回内置通用模式（`standard` / `ptc` / `minimal` / `cordis`）即自动隐藏，MIT 底座保持零学科硬编码。用户点选某条快捷任务时仅将 `displayPrompt` 填入输入框（发送前不在输入区预显主技能标签）；用户编辑并发送后，宿主跳过全量技能 Stage-1 初筛，直接挂载 `entrySkill` 并仅对 `conditionalSkills`（连同 `when` 触发条件）调用 [ADR-0018](./0018-domain-mode-dynamic-skill-mounting.md) 双驱决策引擎执行轻量小池精判（合计仍严守 ≤ 3 枚技能上限，超时/异常时至少保留 `entrySkill` 且严格 fail-open），同时附注 `deliverables` 与 `stopConditions`；命中结果统一经三态 UI 动效条呈现。普通自由提问回合继续走 [ADR-0018](./0018-domain-mode-dynamic-skill-mounting.md) 标准两阶段动态挂载。

## Considered Options

- **不新增 `manifest.mcpServers`，所有外部数据 API 全部通过 `dshPlugin` + `sidecar` 封装**：虽可零新增底座清单字段，但每接入一项公开数据库或社区 MCP 均须手写 JS 工具包装，无法复用底座已内置的 `@deepseek-ai/dsh-mcp-client` 与标准 MCP 生态。
- **允许 `.phytorypack` 声明任意 `stdio` `command` 或随包静默连接远端 `https://` MCP**：会绕过 `integrity.sha256` 校验与本地优先边界，引入外部命令执行与未授权数据外泄风险。
- **复用决策引擎每轮动态挂载/裁剪 MCP 工具，或采用统一的 2 工具 `discover + call` 门面**：前者会逐轮改变工具 schema 列表打断 KV Cache 前缀并导致跨轮工具断链；后者虽固定 token 最低，但每次查询多一次发现往返且丧失原生 JSON Schema 参数校验。
- **所有只读本地 MCP 查询一律强制弹出运行时宿主审批**：安全边界最严，但单次多源生信查证往往连续发起 5–10 次只读 API 查询，逐次弹窗会严重打断研究流；采用「本地声明只读静默放行 + 实读回执留痕；写操作与远端 `https://` 强制审批」在安全与可用性之间更均衡。
- **仅收编快捷提示词文本、弃用路由提示，或在输入框发送前预显主技能芯片**：弃用路由提示会浪费高准确度的 `entrySkill`/`conditionalSkills` 先验并退回全量 500+ 技能扫描；发送前预显芯片会增加输入框视觉噪点，改为点击仅填文本、发送后在三态动效条统一呈现更贴合双模式低干扰目标。

## Consequences

- **桌面宿主与校验层（`apps/desktop/src/domain-packs/`、`packages/workbench-protocols/src/`）**：`manifest-validator.mjs` 需新增 `mcpServers`（受管 `runtime: "node" | "python"`、验签 `entry`、本地/远端判定、`serverName` 碰撞检测、工具数预算提示、`optionalCredentials` 校验）与 `quickTasks`（结构与技能引用闭合校验），并将 `pythonMinor` 校验条件收敛为「声明 `sidecar` 或 `runtime: "python"` MCP 时必填」；`controller.mjs` 需透传 `mcpServers` 与 `quickTasks` 描述符至宿主。
- **`dsh` 桥接与审批层（`workbench/dsh/`）**：需新增领域中立的领域模式 MCP 生命周期管理器（响应领域模式启停动态挂载/销毁 `@deepseek-ai/dsh-mcp-client`、启动前经 `ctx.credentials` 注入可选写只写凭证）、`tools/pre-execute` 读写分级审批守卫（并将只读调用纳入**实读回执**），以及 `quickTasks` 窄池技能路由通道。
- **双模式工作台与下游原型（`workbench/src/`）**：设置页与领域模式面板需支持远端 `https://` MCP 显式授权、单服务启停、可选写只写凭证填写以及领域包导入/启动告警（如 `mcp_tool_budget_exceeded`）展示；双模式快捷任务入口与发送后三态动效条的呈现细节由下游 UI 原型进一步实景验证。
- **术语一致性**：新术语**领域快捷任务（Domain Quick Task）**与**领域包 MCP 服务（Domain Pack MCP Server）**已同步录入根目录 [GLOSSARY.md](../../GLOSSARY.md)。

## 修订记录（2026-12-11：宿主与 SDK 准入口径统一）

为消除宿主导入期与**领域包开发套件（Domain Pack SDK）**打包期之间的校验漂移，本契约补充确立以下双侧一致规则（保持 `hostContractVersion ^2.0.0` 向后兼容）：

1. **按单包合计的 MCP 工具预算告警与打包期严格开关**：宿主与 SDK 均严格按单包全部 `manifest.mcpServers[]` 合计声明工具数 `> 15` 判定，默认发出非阻断 `mcp_tool_budget_exceeded` 告警，并在宿主 `DomainPackController`（导入结果、`list()` 与启动横幅）及设置页领域包卡片（`DesktopPacksSection.tsx`）中显式展示；同时在 SDK 与各包构建脚本提供可选 `strictBudget: true` / `--strict-budget` 开关，允许包作者在 CI 中将预算告警升级为构建失败（`ERR_MCP_TOOL_BUDGET`），宿主导入期准入语义保持非阻断不变。
2. **64 字符 MCP 公有名双侧硬错误**：`formatMcpPublicToolName(serverName, toolName)`（`mcp__<serverName>__<toolName>`）长度上限 64 字符与 `DOMAIN_MCP_TOOL_NAME_RE` 由宿主与 SDK 共同调用 `domain-mode-contract.mjs` 作为硬错误强制拦截，杜绝打包放行但宿主导入失败。
3. **领域快捷任务可选 `entrySkill` 与 300 字符描述上限双侧一致**：SDK 打包期直接复用宿主 `validateDomainPackQuickTasksIndex`，与宿主同样允许省略可选 `entrySkill`（缺省时仅在 SDK 构建报告发出非阻断 lint 告警 `WARN_QUICK_TASK_MISSING_ENTRY_SKILL`，若显式声明则仍 fail-closed 核验目标技能存在），并双侧统一强制 `description <= 300` 字符上限。
