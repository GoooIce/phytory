# 段落级成稿保护与学术门禁隔离参考

## 1. 为什么只做追加或目标段落原地替换

作者在写长文时，常常会一边在画布里推进思路，一边在外部 Markdown 编辑器里直接精修开头和过渡句。如果技能整文件覆盖写回，极容易把作者刚改好的句子静默抹掉。

因此 `writing-shape` 强制走宿主单文件串行写门面（`/thoughtdag/api/phytory/writing/write`）：
- `append`：在当前磁盘正文末尾空一行追加新段落，不改动已有正文。
- `replace_paragraph`：只替换指定 `paragraphIndex` 的段落，并校验 `expectedParagraphText` 与磁盘当前段落完全一致；一旦发现该段落已被外部编辑器修改，立即拒绝写入并抛出非静默冲突提示。

## 2. 与 `/paper-draft` 的单向背景参考隔离（ADR-0006）

- 允许的方向：写作三部曲节点 → 单向非阻塞引用边（`fan-in`）→ `/paper-draft` 节点，仅作为叙事结构与背景表述参考。
- 禁止的行为：
  - 不能把写作三部曲素材池或草稿当作学术一手证据；
  - 不能因为连了 `writing-shape` 草稿就省略 `/paper-draft` 的冻结 `EvidenceRecord` / `research/paper-audits/<slug>.md` 检查；
  - 不能省略内部草稿红线头、非主张边界表或六层去 AI 腔 `.humanized.md` 产物。
