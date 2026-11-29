---
name: to-tickets
description: 在宿主节点内联呈现编号切片草案 Quiz，经用户拍板后两阶段原子落盘为带真实阻塞边、slice_pattern 与可执行前沿的执行切片任务图 (Quiz-gated two-phase execution slice DAG).
disable-model-invocation: true
user-invocable: true
---

# `/to-tickets` — 切片草案 Quiz 拍板与两阶段任务图落盘

把已经 `locked` 的**规格（Spec）**切分成带真实阻塞边和可执行**前沿（Frontier）**的**执行切片（Execution Slice）**任务图，并投影到画布上的**规格**空间区域框。

## 会话衔接与 Quiz 拍板硬门禁

1. **上下文入口**：刚完成 `/to-spec` 且当前上下文宽裕时，优先在同一窗口继续运行 `/to-tickets`；否则新开 Fresh 会话通读完整的 `.phytory/work/specs/<feature-slug>/spec.md` 再开始切分。
2. **拍板前绝不写盘**：先在宿主节点内联呈现带编号的切片草案 Quiz，写清每张切片的标题、端到端垂直交付、前置阻塞编号以及切分模式（`slice_pattern`）。在用户显式完成 Quiz 拍板前，严禁向 `.phytory/work/specs/<feature-slug>/issues/` 写入任何文件。

## 两种切分模式

- **常规功能（`slice_pattern: vertical`）**：强制按端到端可验证的垂直切片切分，每张切片合入后都可沿着规格的**验证接缝**独立验收，不拆成无法单独验收的水平层任务。
- **宽重构（`expand → 并行批次 migrate → contract`）**：遇到跨仓改名、改列或共享契约切换时，显式按三阶段建图并在 Frontmatter 标注 `slice_pattern`：
  1. `expand`：先扩展兼容层并保持既有调用方零回归；
  2. `migrate`：阻塞于 `expand`，把各调用方拆成可并行推进的迁移批次；
  3. `contract`：阻塞于全部 `migrate`，待迁移全部结案后再移除旧兼容路径。

## 两阶段原子落盘与画布投影

1. **第一阶段（按拓扑顺序建文件）**：拍板后按拓扑顺序生成 `.phytory/work/specs/<feature-slug>/issues/01-<slug>.md` 等编号文件。全部切片强制落在执行域 `state: open`、`claimed_by: null`，严禁贴任何接诊标签（`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`）。
2. **第二阶段（写 `blocked_by` 与环检测）**：将前置关系解析为不可变短 `id` 列表，先执行全图环检测（成环立即拒绝并回滚），通过后原子写回每张切片的 `blocked_by`。
3. **画布投影与执行入口**：画布在**规格**区域框内按拓扑层从左向右自动排布切片，实时派生 `blocked` 徽章并高亮可执行**前沿**；单张切片提供 Fresh `/implement` 入口，整框提供 `/implement-spec` 入口。

## 边界约束

- 严禁向 `/api/human-records` 或 `/api/human-decisions` 写入切片或依赖图状态。
