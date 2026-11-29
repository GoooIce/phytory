---
name: diagnosing-bugs
description: 用六阶段证伪流程排查代码报错、分析管线失败与科研数值异常漂移；强制 Phase 1 实跑变红硬门禁、单变量 [DEBUG-<tag>] 探针与双重敏感信息脱敏。Six-phase falsification diagnostic loop with Phase 1 red-repro hard gate, ranked hypotheses, [DEBUG-<tag>] probes, seam findings, and dual-layer redaction.
disable-model-invocation: true
---

# /diagnosing-bugs

把代码报错、分析管线失败和科研数值异常漂移的排查收进同一条**故障诊断环（Diagnostic Loop）**，靠可重复复现和逐条证伪找到根因，不在没有复现环时凭猜测反复打补丁。

详细阶段口径、复现模板与清理检查说明见 `references/six-phase-discipline.md`。

## 真源与安全红线

1. **单份真源、单张步进卡片**：每条诊断只在 `.phytory/work/diagnostics/01-<slug>.md` 建立一份真源，通过 `record_diagnostic_step` 工具更新 6 阶段状态；不自动拆出 6 张子节点。需要做旁路实验时，由用户在画布上手动向右拉出**思维节点**。
2. **双重脱敏**：记录任何命令、日志、报错栈和路径前，必须先把明文 API 密钥、认证头、私网地址和本机绝对路径替换成 `<REDACTED>`，命令行里改用环境变量传参（如 `$API_KEY`）；宿主在写盘与渲染卡片前还会再做一遍确定性脱敏。
3. **账本硬隔离**：严禁向 `/api/human-records` 或 `/api/human-decisions` 写入任何诊断记录或排错状态。

## 六阶段硬纪律

1. **Phase 1 · 脱敏与复现变红（硬门禁）**：先确认故障现象并脱敏，随后真实运行至少 1 条变红复现命令（覆盖单元测试、CLI/HTTP 脚本、科研数值漂移差分脚本或兜底的 HITL 人工复现脚本），把退出码（非 0）与失败输出写入诊断环。在录得至少 1 条实跑变红记录之前，技能流程与宿主门面都会阻断进入 Phase 2 和 Phase 3——此时不得猜测根因，也不得直接改业务代码。
2. **Phase 2 · 最小化**：把复现命令和输入收缩到最小可稳定触发失败的样本或调用片段，写明收缩后的复现口径。
3. **Phase 3 · 假说排序**：提出 3–5 条互相可区分、可证伪的候选假说，每条写明对应的证伪实验，写入诊断环供用户在卡片内联拖拽重排或排除不合理项。
4. **Phase 4 · 单变量探针**：每次只改一个变量做对照观测，所有临时插桩日志和标记必须带 `[DEBUG-<tag>]` 前缀（例如 `[DEBUG-log2fc-zero]`），并通过 `record_diagnostic_step` 逐条记下假说证伪或支持结论。
5. **Phase 5 · 回归修复与接缝留档**：定位根因并完成修复后，重新跑通红变绿校验并记录退出码 0 的输出；如果确认代码或科研管线缺少合适的**验证接缝**，不要写凑数的浅层假测试，改为显式记录一条「接缝缺失架构发现」，提醒用户在卡片上一键转入 `/improve-codebase-architecture`。
6. **Phase 6 · 清理收尾**：逐项核对并勾选必勾清理单——移除所有 `[DEBUG-<tag>]` 探针、删掉临时日志与差分脚本、复核无未脱敏凭据或本机路径、确认回归结果或接缝发现已落盘——全部完成后再将诊断环标记结案。
