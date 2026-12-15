---
status: accepted
supersedes: 0017-domain-pack-local-kernel-wiring-contract.md, 0019-domain-pack-mcp-and-quick-tasks-contract.md, 0024-domain-pack-sdk-distribution-and-packaging-contract.md
---

# 双层生成式探索微应用、System One 回合前视图路由以及领域包与本地前置脱敏门禁退役

本决策完整取代 [ADR-0017](./0017-domain-pack-local-kernel-wiring-contract.md)、[ADR-0019](./0019-domain-pack-mcp-and-quick-tasks-contract.md) 与 [ADR-0024](./0024-domain-pack-sdk-distribution-and-packaging-contract.md)，废止 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md) 第（2）部分（`.phytorypack` 本地领域包内核、归档装载与受管 sidecar 监管，保留第（1）部分 MIT 底座领域中立与零学科硬编码红线），修订 [ADR-0018](./0018-domain-mode-dynamic-skill-mounting.md)（退役 `.phytorypack` 专属领域模式 `agentPreset` 并废止脱敏限制条款，保留宿主双驱**技能动态挂载**与三态反馈）、[ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md)（废止第 4 条本地前置脱敏门禁，保留第 2–3 条**演示态**与画布冻结快照分层，并将第 1 条**受控资产路由**收束至工作区生成式视图边界）与 [ADR-0023](./0023-domain-pack-showcase-views-and-cases.md)（退役领域全景视图、领域演示案例与脱敏限制条款，保留三套**工作台主题**及沙箱实时同步协议），并在 [ADR-0032](./0032-dual-adapter-generative-surface-and-exploration-blocks.md) 与 [ADR-0033](./0033-canvas-node-details-drawer-sync-and-ergonomics.md) 基础上确立以对话实时生成演化为核心的探索视图架构。

既有 `.phytorypack` 领域包体系要求在底座之外预先打包静态隔离面板、清单索引与受管 sidecar，既在 MIT 底座累积了约 1.6 万行包管理、跨面门控与重启耦合代码，也与科研探索中「随真实数据与追问实时生成并微调视图」的工作方式脱节；与此同时，仅有 15 个封闭基础块的 `phytory-ui` 受限于 `32 KB` 字面量上限与缺乏自由三维/仿真表达能力，尚不足以承接深度领域交互，而在尚无真实合规场景阶段提前铺设的本地前置脱敏拦截流则增加了日常发送与导出的摩擦。为此，我们确立以下五项结构边界：

1. **整体退役 `.phytorypack` 领域包体系，扩展能力回归 `dsh` 原生插件与标准技能目录**：
   - 从 MIT 底座移除 `.phytorypack` 归档解析与验签、桌面端包管理器与 `sidecar-supervisor`、`packages/domain-pack-sdk/`、`fixtures/smoke-fixture-pack/`、静态领域包隔离面板路由、执行模式选择器中的自定义学科模式（`Domain Mode`）以及设置页领域包管理区。
   - 外部工具、MCP 服务与专项技能统一回归 `dsh` 原生扩展机制：`desktop-profile/cordis.patch.yml`（桌面端启动不重置用户配置）、`@deepseek-ai/dsh-plugin-manager`、`@deepseek-ai/dsh-mcp-client`（继续经宿主 `tools/pre-execute` 执行审批门控并计入**实读回执**），以及工作区/用户级 `.dsh/skills/` 目录配合通用化的宿主双驱**技能动态挂载**。

2. **整体移除本地前置脱敏门禁并废止相关 ADR 前置脱敏限制**：
   - 移除发送前与导出前的本地确定性脱敏扫描规则、人工确认预览层、会话输入栏脱敏胶囊及受众导出脱敏开关，同时废止 `ADR-0018`、`ADR-0019`、`ADR-0022`、`ADR-0023` 与 `ADR-0024` 中的前置脱敏强制条款。
   - 底座仅维持 [ADR-0005](./0005-offline-html-sandbox-and-host-only-wizard-secrets.md) 与 [ADR-0014](./0014-model-connection-and-credential-boundary.md) 的凭据与诊断安全基线（写只写宿主凭证库、API 密钥不向前端明文回读、诊断导出掩码本机用户路径）。

