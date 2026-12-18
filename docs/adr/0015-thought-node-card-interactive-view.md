---
status: superseded
superseded_by: 0037-exploration-stage-single-surface-and-fast-decision-simplification.md
---

# 思维节点卡面交互视图、确定性切片纯决策路由与宿主双驱决策引擎边界

本决策补充 [ADR-0009](./0009-canvas-node-ergonomics-and-composed-views.md)（无头 `<CopilotSurface>` 渲染边界与独立**组合视图节点**去品牌化）、[ADR-0012](./0012-node-context-carry-output-citation-and-provenance.md)（已完成**思维节点**不可变边界、**输出引用**真源与**前提漂移**规则）、[ADR-0013](./0013-canvas-and-node-semantic-titling.md)（宿主 `ctx.llm` 后台异步轻量调用与存量不批量回刷策略）及 [ADR-0014](./0014-model-connection-and-credential-boundary.md)（Magpie 网关凭证接入与写只写宿主密钥边界），确立**思维节点**在画布工作档的**卡面交互视图（Card Interactive View）**架构与决策模型运行边界。

既有实现中，**思维节点**在工作档正文通过 `CompactCitationResponse` 将完整 Markdown（含表格、有序步骤列表与注意事项）拍平成无换行单流文本直接铺在 `408px` 卡片上，与右侧「节点详情」抽屉已渲染的完整 Markdown 形成重复堆叠；同时现有无头 `<CopilotSurface>` 仅挂载于旧研究执行流的独立**组合视图节点**，尚未承接普通 `dsh` 思维节点的交互呈现。我们决定确立以下六项结构性边界：

1. **就地投影而非自动派生独立节点，画布与右侧详情职责硬分流**：
   - **卡面交互视图**直接就地呈现在**思维节点**工作档卡面内，取代原拍平长文区域，不因普通问答自动额外派生独立**组合视图节点**（独立**组合视图节点**继续专用于跨节点与多产物显式拼装）。
   - 画布卡面统一定位为「导览与决策交互面」，不再铺开长文：短纯文本（如无复杂结构且约 ≤ 240 字）清爽直出；长回答命中决策时呈现「1–2 句核心导语 + 选中的交互块 + 查看完整内容入口」，未命中时呈现「确定性限高预览 + 查看完整内容入口」。完整格式化 Markdown 与**输出引用（Output Citation）**真源始终归原节点回答及右侧详情/全屏弹层承载，绝不将截断后的卡面投影当作推理输入或输出引用真源。

2. **确定性 Markdown AST 切片 + 类 Jev 纯决策选块路由（严禁改写科研正文）**：
   - 回合完成后，先由确定性解析器将完整回答切分为带稳定 ID 的候选结构块（导语段落、表格、有序/无序步骤列表、注意点/风险段、结尾追问/分叉句）。
   - 决策模型**只输出结构化判定**（是否升级为交互视图、选中哪 1–2 个候选块 ID、每个块映射的交互组件类型），所有展示文案、表格单元格与步骤原文均直接取自确定性 AST 切片，绝不由决策模型二次改写科研结论、统计数值或引文角标。任意解析或 Schema 校验失败均 fail-closed 静默回退至确定性限高预览。

3. **v1 受控交互组件目录与单卡信息预算上限**：
   - 复用工作台既有无头 `<CopilotSurface>`（零外部 `runtimeUrl`，严禁向用户界面泄露 `CopilotKit` / `Jev` 等框架品牌词），v1 仅提供 4 类领域中立、直接映射 AST 块的交互组件，并设硬上限**每张卡面最多呈现 2 个主块**：
     - **选项对比卡（`option_matrix`）**：源自 Markdown 表格，在 `408px` 窄卡内以紧凑行卡渲染，支持单点预填「沿此项展开」子追问草稿或勾选 2 项触发「对比这两项」追问。
     - **步骤路线清单（`action_checklist`）**：源自有序/无序步骤列表，支持卡面本地勾选进度及单步「从这步追问」。
     - **快捷澄清芯片（`followup_choices`）**：源自结尾澄清/分叉提问，拆分可点击选项芯片预填子追问草稿。
     - **折叠要点条（`callout`）**：源自高信号注意点/限制段落，默认紧凑折叠，展开或一键回跳右侧对应段落。
   - 既有科研专项摘要条（`AnalysisChart`、`LiteratureAudit`、`PeerReview`）保持独立机制不变。

4. **严格非破坏性交互闭环（不破不可变与前提漂移边界）**：
   - 点击选项行、路线步骤或澄清芯片默认派生并预填一张子追问草稿卡（或通过显式按钮发起新子回合），绝不改写已完成父节点正文。
   - 点击锚点跳转直接定位并高亮右侧「节点详情」抽屉中的对应章节。
   - 清单勾选、表格行高亮、折叠展开及「交互视图 / 精简原文」切换均作为卡面本地视图态持久化，**不触发对照重跑，亦不向下游传播前提漂移**。

