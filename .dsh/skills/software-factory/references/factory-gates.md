# 自动化工厂蓝图门禁与状态速查

本参考用于核对 `/software-factory` 的前置校验字段、分阶段激活规则与宿主拦截码（对应 ADR-0004 与 ADR-0006）。

## 1. 五问完备性与前置配置

蓝图在从 `draft` 转为 `validated` 前必须全部填齐以下内容：

| 校验项 | Frontmatter 字段 | 说明 |
|---|---|---|
| 五问 · 触发源 | `five_questions.trigger_source` | 写明由什么事件、数据变动或人工指令拉起流水线 |
| 五问 · 读写边界 | `five_questions.read_write_boundary` | 写明哪些路径只读、哪些路径允许写入隔离沙箱或草案分支 |
| 五问 · 下游产出 | `five_questions.downstream_outputs` | 写明产物落点与交接形式 |
| 五问 · 人类重入点 | `five_questions.human_reentry_point` | 写明刹车 3 决策简报由谁审核、在什么条件下批准 |
| 五问 · 防重入幂等键 | `five_questions.idempotency_key` | 重复触发时用于跳过重复运行的唯一键（如 `batch_id+input_sha256`） |
| 入口源防重复建单 | `entry_sources[].dedup_key` 与 `duplicate_prevention` | 每个入口源都必须声明去重键与防重复建单规则 |
| 三道刹车 | `three_brakes.{brake1,brake2,brake3}` | 刹车 1 须列出具体只读校验项；刹车 2 启用双轴独立复核；刹车 3 启用人类重入决策简报 |
| 重试上限 | `retry_limit` | 必须在 `1` 到 `2` 轮之间（硬上限 `≤ 2`） |
| 科研技能红线 | `target_skills` | 严禁在无人值守工厂里静默调用 `user-only` 科研技能 |

## 2. `Start slow` 分阶段激活流转

- `draft → validated`：仅在五问完备性、入口源防重复建单、三道刹车和 `retry_limit ≤ 2` 全部通过后放行；未通过返回 `409 FACTORY_GATE_INCOMPLETE`。
- `validated → active (readonly_or_draft_branch)`：首次启用必须走此阶段并完成人工**边界确认**；此阶段仅允许只读分析或草案、分支产出，尝试写主干、改数据或外部提交会返回 `409 START_SLOW_READONLY_STAGE_BLOCKED`。
- `readonly_or_draft_branch → gated_write_brake3`：禁止从 `draft` 直接跳入（返回 `409 START_SLOW_STAGE_REQUIRED`），必须先完成至少 1 次第一阶段受控试跑（否则返回 `409 START_SLOW_TRIAL_REQUIRED`）并再次完成人工边界确认。
- **刹车 3 强制停靠**：即使已升级到 `gated_write_brake3`，所有目标为 `base_branch`、`raw_data` 或 `external_submission` 的步骤仍强制停在 `awaiting_brake3` 并生成紧凑的 `decision-brief/1` 等待人工批准；任何 `skipBrakes: true` 请求直接返回 `403 BRAKELESS_WRITE_FORBIDDEN`。

## 3. 共享后台护栏与领域包约束

- 与 `/loop-me` 共用宿主后台护栏（`/thoughtdag/api/phytory-bg-guard/*`），并发上限默认 `≤ 2`，单工厂连续失败 `2` 次自动熔断切回 `paused` 并在左下角弹出异常决策简报。
- 防重入锁路径：`.phytory/runtime/locks/factory-<id>.lock`；一次性无状态沙箱目录：`.phytory/runtime/runs/factory-<slug>-<runId>/`。
- 领域包在 `manifest.json` 注册 `factoryTemplates` 时，禁止声明 `autoActivate: true`、非 `draft` 状态/阶段、`skipBrakes: true`、`retry_limit > 2` 或 `user-only` 科研技能。
