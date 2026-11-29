# 纯净 Markdown 落盘与写前 `etag` 保护参考

本手册适用于写作三部曲（`writing-fragments`、`writing-beats`、`writing-shape`）。

## 1. 目录与文件边界

- **用户内容目录（真源正文）**：默认落在 `docs/writing/<slug>/fragments.md` 与 `docs/writing/<slug>/draft.md`；首轮允许用户改为其他用户目录，但必须以 `.md` 结尾且位于 `.phytory/` 之外。
- **严禁路径**：任何 `.phytory/work/`、`.phytory/runtime/` 或越界相对路径（`..`）都会被宿主写门面直接拒绝。
- **运行态旁路**：碎片计数、`leading word`、已收集思维节点 ID、**概念接地**台账（`Prerequisites` 与 `Introduced`）以及候选节拍状态，全部保存在 `.phytory/runtime/writing/<slug>.json`。清空运行态目录不会损坏用户的正文 Markdown。

## 2. 纯净 Markdown 规则

- 文件顶部不写强制 YAML Frontmatter（禁止 `---\n...\n---`）。
- 不插入自动 TOC 标记（例如 `<!-- toc -->`、`[[_TOC_]]` 或自动生成的 `## Table of Contents`）。
- 段落之间用单个空行分隔，保持在任意外部 Markdown 编辑器里打开就能直接精修。

## 3. 写前重读与外部手改保护

1. 客户端每次发起追加（`append`）或目标段落原地替换（`replace_paragraph`）时，必须携带上次读到的 SHA-256 `etag`。
2. 宿主写门面加单文件串行锁，先重新读取磁盘全文并计算当前 `diskEtag`。
3. 若 `expectedEtag !== diskEtag`，宿主返回 `409 WRITING_ETAG_CONFLICT` 以及最新磁盘内容，不改动磁盘上的任何字节。
4. 界面弹出非静默冲突提示，允许用户选择「采用磁盘最新（保留手改）」或「基于最新磁盘重新追加」，绝不静默覆盖外部编辑器的手改。