5. **Phytory 宿主层双驱决策引擎（Magpie 原生 `/v1/decisions` 优先 + `ctx.llm` 兜底，不升级 `dsh`）**：
   - 经核查本地 `@deepseek-ai/dsh@0.2.1-rc.2` 及上游最新 `dsh-v0.2.3-alpha.3`，`dsh` 的 `ctx.llm` / `dsh-llm-pi-ai` 仅支持 `openai-completions`、`openai-responses`、`anthropic-messages` 三种对话协议，不包含非 Chat 决策协议；而 Magpie（`yetone/magpie`）在同一网关地址与 API Key 下原生提供 `POST /v1/decisions` 与 `POST /v1/systemone` 并自动双向转译 Jev / Clef / `gpt-6-luna` / 百炼 / 火山 Ark / Gemini 决策模型及决策路由组（且将其排除在默认 `GET /v1/models` 聊天列表之外）。
   - 因此不升级底层 `dsh`，而是在 Phytory 宿主插件层（`workbench/dsh/`，与 `canvas-title.mjs` 同级）新增独立卡面决策路由与双驱抽象：
     - **首选驱动（Magpie 原生 Decisions / System One）**：复用宿主已配置的 `magpie` 路由地址与 `ctx.get('credentials').resolve(...)` 写只写密钥（同时支持在设置中选填独立局域网 System One / Clef 端点），通过单次 `POST /v1/decisions`（共享 `input` 传提问与 AST 候选块摘要，批量提交 `predicate` + `choice` 结构化问题）完成零生成、低延迟选块判定；在设置页支持自动探测 Magpie 决策模型列表并保留手动输入兜底。
     - **兜底驱动（`ctx.llm` 轻量 JSON）**：当用户未接入 Magpie 或 Magpie 未配置决策模型（例如仅使用 DeepSeek 账号登录）时，自动回退至 `ctx.llm.prepareCall`（零工具、最低推理强度、严格 `maxOutputTokens` 与超时，输出同一份块 ID 与组件类型枚举 Schema）。
     - 两种驱动的调用状态、命中模式、耗时与 token 计数均以脱敏摘要记入本地审计账本（不保存对话原文），并在设置页提供总开关、决策模型选择与运行诊断视图。

6. **触发节奏、流式控高、存量保护与逃生口**：
   - **流式运行中（`running`）**：画布卡面始终按固定最大高度展示实时预览，防止流式输出撑爆画布，中途不发决策请求。
   - **完成瞬间（`completed`）**：先以零延迟确定性限高收束态就位，后台异步发起 **1 次** 决策判定；校验通过后平滑升级为**卡面交互视图**，超时/离线/异常静默留在收束态。
   - **历史存量不自动批量回刷**：打开旧画布不批量发起后台决策请求，旧长文节点直接受确定性限高收束保护，支持节点右键手动触发「生成/重新决策卡面视图」。
   - **一键切换回退**：已启用交互视图的节点均提供本地「交互视图 / 精简原文」切换入口。

## Considered Options

- **命中决策时在画布旁边自动派生独立组合视图节点**：虽可复用现有 `CanvasComposedViewCard` 节点类型，但每次普通问答都额外多出一张画布卡会成倍膨胀节点数量并割裂追问连线，因此改为在原**思维节点**卡面就地投影，独立**组合视图节点**保留给跨节点/多产物拼装。
- **允许轻量 LLM 直接总结改写正文并生成自由组件 JSON**：对缺乏 Markdown 结构的纯散文更灵活，但会引入画布结论与右侧完整正文口径漂移及数值幻觉风险，违背 [ADR-0009](./0009-canvas-node-ergonomics-and-composed-views.md) 的真源投影原则，因此坚持确定性 AST 切片 + 纯决策选块。
- **等待或魔改底层 `dsh` 新增原生决策模型协议**：经核查上游至 `v0.2.3-alpha.3` 仍无此类规划，维护分叉 `dsh` 成本过高；在 Phytory 宿主插件层 `workbench/dsh/` 实现薄双驱模块即可直接复用写只写凭证与 `ctx.llm`，对 `dsh` 零侵入。
- **仅接入 Magpie `/v1/decisions`，不提供 `ctx.llm` 兜底**：虽可省去一套轻量 JSON 提示词路径，但会让纯 DeepSeek 账号用户或未在 Magpie 启用决策模型的用户彻底失去卡面交互视图，因此保留 `ctx.llm` 轻量 JSON 兜底驱动。

## Consequences

- **协议与校验**：需在 `packages/workbench-protocols/src/` 新增卡面交互视图契约（AST 候选块摘要结构、4 类组件白名单、单卡最多 2 块硬约束、fail-closed 校验与本地交互态 Schema）。
- **宿主双驱模块**：需在 `workbench/dsh/` 新增独立卡面决策服务（探测 Magpie 决策模型、封装 `POST /v1/decisions` / `/v1/systemone` 驱动与 `ctx.llm` 兜底驱动、复用写只写凭证及脱敏本地状态/用量账本）。
- **前端渲染与设置界面**：`ThoughtNodeCard.tsx` 需升级为默认控高收束 + 复用 `<CopilotSurface>` 渲染 4 类交互组件，并打通派生追问草稿、右侧抽屉章节锚点回跳及「交互视图 / 精简原文」本地切换；`SettingsRoute.tsx` 需新增「卡面交互视图与决策模型」配置区（优先对接 Stitch 原型验证交互与布局）。
- **术语一致性**：新术语**卡面交互视图（Card Interactive View）**已同步录入根目录 [GLOSSARY.md](../../GLOSSARY.md)。
