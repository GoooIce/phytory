---
status: accepted
---

# 整体退役并移除教程导览画布（Guided Tutorial Canvas）

本决策正式退役并从 Phytory 底座整体移除教程导览画布（Guided Tutorial Canvas），废止 [ADR-0009](./0009-canvas-node-ergonomics-and-composed-views.md) 第 4 条（保留 `parity` 仅作为自动化回归测试夹具，不恢复面向用户的「试用示例画布」），并修订 [ADR-0025](./0025-shared-sidebar-workspace-scope-and-navigation.md) 第 3 条、[ADR-0027](./0027-guarded-canvas-graph-transaction-seam.md) 第 1 与第 5 条、[ADR-0029](./0029-workbench-top-bar-hierarchy-and-slot-budget.md) 第 2 与第 6 条以及 [ADR-0031](./0031-desktop-native-menu-and-command-bridge.md) 第 1、第 2 与第 4 条中涉及教程导览画布、`tutorialActive` 写锁状态与 `open-guided-tutorial` 桌面菜单命令的条款。

教程导览画布原本提供四步静态空间演示，但要求 `tutorialActive` 状态横跨工作台顶栏、空白画布浮层、设置页、Store 快照回退、`canWriteGraph` / `transactGraph` 三类写锁意图、节点能力策略、视口安全内边距、桌面端 IPC 状态同步及原生菜单动态启用与自动退出逻辑；每次演进画布节点语义、顶栏布局、双语本地化或桌面菜单桥接时均需同步维护专门的导览特例与测试矩阵，长期耦合成本远高于静态四步图谱的引导收益。我们决定按 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md) 的架构减法先例彻底移除该特性，确立以下三项边界：

1. **四个用户入口整项移除，不留占位控件或死菜单项**：
   - 移除工作台顶栏右侧 `?` 图标触发钮与导览态「退出教程」按钮（修订 ADR-0029 第 2、6 条；单 Tab 只读共享快照隐藏退化单选项分段框 `[ 画布 ⌘1 ]` 的规则保持不变）。
   - 移除空白画布引导区的「使用教程 / Guided tutorial」动作按钮（保留空白画布新建对话、新建便签、添加**引用资料**与起步工作流轮播）。
   - 移除设置页中的「打开教程导览画布」触发按钮。
   - 移除桌面端原生菜单 `帮助 → 打开教程导览画布` 菜单项及其分隔线（修订 ADR-0031 第 2 条）。

2. **状态、统一写锁与桌面 IPC 契约全链路收口**：
   - 删除静态导览图谱与步骤条实现（`guided-tutorial.ts`、`GuidedTutorialStepper`、导览专属样式与中英步骤文案），从 `WorkbenchState` 移除 `tutorialActive`、`tutorialStep`、`tutorialReturnSnapshot`、`openGuidedTutorial`、`setTutorialStep` 与 `exitGuidedTutorial`。
   - 从统一写锁谓词 `canWriteGraph`（修订 ADR-0027 第 1、5 条）、`NodeActionPolicyContext`、径向轮盘门禁、会话只读意图门禁、工作区绑定协调器及标题/卡面交互编排器中移除 `tutorialActive`（及 `'tutorial-active'` 拒绝原因）与对应写锁测试维度。
   - 从 `@phytory/workbench-protocols` 桌面菜单 IPC 契约与 `preload.cjs`、`desktop-menu-controller.ts` 中移除 `open-guided-tutorial` 命令与 `tutorialActive` 字段（修订 ADR-0031 第 1、4 条：`DesktopMenuCommandId` 收敛为 14 项白名单命令，`DesktopMenuState` 收敛为 8 字段只读快照，移除真只读快照与导览只读态的双轨分叉及菜单触发自动退出导览的回退分支）。

3. **保留非教程只读态与自动化测试夹具**：
   - 共享快照与只读语料的 `readOnly`、**画布模式**下的**画布只读展示**（`recordPresentation`）以及**工作区报表台**的**演示态**（Stage `Presentation Mode`，[ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md)）保持不变。
   - `corpus.ts` 中的 `parity` 等非教程语料继续仅作为自动化回归测试夹具保留，不向用户界面暴露入口。

## Considered Options

- **保留顶栏 `?`、空白画布按钮与桌面帮助菜单槽位，改为跳转静态快捷键或外部文档**：在尚无独立离线帮助中心前保留空壳入口会制造预期落差与额外维护分支；空白画布起步工作流轮播与界面内快捷键提示已覆盖高频上手路径，直接移除槽位可同时释放顶栏与空白画布操作区密度预算。
- **仅隐藏四个前端/菜单入口，在 Store、`canWriteGraph` 与桌面 IPC 契约中保留 `tutorialActive` 兼容字段**：死状态保留在核心写锁与跨进程严格契约中仍会迫使后续功能与测试矩阵继续为空分支买单，违背架构减法消除跨层耦合的初衷。

## Consequences

- **前端画布、顶栏与桌面菜单（`workbench/src/`、`workbench/dsh/`、`packages/workbench-protocols/`、`apps/desktop/`）**：删除导览图谱、步骤条组件、顶栏/空白画布/设置页/原生帮助菜单四处入口、`tutorialActive` Store 与写锁分支，以及桌面 IPC 中的 `tutorialActive` / `open-guided-tutorial`；重新构建 `workbench/dsh/client.js` 并同步清理导览单测与写锁矩阵维度。
- **领域术语同步**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 移除已退役的「教程导览画布（Guided Tutorial Canvas）」词条。
