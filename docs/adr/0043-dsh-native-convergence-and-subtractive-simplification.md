---
status: accepted
---

# 全端回归 `dsh` 原生机制与非必要交互减法收敛

本决策承接 [ADR-0042](./0042-retire-safe-mode-and-align-desktop-credentials-and-recovery-with-dsh.md) 的原生对齐主线，并对以下既有 ADR 的特定条款作出显式修订（其余条款继续有效）：废止 [ADR-0018](./0018-domain-mode-dynamic-skill-mounting.md) 剩余的回合前**技能动态挂载**与三态展示条、修订 [ADR-0013](./0013-canvas-and-node-semantic-titling.md)（移除面向用户的挂锁与「解锁自动命名」状态机）、修订 [ADR-0021](./0021-bundled-forma-cli-runtime-and-license-boundary.md)（可选 Forma 校验异常降级不阻断启动）、修订 [ADR-0031](./0031-desktop-native-menu-and-command-bridge.md)（取消本地画布导出路径危险弹窗、空闲关窗遵循平台常规、macOS 托盘与视图菜单感知项按启用态按需展示）、修订 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md) 与 [ADR-0037](./0037-exploration-stage-single-surface-and-fast-decision-simplification.md)（撤回回合前技能预筛并使**快决策引擎**静默下沉）、修订 [ADR-0038](./0038-dsh-native-workspace-ownership-and-on-demand-phytory-init.md)（彻底移除旧 `WorkspaceInitDialog` 引导流与死路由），以及修订 [ADR-0040](./0040-desktop-voice-timeline-memory-cua-and-screen-ink-boundaries.md)（去第 4 层总开关、去静态重启门禁、复用 `dsh-cua` 热开关与原生权限引导、去重 SenseVoice 模型管理器）。

全产品减法评审暴露了 Phytory 围绕已退役领域包与早期 `dsh` 版本累积的七组平行自建层与过度防御摩擦：失效的 MCP 门禁恒判未注册拦截每次调用、两层阻断冷启动弹窗、全平台强行隐藏关窗导致 Linux 失联与 Windows 重复弹窗、Web 端裸露桌面大卡与重复设置体系、ADR-0040 多层冗余开关与重复引导、回合前技能路由与 `dsh-tool-skill` 重叠并放大延迟，以及多处无损操作滥用危险确认和假阻断横幅。为此确立以下七项收敛边界：

1. **MCP 工具审批完全交还 `dsh` 原生**：
   - 删除旧领域包遗留的 `mcp-pre-execute-guard.mjs` 及只写不读的 `<stateDir>/mcp-guard/audit.json`；MCP 工具调用权限与审批统一由 `dsh-mcp-manager` 原生机制与 [ADR-0041](./0041-allow-first-read-paths-and-plaintext-local-data-with-policy-seams.md) 读取放行边界承接。

2. **设置体系按职责去重，非桌面端彻底隐藏桌面专属 UI**：
   - Phytory 设置页收敛为仅承载 Phytory 独有项（**工作台主题**与语言、画布自动命名、**工作区约定**、画布备份分享、分支通知及桌面端感知设置）；模型、账号、插件与 MCP 配置统一走单一入口，不再与 `dsh` 原生设置并行维护重复控件。
   - 在非桌面端（Web 模式）彻底隐藏顶栏感知入口、画布/会话死语音与圈图按钮，以及 `DesktopCapabilitiesSection`、`DesktopTimelineMemorySection`、`VoiceModelSettingsSection` 三张桌面专属设置大卡。

3. **ADR-0040 桌面感知与操控深度对齐 `dsh` 原生（去冗余总开关、去人工重启、去重引导与模型管理）**：
   - 移除第 4 层「实验总开关」（三项能力已各自默认关闭、首启零 TCC 弹窗），将不可修改的 `blockSystemInput: true` 由置灰假开关改为静态安全说明（底层硬锁不变）。
   - **受控桌面操控**改为直接调用 `dsh-cua` 原生 `volatile()` 热开关与 `remote.cuaAccess` RPC，删除冗余的 `cua-status-bridge.mjs` 与静态 `restartRequired` 门禁；移除自建 1,875 行 `osascript` macOS 拖拽权限窗（`permission-guide-controller`），直接复用 `dsh-cua-macos` 原生拖拽权限引导（避免拖错 `Phytory.app`）。
   - 删除与上游重复的 `voice-model-manager.mjs` 且不再同时挂出冲突的 `ui-voice-input`，复用 `dsh-experimental-speech-to-text-sensevoice` 原生模型管理，仅保留 Phytory 独有的 `voice-streaming-worker.mjs` 流式字幕与 VAD 打断差异层。

