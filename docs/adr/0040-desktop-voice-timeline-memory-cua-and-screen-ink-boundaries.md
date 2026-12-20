---
status: accepted
---

# 基于 `dsh` 原生组件的实时语音监听、桌面时间轴记忆、受控桌面操控与屏幕标注层边界

本决策衔接 [ADR-0007](./0007-manual-release-distribution-and-signing-boundary.md)（双平台分发与签名预算）、[ADR-0026](./0026-headless-session-turns-and-unified-activity.md)（无头会话回合注册表与统一活动胶囊）、[ADR-0029](./0029-workbench-top-bar-hierarchy-and-slot-budget.md)（顶栏右侧槽位预算）、[ADR-0031](./0031-desktop-native-menu-and-command-bridge.md)（桌面命令桥与快捷键边界）、[ADR-0037](./0037-exploration-stage-single-surface-and-fast-decision-simplification.md)（**快决策引擎**职责扩展）、[ADR-0038](./0038-dsh-native-workspace-ownership-and-on-demand-phytory-init.md)（**工作区**归属与 `.phytory/` 清洁边界）及 [ADR-0041](./0041-allow-first-read-paths-and-plaintext-local-data-with-policy-seams.md)（读取放行与非密钥数据留接缝原则）；并针对语音发起的画布操作明确修订了既有**边界确认**在**画布模式**下的交互触发时机。

在调研 `MiG-NJU/MiniSkydive`（见 [miniskydive-integration.md](../research/miniskydive-integration.md)）后确认：MiniSkydive 并非基于 `dsh` 开发，其独立 Python/Swift 栈与 MCP 插件既缺少流式语音/记忆工具又会破坏 `dsh` 单一执行循环与双平台签名基线；而 Phytory 已随包携带的 `@deepseek-ai/dsh@0.3.0-rc.4` 已原生内置同源 `SenseVoice-Small int8` + `Silero VAD`（`sherpa-onnx-node`）与跨平台 `dsh-cua`。我们决定**不内嵌 MiniSkydive**，而是以 `dsh` 原生组件为主轴补齐流式语音、时间轴记忆与屏幕标注，并确立以下六项结构性边界：

