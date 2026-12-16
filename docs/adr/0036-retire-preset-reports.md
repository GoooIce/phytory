---
status: accepted
---

# 整体退役预设报表（Preset Reports）与本地 SQL 报表查询端点

本决策正式退役并从 Phytory 底座整体移除**预设报表（Preset Reports）**（含 `.phytory/reports/*.json` 本地 SQL/Flint 预设定义、`/thoughtdag/api/workbench/reports/query` 与 `/save-preset` 宿主端点、`set_report_filters` 舞台动作及「预设报表」分栏与顶部计数铬），废止或修订 [ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md) 第 3、第 4 与第 5 条、[ADR-0020](./0020-linked-report-stage-analysis-index-and-view-replay.md) 第 3 与第 5 条、[ADR-0026](./0026-headless-session-turns-and-unified-activity.md) 第 3 条以及 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md) 第 3 条中涉及**预设报表**载体的条款。

随着 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md) 确立双层生成式探索架构（路线 A `phytory-ui` **生成式探索块**只读绑定本地数据切片 + 路线 B `.phytory/artifacts/<id>/` **生成式微应用**）并将用户确认固化的探索视图持久化至 `.phytory/views/<viewId>.json`，早期为静态工作区 JSON 设计的 `.phytory/reports/*.json` SQL 预设查询链路（`/query`、`/save-preset`、`set_report_filters`、客户端单卡筛选查询缓存与 `0 预设报表` 常驻计数）已与生成式视图体系重叠，且在无预置配置文件的常规工作区中持续造成「0 预设报表」空状态噪音与跨协议/宿主/Store 的维护负担。延续 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md) 与 [ADR-0035](./0035-retire-guided-tutorial-canvas.md) 的架构减法先例，我们确立以下四项边界：

1. **协议契约收口（`packages/workbench-protocols/`）**：
   - 从 `workspace-report-stage-contract`（`.mjs` 与 `.d.mts` 同步）移除 `validateWorkspaceLocalReportPreset`、`validateReadOnlyReportSql`、`validateReportSlug`、`REPORT_SLUG_RE` 以及单卡预设筛选动作 `set_report_filters`（修订 ADR-0016 第 3、4 条）。
   - `REPORT_CARD_KINDS` 移除 `'preset'` 并替换为 `'saved_view'`（用于 `.phytory/views/*.json` 声明式已保存视图；与画布组合视图无关的 `canvas-view-control.mjs` 组件预设定义不受影响）；`BASE_STAGE_VIEWS` 移除 `'presets'` 并替换为 `'views'`（与 `overview`、`artifacts` 并列）。
   - 保留 `bindReadOnlyReportSql` 与 `filterMissingCodesForSqlColType` 供只读数据切片引擎查询**分析索引库**，并完整保留 6 项基础只读**舞台动作**（`focus_report`、`pin_report`、`emit_composed_report`、`set_shared_filters`、`switch_stage_view`、`focus_entity`）。

2. **宿主端点与持久化边界（`workbench/dsh/`）**：
   - 从 `workspace-reports.mjs` 移除 `loadWorkspaceLocalPresets`（停止扫描加载 `.phytory/reports/*.json` 预设报表定义）、`POST /thoughtdag/api/workbench/reports/query` 与 `POST /thoughtdag/api/workbench/reports/save-preset`，对两个退役端点统一返回 `404`。
   - 完整保留 `GET /thoughtdag/api/workbench/reports/list`（聚合 `.phytory/views/*.json` 已保存视图、会话产物、工作区进度、数据库探针，以及 [ADR-0020](./0020-linked-report-stage-analysis-index-and-view-replay.md) 定义的 `.phytory/reports/stage.json`、`analysis-index.json`、`variable-dictionary.json` 元数据）、`POST /thoughtdag/api/workbench/reports/data-slice`（供 `phytory-ui` `WorkspaceData` 只读读取 CSV/TSV/JSON 与**分析索引库**切片并执行**语义缺失码**排除）以及 `POST /thoughtdag/api/workbench/reports/save-view`（持久化 `.phytory/views/<viewId>.json`）。
   - `workspace-views-persistence.mjs` 中的 `hydrateSavedViewStageCard` 对声明式已保存视图统一输出 `kind: 'saved_view'` 与 `badge: '已保存视图'`（不再使用 `'preset'` 或「预设报表」标识）。

3. **前端传输、Store 与报表台界面收口（`workbench/src/`）**：
   - 从 `WorkspaceReportsTransport` 移除 `fetchQuery` 与 `savePreset`，从 `useSessionStageStore` 移除 `queryReportCard`、`setReportFilters`、`refreshSubscribedVisibleCards` 及单卡 SQL 筛选查询状态/去重缓存（修订 ADR-0020 第 5 条与 ADR-0026 第 3 条；按 `originWorkspaceId` 隔离的**舞台动作**与离屏 `/list` 延迟重载 `pendingStageReload` 保持不变）。
   - **工作区报表台**顶部分类标签收敛为「总览 / 已保存视图 / 会话产物」（`overview` / `views` / `artifacts`），移除常驻 `0 预设报表` 计数器及卡片内 SQL 筛选栏；空态、顶栏提示、聚焦视图、设置页与错误文案统一聚焦实时**生成式探索块**、**生成式微应用**与 `.phytory/views/` 已保存视图，生产代码与界面零「预设报表 / Preset Report」残留。

4. **保留非预设能力与历史画布只读兼容**：
   - **分析索引库**、**变量字典**、**语义缺失码**开关、**舞台上下文**芯片、**视角回放**、隔离微应用只读回传协议及**演示态**均保持完整可用。
   - **画布模式**历史已固化的**组合视图节点**保持只读可读，不因预设报表退役而破坏既有画布文件加载。

## Considered Options

- **仅在界面隐藏 `0 预设报表` 计数，继续在宿主保留 `.phytory/reports/*.json` 加载与 `/query`、`/save-preset` 端点**：会导致后端 SQL 预设校验器、缓存状态机、前端单卡筛选查询 Store 与协议类型继续作为僵尸路径长期滞留，每次修改**工作区报表台**或**分析索引库**契约仍需维护两套并行查询与持久化通道。
- **将 `.phytory/reports/stage.json`、`analysis-index.json` 与 `variable-dictionary.json` 一并迁移或删除**：三项元数据文件仍由 [ADR-0020](./0020-linked-report-stage-analysis-index-and-view-replay.md) 共享筛选、字典检索、**分析索引库**陈旧检测与 `POST /data-slice` 语义缺失码过滤依赖；将其保留可确保本次退役聚焦预设报表载体本身，零破坏既有数据探索能力。

## Consequences

- **协议、宿主与工作台（`packages/workbench-protocols/`、`workbench/dsh/`、`workbench/src/`）**：移除本地预设报表校验、`/query`、`/save-preset`、`set_report_filters` 及单卡查询状态机；重新构建 `workbench/dsh/client.js`，并将相关测试迁移至 `.phytory/views/` 已保存视图与 `POST /data-slice` 覆盖路径。
- **领域术语同步**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 移除「预设报表（Preset Report）」词条，并更新「工作区报表台（Workspace Report Stage）」词条表述。