3. **确立双层生成式探索架构（路线 A `phytory-ui` 声明式快轨 + 路线 B 文件型离线生成式微应用深轨）**：
   - **工作区报表台升级为实时生成与演化主画布**：**工作区报表台**从静态预设面板聚合器转变为按稳定 `viewId` 创建、原地增量更新、多步版本回退并可显式保存为工作区**预设报表**（`<workspace>/.phytory/views/`）的生成式探索舞台；在**画布模式**下复用 [ADR-0033](./0033-canvas-node-details-drawer-sync-and-ergonomics.md) 的类型化详情抽屉与 `全屏 ↔ 返回详情` 双向容器承载完整交互，维持 `408px` **思维节点**工作档卡面流式控高与单屏 WebGL 上下文预算。正式科研存证防伪隔离（[ADR-0032](./0032-dual-adapter-generative-surface-and-exploration-blocks.md) 第 6 条：绑定**实读回执**、**科学预测**与 S/A 级**交付证据摘要**的受控块禁止由生成式语法或微应用伪造）保持不变。
   - **路线 A（`phytory-ui` 声明式快轨）**：扩展 `BlockCatalog` 支持按已绑定工作区相对路径只读绑定本地结构化数据（CSV/TSV/JSON 与**分析索引库**查询结果，解除 `32 KB` 内联字面量限制且不向对话上下文重复倾倒原始数据），并补齐基于底座既有离线引擎的通用科研积木（基于 Vega-Lite 的统计图表块、基于离线 Three.js 的三维结构/网格视口块、双媒体比对块）。
   - **路线 B（文件型离线生成式微应用深轨）**：面向自由二维/三维物理场、自定义 Canvas/SVG 仿真与领域计算器，微应用以真实文件目录落盘于已绑定工作区 `<workspace>/.phytory/artifacts/<artifactId>/`（未绑定工作区时落盘于会话受限临时目录），使主模型可通过原生文件 `edit` 工具执行局部增量 diff 修改并触发热重载，避免整包重写。运行容器严格限定 `<iframe sandbox="allow-scripts">`（不透明源 `Origin: null`）与离线 CSP（`connect-src 'none'`，零外链 CDN），经工作区**受控资产路由**只读访问微应用文件、底座内置离线渲染运行时及当前工作区白名单数据/媒体资产；复用宿主沙箱协调器注入三套**工作台主题** CSS 变量与只读桥接协议（仅允许派发 `@CiteEntity`、`@PrefillFollowup`、只读**舞台动作**及请求切换**演示态**）。**生成式微应用**内部禁止自绘与宿主重复的外层顶/底动作栏（固定到报表台、发送到画布、版本回退、全屏/演示态与查看源码统一归宿主卡片壳承载）；外部导入的不可信 `.html` **引用资料**继续走 [ADR-0005](./0005-offline-html-sandbox-and-host-only-wizard-secrets.md) 静态净化预览，不进入可执行微应用沙箱。

4. **`System One` 回合前零缓存抖动视图路由**：
   - 在 `agent/pre-step` 阶段与宿主双驱**技能动态挂载**共享 `≤ 2,500ms` 并行超时预算（优先调用 Magpie `/v1/decisions` / `/v1/systemone`，回退轻量 JSON 判定，超时或异常严格 fail-open），结合当前用户意图与活跃**舞台上下文**给出当轮视图建议：表现形态（纯文本 `prose`、`phytory_ui` 声明式块或 `artifact` **生成式微应用**）、推荐落点（回复流紧凑内联 `≤ 450px` 或**工作区报表台**主画布）以及目标动作（新建视图或按 `viewId` 原地修订既有视图）。
   - 路由建议仅作为当轮瞬态提示 `<turn_ui_hint>` 注入，不按轮改写会话静态 `systemPrompt`，保护多轮 KV Cache 前缀稳定；主模型在实读工作区数据后可根据真实数据结构覆写前置路由建议。