4. **常规技能选择回归 `dsh-tool-skill` 原生，快决策引擎静默下沉**：
   - 废止回合前多阶段**技能动态挂载**与无 Magpie 时的主 LLM 回退调用，常规 `/<skill>` 与按需技能加载完全回归 `@deepseek-ai/dsh-tool-skill` 原生机制。
   - 移除 469 行 `FastDecisionEngineSection` 设置卡与未命中时引发抖动的 `DynamicSkillMountStrip`；**快决策引擎**仅在检测到本地快速决策模型可用时静默服务于**探索舞台**视图路由与画布语音意图路由。

5. **日常交互零多余阻断（冷启动、无损确认与工作区添加流收口）**：
   - 移除阻断式预览欢迎模态框 `PhytoryWelcomeNotice`；冷启动仅在无任何可用模型时展示单层可跳过**模型接入**引导。
   - 会话栏「+ 新会话」与侧栏统一，流式生成中新建会话让原回合在后台继续完成而非弹双份确认钮并 `cancelTurn()`；取消本地画布 JSON/HTML 导出敏感路径危险弹窗、侧栏「移除工作区」危险弹窗（改为可撤销 Toast）与空闲态退出 DeepSeek 账号二次确认。
   - 工作台内全部工作区添加入口统一收口至 `dsh` 原生目录选择 + 按需 `PhytoryInitConfirmDialog`，移除旧 `WorkspaceInitDialog` 引导流及死路由 `/workspace-onboarding`、`/role-library`。

6. **桌面端关窗、托盘/菜单按需化与可选 Forma 降级**：
   - 空闲关窗遵循平台常规（Windows/Linux 直接退出并移除每次会话重复的最小化托盘弹窗；仅在存在活跃后台任务或启用桌面感知时驻留后台，且 Linux 无托盘时绝不静默隐藏）。
   - macOS 菜单栏托盘图标与顶部「视图」菜单的感知控制组仅在至少启用 1 项桌面感知能力时展示；去重 Windows/Linux 重复的关闭窗口菜单项。
   - 打包态可选 Forma CLI 缺失或校验失败改为温和降级（标记不可用、不阻断主工作台启动进恢复页），取消主线程冷启动同步 SHA-256 校验（改为首次调用异步核验或依赖安装包签名），并合并冷启动 3 次重复读 `desktop-prefs.json`。

7. **画布卡面 AI 脚手架瘦身与移除「打开原始会话」入口**：
   - 下线发送链路尚未强制执行的假阻断红条 `PaperDraftGateBanner` 与卡面 5–6 钮底层运维条 `PhaseBoundaryBar`（保留斜杠命令 `/compact`、`/handoff`）；**舞台上下文**气泡移除字节预算、`stageViewId` 与 `analysisIndexFingerprint` 等内部调试字段。
   - 手动改名默认永久保留人工措辞、需要重生成时显式点击「重新生成」，移除跨 4 处界面的挂锁图标、「已锁定」状态行与「解锁自动命名」状态机。
   - 移除侧栏与画布节点菜单中的「打开原始会话」逃生口，收敛为**画布模式** ↔ **会话模式**单一双主视图体系。

## Considered Options

- **保留 `mcp-pre-execute-guard.mjs` 并重接 `dsh-mcp-manager` 列表**：在 ADR-0041 已确立本机读取默认放行与 `dsh` 已有原生审批链路的前提下，重复维护独立拦截层与无人读取的审计文件收益为负。
- **保留 Phytory 469 行快决策设置卡与动态技能预筛、仅禁用无 Magpie 回退**：仍与 `dsh-tool-skill` 原生按需技能工具叠床架屋，且随底层模型工具选择能力提升保质期极短。
- **保留 ADR-0040 第 4 层实验总开关与自建 `permission-guide-controller`**：三项能力已各自默认关闭，额外总开关制造 5 步开启摩擦；自建 1,875 行 JXA 轮询窗既重复 `dsh-cua-macos` 原生引导，又会在未启动 CUA 时误导用户拖错主应用包。
- **在设置页保留 Web 端桌面能力置灰预览卡片**：让非桌面用户滚动穿过约 1,400 行不可用控件，并持续产生无效状态探测与死按钮误触。

## Consequences

- **术语同步**：[GLOSSARY.md](../../GLOSSARY.md) 已同步移除**技能动态挂载**与**标题锁定**词条，修订**科研专项技能**、**节点语义标题**、**边界确认**与**快决策引擎**定义。
- **实施拆分**：上述架构决策按三份独立规格（桌面壳原生收敛、设置与前置路由瘦身、日常交互与 AI 脚手架减阻）配合零调用退役代码与界面缺陷 Ticket 分批落地；所有涉及不可逆破坏的既有边界（运行中节点删除确认、永久删画布/工作项 `.md` 确认、活跃任务退出/重启确认、`blockSystemInput: true` 硬锁、工具写操作单次**运行时宿主审批**与沙箱路径隔离）均完整保留。
