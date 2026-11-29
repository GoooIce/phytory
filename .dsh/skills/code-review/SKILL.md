---
name: code-review
description: 作为刹车 2 的冷眼双轴复核入口，并行派发不继承实现上下文的 Standards 轴与 Spec 轴子代理并严格分栏输出，支持最多 2 轮单一 Fresh 代理自动返修与科研场景显式勾选只读 /paper-review (Fresh dual-axis code review for Brake 2).
disable-model-invocation: false
user-invocable: true
metadata:
  license: MIT
---

# `/code-review` — 刹车 2 冷眼独立双轴复核

本技能承担**三道刹车（Three Brakes）**中的第二道防线：用不带实现阶段记忆的冷眼视角，对已经通过刹车 1 的改动做一次独立复核，避免实现代理自己审自己时顺着原有假设放过问题。

## 触发时机

- **单票 `/implement`**：切片通过刹车 1 后立即进入刹车 2。
- **整框 `/implement-spec`**：全部**执行切片**合入集成结果后统一运行刹车 2；如果某张高风险切片在 Frontmatter 中声明了 `require_human_gate: true`，该切片会提前停在刹车 3 等待人工检查。
- **手动复核**：用户也可以在任意阶段对当前改动主动调用 `/code-review`。

## 并行双轴与严格分栏

在工程与分析管线场景下，宿主并行派发两个不继承实现上下文的 Fresh 子代理，两轴结果必须严格分栏输出，**禁止合并，也禁止重排顺序**：

1. **左栏 · Standards 轴**：只对照项目 `CODING_STANDARDS.md`、架构边界与代码坏味道检查实现质量，不替 Spec 轴下结论。
2. **右栏 · Spec 轴**：只对照冻结的 `spec.md`、**验证接缝（Verification Seam）**与切片验收契约检查行为一致性，逐项核对有没有漏做或偏离目标。

每条发现写清严重度（`blocking` / `warning` / `note`）、文件位置、具体问题以及可执行的修改方向，不写空泛的评价。

## 科研场景可选只读 `/paper-review`

当任务涉及科研分析或论文撰稿时，刹车 2 支持切换或叠加只读 `/paper-review`。因为 `/paper-review` 属于 `user-only`（仅人工触发）科研专项技能，系统默认保持关闭，只有在界面由用户显式勾选后才会运行；运行全程严格只读，绝不直接改写论文草稿或原始数据。

## 单一 Fresh 修复代理与 2 轮熔断

- 如果 Standards 轴或 Spec 轴发现 `blocking` 级问题，系统只派发**一个** Fresh 修复代理集中返修，再重新跑冷眼双轴复核。
- 自动返修硬上限为 `2` 轮。第 `2` 轮复核仍存在阻塞问题时，立刻触发熔断，工作项停在「待人工介入」态（`pauseReason: retry_fuse`），并在卡片上完整保留两轴复核报告，由人类检查修复后再恢复重跑。
- 两轴均无阻塞问题后，系统自动调用 `emit_delivery_brief` 生成交付证据摘要并进入刹车 3。

## 边界约束

- 复核结果只写进本地工作区运行态与交付摘要，严禁写入**人工署名账本**和**假设裁定账本**。
