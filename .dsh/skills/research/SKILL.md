---
name: research
description: 经宿主子代理排队器派发 Fresh-Window 只读调研子代理核查一手源码与官方文档，把报告写入 efforts/<slug>/research/ 并自动回填地图 Decisions so far (Primary-source Fresh subagent research).
user-invocable: true
---

# `/research` — 一手资料专题调研

本技能是可组合调用（`composable`）的只读调研流程，既服务于 `/wayfinder` 中的 `research` 类**决策票**，也可在 `/grill-with-docs` 过程中由主会话派发 Fresh 子代理后台核查事实。

## 子代理执行纪律

1. **Fresh-Window 并发派发**：在**探索地图**中，`research` 票与可自动执行的 AFK `task` 通过宿主子代理排队器并发派发 Fresh-Window 子代理，共享宿主并发配额而不阻塞前台会话。
2. **不直接向人类提问**：调研子代理全程只读核查，不向用户发问；若发现信息缺失或存在多种解释，把缺口、已查到的客观事实与分歧点清楚写进报告交由主会话或下一张 `grilling` 票裁决。
3. **一手来源优先**：优先核对仓库源码、本地数据元信息、官方规范与可验证文档，每条关键判断都要附带文件路径、符号或来源出处，不凭记忆推测。
4. **结构化落盘与自动回填**：
   - 将调研报告原子写入 `.phytory/work/efforts/<slug>/research/<name>.md`，包含问题范围、核查依据、关键发现与建议结论。
   - 在对应**决策票**中挂载 `research_path` 指针并将状态结案为 `resolved`。
   - 同步把精炼结论和报告路径追加到探索地图 `map.md` 的 `Decisions so far` 索引中。
