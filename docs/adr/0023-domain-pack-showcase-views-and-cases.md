---
status: accepted
---

# 全禾络三主题体系、领域包全景展示视图与演示案例覆写

本决策延续 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md)（MIT 底座领域中立）、[ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md)（**工作区报表台**）、[ADR-0020](./0020-linked-report-stage-analysis-index-and-view-replay.md)（**视角回放**与只读回传）及 [ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md)（**受控资产路由**与**演示态**），明确 Phytory（禾络）全域统一的**工作台主题**体系，以及**领域包**如何在不破坏底座通用性与沙箱边界的前提下，交付高密度单屏**领域全景视图**、可交互**领域演示案例**并与宿主主题实时联动。

1. **单面板双态复用而非复制独立大屏面板**：已有交互工作台（尤其含 3D WebGL 渲染）的**领域包**应在既有隔离面板内提供「工作台 ↔ 全景视图」顶层模式切换，共用同一离线静态包、同一 WebGL 上下文与同一数据集绑定；同时挂接 `reportPresets`（配合宿主**演示态**全幅展示）与顶层 `扩展面板`（`ledgerRoutes`），保留 Agent **舞台动作**联动、**舞台上下文**回传与画布**视角回放**。此举避免跨面板复制静态依赖或在同一页面并发多 WebGL 上下文导致显存耗尽。
2. **全禾络统一三主题体系与宿主-沙箱实时同步**：Phytory MIT 底座与全部外部**领域包**统一采用 `.stitch/DESIGN.md` 定义的三套**工作台主题**——`archival-light`（档案浅屏，全局默认）、`precision-dark`（精密暗屏）与 `command-dark`（指挥暗屏）。主题偏好存于工作台本地存储（`thoughtdag.workbench.theme`），同步驱动外层 `dsh` 左侧导航与弹窗、Shadow DOM 工作台主体（画布、会话、报表台、设置）及 Electron 启动/恢复壳页（响应 `prefers-color-scheme`），并由 `IsolatedDomainPanel` 在初始化握手（`phytory:panel-init`）与全局切换时（`phytory:theme-changed`）经只读 `postMessage` 透传至 `<iframe sandbox="allow-scripts">` 隔离面板（零重载、不销毁 WebGL 上下文）。各领域包面板默认跟随宿主当前主题，同时允许用户在面板内临时局部覆写或由工作区 `.phytory/scenes/*.json` 及只读**舞台动作**携带可选 `theme` 字段随场景恢复；当宿主再次触发全局切换时，面板自动回归与宿主同步。隔离面板内二维图表与矢量地图优先使用零外部依赖的原生 SVG/Canvas 模块（复用既有离线 WebGL 引擎），禁止外链 CDN 与超重第三方图表库膨胀 `.phytorypack` 体积。
3. **双层领域演示案例契约（内置即看 + 工作区真数据覆写）**：每个**领域包**可在隔离面板内预置 2–3 套真实学科数值的只读**领域演示案例**，确保空白工作区或首次导入即可完整体验，严禁以空白占位框面对用户；同时在领域包仓库提供配套可复现示例工作区夹具（含 `.phytory/scenes/*.json` 及结构化数据），当用户工作区存在受控场景文件或 Agent 发出**舞台动作**时，隔离面板通过 ADR-0022 **受控资产路由**只读加载真实工作区产物并无缝覆写内置案例。涉及隐私或高敏感场景的领域包仍须严守单案例工作区隔离与本地脱敏红线，禁止在全景视图中跨案例聚合未脱敏敏感数据。

## Considered Options

- **仅在领域包隔离面板内部支持暗色主题，底座工作台保持浅色固定**：虽改动范围更小，但在工作台与扩展面板并置时会出现亮色侧边栏与暗色主屏的明显割裂感，且画布/会话长时夜间研究缺乏统一护眼暗屏。
- **为每个领域包新增完全独立的第二隔离面板专做大屏**：虽免于改动原面板布局，但会复制离线脚本/3D 资产、割裂工作台与大屏之间的实时交互状态，并在切换时销毁重建 WebGL 上下文。
- **随每个领域包内嵌通用重型图表库（如 UMD 整包图表引擎与大体积地理包）**：虽减少少量手写绘图代码，但单包体积膨胀超 1 MB 且引入多包重复打包与主题适配维护成本。

## Consequences

- **术语与设计规范同步**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 已沉淀**工作台主题**、**领域全景视图**与**领域演示案例**三项领域中立术语；[.stitch/DESIGN.md](../../.stitch/DESIGN.md) 已扩展为三主题语义色板矩阵；各学科具体词汇严格沉淀在各自领域包的 `docs/GLOSSARY.md`。
- **MIT 底座与领域包边界**：底座仅提供领域中立的三主题令牌体系、只读主题广播协议（`phytory:panel-init` / `phytory:theme-changed`）与全幅隔离容器承载（须持续通过 `scripts/check_base_compliance.mjs` 与 `scripts/check_design_tokens.mjs`），所有学科案例数据、领域面板视觉定制、自定义 SVG/Canvas 图表与示例工作区夹具全部归属各自外部领域包仓库。
