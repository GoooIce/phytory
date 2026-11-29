---
name: paper-draft
description: 基于权威证据的论文起草与去 AI 腔：通过画布多源 fan-in 汇聚已校验 Evidence record 或论文审计文档起草内部稿，无权威审计源自动拦截 claim 敏感写作；内置 MIT 六层学术润色 pass 并产出带内部草稿标识的 .md 与 .humanized.md。Evidence-bound academic manuscript drafting and MIT academic humanizer pass.
disable-model-invocation: true
metadata:
  license: MIT
---

# 论文起草与去 AI 腔（`/paper-draft`）

本技能为 MIT 自包含实现，利用画布多源汇聚（`fan-in`）把上游已校验的科学「一手信源」、文献综述与期刊图表编排为结构清晰的内部稿件，并在同节点内完成六层学术去 AI 腔复核，不依赖外部写作套件。

详细的 claim 边界核查表、非主张表模板与六层学术去 AI 腔规则按「渐进式披露」下沉在 `references/claim-boundary-and-humanizer.md`，起草前必须按需读取。

## 执行步骤

1. **硬性 Claim 边界门禁（必须最先执行）**
   - 检查画布通过 **Context edge**（`fan-in`）连线传入的上游节点与「上下文指针」（`@path`）：
     - 若本次请求涉及 **claim 敏感章节**（摘要结论、Results、Discussion 机制/因果推论、主要发现总结），**必须至少连线以下权威证据源之一**：
       1. 已校验的冻结库 **Evidence record** 卡片（来自已启用的领域证据预设）；或
       2. 工作区 `research/paper-audits/<slug>.md` 论文审计文档。
     - **零权威源即刻拦截**：若未连线任何上述权威证据源，**立即停止起草**，明确列出缺失项，并引导研究者先在画布运行领域证据检索或完成论文审计后再重新连线发起 `/paper-draft`；**严禁凭模型记忆或外部摘要编造科学发现、统计数值或实验结论**。
     - **写作三部曲单向 `fan-in` 隔离（ADR-0006）**：上游连入的 `writing-fragments` / `writing-beats` / `writing-shape` 素材或草稿**仅作背景叙事参考**，绝不计作权威证据源，也绝不豁免非主张边界表、内部草稿红线头与六层去 AI 腔（`.humanized.md`）门禁。
   - 核对连线的外部文献风险标签：`[RETRACTED]` 严禁作正面支持引文；`[ABSTRACT_ONLY]` 仅限背景主题综述，不得引用实验细节或具体数值；`[UNVERIFIED]` 禁止直接引用。

2. **确认目标章节与语言（最多 1 轮澄清）**
   - 若用户未指明起草范围（如 Abstract / Introduction / Results / Discussion / Methods）、目标期刊风格或正文语言，同节点内最多发起 **1 轮**带推荐默认项的 `ask_user_question`（默认：目标稿件正文为英文，可选中文；过程汇报、非主张表与审稿提示默认中文），保护主对话「聪明区」。

3. **读取参考规范并起草内部初稿（`.md`）**
   - 读取 `references/claim-boundary-and-humanizer.md`，严格遵守「每项科学主张锚定一手数字、图表或引文，动词强度不得超过证据等级」纪律。
   - 在 `docs/`（推荐 `docs/drafts/<slug>.md`）落盘内部初稿，文件顶部**必须**写入显式红线声明头：
     `> **内部草稿 · 非 manuscript_export · 对外使用前须真实博士后/课题负责人（PI）复核**`
   - 同步附带中文「非主张边界表（Non-Claims Table）」，逐条列出上游审计中标为 `inconclusive` / `not_run` / 排除范围的边界，防止后续审稿或润色越界。

4. **执行 MIT 六层去 AI 腔复核（`.humanized.md`）**
   - 按 `references/claim-boundary-and-humanizer.md` 中的 Layer 1–6 执行审计与改写（去除通用与学术 AI 痕迹、保留合规学术谨慎措辞与被动语态、收紧主张-证据动词、匹配期刊语域）。
   - 将润色后版本另存为 `docs/drafts/<slug>.humanized.md`（保留相同的顶部内部草稿红线头），不覆盖原始初稿，方便研究者与 `/paper-review` 逐句对照。

5. **自动化检查 vs 人工审查交接**
   - 落盘后自检初稿与 `.humanized.md` 之间所有数字、样本量、p 值、DOI 以及关联审计的 `verdict`、`claim_level`、`export_tier` 是否完全一致；若有偏差立即修正。
   - 用简洁中文汇报：引用的上游权威证据源、落盘的「交接产物」路径（`.md` 与 `.humanized.md`）、去 AI 腔改写要点、非主张边界表摘要，并建议向右新建 `/paper-review` 节点进入只读审稿闭环。

## 硬性边界

- **严禁越权写入**：绝不调用 `submit_answer`，绝不写入冻结数据集或 `/api/human-records`，绝不擅自声称 `manuscript_export` 或绕过博士后/PI 对外发表前人工复核。
- **事实零篡改**：起草与去 AI 腔过程中严禁修改、删减或臆造任何原始数字、统计量、DOI、引文键，以及 `verdict`、`claim_level`、`export_tier` 字段。
