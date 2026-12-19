---
status: accepted
---

# 退役双端演示态、探索舞台已保存视图/会话产物分栏与画布「更多工作区工具」杂物菜单

本决策修订 [ADR-0010](./0010-canvas-chrome-hierarchy-and-execution-channel.md) 与 [ADR-0029](./0029-workbench-top-bar-hierarchy-and-slot-budget.md)（解散画布工具栏右侧「更多工作区工具」方法论快捷拼盘并收敛为按需画布溢出菜单）、修订 [ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md)、[ADR-0020](./0020-linked-report-stage-analysis-index-and-view-replay.md)、[ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md)、[ADR-0036](./0036-retire-preset-reports.md) 与 [ADR-0037](./0037-exploration-stage-single-surface-and-fast-decision-simplification.md)（退役探索舞台顶栏三标签、「保存为工作区视图」持久化链路、跨历史会话产物回捞与系统自动进度/库探针卡，使**探索舞台**回归零 Tab 单一当前会话实时舞台）、修订 [ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md) 第 2–3 条（整体退役探索舞台**演示态**与「导出受众摘要」，收敛为单卡按需纯净全屏查看），并修订 [ADR-0027](./0027-guarded-canvas-graph-transaction-seam.md)、[ADR-0028](./0028-workspace-binding-coordinator-and-conflict-adjudication.md)、[ADR-0031](./0031-desktop-native-menu-and-command-bridge.md) 与 [ADR-0038](./0038-dsh-native-workspace-ownership-and-on-demand-phytory-init.md)（整体退役画布侧**画布只读展示** `recordPresentation`、桌面菜单演示命令及写锁分支，移除按需初始化清单中已退役的「保存为工作区视图」触发项）。

在 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md)（退役领域包与前置脱敏门禁）、[ADR-0036](./0036-retire-preset-reports.md)（退役预设报表）、[ADR-0037](./0037-exploration-stage-single-surface-and-fast-decision-simplification.md)（确立探索舞台单一活态真源并补齐普通态对话栏折叠）与 [ADR-0038](./0038-dsh-native-workspace-ownership-and-on-demand-phytory-init.md)（`.phytory/` 按需落盘）落地后，实机双镜头评审与拷问暴露出三组跨面历史残影：（1）**演示态**与已有「聚焦展开 + 收起对话栏 + 折叠侧栏」严重重叠，顶条仍挂 ADR-0022 临床免责胶囊「演示态 · 仅供展示参考」与对生成式视图几乎导不出正文的「导出受众摘要」，从网格进入按 `Esc` 退出后会滞留在聚焦视图，正文却一边以 `readOnly` 锁死交互一边保留「点击行可勾选用于追问」提示；画布侧的**画布只读展示**（`recordPresentation` / `PresentationCard`）则是仓库初版原型留下的防误触锁，平添一层写锁、术语与桌面菜单负担。（2）**探索舞台**顶栏的 `总览 / 已保存视图 / 会话产物` 是退役预设报表时的换名壳——「会话产物」既未收录于词汇表、实际跨历史会话回捞，又在保存视图后与「已保存视图」双栏重复；「已保存视图」内硬塞 0 工作项的 `workspace_progress` 裸英文空表与 `db_probe` 自动卡，且「保存为工作区视图」与「发送到画布」固化沉淀心智直接撞车。（3）在 `.phytory/` 按需落盘后，画布工具栏「更多工作区工具」对未初始化目录退化为仅 1 项「新建接诊单」，对已初始化目录则堆叠 `/triage`、`/retro`、`/wizard` 三个斜杠技能（与侧栏底部「工具与管理」撞名，且点击「人工向导」未经确认即静默向磁盘写入示例模板文件）。为此，我们确立以下四项结构边界：

