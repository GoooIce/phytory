---
name: domain-modeling
description: 维护根目录 GLOSSARY.md 术语表与 docs/adr/ 架构决策记录，执行术语禁用词校验、冲突硬拦截与旧 ADR 标为 superseded 的原子更新 (Domain glossary and ADR maintenance with conflict guards).
user-invocable: true
---

# `/domain-modeling` — 领域术语表与 ADR 维护规范

本技能是可组合调用（`composable`）的文档沉淀规范，负责保持根目录 `GLOSSARY.md` 和 `docs/adr/` 清晰、准确、无静默覆盖。

## 术语表（`GLOSSARY.md`）准则

- **面向领域概念，不写实现细节**：定义讲清这个词在业务或科研协作里指什么、边界在哪，不把函数名、表名或组件内部状态写进术语定义。
- **附带 `_Avoid_` 禁用词**：每条新术语必须给出 `_Avoid_` 列表，列清容易混淆的旧称、宽泛俗称或错误缩写，防止后续会话用词漂移。
- **既有术语冲突硬拦截**：新增术语可以直接原子追加；如果提案要修改 `GLOSSARY.md` 里已有术语的定义或与已有术语别名撞车，必须停下来标明既有行号与原定义，获得用户明确授权修订（`authorizeRevision: true`）后才能写回。

## 架构决策记录（`docs/adr/`）三条件

只有同时满足以下三条件时，才新建 ADR：

1. **存在真实替代方案**，而非显而易见的唯一做法；
2. **决策具有跨模块或长周期约束力**，后续改动成本高；
3. **取舍理由值得跨会话留痕**，能避免未来重复争论。

每份 ADR 采用 `docs/adr/NNNN-<slug>.md` 命名，Frontmatter 写明 `status: accepted`，正文包含结论、备选方案（`## Considered Options`）和后果（`## Consequences`）。

## ADR 冲突与取代纪律

- 与现行 `accepted` 状态 ADR 冲突时，禁止静默修改旧文件或悄悄覆盖。
- 必须先向用户标红冲突出处（旧 ADR 文件名与标题），待用户明确授权（`authorizeSupersede: true`）后，原子新建编号 ADR（Frontmatter 写 `supersedes: <旧文件>`），并同步把旧 ADR 的 Frontmatter 更新为 `status: superseded` 与 `superseded_by: <新文件>`。
- 每次落盘都经由宿主 `apply_domain_doc_update` 完成，返回可查看 diff、一键撤回与打开文件的「领域模型更新回执条」。
