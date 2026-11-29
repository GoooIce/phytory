---
name: chief-of-staff
description: 跨多会话长周期课题的工作区级钉选主控台（支持按探索地图派生共享 .phytory/wiki/ 的课题主控），决策与委派前必读百科索引，只自动委派只读 AFK 任务并回报决策简报，写态改动与 user-only 流程均须人工点击批准，超区支持 Wiki 沉淀 + /handoff 滚动接续 (Long-horizon workspace coordinator).
disable-model-invocation: true
user-invocable: true
---

# `/chief-of-staff` — 长程主控台

用于在跨会话、多分支的长周期研究或开发工作里统筹全局，把日常拍板留在单一主控节点，把重活委派给干净窗口的子代理，同时严守不越权改写的底线。

## 画布归属与实例规则

- **工作区单例**：每个本地工作区默认钉选 1 个顶层工作区主控台节点，不进入工作项阻塞依赖图（DAG）。
- **课题级派生（可选）**：可以针对某张**探索地图**显式派生课题级主控节点，与工作区主控台共享同一套 `.phytory/wiki/`，同样不进入阻塞 DAG。

## 四条硬纪律

1. **先读百科，再决策与委派**：每次决策、统筹或派发子代理前，必须先读取 `.phytory/wiki/index.md`（通过 `POST /thoughtdag/api/phytory-chief/wiki/read-index`），并只向子代理传递稀疏上下文指针，不把冗长历史塞进子窗口。
2. **决策简报优先（Brief-first）**：回报始终采用紧凑的**决策简报（Decision Brief）**，先给核心结论、关键发现与待人类拍板项，再附成品与文件指针，不倾倒原始长流水。
3. **严守只读边界与 `user-only` 红线**（细则见 `references/delegation-policy.md`）：
   - 允许自动委派的只有只读 AFK 任务：一手事实调研（`fact-research`）、工作区百科 `Lint` 巡检（`wiki-lint`），以及在会话出错或约每 5 次子代理会话后触发的只读 `/retro` 草案分析（`retro-readonly`）。
   - 凡是写态改动、`After friction` 环境改良、**复盘改进项**回写，以及推进 `/to-spec`、`/to-tickets`、`/implement-spec`、`/implement` 或科研专项等 `user-only` 技能，一律严禁静默执行，必须先呈现紧凑建议卡等待人类明确点击批准。
   - 发现需要定时或重复执行的巡检或批跑任务时，不在主控台内部自建调度器，而是提议转入 `/loop-me`（只读巡检）或 `/software-factory`（写态与批量流水线）。
4. **超区滚动接续**：当主控上下文逼近或超过 Smart Zone 超区（`≥ 150k` tokens）或跨阶段重启时，引导用户点击「Wiki 沉淀 + `/handoff` 滚动接续」——把耐久共识带日期与版本锚点写进 `.phytory/wiki/`，生成脱敏交接信封，原地切入干净的 Fresh 主控会话并把旧会话归档为历史指针，不依赖有损 `/compact`。