1. **整体退役双端演示模式与受众导出，探索舞台收敛为单卡按需「全屏查看」**：
   - **会话模式 / 探索舞台**：彻底移除顶栏常驻「演示态」按钮、单卡与聚焦视图菜单中的「进入/退出演示态」、`StagePresentationBar`（含「演示态 · 仅供展示参考」临床免责条）、`AudienceExportDialog`（`audience-export.ts` 与「导出受众摘要」）以及画布详情抽屉/右键菜单的「视角回放并进入演示态」；不再另造通用 Markdown 导出弹窗。
   - 仅在具体单卡与聚焦视图的 `更多 ⋯` 中提供纯布局的**「全屏查看」**：进入后彻底隐藏工作台顶栏、外层左侧边栏与右侧对话栏，**保持视图内高频交互控件（排序、筛选、滑块、微应用交互）可正常操作**，隐藏面向聊天的「点击行可勾选用于追问 / 已选 N 行用于追问」提示；按 `Esc` 或点击顶部极简「退出全屏 (Esc)」后，严格恢复进入前的视图态（网格态回到网格，聚焦态回到聚焦）与原侧栏/对话栏展开态。
   - **画布模式**：整体退役早期原型遗留的**画布只读展示**（`recordPresentation`、`presentationRecordId`、`PresentationCard`、`InspectorPanel`「只读演示」按钮与 `wb-presentation-exit` 浮钮）；`canWriteGraph` 与 `node-action-policy` 移除 `recordPresentation` 写锁分支，仅保留正常的共享快照/语料 `readOnly` 与 `未分组` 只读保护。
   - **桌面原生菜单**：移除 Electron 菜单中的「进入演示态 / 退出演示态 / 画布只读展示」及 `toggle-presentation` 跨进程命令。

2. **探索舞台回归零 Tab 单一当前会话实时舞台，整体退役「保存为工作区视图」「会话产物」与自动系统卡**：
   - 移除**探索舞台**顶栏固定三分类标签（`总览 / 已保存视图 / 会话产物`），移除「会话产物」这一面向用户与协议的分类/标签措辞。
   - 整体退役「保存为工作区视图」（`.phytory/views/*.json` 读写持久化、`POST /thoughtdag/api/workbench/reports/save-view` 端点、前端保存按钮与版本历史中的已保存状态机）：**探索舞台**只服务当前激活会话的实时生成与交互（**生成式探索块**、**生成式微应用**以及从画布显式**视角回放**恢复的视图）；需要跨会话长期留存或沉淀为研究基线时，统一走唯一出口**「发送到画布」**成为**组合视图节点**。
   - 停用 `extractHistoricalSessionArtifacts` 跨工作区历史会话自动回捞——探索舞台严格绑定当前激活 `sessionId`（切回某历史会话时仅还原该会话自身的生成视图）。
   - 从 `/thoughtdag/api/workbench/reports/list` 与探索舞台默认流中彻底撤除 `workspace_progress`（「工作区工作项与交付进度」）与 `db_probe` 自动派生卡，不再以 0 工作项空表顶掉新会话的探索起手式；保留工作区显式配置 `.phytory/reports/stage.json`（可选自定义视角）、**分析索引库**、**变量字典**与 `POST /data-slice` 只读数据切片能力（无配置时零界面噪音）。

3. **解散画布工具栏「更多工作区工具」，收敛为按需「更多画布操作」并止血向导静默写盘**：
   - 从 `CanvasToolbar` 右侧 `⋯` 菜单移除 `/triage`（新建接诊单）、`/retro`（复盘提案）与 `/wizard`（人工向导）三个方法论斜杠技能快捷入口；三者统一归位对话/草稿斜杠指令与上下文入口（画布 `triage` 区域框内已自带「新建接诊单」，工作项详情抽屉按需打开**人工向导**）。
   - 画布工具栏右侧 `⋯` 统一更名为**「更多画布操作」**，且**仅在存在真实溢出或上下文项时才渲染**（窄屏 `<780px` 收拢 `整理布局 / 前沿聚光 / 来源路径`、存在 `恢复隐藏（N）` 工作项，或出现开发态本地服务重启提示），宽屏常规态零空壳菜单按钮，彻底消除与左侧栏底部「工具与管理」的撞名。
   - 修复 `PhytoryWizardDrawer` 在未传入已有向导 `slug` 且无匹配工作项向导时静默调用 `savePhytoryWizard` 向磁盘写入 `setup-external-credentials` 示例模板的越界行为：打开无匹配向导时仅展示只读空态与已有向导列表，仅在用户显式点击创建/套用预设且通过按需初始化确认后才写盘。

