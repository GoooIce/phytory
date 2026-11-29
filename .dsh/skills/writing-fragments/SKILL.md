---
name: writing-fragments
description: 在用户内容目录收集并整理零 YAML Frontmatter 的纯净 Markdown 写作素材，支持单节点连续收集周边思维节点、展示碎片数与 leading word，并通过写前重读与 etag 校验保留外部编辑器手改。Pure Markdown writing fragments pool with manual-edit protection.
disable-model-invocation: true
metadata:
  license: MIT
---

# 长文素材碎片整理（`/writing-fragments`）

这个技能用来把零散的想法、观察和读到的例子收进一份干净的 Markdown 素材池，服务技术博客、长文叙事或科研前期构思。整个过程锚定在单一连续会话节点里，不进入工作项阻塞依赖图。

详细的路径边界、写前 `etag` 校验流程和去冗规范写在 `references/pure-markdown-and-etag.md`，动笔写入前按需查阅。

## 执行步骤

1. **确认用户内容目录与文件路径（首轮可修改）**
   - 默认把素材池落在 `docs/writing/<slug>/fragments.md`，首轮允许作者改为任意用户内容目录（例如 `essays/<slug>/fragments.md`）。
   - 严禁把素材或成稿写进 `.phytory/work/` 或其他 `.phytory/` 内部目录；运行态统计、已收集节点指针和 `leading word` 隔离保存在 `.phytory/runtime/writing/<slug>.json`。

2. **收集周边思维节点与新碎片**
   - 作者可以直接输入零散想法，也可以一键把画布上周边**思维节点**的正文收进素材池。
   - 写入的文件保持零强制 YAML Frontmatter、零多余自动目录（TOC）的纯净 Markdown，只保留作者能随时在外部编辑器直接修改的自然段落。
   - 每次收集完成后，更新卡面展示的当前碎片数与 `leading word` 徽章，方便后续写作快速找回起笔语感。

3. **写前重读磁盘与 `etag` 保护**
   - 每次落盘都走宿主单文件串行写门面（`/thoughtdag/api/phytory/writing/*`），写入前必须重新读取磁盘并校验 `etag`。
   - 对已有文件只做末尾追加（`append`）或目标段落原地替换（`replace_paragraph`），绝不整文件覆盖。
   - 如果外部编辑器同时改动了同一份文件导致 `etag` 冲突，立即停止写入并向用户展示非静默冲突提示，完整保留作者手改。

## 硬性边界

- **不进入工作项阻塞 DAG**：素材池节点只与上游思维节点或下游 `writing-beats` / `writing-shape` 建立非阻塞引用关系。
- **与 `/paper-draft` 硬隔离**：素材池可以经单向 `fan-in` 作为背景参考连给 `/paper-draft`，但绝不能替代 `/paper-draft` 要求的冻结 `EvidenceRecord` 或 `research/paper-audits/<slug>.md` 权威证据源。
