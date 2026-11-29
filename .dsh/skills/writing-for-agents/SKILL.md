---
name: writing-for-agents
description: 起草、改写或精简 AGENTS.md、CODING_STANDARDS.md、项目规则与技能说明，把高杠杆约束写清并清理无效口号 (Author and tighten agent-facing docs and skills).
user-invocable: true
---

# `/writing-for-agents` — 编写 Agent 协作文档

本技能是可组合调用（`composable`）的文档编写参考，供 `/retro`、`/init-workspace` 和日常维护 `AGENTS.md`、`.dsh/skills/*/SKILL.md` 及项目规范时复用。

## 核心原则

1. **确定性门禁优先于文字提醒**：凡是能让脚本、测试或静态检查稳定拦住的问题（如禁止某种导入、缺少必填字段、文件超长），优先落成 `.phytory/checks/` **确定性门禁（Guardrail）**或测试断言，不要只往文档里加一句口头提醒。
2. **只留能改变行为的条款**：删掉无法验证的泛泛要求（例如「保持代码整洁」「认真检查」）。每条保留下来的规则都应写清触发条件、具体做法和允许或禁止的边界。
3. **写清楚导航指针，不把全文搬进入口文件**：`AGENTS.md` 和技能入口保持精简，把长参考资料放到 `references/` 或 `docs/` 下，在正文里标注何时需要去读，减少无关上下文负担。
4. **单处真源，避免重复漂移**：术语定义留在根目录 `GLOSSARY.md`，不可逆架构决策留在 `docs/adr/`，阶段背景与经验记在**工作区百科**（`.phytory/wiki/`）。需要引用时写清路径指针，不在多份文档里抄写同一段定义。
5. **保持术语与调用权一致**：全文使用 `GLOSSARY.md` 中的正式术语；编写 `.dsh/skills/<name>/SKILL.md` 时，确认 `name`、大小上限（小于 5120 字节）和 `disable-model-invocation` 策略与技能目录一致。

## 编写与精简检查清单

- 新加或修改的一条规则，有没有可自动执行的校验可以替代它？
- 每条指令是否说清了适用场景、动作对象和明确结果，不会让执行方靠猜？
- 文档里有没有残留本机绝对路径、私网地址、真实密钥或已停用的旧名称？
- 删掉重复铺垫和空泛套话后，整份说明是否仍然顺畅、完整？
