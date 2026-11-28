---
name: lit-review
description: 开放文献检索与引文审计：仅用零密钥开放 API 与 Python 标准库脚本检索去重并核验撤稿，合规融合画布本地 PDF（@path），输出 external/not_evidence 综述文件与 literature-review/1 审计卡。Open-API literature review, PRISMA screening, and retraction audit.
disable-model-invocation: true
metadata:
  license: MIT
---

# 文献检索与引文审计（`/lit-review`）

面向画布的有边界文献综述与引文核验技能。通过零依赖 Python 标准库脚本查询纯开放零密钥数据库，并合规整合研究者手动拖入画布的本地 PDF（`@path`），把「一手信源」与撤稿风险显式交给研究者审查。

详细 API 端点、分级状态语义与 Schema 规范见 `references/open-apis-and-audit-schema.md`。

## 执行步骤

1. **检查边界参数（最多 1 轮澄清）**
   - 检查连线材料（研究问题、PDF 材料卡或摘录）与用户输入是否已明确：① 时间窗（如近 5 年）、② 主题/物种范围、③ 纳入与排除口径。
   - 若缺失关键边界，同节点内最多发起 **1 轮**带推荐默认项的 `ask_user_question`；确认后立即在同一卡片内完成检索、落盘与发射，避免拉长多轮对话挤占「聪明区」。

2. **运行零依赖检索脚本（`scripts/lit_search.py`）**
   - 仅使用项目 Python 运行 `scripts/lit_search.py`（仅依赖 Python 3 标准库，零外部包，零付费 API Key），默认查询 5 个纯开放端点：`openalex`、`crossref`、`europe_pmc`、`pubmed`、`arxiv`。
   - 若画布通过 `@path` 连线了用户从 CNKI、Web of Science 等订阅库手动下载的本地 PDF，将路径经 `--local-pdfs` 传入脚本，脚本会将其标为 `source: "user_pdf_local"`、`status: "verified_fulltext"` 并保留 `local_pdf_path`。
   - 指定 `--out-dir research/literature-reviews/<slug>` 与 `--workspace-root .`，一次产出可复用的「交接产物」：
     - `research/literature-reviews/<slug>/review.md`（顶部声明 `external / not_evidence`）
     - `research/literature-reviews/<slug>/references.bib`（顶部声明 `external / not_evidence`）
     - `research/literature-reviews/<slug>/citations.json`

3. **核对分级状态与缺口（自动化检查 vs 人工审查）**
   - 检查脚本输出的 `prisma` 漏斗计数、`sources_unavailable` 与每条引文的 `status`：
     - `verified_fulltext`：已由本地全文 PDF 核验；
     - `abstract_only`：仅检索到标题/元数据/摘要，仅限主题综述，不得引用具体实验数值或方法细节；
     - `retracted`：命撤稿或重大勘误元数据，严禁作为正面支持引文；
     - `unverified`：缺少可核验 DOI/来源记录，禁止直通写作，仅允许派生补核验分支。
   - 补充撰写中文综述正文与研究脉络分析写入 `review.md`，保留文件头 `external / not_evidence` 边界标识，并如实列出所有 `sources_unavailable` 缺口。

4. **发射结构化审计卡**
   - 调用 `emit_literature_audit`，直接传入与 `literature-review/1` 契约一致的 JSON 载荷（含 `prisma`、`items`、`sources_queried`、`sources_unavailable`、`artifacts` 与 `provenance.evidence_boundary = "external_not_evidence"`）。
   - 用简洁中文汇报：PRISMA 漏斗计数、已核实/仅摘要/撤稿/未核验数量、落盘路径芯片，以及需要人工审查的检索缺口。

## 硬性边界

- **严禁编造引文**：当任意开放源限流（HTTP 429）、断网或遇访问拦截时，按脚本输出的 `sources_unavailable`（`not_available`）诚实报告缺口；绝不凭模型记忆补写论文标题、作者、年份或 DOI。
- **不抓受限订阅库**：不通过浏览器自动化或登录态 cookies 抓取 CNKI/WOS/Scopus；订阅全文一律由研究者手动拖入画布走 `@path`。
- **证据绝对隔离**：外部文献综述永远属于 `external / not_evidence` 上下文；**严禁调用 `submit_answer`、严禁写入冻结数据集或 `/api/human-records`**。
