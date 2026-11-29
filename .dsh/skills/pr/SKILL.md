---
name: pr
description: 生成经 Zod 校验的 delivery-brief/1 交互式 Show-Me 交付证据摘要，原子落盘 .phytory/artifacts/deliveries/<slug>.md，通过无头 CopilotSurface 渲染三态视图并承接刹车 3 人类签收 (Interactive Show-Me PR & delivery brief for Brake 3 sign-off).
disable-model-invocation: false
user-invocable: true
metadata:
  license: MIT
---

# `/pr` — 交互式交付证据摘要（Show-Me）与刹车 3 签收

本技能把**交付证据摘要（PR / Delivery Brief）**做成同时服务代码工程与科研证据交付的审阅入口。刹车 1 与刹车 2 都通过后，系统在进入刹车 3 时会自动调用 `emit_delivery_brief`；用户也可以随时手动运行 `/pr` 刷新当前交付摘要。

## 真源落盘与无头视图

- **真源层**：调用 `emit_delivery_brief` 产出经严格校验的 `delivery-brief/1` 结构化载荷，由宿主原子写入 `.phytory/artifacts/deliveries/<slug>.md`。Frontmatter 记录门类型、影响半径摘要、证据指针与签收状态；正文是可直接 diff、也可一键复制成外部 GitHub PR 正文的 Show-Me Markdown。
- **视图层**：界面复用仓内现有的无头 `WorkbenchCopilotProvider` 和 `<CopilotSurface>`（不连接外部 CopilotKit Runtime），在画布卡片紧凑态、右侧抽屉精读态和钉到画布展开态渲染交互式视图。一旦载荷不符合 `delivery-brief/1` 契约，界面立刻 fail-closed 降级展示原始 Markdown，绝不空白或静默吞错。

## Show-Me 双栖内容结构

每份交付摘要都完整交代三块信息，让签收人不用翻查长日志就能做判断：

1. **Summary**：从文件树、调用树、组件树、Mermaid 图、核心 diff、关键伪代码里只选最精简、最能说明结构变化的一种视图，并给出要点。
2. **Evidence**：明确区分 S 级证据（前后截图或真实浏览器交互实测）与 A 级证据（确定性测试与脚本输出）。科研场景补充前后图表对比、指标变动表，以及指向冻结 `EvidenceRecord` 和 `analysis-chart/1` 的只读跳转指针（`read_only: true`）。缺少某级证据时显式说明，不凭空补造数字。
3. **Merge Danger**：标明本次变更属于单向门（`one-way`）还是双向门（`two-way`）、回退方案以及影响半径（Blast Radius）——工程场景列出受影响的消费方模块，科研场景列出下游论文主张、图表与分析脚本。

## 刹车 3 人类签收与清理边界

人类在刹车 3 核对完毕并点击签收后，切片与对应**规格**正式结案，宿主自动清理临时 `git worktree` 和 `.phytory/runtime/runs/` 运行目录：

- **Git 仓库**：默认**不**自动改写用户的基础分支。交付卡明确提供两个选择——「合并至基础分支」（必定先弹出原生 `<dialog>` **边界确认**后再执行合并）或「保留集成分支并复制 PR 正文」。
- **非 Git 科研工作区**：签收结案并清理运行期临时沙箱目录，保留正式产出与交付摘要。
- **账本隔离**：交付摘要与签收记录严禁写入**人工署名账本**和**假设裁定账本**。
