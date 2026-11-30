---
name: wait-what
description: 在当前会话原地用平实的简体中文白话讲清上下文里的生词或机制，对齐根目录 GLOSSARY.md，不新建画布节点也不修改 .phytory/ 任何文件 (Zero-side-effect plain Chinese explanation).
disable-model-invocation: true
user-invocable: true
---

# `/wait-what` — 原地白话解释

用于在不打断当前会话节奏的前提下，把对话里突然出现的术语、缩写或技术机制讲清楚。

## 两条硬约束

1. **零落盘**：不向 `.phytory/`、根目录 `GLOSSARY.md` 或任何工作区文件写入内容，只做只读查阅。
2. **零建节点**：回复直接留在当前活跃会话节点里，不新开画布节点，也不派生新分支。

## 执行步骤

1. 先确定用户想听懂的具体词条或段落；如果用户没有点名具体词，就从上一条 AI 回复里挑出最可能造成理解卡顿的 1–3 个核心概念。
2. 只读检查根目录 `GLOSSARY.md` 中是否登记了这些词条，按 `references/glossary-alignment.md` 沿用已登记术语及避免用语。
3. 用自然、平实的简体中文技术白话回答：
   - 保留必要的英文原词或代码标识符，方便对照原文。
   - 先说它在当前上下文里指什么、起什么作用，再补一句容易混淆的地方（如有 `_Avoid_` 禁用称呼，顺手提醒）。
   - 不堆背景铺垫，不借机改写代码或推进流程。