1. **三项桌面能力默认关闭（opt-in）与两道不可突破的操控红线**：
   - **实时语音监听**、**桌面时间轴记忆**、**受控桌面操控**全部安装默认关闭、各自独立开启（首启零 TCC 弹窗）；立即在 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs` 显式覆盖 `dsh-web-app` 上游默认的 `ui-cua.enabled = true`，收敛为默认关闭。
   - **永久锁定禁止物理鼠键接管**：在 `cua-macos` / `cua-windows` 原生 provider 层显式硬锁 `blockSystemInput: true`（使设置页开关变为只读不可解锁），**受控桌面操控**始终走 AX 树优先的低干扰应用语义路径并维持按应用**运行时宿主审批**。
   - **永久禁止半句抢跑与语音口头审批**：说话未结束前绝不派发任何工具、点击或画布写操作；任何**运行时宿主审批**（含外部工具与 CUA 应用授权）一律必须通过显式点击或键盘操作完成，严禁语音口头「同意」放行。

2. **实时语音监听、两段式打断与画布完整命令路由**：
   - 复用 `dsh` 已随包的 `sherpa-onnx-node` 与 `SenseVoice-Small int8`（`239.2 MB`）/ `Silero VAD`（`1.8 MB`）模型缓存，在其上构建常开本地流式语音管线（输出实时流式字幕）；模型权重维持用户显式点击按需下载（SHA-256 校验）+ 本地目录离线导入，绝不打入主安装包。本期聚焦视觉流式字幕，不强绑 TTS 与跨平台声学回声消除（预留 `dsh-text-to-speech` 接缝）。
   - **会话模式**：显式开启监听并绑定单一目标会话；终句停顿后进入约 `1.2 s` 可取消倒计时自动提交（支持切换为仅填草稿手动发送）。当目标会话正在运行时采用**两段式安全打断**——VAD 检测到持续有效人声先进入软停顿（挂起未派发后续步骤，不强杀运行中计算），确认有效语句落地后再调用 `sessionTurnRegistry.cancelTurn()` 中止回合（明示已派发外部动作不可自动回滚）并投递新指令。
   - **画布模式**：开启监听后绑定当前活跃画布，终句先经**快决策引擎（Fast Decision Engine）**（不可用或超时时自动回退至已配置的轻量 LLM，沿用既有双层路由链；均不可用时落安全默认）综合画布节点语义与运行态做意图路由，并开放**完整画布命令集**——涵盖选定最相关已有节点追问（**会话延续**新建子**思维节点**）、父节点运行中转**排队追问**、显式中止触发两段式打断、新建独立**思维节点**、新建**便签（Note）**、轻量导航/引用，以及删除节点、**探索否定**、**显式升格**「转为工作项」等画布操作。所有判定结果均在 `1.2 s` 倒计时条明示「目标**节点语义标题** + 预测动作」并支持一键切换或取消；用户未在倒计时内取消即直接执行（以 `1.2 s` 倒计时条替代弹窗式**边界确认**，非语音触发的界面点击仍维持既有**边界确认**不变）。

3. **桌面时间轴记忆的白名单隔离、双模采集与有界留存**：
   - _对 ADR-0038 的显式边界补充_：**桌面时间轴记忆**按用户显式维护的**应用白名单**采集，存储于独立于单个**工作区**的本机私有目录，绝不写入任何**工作区**的 `.phytory/` 目录，也不随工作区导出或同步。
   - 文本抽取采用**窗口 AX 树文本优先 + 系统原生离线 OCR 兜底**（macOS `Vision` / Windows `Windows.Media.Ocr`，零额外模型体积与 PE 签名消耗），写入本地全文索引；仅在画面显著变化时保存稀疏压缩关键帧缩略图，并强制执行滚动留存上限（默认 7 天 / 2 GB 硬配额，超限 FIFO 自动淘汰）。
   - 读取放行、明文落盘与预留接缝（`ReadPolicyHook` / `StorageCodec` / `CaptureFilterHook`）遵循 [ADR-0041](./0041-allow-first-read-paths-and-plaintext-local-data-with-policy-seams.md)，检索结果全程写入**实读回执（Tool-Read Receipt）**。

4. **双向屏幕标注层（Screen Ink Overlay）与 CUA 视觉反馈**：
   - **受控桌面操控**复用 `dsh-cua` 原生 `cua-animations` 与动作行回显，并引入双向**屏幕标注层**：① 模型 → 用户：Agent 可在外部窗口/屏幕上绘制高亮框、圈选、箭头与短标签提示（点击穿透，新回合或取消自动清除）；② 用户 → 模型：用户点悬浮条画笔钮或自定义快捷键（遵循 ADR-0031，不硬抢 macOS `⌥D` 与全局 `Esc`）在外部软件画面圈点，结合语音或提交动作将「当前画面 + 墨迹叠加快照」附入本轮上下文并在提交后自动清屏。
   - 跨平台统一采用 Electron 无框透明 `BrowserWindow` + `setIgnoreMouseEvents` + Canvas2D 实现，不额外引入 macOS Swift/Metal 独立编译链或新增 Windows SignPath 核心 PE 签名负担。

5. **顶栏槽位收口（ADR-0029）与按需无焦点悬浮字幕条**：
   - 主窗口严守 ADR-0029 顶栏右侧槽位预算，不并排堆叠多个独立状态胶囊；将**实时语音监听**、**桌面时间轴记忆**录制态与**受控桌面操控**活跃应用及待审批数统一聚合进顶栏既有活动胶囊与紧邻的单一紧凑感知入口（提供一键暂停全部感知与操控）。
   - 仅当**实时语音监听**开启且主窗口失焦时，弹出置顶不抢焦点的轻量悬浮字幕条（展示实时流式字幕、绑定目标/画布预测动作、`1.2 s` 取消或切换钮、画笔入口与静音钮）；仅开启**桌面时间轴记忆**未开语音时不弹悬浮窗，仅在系统菜单栏/托盘图标与主窗口入口明确标示录制态。

6. **双平台交付节奏（ADR-0007）**：
   - 协议契约、状态模型与抽象接口严格按 `darwin-arm64` + `win32-x64` 双平台对等设计；允许在实验开关下由 macOS 先行跑通端到端验证，待 Windows 端同规格补齐（含 `sherpa-onnx-win-x64`、`dsh-cua-windows` SignPath 签名预算内校验与 WinRT OCR）并验收通过后，再摘除实验标签转正。

## Considered Options

- **整包内嵌 MiniSkydive 运行时或直接复制其 `plugin/skydive-computer-use` MCP 插件**：MiniSkydive 并非基于 `dsh` 构建，整包内嵌会叠加双 Python（3.13 + 3.12）、双 ONNX/sherpa-onnx 与并行调模循环（`.app` 净增 `~450–600 MB`），而其 MCP 插件仅暴露 4 个物理鼠键操控工具，缺失流式语音与记忆检索且违背 `blockSystemInput: true`。
- **画布语音路由限定为只读与创作白名单、破坏性操作强制弹窗确认**：虽能进一步降低语音误识别带来的误删风险，但会打断全画布语音操控的连贯闭环；选择以 `1.2 s` 可视化倒计时预览目标**节点语义标题**与动作、辅以既有画布撤销能力承担纠偏成本。
- **在 macOS 单独维护原生 Swift/Metal 屏幕标注叠层**：笔迹帧率略高，但引入双套叠层代码、Swift 构建链与独立签名维护面；Electron 透明穿透窗以单套代码满足双平台科研圈图与视觉指路需求。
- **同期将全双工 TTS 语音播报列为必做**：会同步引入跨平台声学回声消除（防止播报反触发自我打断）的高复杂度问题；先落纯视觉字幕与流式打断闭环，保留 `dsh-text-to-speech` 接缝可显著降低首期风险。

## Consequences

- **术语与文档**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 已同步新增**实时语音监听**、**受控桌面操控**、**桌面时间轴记忆**、**屏幕标注层**与**便签**词条，并更新**快决策引擎**定义。
- **运行态与权限改造**：需立即在 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs` 收口 `ui-cua` 默认关闭与 `blockSystemInput: true` 硬锁；开启语音阶段需将 `apps/desktop/src/main.mjs` 的 `setPermissionRequestHandler` 升级为仅放行主窗口 `phytory-app://app` 音频权限白名单，并在 `packaging/macos/entitlements.mac.plist` 与 `scripts/package_desktop.mjs` 补齐 `com.apple.security.device.audio-input` 及 `NSMicrophoneUsageDescription`。
- **风险与防线**：画布语音允许完整命令集经 `1.2 s` 倒计时自动执行，因此实现阶段必须确保所有语音触发的画布结构修改都走 [ADR-0027](./0027-guarded-canvas-graph-transaction-seam.md) 可撤销事务接缝，并确保倒计时条清晰展示目标节点语义标题与高影响动作警示样式。
