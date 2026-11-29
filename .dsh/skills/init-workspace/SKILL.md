---
name: init-workspace
description: 绑定本地工作区并初始化 .phytory/ 两层真源目录与 .gitignore。Bind a local workspace directory and initialize the .phytory/ Markdown truth store and runtime isolation.
disable-model-invocation: true
---

# /init-workspace

用于在当前本地工作区目录下初始化 Phytory 的结构化工作项真源层与本机运行时层。

## 执行边界

1. **保留根目录既有约定**：根目录继续保留 `GLOSSARY.md` 与 `docs/adr/`，不移动也不覆盖已有内容。
2. **创建 `.phytory/` 两层目录**：
   - 真源层：`.phytory/work/{efforts,specs,triage,diagnostics}/`、`.phytory/out-of-scope/`、`.phytory/wiki/`、`.phytory/artifacts/{deliveries,audits,retros,learning,questionnaires,wizards,handoffs,loops,factories,packs}/`、`.phytory/checks/`。
   - 本机运行时层：`.phytory/runtime/{runs,locks,handoffs,wizards,audits,writing}/` 与可随时删掉重建的 `.phytory/runtime/index.sqlite`。
3. **自动隔离运行时目录**：写入 `.phytory/.gitignore` 忽略 `runtime/`，防止派生索引、沙箱运行目录和防重入执行租约进入 Git 提交。
4. **账本硬隔离**：严禁向 `/api/human-records` 或 `/api/human-decisions` 写入任何工作区初始化或工作项规划状态。

## 操作步骤

1. 确认当前画布已绑定本地工作区目录；如果尚未绑定，先引导用户选择或新建本地目录。
2. 调用宿主接口 `POST /thoughtdag/api/phytory/init` 完成原子初始化并建立初始派生索引。
3. 向用户报告初始化结果（是否 Git 仓库、根目录是否已有 `GLOSSARY.md` 和 `docs/adr/`、当前已发现的工作项与百科条目数）。