4. **解耦会话模式起手式写锁与清扫空工作区口径泄漏**：
   - `WorkspaceReportStage` 空态起手式按钮不再读取后台画布的 `canWriteGraph(state, 'graph-edit')` 作为 `writeBlocked`，避免后台停留在 `未分组·只读` 历史画布时误锁正常会话工作区的探索起手式。
   - 清理全部残留的退役文案（「报表 / 报表视角」「受众摘要」「演示模式」「复盘提案」），且在工作区不存在**变量字典**或**语义缺失码**定义时，**舞台上下文**输入区引用项不再默认显示「排除缺失码」。

## Considered Options

- **保留「保存为工作区视图」并将探索舞台改为「当前会话 / 已保存视图」两栏**：虽支持在会话中栏维护跨会话 BI 看板库，但与「发送到画布 → 组合视图节点 → 视角回放」主链路职责重叠，迫使用户在「存舞台」与「存画布」间反复决策，并保留 `.phytory/views/` 持久化端点、双态同步与分栏空态维护面；统一以画布作为跨会话持久容器可使探索舞台彻底零分栏。
- **仅移除探索舞台「演示态」，保留画布侧「画布只读展示（`recordPresentation`）」**：会继续在 `canWriteGraph` 写锁矩阵、Electron 桌面原生菜单、Store 与词汇表中保留一套源自仓库初版原型的孤立只读锁，难以向用户解释为什么画布有「只读展示」而探索舞台只有「全屏查看」；一并退役使双端只读与全屏心智彻底统一。
- **保留探索舞台单卡通用「导出 Markdown」弹窗**：现有 `audience-export.ts` 仅能提取旧式 `summary` 与 `table` 块，对主力 `phytory-ui` 探索块与生成式微应用几乎导出空壳；直接整体删除避免维持残缺导出通道。
- **将「更多工作区工具」更名为「工作区工作流」并统一接入按需初始化**：虽能解决 1 项退化与撞名问题，但本质上仍是把全部禾络技能里的 3 个特权挂在画布主工具栏上，缺乏高频理由且无法解释为何其余方法论技能仅走斜杠指令。

## Consequences

- **领域术语同步**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 已同步退役**演示态（Presentation Mode）**与**画布只读展示（Canvas Record Presentation）**词条，并更新**探索舞台（Exploration Stage）**定义，将「会话产物」与「已保存视图」列入 `_Avoid_`。
- **协议、宿主、桌面壳与前端减法**：
  - `packages/workbench-protocols/`、`workbench/dsh/`：移除 `workspace-views-persistence.mjs` / `POST /reports/save-view`、停用跨会话 `extractHistoricalSessionArtifacts` 与 `workspace_progress` / `db_probe` 自动卡片生成，清理 `desktop-ipc-contract` 中的 `toggle-presentation`；保留 `POST /data-slice`、**分析索引库**、**变量字典**与可选 `stage.json`。
  - `apps/desktop/src/menu.mjs`、`workbench/src/lib/desktop-menu-controller.ts`：移除演示态与画布只读展示原生菜单项及桥接命令。
  - `workbench/src/`：移除 `StagePresentationBar`、`AudienceExportDialog`、`audience-export.ts`、`PresentationCard`、`recordPresentation` 写锁分支与画布「视角回放并进入演示态」；新增探索舞台单卡纯净「全屏查看」并严格恢复退出前网格/聚焦态；移除探索舞台三标签与保存视图状态机，改为按当前 `sessionId` 驱动的零 Tab 单一舞台并解耦后台画布写锁；重构 `CanvasToolbar` 右侧 `⋯` 为按需「更多画布操作」并修复 `PhytoryWizardDrawer` 打开静默写盘。
- **立项与实施拆解**：建议收敛为 1 份统一 `Spec`（按 3 个独立垂直切片推进：切片 1 双端演示态与受众导出退役 + 探索舞台单卡纯净全屏查看；切片 2 探索舞台零 Tab 单一当前会话舞台 + 退役已保存视图/自动卡 + 修复画布写锁串扰与口径文案；切片 3 画布工具栏按需「更多画布操作」减法 + 修复向导抽屉静默写盘）。
