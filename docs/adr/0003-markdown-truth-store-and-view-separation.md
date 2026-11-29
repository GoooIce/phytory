---
status: accepted
---

# 本地 Markdown 真源与画布视图分离及宿主写门面架构

Phytory 工作项真源需要同时面向 Agent 工具、多并发 `dsh` 会话、Git 文本协作与非 Git 科研数据目录，同时映射到空间思维导图画布。我们决定在工作区根目录 `.phytory/` 下以**纯 Markdown + YAML Frontmatter** 作为唯一工作项真源（沿用分课题目录与顺序号命名、按概念聚合 `.phytory/out-of-scope/`），将可随时重建的派生索引、沙箱 `cwd`、防重入执行租约以及一次性流转/临时成品（**便携交接包**、一次性**人工向导**与临时**架构深化审计报告**）隔离在默认 `.gitignore` 的 `.phytory/runtime/`（仅经用户显式归档后才提升至 `.phytory/artifacts/` 或 `scripts/`）；画布像素坐标、折叠态与**思维节点**留在画布工程快照（`thoughtdag:project:<id>`）中，经 `workItemId` 做确定性合并投影；所有写操作与递归监听统一经 Phytory 宿主侧门面串行加锁、`fsync + rename` 原子写与 `etag` 乐观锁防冲突，禁止静默覆盖正文。

## Considered Options

- **以本地 SQLite 作为工作项主库并按需导出 Markdown**：查询与事务更直接，但破坏人类外部编辑器直编、Git 文本 diff 与 Agent 常规文件工具的透明性，且容易与 `human-ledger-core.mjs` 账本职责混淆。
- **把画布节点坐标写回工作区（Frontmatter 或 `.phytory/canvas-layout.json`）**：跨机拷贝目录可直接复用同一套坐标，但高频拖拽会污染工作区真源 diff，且破坏同一工作区挂载多画布独立视角的既有能力。
- **直接复用 `dsh` 内置 `fs-local.watch` 并采用 Last-Write-Wins**：实现更省事，但 `fs-local.watch` 锁死 `depth: 0` 无法覆盖多层工作区子树，且多会话并发或外部编辑器手改时存在静默丢内容风险。

## Consequences

- **语义认领**（`claimed_by`）持久化在 Frontmatter，**防重入执行租约**（`session_id` / `run_id` / 心跳）隔离在 `.phytory/runtime/locks/`，后台切片执行与异常崩溃回收不会弄脏 Git 工作区。
- 外部手改损坏 YAML Frontmatter 时，宿主保留原磁盘文件不覆写，并在画布降级为只读解析异常卡片提示修复。
- 垂直学科领域包字段统一收纳于 Frontmatter `extensions.<packId>` 命名空间与 `.phytory/artifacts/packs/<packId>/`，MIT 通用底座执行无损透传保留，严禁硬编码学科私有 schema。
