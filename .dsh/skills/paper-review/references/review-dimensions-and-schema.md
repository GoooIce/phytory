# 只读论文审稿维度与 `paper-review/1` Schema 参考手册

本参考文件为 `/paper-review` 提供 MIT 自包含的四维审稿标准、严重度分级、分叉单视角深审要点与 `emit_paper_review` 结构化契约。

---

## 一、四维审稿核查清单

### 1. `evidence_boundary`（证据与主张边界）
- **核查重点**：
  - 每项科学结论是否锚定到具体的已校验 `Evidence record`、审计文档（`research/paper-audits/<slug>.md`）、表格或图表编号；
  - 动词是否超过证据等级（例如把 GWAS/相关性写成因果调控、把 `inconclusive` 写成确认成立、把 `not_run`/`missing` 隐式当作 0）；
  - 是否混用外部文献（`external / not_evidence`）冒充冻结科学证据，或正面引用标记为 `[RETRACTED]` / `[ABSTRACT_ONLY]` / `[UNVERIFIED]` 的条目；
  - 是否遗漏内部草稿红线标识（`非 manuscript_export · 须博士后/PI 复核`）或非主张边界表；
  - 数字、p 值、样本量、DOI、以及 `verdict` / `claim_level` / `export_tier` 是否与上游权威源一致。
- **标记规则**：涉及主张越界、缺失值误读、因果夸大或与上游审计冲突的条目，必须设 `claim_boundary_flag: true`，通常为 `major`。

### 2. `methods_stats`（方法与统计可复现）
- **核查重点**：
  - 样本量 `n`、统计检验名称、多重检验校正（如 FDR/Bonferroni）、效应量、置信区间与 p 值阈值是否完整且前后一致；
  - 数据预处理、排除标准、对照设定与随机化/重复设计是否足够支持复现；
  - 表格与图表中的数值、单位、误差棒定义（SD vs SEM vs 95% CI）是否与正文一致；
  - 是否把单次平均替代更稳健的区间或未声明基线对象。

### 3. `narrative_structure`（叙事结构与逻辑）
- **核查重点**：
  - 研究问题 → 缺口 → 方法 → 结果 → 讨论/局限 的论证链条是否连贯，是否存在跳跃或前后矛盾；
  - 摘要、引言贡献列表与正文结果是否一一对应，有无摘要承诺而正文未验证的条目；
  - Discussion 是否如实展开局限性与替代解释（Non-Claims），而非单向背书。

### 4. `prose_humanizer`（学术表达与去 AI 腔）
- **核查重点**：
  - 通用与学术 AI 痕迹：空洞拔高（*paves the way, pivotal, groundbreaking*）、AI 套词（*delve, underscore, seamless, tapestry*）、公式化开头（*In recent years...*）、连发连接词（*Moreover/Furthermore/Additionally*）、样板强调（*It is worth noting that*）；
  - 禁用标点与冗长句式：是否存在长破折号（em-dash `—`）或超过 ~30 词且叠加 3+ 从句的难读长句；
  - 引文堆砌（未解释差异的连续方括号引文）与模糊缓和词（*somewhat, relatively, fairly*）；
  - 保护合法学术表达：确认审稿建议**不会**把合理的证据谨慎措辞（*suggests / is consistent with*）误改回过度断言。

---

## 二、严重度分级（`severity`）

- `major`：证据越界、数字/DOI/审计字段矛盾、统计方法致命缺陷、核心逻辑断裂或误引撤稿文献（必须在修订节点优先处理）。
- `minor`：统计汇报细节欠缺、段落衔接不清、局部去 AI 腔或引文说明不足（建议在修订中完善）。
- `polish`：措辞精炼、长句拆分、标题/图注格式微调等文字打磨（可选采纳）。

---

## 三、分叉单视角深审指引（`sessions.fork`）

当研究者通过画布「按视角分叉深审」或显式指定单一维度调用 `/paper-review` 时：
1. 将 `review_scope` 设为该单一维度（如 `"evidence_boundary"`），所有 `items` 的 `dimension` 均应聚焦该维度；
2. 进行逐节、逐段、逐句的深粒度核查，给出精确到段落与行号范围的 `location`；
3. 审稿备忘录文件名附带维度后缀（如 `docs/drafts/<slug>-review-evidence_boundary.md`），避免覆盖默认四维备忘录。

---

## 四、`emit_paper_review` 载荷契约（`paper-review/1`）

```json
{
  "schema_version": "paper-review/1",
  "draft_path": "docs/drafts/study-draft.md",
  "audit_source_path": "research/paper-audits/study-cohort.md",
  "review_scope": "four_dimension",
  "read_only": true,
  "summary": {
    "major": 1,
    "minor": 1,
    "polish": 0
  },
  "items": [
    {
      "id": "rev-1",
      "dimension": "evidence_boundary",
      "severity": "major",
      "location": "Results §2.1, L42-48",
      "issue": "将队列关联分析（GWAS/相关性）结果表述为直接因果调控，超出上游审计 claim_level。",
      "claim_boundary_flag": true,
      "suggestion": "将动词降级为 associated with / consistent with，并注明关联审计 verdict 与未做功能验证的边界。"
    },
    {
      "id": "rev-2",
      "dimension": "prose_humanizer",
      "severity": "minor",
      "location": "Discussion §4.2, L110",
      "issue": "出现样板强调语 'It is worth noting that' 与长破折号嵌套。",
      "claim_boundary_flag": false,
      "suggestion": "删去样板强调语，将长破折号拆分为两个独立短句，保持所有统计数值与引文不变。"
    }
  ],
  "artifacts": [
    {
      "kind": "review_memo",
      "workspace_path": "docs/drafts/study-review-memo.md"
    }
  ]
}
```

### 强校验规则
- `read_only` 必须严格为 `true`，原稿文件不得有任何写入修改；
- `draft_path`、`audit_source_path` 与 `artifacts[].workspace_path` 必须为安全的工作区相对路径（无 `..`、无前导 `/`、无反斜杠）；
- `summary.major / minor / polish` 必须与 `items` 中对应 `severity` 的精确条数完全一致；
- `artifacts` 中每项 `kind` 必须为 `"review_memo"`。

---

## 五、审稿备忘录落盘模板（`review_memo`）

```markdown
> **只读审稿备忘录 · 未修改原稿**
>
> - 待审草稿：`@<draft_path>`
> - 关联审计源：`@<audit_source_path>`（若无则写「未连线」）
> - 审稿范围：`<four_dimension | 单一维度>`
> - 问题统计：Major `<N>` · Minor `<N>` · Polish `<N>`（主张边界告警 `<M>` 条）

## 逐条审稿意见

| ID | 维度 | 严重度 | 位置 | 主张边界 | 问题描述与修改建议 |
| --- | --- | --- | --- | --- | --- |
| rev-1 | evidence_boundary | major | Results §2.1, L42-48 | 是 | ... |
```
