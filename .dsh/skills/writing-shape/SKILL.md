---
name: writing-shape
description: 按概念接地顺序对纯净 Markdown 长文做段落级成稿与润色，每次写入前经宿主写门面重读磁盘并校验 etag，仅执行追加或目标段落原地替换，完整保留作者在外部编辑器里的手改。Shape pure Markdown drafts via targeted paragraph edits preserving external manual edits.
disable-model-invocation: true
metadata:
  license: MIT
---

# 长文成稿与润色（`/writing-shape`）

这个技能把已经理顺的素材与节拍塑形成自然、通顺、易读的长文。它通过只读引用边连向 `writing-fragments` 素材池，卡面内联展示当前**概念接地**台账（`Prerequisites` + `Introduced`），且不进入工作项阻塞依赖图。

关于段落级原地替换和冲突处理的细则，见 `references/targeted-shaping-and-isolation.md`。

## 执行步骤

1. **读取概念接地台账与最新磁盘文稿**
   - 从 `.phytory/runtime/writing/<slug>.json` 加载已接地概念，在修改段落时确保不突然引入未在前面交代过的术语或概念。
   - 确认输出路径位于用户内容目录（默认 `docs/writing/<slug>/draft.md`，首轮可改，严禁落入 `.phytory/work/`）。

2. **以追加或目标段落原地替换落盘**
   - 每次写入前都重新读取磁盘文稿并校验 `etag`。
   - 只对明确选中的段落执行原地替换（`replace_paragraph`，同时核对原段文本未在外部被改），或在文末追加新段（`append`）；绝不整文件重写，确保作者在外部 Markdown 编辑器里手改过的其他段落一字不差地保留下来。
   - 成稿继续保持零 YAML Frontmatter、零多余 TOC 的纯净 Markdown。

3. **遇到外部手改冲突时非静默交由作者决断**
   - 如果磁盘上的 `etag` 或目标段落内容与上次读取不一致，宿主立即返回 `409 WRITING_ETAG_CONFLICT` 并展示差异，让用户决定采用磁盘最新内容还是基于最新磁盘重新处理。

## 硬性边界

- **绝不稀释 `/paper-draft` 学术门禁**：`writing-shape` 产出的长文草稿只允许经单向非阻塞 `fan-in` 引用边作为背景材料提供给 `/paper-draft`。`/paper-draft` 仍严格执行冻结 `EvidenceRecord` 或 `research/paper-audits/<slug>.md` 权威证据拦截、非主张表、内部草稿红线头与 MIT 六层去 AI 腔（`.humanized.md`）门禁。
