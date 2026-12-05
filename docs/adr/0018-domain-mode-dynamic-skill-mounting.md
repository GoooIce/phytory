---
status: accepted
---

# 领域模式激活态、宿主双驱技能动态挂载与三态 UI 动效边界

本决策补充 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md)（MIT 底座零学科硬编码与本地最小领域包内核）、[ADR-0015](./0015-thought-node-card-interactive-view.md)（宿主双驱决策引擎：Magpie 原生 `POST /v1/decisions` / `/v1/systemone` 优先 + `ctx.llm` 轻量 JSON 兜底）、[ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md)（**画布模式**与**会话模式**双一等视图）及 [ADR-0017](./0017-domain-pack-local-kernel-wiring-contract.md)（`.phytorypack` `skills/` 零拷贝挂载），确立大规模外挂技能型**领域包**（数百项原生 `SKILL.md`）在 Phytory 中的接入与按轮挂载契约。

当**领域包**承载成百上千项未经改写的学科**科研专项技能**时，若沿用 `@deepseek-ai/dsh-tool-skill` 的默认静态目录机制将全部技能标为 `modelInvocable: true`，首轮 `<available_skills>` 会迅速膨胀并挤占主对话上下文窗口，同时在底座为单一学科硬编码独立导航页又会违背 MIT 底座领域中立底线。在不改动底层 `dsh`、不篡改被打包技能正文的前提下，我们决定确立以下四项边界：

1. **领域模式（Domain Mode）落地为 `dsh` `agentPreset`，共用现有执行模式选择器，绝不硬编码学科导航页或平行双轨开关**：
   - MIT 底座不内置任何具体学科名称、独立第三视图页或与 `dsh` 执行模式平行的第二套模式开关。**领域模式**在宿主层直接落地为 `.phytorypack` 通过 `manifest.domainMode` 单对象声明（`{ presetId, name, description, basePreset: "standard" | "ptc", skillMounting: "dynamic" | "static", environmentNote? }`，在 `hostContractVersion 2.0.0` 下取代旧 `workbenchExtensions.presets`）并经 `@deepseek-ai/dsh-agent-preset` 注册的自定义 `dsh` `agentPreset`（与内置保留 preset `standard`、`ptc`、`minimal`、`cordis` 同级进入统一执行模式选择器；默认继承 `standard` 工具基线以兼容关闭代码工具的配置，亦可显式声明基于 `ptc` 组合；可选纯文本 `environmentNote` 上限 `2,000` 字符，仅注入该 `agentPreset` 隔离作用域且排在底座账本隔离与审批红线之后，严禁覆盖底座硬约束，从而令纯技能/MCP 领域包无需编写自定义 `dshPlugin` 胶水代码）。
   - 当用户在**画布模式**（全局默认或单张草稿卡）或**会话模式**（空白/新建会话）选中某**领域包**对应的 `agentPreset` 时，该 preset 独立隔离作用域内的动态技能索引、**领域快捷任务**入口与扩展工具同步生效；切回 `标准模式` / `PTC 模式` / `极简模式` / `创造模式` 即零学科工具、零提示词与零快捷任务残留。遵循 `@deepseek-ai/dsh-agent-preset-registry` 原生会话语义：已发过消息的非空会话保持创建时绑定的 `agentPreset` 以护住 KV Cache，切换模式通过新会话/分叉或画布新草稿卡生效。

2. **零常驻上下文污染：领域包技能默认不入 `<available_skills>`，保留显式 `/` 直达**：
   - 经 `domain-packs` `SkillProvider` 零拷贝挂载的动态路由型**领域包**技能，在 `ctx.skills` 中默认以 `{ modelInvocable: false, userInvocable: true }` 暴露：首轮不向主模型拼入任何静态 `<available_skills>` 摘要，做到零常驻 token 占用，同时保留用户在双模式 `/` 菜单中显式搜索与手动触发 `/name` 的能力。大技能包通过轻量 `manifest.json` 中的验签相对路径 `skillsIndex`（如 `indexes/skills.json`）声明索引元数据（兼容小包内联 `skills[]` 数组），避免常驻概览与 IPC 反复解析大清单。
   - 被接入的原始 `SKILL.md` 及其附属目录（`references/`、`scripts/` 等）逐字节原样打包，打包器仅按 frontmatter 合规 kebab-case `name` 规范化包内路径并过滤与 MIT 底座保留符号或非法名称冲突的条目，严禁改写原技能正文。