5. **旧领域包载体评审发现的长期归档（`Wontfix` 留痕）**：
   - 设计评审在旧领域包载体上识别的四项问题——缺失数据集绑定时 `/` 菜单、会话发送与报表台之间的跨面状态冲突（F2）、启用/绑数强制重启后台引擎且缺失卸载入口（F3）、`260px` 紧凑隔离面板裁切与内外双层动作底栏（F4），以及设置页包列表嵌套滚动区、口令框缺无障碍 `<label>` 与裸英文错误横幅（F5）——均随 `.phytorypack` 与设置页领域包管理区整体移除而归档为 `Wontfix`，不再对退役载体做局部修补；其中「沙箱内容禁止自绘第二套外层动作栏」与「设置表单控件显式绑定无障碍 `<label>` 及本地化可恢复错误提示」转入**生成式微应用**宿主壳与设置页的长期验收门禁。

## Considered Options

- **保留 `.phytorypack` 领域包内核并在其上叠加生成式视图**：会让工作台同时维护「静态打包隔离面板 + sidecar 重启状态机」与「对话实时生成微应用 + 原生 Cordis 插件」两套重叠扩展与渲染机制，持续背负约 1.6 万行包管理代码与跨面状态同步复杂度。
- **仅扩充 `phytory-ui` 声明式积木、不提供文件型生成式微应用**：虽解析成本最低，但封闭 DSL 无法穷举各学科长尾交互（如自定义流场流线剖切、特定几何测量或专用仿真滑块），一旦遇到未预置交互又会倒逼在底座堆砌学科专用组件。
- **将生成式微应用仅存为对话消息内联长代码块而不落盘工作区文件**：每次局部调整配色、坐标轴或交互控件都迫使主模型整段重写数百行 HTML/JS，既拖慢流式响应、浪费输出 token，也无法复用原生文件 `edit` 工具与工作区可复现资产管理。
- **把 `System One` 路由结果直接拼接进会话 `systemPrompt` 或把路由判定做成硬性不可覆写锁**：前者每轮变动系统提示词前缀会击穿多轮 KV Cache；后者在回合前尚未实读磁盘文件时可能误判数据规模，剥夺主模型看清真实数据后的纠偏能力。

## Consequences

- **桌面宿主与协议层减法（`apps/desktop/`、`packages/workbench-protocols/`、`packages/domain-pack-sdk/`、`fixtures/`）**：整体移除 `.phytorypack` 管理器、`sidecar-supervisor`、`domain-pack-sdk`、`smoke-fixture-pack` 及 `local-redaction-gate` 相关契约与测试；**受控资产路由**重构为面向当前工作区 `.phytory/artifacts/`、内置离线运行时与工作区只读数据/媒体的限域静态服务。
- **宿主双驱路由与工作台生成式容器（`workbench/dsh/`、`workbench/src/`）**：`dual-driver-decision` 升级为单次并行预算内同时产出技能挂载与 `<turn_ui_hint>` 视图路由；`BlockCatalog` 增补工作区只读数据绑定与 Vega-Lite / Three.js / 媒体比对通用块；新增文件型**生成式微应用**宿主组件（复用三主题同步与只读桥接、统一单层宿主卡片顶栏、支持版本栈与保存至 `.phytory/views/`），移除设置页 `DesktopPacksSection`、执行模式 `Domain Mode` 分支与会话/导出脱敏拦截 UI。
- **合规门禁与术语同步**：`scripts/check_base_compliance.mjs` 继续执行 MIT 底座零学科硬编码与离线零外链 CDN 门禁，并同步清理针对已退役领域包目录的旧豁免项；根目录 [GLOSSARY.md](../../GLOSSARY.md) 移除领域包体系与本地前置脱敏门禁词条，新增**生成式微应用（Generative Micro-App Artifact）**并更新**工作区报表台**、**预设报表**、**受控资产路由**与**技能动态挂载**定义。
