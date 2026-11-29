---
name: writing-beats
description: 依据概念接地约束推进长文节拍，每轮把 2–3 个前置概念已确立的候选节拍投影成临时候选分支卡，用户选定后经 etag 校验追加到纯净 Markdown 并收束主线，未选分支灰化折叠。Concept-grounded writing beats with 2-3 reachable candidate branches.
disable-model-invocation: true
metadata:
  license: MIT
---

# 概念接地与节拍编排（`/writing-beats`）

这个技能用来把素材池里的零散内容编排成读者能一路跟上的论述顺序。它通过只读引用边连向 `writing-fragments` 素材池，不进入工作项阻塞依赖图。

关于**概念接地（Concept Grounding）**的可达性校验与候选分支收束细节，见 `references/concept-grounding-and-beats.md`。

## 执行步骤

1. **检查只读素材池与概念接地台账**
   - 读取 `.phytory/runtime/writing/<slug>.json` 中保存的**概念接地**台账（`Prerequisites` 读者已知前提 + `Introduced` 前文已引入概念），并在卡面轻栏直接展示。
   - 确认目标成稿路径（默认 `docs/writing/<slug>/draft.md`，首轮可由用户修改，严禁落入 `.phytory/work/`）。

2. **每轮生成 2–3 个概念可达的候选节拍分支**
   - 每个候选节拍必须声明 `requiredConcepts`、`introducesConcepts`、`unlocksDirections` 以及一段可直接追加的纯净 Markdown 正文。
   - **前置可达硬约束**：候选节拍引用的每一个 `requiredConcepts` 都必须已经出现在 `Prerequisites ∪ Introduced` 中；跳步引用未接地概念的候选分支会被直接拦截。
   - 每轮只在画布上把这 2–3 个候选节拍投影成临时候选分支卡，标明它将新建立哪些概念、解锁什么后续方向，绝不按段落把画布炸成碎片节点。

3. **用户选定、写前重读落盘与主线收束**
   - 用户选定其中一个候选节拍后，宿主写门面先重读目标 `.md` 文件并校验 `etag`，仅做末尾追加落盘，同时把新确立的概念并入 `Introduced`。
   - 选定后画布立即收束回 `writing-beats` 主线节点，其余未选分支自动灰化并折叠保留，避免画面越写越乱。
   - 若外部编辑器刚改动了目标文件导致 `etag` 冲突，立即弹出非静默提示保护作者手改。

## 硬性边界

- **纯净 Markdown**：落盘文稿零 YAML Frontmatter、零多余 TOC，概念台账和候选状态只放在 `.phytory/runtime/writing/`。
- **与 `/paper-draft` 硬隔离**：节拍草稿只能经单向非阻塞 `fan-in` 作为背景参考喂给 `/paper-draft`，不能替代权威证据源或绕过学术门禁。