3. **复用 `ADR-0015` 宿主双驱决策引擎执行按轮技能动态挂载（Fail-Open）**：
   - **显式指令优先与轻量跳过**：用户输入已包含显式 `/name` 指令时，直接跳过决策模型按用户指定技能执行；纯寒暄或极短确认词在宿主本地 0 ms 跳过，不发外部请求。
   - **两阶段精筛与按轮挂载**：对普通自然语言回合，宿主复用 `ADR-0015` 同源双驱决策服务（优先走 Magpie 原生 `POST /v1/decisions` / `POST /v1/systemone` 复用既有网关与写只写凭证，未配置时回退至 `ctx.llm` 轻量 JSON）对当前激活**领域模式**下的技能索引执行两阶段判定——Stage 1 将全量技能按每批约 `120` 条并行平铺分批初筛（每项携带 `[name | groupLabel | ≤240 字符路由摘要]`，1 个网络往返完成跨子域召回），Stage 2 使用完整 `description` 对 Top-5 精判相关性并裁定挂载 **0–3 个具体技能**（允许返回「无需挂载」）。端到端硬超时预算设为 **总上限 `4,500ms`**（Stage-1 `2,500ms` + Stage-2 `2,000ms`；快捷任务窄池跳过 Stage-1，上限 `2,500ms` 且超时保底保留 `entrySkill`），超时立即 fail-open 放行主对话。
   - **原样按轮注入与只读边界**：命中后宿主按 `dsh-skill` 标准 `<skill_content>` 形态将选中技能正文与资源目录路径注入本轮执行上下文，不改写原始用户提问文本，不污染**输出引用（Output Citation）**真源，亦不触发全局 `ctx.skills` 目录失效重刷导致 KV Cache 抖动。
   - **严格 Fail-Open 与脱敏审计**：决策服务离线、超时、限流或返回非法载荷时绝不阻断主对话，静默按无外挂技能继续发送；仅将耗时、驱动类型、命中技能名与有界 `reason_code` 写入脱敏本地审计记录，严禁记录提问全文、原文或密钥。

4. **双模式一致的三态 UI 动效反馈契约**：
   - 在**画布模式（思维节点）**与**会话模式（对话流）**中，每轮进入动态技能决策时统一呈现三态平滑过渡：
     - **决策中（`deciding`）**：在当前节点/助手回复区顶部显示紧凑轻量动效条（微光扫过 + 脉冲提示「正在匹配技能…」），不阻塞界面交互，超时即 fail-open 收起；
     - **已挂载（`mounted`）**：命中 1–3 个技能时，动效条平滑过渡弹入对应的技能挂载胶囊（展示技能名与所属子域/领域包标识，支持查看技能摘要，作为元信息挂接且不改写回答正文）；
     - **未命中 / 跳过（`none` / `skipped`）**：判定无需技能或 fail-open 时柔顺折叠消失，不留残留占位；用户显式 `/name` 触发时直接展示对应技能胶囊。
   - 所有动效必须遵守 `prefers-reduced-motion` 无障碍退化，且用户界面严禁泄露底层决策框架或协议品牌词。

## Considered Options

- **将外挂领域包内数百项技能全部标为 `modelInvocable: true` 灌入 `<available_skills>`**：虽无需决策模型前置路由，但 500+ 技能描述会在首轮直接消耗数万 token 并显著稀释主模型工具选择准确率。
- **由决策模型整包（或整个子域）挂载到会话级 `ctx.skills` 目录并反复触发 `invalidate()`**：单子域仍常含 20–60 项技能，且每轮变更全局目录都会令 `dsh-tool-skill` 追加完整替代目录消息，破坏多轮 KV Cache 复用。
- **在 MIT 底座左侧导航栏为特定学科硬编码独立第三视图模式，或在顶栏另造一套与 `dsh` 执行模式并列的平行领域开关**：前者违反 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md) 领域中立红线，后者会令工作台同时出现两套竞争的「模式」选择器并破坏 `dsh-agent-preset-registry` 原生作用域隔离与会话级 KV Cache 语义。
- **决策模型调用期间静默等待而不展示 UI 动效，或失败时弹窗阻断发送**：静默等待会让用户误以为发送卡顿且无法核实本轮挂载了哪些技能；失败阻断则违背本地优先工作台的可用性底线。

## Consequences

- **宿主决策与注入层（`workbench/dsh/`、`packages/workbench-protocols/src/`）**：后续实施切片需抽出或复用 `card-interactive-view.mjs` 中的 Magpie `/v1/decisions` + `ctx.llm` 双驱调用器，新增领域中立的技能动态路由协议、两阶段批筛逻辑、脱敏审计日志及按轮 `<skill_content>` 注入通道。
- **双模式工作台 UI（`workbench/src/`）**：复用现有 `CanvasToolbar`、`CanvasDraftNodeCard` 与 `SessionChatPane` 的 `dsh` 执行模式选择器承载领域 `agentPreset`（与标准/PTC/极简/创造模式同级），仅在选中领域 preset 时呈现能力概览与领域快捷任务，并同步接入三态技能决策动效组件（先经低保真交互原型定稿，再按 `.agents/rules/stitch-workflow.md` 实施）。
- **术语一致性**：新术语**领域模式（Domain Mode）**与**技能动态挂载（Dynamic Skill Mounting）**已同步录入根目录 [GLOSSARY.md](../../GLOSSARY.md)。
