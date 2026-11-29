---
name: software-factory
description: 把需要写代码、批跑计算分析或无人值守流转的流水线建模为自动化工厂蓝图，落盘至 .phytory/artifacts/factories/<factory-slug>.md 并投影为独立工厂流水线区域框，强制通过五问完备性与防重复建单校验、三道刹车及 Start slow 分级激活门禁 (Factory Blueprint).
disable-model-invocation: true
user-invocable: true
---

# `/software-factory` — 自动化工厂蓝图

当你有一套需要写代码、批量跑计算分析或持续自动流转的工作流时，使用 `/software-factory` 把它纳入受控建模，而不是放进只读的 `/loop-me` 周期循环里，也不让脚本在没有刹车的情况下直接改主干或动原始数据。

如果流程只做只读巡检和定期汇报，继续留在 `/loop-me` 就够了；一旦出现改源码、写分析结果或批量运行需求，从 `/loop-me` 升格或直接输入 `/software-factory` 即可进入本流程。

## 落盘结构与画布投影

- **蓝图真源**：经 `grilling` 厘清边界后，落盘为 `.phytory/artifacts/factories/<factory-slug>.md`（结构化 YAML Frontmatter 加 Markdown），无损保留领域包写入的 `extensions.<packId>` 和未知字段。
- **独立工厂流水线区域框**：画布上将蓝图投影为独立的**工厂流水线区域框**，用有向流图清晰呈现 `Trigger → 一次性无状态 Run → 刹车 1（确定性门禁）→ 刹车 2（冷眼独立复核）→ 刹车 3（人类重入决策简报）`。这个区域框与普通规划工作项的阻塞依赖图（DAG）严格隔离，只通过非阻塞溯源引用边与来源节点或**周期循环**关联。

## 执行器槽位：本地单机优先 + 外部声明式桥接

新建蓝图默认预填本地单机槽位，无需先配置云端环境就能安全试跑：

- **Tracker**：`.phytory/work/`
- **仓与目录**：本地 Git 仓库（`git worktree` 隔离）或无 Git 沙箱目录
- **Runner**：一次性无状态 `dsh` Fresh 沙箱会话
- **可观测性**：`.phytory/runtime/runs/`

当生信管线、批处理仿真或持续集成需要对接 Docker、Snakemake、Nextflow、HPC Slurm 或 GitHub Actions 时，蓝图只负责声明式接口与防重入幂等键建模，并支持一键导出对应的编排模板或交由 `/wizard` 生成分步接入向导。Phytory 宿主绝不充当云端多租户或外部集群调度器。

## 激活前必须通过的两道硬门禁

详细字段校验和状态码见 `references/factory-gates.md`，任何蓝图都不能绕过以下两条红线：

1. **五问完备性与防重复建单校验**：蓝图必须逐条答清五问——触发源、读写边界、下游产出、人类重入点、防重入幂等键，同时为每个入口源配齐防重复建单校验、配齐**三道刹车**并将重试上限控制在 `≤ 2` 轮。缺任意一项时，系统会阻止蓝图离开 `draft`，不能标记为 `validated`，也不能激活。
2. **`Start slow` 分阶段激活与后台全局防护**：蓝图激活严格按 `draft → readonly_or_draft_branch → gated_write_brake3` 推进。首次启用只开放只读分析或草案、分支产出，且必须完成至少 1 次受控试跑后才能经人工**边界确认**升级到刹车 3 门控写态。无论处于哪个阶段，写基础分支、改原始科学数据或向外部提交的步骤一律停在**刹车 3** 人类重入点，呈现紧凑的**决策简报**等待人工批准，绝不允许跳过刹车直写。

## 后台并发、熔断与领域包红线

- **共享后台防护**：本地工厂的一次性沙箱 Run 与 `/loop-me` 共享独立的后台并发上限（默认 `≤ 2`），把主子代理配额留给前台人工交互。单工厂连续失败 `2` 次会自动熔断切回 `paused` 并在左下角弹出异常**决策简报**；顶栏的「暂停全部后台循环/工厂」全局急停开关触发后，会立刻暂停全部活跃工厂并阻断新调度。
- **领域包模板边界**：领域包可以在 `manifest.json` 里声明 `factoryTemplates`，但模板实例化落盘到 `.phytory/artifacts/factories/` 后一律保持 `draft` 状态和 `draft` 激活阶段，安装或启用领域包时绝不静默自启，也不得绕过 `user-only` 科研专项技能（如 `/lit-review`、`/paper-plot`、`/paper-draft`、`/paper-review`）的人工触发红线。
