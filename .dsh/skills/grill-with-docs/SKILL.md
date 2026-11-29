---
name: grill-with-docs
description: 在单节点单一连续会话内开展多轮立题拷问，用户拍板后即刻原子写回根目录 GLOSSARY.md 与 docs/adr/ 并展示内联回执条；遇到术语或 ADR 冲突时标红硬拦截直至明确授权 (Single-session multi-turn grilling with real-time GLOSSARY.md & ADR writeback).
disable-model-invocation: true
user-invocable: true
---

# `/grill-with-docs` — 单会话深度立题与实时领域沉淀

用于范围清晰、可以在单一连续顶层会话内拷问定稿的课题。它复用 `/grilling` 的多轮前沿问答节奏，并结合 `/domain-modeling` 把每一轮拍板的新术语和不可逆决策实时写回根目录文档。

## 会话与画布纪律

1. **单节点单一连续顶层会话**：所有问答轮次都锚定在触发它的这一张画布节点和同一个连续顶层会话中，不每问一轮就派生一串碎卡片。
2. **后台查证走 Fresh 子代理**：如果某轮决策前需要先查代码实现、数据口径或文献事实，由主会话派发 Fresh-Window 只读子代理去查证。子代理严禁直接向人类提问，只把核验结果回报给主会话。
3. **旁路发散交由用户手动拉出**：需要展开独立对比或分支思考时，由用户在画布上向右拉出独立的**思维节点**，不自动往画布吐草稿卡。

## 每轮推进与实时写盘流程

1. 先通读当前工作区根目录的 `GLOSSARY.md` 和 `docs/adr/`（如果存在），对齐既有术语和现行架构约束。
2. 按 `/grilling` 的前沿优先顺序，通过 `ask_user_question` 发起当前轮编号问题（`Q1`、`Q2`……），每个问题都给出明确的推荐项和理由。
3. 如果本轮涉及**新增术语**或满足三条件的**不可逆架构决策**：
   - 在问题和推荐项里写清拟增改的术语名称、业务定义和 `_Avoid_` 禁用词（不掺入代码或表结构实现细节），或写清 ADR 的决策正文、备选方案与后果。
   - 用户拍板该轮后，立刻调用 `apply_domain_doc_update` 工具原子写回根目录 `GLOSSARY.md` 或 `docs/adr/`；宿主会直接在会话内挂出「领域模型更新回执条」（带摘要、diff、一键撤回与打开文件），不弹多余确认窗。
4. **冲突标红硬拦截**：
   - 如果提案要修改 `GLOSSARY.md` 中已有术语的定义，或者与 `docs/adr/` 中现行 `accepted` 状态的 ADR 冲突，`apply_domain_doc_update` 会返回 `409 DOMAIN_DOC_CONFLICT` 并拒绝写盘。
   - 此时必须在当轮把冲突出处（文件名、行号或现行 ADR 标题）清楚展示给用户，等待用户在当轮明确授权修订已有术语，或授权新建取代 ADR（宿主会同步把旧 ADR 标为 `superseded`）后，再重新执行落盘。
5. 全部核心分支拍板完毕后，在阶段边界提示用户可以在同窗运行 `/to-spec` 冻结规格，或按需切换 Fresh 会话。

## 边界约束

- 严禁把立题过程或领域规划状态写入 `/api/human-records` 或 `/api/human-decisions`。
- 不在阶段中途强行压缩上下文；仅在阶段边界按推荐顺序提示换窗或延续。
