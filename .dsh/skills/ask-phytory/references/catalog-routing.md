# 禾络技能全量目录路由参考

本参考面向 `/ask-phytory` 纯路由器，用于快速对照职责维度、调用权维度、工作项落点与常见易混淆入口。

## 一、方法论编排技能（Methodology Skills）

| 技能 | 调用权 | 动作形态 | 适用情境 |
|---|---|---|---|
| `/init-workspace` | `user-only` | `methodology-thought` | 初始化本地 `.phytory/` 目录与忽略规则 |
| `/triage` | `user-only` | `work-item` (`triage`) | 接收外部线索、报错反馈或合作者请求，执行三分类查重与五态分诊 |
| `/grill-with-docs` | `user-only` | `work-item` (`decision`) | 单会话可收口的立题访谈，拍板即同步沉淀 `GLOSSARY.md` 与 `docs/adr/` |
| `/grill-me` | `user-only` | `methodology-thought` | 对初步想法做多轮边界压力测试，暂不落盘工作项 |
| `/wayfinder` | `user-only` | `work-item` (`effort`) | 跨多会话开放课题，需要拆调研、原型、迷雾区与超出范围边界 |
| `/to-spec` | `user-only` | `work-item` (`spec`) | 决策票结案后确认最高层验证接缝并冻结规格 |
| `/to-tickets` | `user-only` | `work-item` (`slice`) | 对冻结规格做切片草案拍板并原子落盘执行切片与依赖边 |
| `/implement` | `user-only` | `work-item` (`slice`) | 在顶层 Fresh 会话单票实现并通过三道刹车 |
| `/implement-spec` | `user-only` | `work-item` (`spec`) | 按可执行前沿在双轨隔离环境中并发推进整框规格 |
| `/diagnosing-bugs` | `user-only` | `work-item` (`diagnostic`) | 稳定复现变红、最小化、假说证伪与单变量探针排障 |
| `/retro` | `user-only` | `methodology-thought` | 阶段结束后只读回溯脱敏日志，产出可勾选规范与确定性门禁提案 |
| `/improve-codebase-architecture` | `user-only` | `methodology-thought` | 只读沙箱审计代码与分析管线结构退化，生成离线交互报告 |
| `/setup-ts-deep-modules` | `user-only` | `methodology-thought` | 仅在工作区存在 TypeScript 信号时出现，配置深模块边界校验 |
| `/teach` | `user-only` | `methodology-thought` | 建独立状态化学习工作区与离线课节，局部词表隔离于根词表 |
| `/to-questionnaire` | `user-only` | `methodology-thought` | 向外部合作者或专家导出异步发现问卷，回收后显式升格 |
| `/wizard` | `user-only` | `methodology-thought` | 密钥零经手的桌面分步交互向导与脚本模板导出 |
| `/wait-what` | `user-only` | `methodology-thought` | 原地白话讲清生词或机制，零落盘、不建节点 |
| `/handoff` | `user-only` | `methodology-thought` | 生成脱敏交接信封（含跨工具便携交接），拉起 Fresh 会话或导出 |
| `/chief-of-staff` | `user-only` | `methodology-thought` | 基于工作区百科统筹长周期课题与只读巡检简报 |
| `/writing-fragments` / `/writing-beats` / `/writing-shape` | `user-only` | `methodology-thought` | 在用户内容目录产出纯净 Markdown 长文，与 `/paper-draft` 硬隔离 |
| `/loop-me` | `user-only` | `methodology-thought` | 只读周期循环巡检，仅推送决策简报 |
| `/software-factory` | `user-only` | `methodology-thought` | 建模含三道刹车与分级激活门禁的自动化工厂蓝图 |

可组合内核（供上游编排技能按需调用，用户也可直接触发）：`/grilling`、`/domain-modeling`、`/research`、`/prototype`、`/tdd`、`/code-review`、`/pr`、`/codebase-design`、`/writing-for-agents`。

## 二、科研专项技能（Research Action Skills）

点击以下入口默认在右侧派生预填思维节点（`actionKind: "research-thought"`），不污染工作项依赖图：

| 技能 | 调用权 | 适用情境 |
|---|---|---|
| `/lit-review` | `user-only` | 开放文献检索、去重筛选与撤稿核验审计 |
| `/flint-charts` | `composable` | 探索性与统计图表分析（带数据哈希溯源） |
| `/paper-plot` | `user-only` | 符合期刊规格的出版级矢量图排版 |
| `/paper-draft` | `user-only` | 受冻结证据源、非主张表与去 AI 腔门禁约束的学术论文起草 |
| `/paper-review` | `user-only` | 只读四维学术审稿（证据边界、统计方法、叙事结构、表达） |

如果当前工作区加载了领域包扩展技能，按同样规则将其作为 `research-action` 纳入匹配并尊重其 `user-only` / `composable` 声明。

## 三、常见易混淆辨析（按需最多返回 1 条）

- `/triage` vs `/diagnosing-bugs`：只收线索、查重并分诊时用 `/triage`；已确认是具体故障且准备实跑复现变红时用 `/diagnosing-bugs`。
- `/grill-with-docs` vs `/wayfinder`：单会话即可拍板定稿的课题用 `/grill-with-docs`；跨多会话、需拆调研与原型子问题的大课题用 `/wayfinder`。
- `/implement` vs `/implement-spec`：单张切片或需频繁交互时用 `/implement`；按可执行前沿并发推进整框规格时用 `/implement-spec`。
- `/code-review` vs `/paper-review`：复核代码实现与工程规格用 `/code-review`；审阅论文手稿与学术主张边界用 `/paper-review`。
- `/writing-fragments` 等写作三部曲 vs `/paper-draft`：博客、叙事与科普长文用写作三部曲；受冻结证据门禁约束的学术论文用 `/paper-draft`。
- `/loop-me` vs `/software-factory`：只读巡检汇报用 `/loop-me`；涉及写态改动或批量分析流水线用 `/software-factory`。
