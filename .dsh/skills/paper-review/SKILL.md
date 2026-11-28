---
name: paper-review
description: 分叉式只读论文审稿：默认单卡执行四维只读审稿（证据边界、方法统计、叙事结构、学术去 AI 腔），支持按单视角分叉深审；严禁修改原稿，落盘审稿备忘录并调用 emit_paper_review 发射 paper-review/1 审稿清单卡。Read-only four-dimension or forked single-perspective manuscript peer review.
disable-model-invocation: true
metadata:
  license: MIT
---

# 只读论文审稿与视角深审（`/paper-review`）

本技能为 MIT 自包含实现，用于在画布上对论文内部草稿执行严格只读（`read_only: true`）的结构化审稿。默认单卡覆盖四个核心维度；当研究者在抽屉点击「按视角分叉深审」（通过原生 `sessions.fork` 拉出独立分支）或在指令中指定单一维度时，聚焦该视角做深度审查，避免多视角互相污染「聪明区」。

四维审稿细则、严重度口径、审稿备忘录模板与 `paper-review/1` Schema 规范按「渐进式披露」下沉在 `references/review-dimensions-and-schema.md`，审稿前按需读取。

## 执行步骤

1. **定位待审草稿与上游审计「一手信源」**
   - 通过连线上下文或 `@path` 定位待审草稿文件（`draft_path`，必须为安全的工作区相对路径，如 `docs/drafts/study-draft.md`）。
   - 若上游连线了 `research/paper-audits/<slug>.md` 或已校验的冻结库 `Evidence record` 证据卡，一并读取并记录 `audit_source_path`，用于核对主张边界、数字、DOI 与 `verdict`/`claim_level`/`export_tier`。
   - 若未找到可读取草稿路径，发起最多 **1 轮** `ask_user_question` 确认目标草稿的相对路径，不凭空编造审稿意见。

2. **判定审稿范围（`review_scope`）**
   - **默认模式（`four_dimension`）**：在当前单卡内依次完成全部 4 个维度审查：
     1. `evidence_boundary`（证据与主张边界）
     2. `methods_stats`（方法与统计可复现）
     3. `narrative_structure`（叙事结构与逻辑）
     4. `prose_humanizer`（学术表达与去 AI 腔）
   - **分叉单视角深审模式**：当用户指定单一维度（`evidence_boundary`、`methods_stats`、`narrative_structure` 或 `prose_humanizer`）时，仅围绕该维度逐段逐行深查，并将 `review_scope` 设为对应维度值。

3. **只读逐条核查（严禁改动原草稿）**
   - 读取 `references/review-dimensions-and-schema.md`，按四维核查清单定位每项问题，逐条给出：
     - 精确 `location`（章节 / 段落 / 行号范围，如 `Results §2.1, L42-48`）；
     - 严重度 `severity`（`major` | `minor` | `polish`）；
     - 是否触发主张越界告警 `claim_boundary_flag`（布尔值）；
     - 具体可执行的中文修改建议 `suggestion`（含证据锚点或降级方向）。
   - **绝对只读红线**：审稿过程**严禁编辑、重写或覆盖**原始草稿文件（`draft_path`）。

4. **落盘审稿备忘录并调用 `emit_paper_review`**
   - 将完整审稿备忘录落盘为独立「交接产物」（例如 `docs/drafts/<slug>-review-memo.md` 或 `docs/drafts/<slug>-review-<scope>.md`），文件顶部注明 `只读审稿备忘录 · 未修改原稿`。
   - 调用 `emit_paper_review` 发射严格符合 `paper-review/1` 契约的结构化载荷：
     - `read_only` 必须严格为 `true`；
     - `summary.major` / `summary.minor` / `summary.polish` 必须与 `items` 严重度计数完全一致；
     - `artifacts` 必须包含 `{ kind: "review_memo", workspace_path }`。
   - 用简洁中文汇报：审稿范围、问题严重度分布、主张边界告警条数与审稿备忘录路径，提示研究者在右侧抽屉 `审稿清单` 分页中逐条做三态决策（`采纳 / 部分采纳+批注 / 驳回+理由`）后再向右建修订节点。

## 硬性边界

- **自动化检查 vs 人工审查**：`/paper-review` 产出结构化审稿建议供研究者逐点人工决策，**绝不直接替作者改稿**；修订由用户勾选决策后在下游独立修订节点执行，并经自动不变性核对。
- **证据与账本隔离**：**严禁调用 `submit_answer`、严禁修改原始草稿或冻结数据、严禁写入 `/api/human-records`**。
