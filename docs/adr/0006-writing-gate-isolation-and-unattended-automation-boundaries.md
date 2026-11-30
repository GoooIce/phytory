---
status: superseded
---

# 写作学术门禁隔离与无人值守循环及工厂自动化边界

Phytory 同时引入通用长文写作三部曲（`writing-fragments` / `writing-beats` / `writing-shape`）、本地周期性工作流（`/loop-me`）与无人值守流水线蓝图（`/software-factory`），同时工作台既有受控科研论文起草技能（`/paper-draft`）与本地单机优先红线。我们决定确立三条不可绕过的产品与运行时边界：（1）写作三部曲落盘为用户目录内的纯净 Markdown（零强制 YAML Frontmatter，仅凭运行态旁路支撑**概念接地**与候选分支投影，每次写前重读磁盘保手改），与 `/paper-draft` 的硬性权威证据源门禁、内部草稿红线头及六层去 AI 腔严格隔离，仅允许单向 `fan-in` 提供背景参考而绝不削弱或替代学术门禁；（2）桌面宿主内嵌的轻量调度器仅承接经人类显式激活并过**边界确认**、只读产出**决策简报**的轻量本地**周期循环**（优先事件触发、应用关闭错过周期不雪崩补发、受独立并发上限与连续失败自动暂停熔断约束），严禁静默改写源码、科学数据或工作项状态；（3）任何含写态改动或无人值守批量运行的循环必须升级为**自动化工厂蓝图**，默认预填本地单机槽位、对外部集群/管线执行器（Docker / Snakemake / Nextflow / Slurm / GitHub Actions）采用声明式建模与向导/模板桥接导出（Phytory 宿主不充当集群调度器），并强制通过五问完备性校验与 `Start slow` 分级激活门禁，所有写主干、改数据或外部提交须经**三道刹车**停在人类重入点批准。

## Considered Options

- **将 `/paper-draft` 拆解吸收进 `writing-shape` / `writing-beats` 并给所有写作成品强制加 Frontmatter**：看似统一了写作入口，但会稀释学术论文对冻结 `EvidenceRecord` / 论文审计源的零容忍拦截边界，并破坏作者在外部 Markdown 编辑器直接编辑纯净文章的体验。
- **桌面宿主完全不内置任何本地定时/事件触发器**：实现最轻，但无法承接**长程主控台**提议的定期 Wiki `Lint` 或周期性文献追踪等高频低风险本地巡检，迫使用户退回外部系统 cron 割裂画布闭环。
- **在桌面宿主中内置支持写态与外部集群调度的全功能 Cron / Runner 引擎**：自动化程度最高，但突破单机本地优先定位，且无刹车后台静默写盘与雪崩补发极易污染科研数据、耗尽模型配额并违反 `user-only` 科研技能人工触发红线。

## Consequences

- 领域包可通过声明式 `manifest.json` 注册只读**周期循环**与**自动化工厂蓝图**模板，实例化落盘 `.phytory/artifacts/{loops,factories}/` 并经 `extensions.<packId>` 无损透传私有字段，但一律默认 `draft`，安装或启用领域包严禁静默激活任何后台触发器。
- 所有后台自动触发运行（轻量循环 + 本地工厂一次性沙箱 Run）共享独立并发上限（默认 ≤ `2`），工作台顶栏提供常驻一键「暂停全部后台循环/工厂」全局急停开关；单循环或单任务连续失败 `2` 次即自动熔断切回 `paused` 并弹出异常**决策简报**。
- `/loop-me` 原本散落在工作区根目录的 `NOTES.md` 吸收并入**工作区百科**专属主题页，保持 `.phytory/` 之外的根目录清洁（仅保留 `GLOSSARY.md` 与 `docs/adr/` 等规范文件）。

## 修订（Tier2-A：撤下后台自动化）

第(2)条（宿主内嵌轻量调度器与**周期循环**）与第(3)条（**自动化工厂蓝图**与 `Start slow` 激活门禁）自本修订起撤回。

- 桌面宿主不再内置周期调度、后台并发队列、连续失败熔断与全局急停。重复性巡检与无人值守批量运行由用户在 `dsh` 原生定时能力或外部调度器（cron / Snakemake / Nextflow / Slurm / GitHub Actions）中自行配置并人工运行，Phytory 不充当调度器，也不提供这些工作流的画布投影。
- 红线不变：任何自动化均不得静默改写源码、科学数据或工作项状态；写主干、改数据或外部提交仍须经**三道刹车**停在人类重入点，`user-only` 科研专项技能仍只能由人工触发。
- **工作区百科**继续由 `/retro` 复盘回写与 `/ask-phytory` 读取，其读写迁入 `workbench/dsh/phytory-wiki.mjs`，不再依赖主控台。
- Considered Options 第 2、3 项与 Consequences 三条（领域包注册周期循环/工厂模板、共享并发上限与全局急停、`/loop-me` 并入百科主题页）作废。
- 已有的 `.phytory/artifacts/{loops,factories}/*.md` 与 `.phytory/runtime/{chief,loops,factories}/` 保留为普通文件，不再被读取。

理由：该链路没有真实接通的无人值守执行器，`dsh` 的调度只投递会话提醒，不覆盖只读巡检与熔断语义；维护提醒、巡检、工厂三套生命周期的收益低于成本。

## 修订（Tier2-B：撤下写作三部曲，保留 /paper-draft 学术门禁）

第(1)条（写作三部曲与 `/paper-draft` 的隔离）自本修订起撤回写作三部曲部分。

- `writing-fragments` / `writing-beats` / `writing-shape` 不再作为禾络技能提供，画布不再提供写作面板与候选节拍；用户目录中已有的纯净 Markdown 与 `.phytory/runtime/writing/` 保留为普通文件。
- `/paper-draft` 的学术门禁独立成立，不再以「与写作三部曲隔离」为前提：起草主张敏感章节前，必须至少连线 1 份已校验冻结 `EvidenceRecord` 或 `research/paper-audits/<slug>.md` 论文审计文档；产出必须带内部草稿红线头、非主张边界表与六层去 AI 腔 `.humanized.md`。判定逻辑位于 `phytory-paper-draft-gate-contract.mjs`，宿主复核路由位于 `phytory-paper-draft-gate.mjs`。
- 当前实现状态（如实记录）：门禁在画布节点上以提示条展示，宿主路由可复核；尚未在发送路径硬拦截。硬拦截另立票，完成后在此处更新。
- Considered Options 第 1 项（把 `/paper-draft` 并入写作技能）作废；其结论「不得稀释学术论文对冻结证据的零容忍拦截」继续有效。

理由：写作三部曲在产品代码中没有节点创建入口，隔离它所付出的维护成本（面板、协议、宿主存储、写前重读与 etag）高于收益；学术门禁是科研主线，保留并单独维护。
