# `/lit-review` 纯开放 API 规范、PRISMA 口径与 `literature-review/1` 契约

本文件为 `/lit-review` 的「渐进式披露」参考，仅在配置检索策略、核验撤稿状态或组装 `emit_literature_audit` 载荷时读取。

---

## 一、五个纯开放零密钥端点

`scripts/lit_search.py` 仅使用 Python 3 标准库访问以下 5 个零密钥开放端点（附礼貌 `User-Agent`，遇 HTTP 429 / 503 执行指数退避重试，耗尽后写入 `sources_unavailable` 降级）：

| 来源标识 | 端点 | 覆盖范围 | 核验要点 |
|---|---|---|---|
| `openalex` | `https://api.openalex.org/works` | 跨学科开放书目、DOI、OA 链接与倒排摘要 | 检查 `is_retracted` 布尔字段，还原 `abstract_inverted_index`。 |
| `crossref` | `https://api.crossref.org/works` | 权威 DOI 元数据与出版商更新记录 | 检查 `update-to`（`retraction` / `withdrawal` / `expression-of-concern`）及标题撤稿标记。 |
| `europe_pmc` | `https://www.ebi.ac.uk/europepmc/webservices/rest/search` | 生命科学/农学/医学文献、PMCID 与 OA 摘要 | `format=json&resultType=core`，提取 `doi`、`abstractText` 与 `pubType`。 |
| `pubmed` | `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi` + `esummary.fcgi` | NCBI 生物医学与植物生物学核心索引 | 两步检索（`retmode=json`），检查 `pubtype` 是否含 `Retracted Publication`。 |
| `arxiv` | `https://export.arxiv.org/api/query` | 计算生物学/AI/统计预印本（Atom XML） | 明确归属预印本，检查摘要/标题中的 `withdrawn` 标记。 |

> **合规补充通道（CNKI / Web of Science / Scopus）**：通过 `--local-pdfs` 接收研究者手动拖入画布的本地 PDF `@path`，记为 `source: "user_pdf_local"`、`status: "verified_fulltext"`，绝不使用浏览器登录态爬取受限数据库。

---

## 二、去重与 PRISMA 漏斗口径

1. **去重优先级**：优先按规范化 DOI（去除 `https://doi.org/` 前缀并转小写）去重；无 DOI 时按规范化标题（小写、去除标点与多余空白）去重。
2. **安全优先合并**：多源命中同一篇论文时，只要任意来源标记为撤稿（`retracted`），合并结果必须保留 `status = "retracted"` 与 `retraction_note`。
3. **PRISMA 计数**：
   - `identified`：全部开放源返回的原始记录数 + 本地 PDF 数量；
   - `deduplicated`：DOI/标题去重后的唯一条目数；
   - `screened`：应用时间窗（`--year-from` / `--year-to`）过滤后的候选条目数；
   - `included`：最终写入 `items` 的条目数。

---

## 三、四级核验状态与下游防呆标签

| `status` | 判定条件 | 下游画布约束 |
|---|---|---|
| `verified_fulltext` | 用户本地全文 PDF（`user_pdf_local`）或经人工全文核验的记录 | 可正常勾选并带入精读或写作节点。 |
| `abstract_only` | 开放 API 返回已解析 DOI/URL 与元数据/摘要，但未核验全文 | 勾选后自动附带 `[ABSTRACT_ONLY — 仅限主题综述，不得引用具体实验数值或方法细节]`。 |
| `retracted` | 命中 OpenAlex `is_retracted`、Crossref `update-to` 撤稿/关注声明或 PubMed `Retracted Publication` | 默认不勾选；强选需二次确认并强制附带 `[RETRACTED — 禁止作为正面支持引文]`。 |
| `unverified` | 缺少可验证 DOI/URL 且无本地全文，或来源信息不完整 | 禁止直通 `/paper-draft`，仅允许派生补核验分支。 |

---

## 四、`literature-review/1` 结构化载荷契约

`scripts/lit_search.py` 标准输出与 `emit_literature_audit` 载荷共用以下结构：

```json
{
  "schema_version": "literature-review/1",
  "topic": "研究主题",
  "query_summary": "检索式与时间窗摘要",
  "sources_queried": ["openalex", "crossref", "europe_pmc", "pubmed", "arxiv"],
  "sources_unavailable": [
    { "source": "crossref", "reason": "not_available: HTTP 429 rate limited after retries" }
  ],
  "prisma": { "identified": 20, "deduplicated": 14, "screened": 12, "included": 12 },
  "items": [
    {
      "id": "lit-1",
      "title": "Paper title",
      "authors": ["First Author", "Second Author"],
      "year": 2024,
      "venue": "Nature Plants",
      "doi": "10.1038/...",
      "url": "https://doi.org/10.1038/...",
      "source": "openalex",
      "status": "abstract_only",
      "abstract_snippet": "Short abstract excerpt..."
    }
  ],
  "artifacts": [
    { "kind": "markdown", "workspace_path": "research/literature-reviews/<slug>/review.md" },
    { "kind": "bibtex", "workspace_path": "research/literature-reviews/<slug>/references.bib" },
    { "kind": "json", "workspace_path": "research/literature-reviews/<slug>/citations.json" }
  ],
  "provenance": {
    "evidence_boundary": "external_not_evidence",
    "fetched_at": "2026-11-27T00:00:00Z",
    "script_ref": ".dsh/skills/lit-review/scripts/lit_search.py"
  }
}
```
