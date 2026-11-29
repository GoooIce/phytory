# `/loop-me` 周期循环运行边界与规格参考

本参考说明 `.phytory/artifacts/loops/<loop-slug>.md` 的字段约定，以及宿主轻量只读调度器与共享后台护栏（ADR-0006）的执行细则。

## 1. 循环规格 Frontmatter 字段

```yaml
---
id: loop-wiki-lint
slug: wiki-lint
title: 工作区百科只读巡检
trigger_type: event # event | schedule | manual（优先 event）
event_source: wiki-updated # trigger_type 为 event 时使用
schedule_expr: every 60m # trigger_type 为 schedule 时使用
interval_minutes: 60
debounce_ms: 1500
max_runs_per_hour: 6
checkpoint_policy: push-right-brief # push-right-brief | on-anomaly-only | always-brief
status: draft # draft | active | paused（新建与模板实例化一律默认 draft）
read_only: true
check_kind: wiki-lint
pre_steps:
  - 读取 .phytory/wiki/index.md
  - 核对锚点漂移并生成决策简报
linked_factory_id: null # 升格或关联自动化工厂蓝图时可选填写
extensions: {} # 领域包私有字段经 extensions.<packId> 无损透传
---
```

## 2. 宿主 API 与硬边界检查

| 接口 | 职责与强制检查 |
|---|---|
| `POST /thoughtdag/api/phytory-loops/create` | 写入 `.phytory/artifacts/loops/<slug>.md`，强制 `status: draft`；检测到写态或批量运行意图时返回 `409 WRITE_OR_BATCH_REQUIRES_FACTORY` 并指向 `/software-factory`。 |
| `POST /thoughtdag/api/phytory-loops/context` | 把运行环境、工具和渠道画像写入 `.phytory/wiki/loop-context.md` 并更新索引，不在工作区根目录生成 `NOTES.md`。 |
| `POST /thoughtdag/api/phytory-loops/:id/activate` | 必须传入 `boundaryConfirmed: true`，否则返回 `412 BOUNDARY_CONFIRMATION_REQUIRED` 与边界确认摘要；同步重检只读边界与 `user-only` 红线。 |
| `POST /thoughtdag/api/phytory-loops/:id/trigger` | 持有 `.phytory/runtime/locks/loop-<id>.lock` 防重入锁（并发重入返回 `409 LOCK_HELD`），经共享后台护栏排队运行，只读会话拦截任何写源码、写数据或改工作项状态操作（`403 READONLY_LOOP_WRITE_BLOCKED`）。 |
| `POST /thoughtdag/api/phytory-loops/reconcile-missed` | 应用重新打开后核对关闭期间错过的定时周期，每个活跃定时循环最多产出 1 条合并提示（`autoCatchUpTriggered: 0`），绝不雪崩补发。 |
| `POST /thoughtdag/api/phytory-bg-guard/emergency-stop` | 全局一键「暂停全部后台循环/工厂」：立即中止活跃后台运行、暂停子代理后台泳道，并将所有活跃周期循环写回 `paused`。 |

## 3. 领域包模板红线

- 领域包在 `manifest.json` 的 `loopTemplates` 中声明只读循环模板，安装或启用包时不激活任何触发器。
- 声明 `autoActivate: true`、`status: active`、写态动作或调用 `user-only` 技能（如 `/lit-review`、`/paper-draft`、`/to-spec`）的模板在清单校验阶段直接拒绝。
- 实例化产物统一落盘为 `.phytory/artifacts/loops/<slug>.md`，默认 `status: draft`，并无损透传 `extensions.<packId>`。
