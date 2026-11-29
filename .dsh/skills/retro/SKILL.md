---
name: retro
description: 在 Fresh 只读会话中回溯脱敏日志与工作区规范，优先产出落盘 .phytory/checks/ 并接入刹车 1 的确定性门禁与可勾选 diff 提案卡；未勾选绝不写盘，绝不静默改动 .git/hooks/ 或全局配置。Fresh read-only retrospective generating severity-sorted checkable diff proposals and Brake 1 deterministic guardrails.
disable-model-invocation: true
---

# /retro

把这一阶段踩过的坑转成后续会话自动生效的校验脚本和精简规范，避免在文档里堆砌没人能稳定遵守的口头提醒。

## 真源与安全红线

1. **Fresh 只读回溯，先提案后勾选**：运行 `/retro` 时只在新开的干净只读会话里查阅脱敏后的 `dsh` 历史日志、当前工作区的 `AGENTS.md`、`CODING_STANDARDS.md`、`GLOSSARY.md`、`.phytory/wiki/`、`.dsh/skills/` 以及 `.phytory/checks/` / `Makefile` / `package.json` 检查入口。通过 `phytory_retro_propose` 把按严重度排序的 diff 提案落盘到 `.phytory/artifacts/retros/<date>-<slug>.md`，未经过用户逐条勾选批准前不得改写任何目标文件。
2. **绝不静默改写 `.git/hooks/` 或全局配置**：机械性校验默认写进 `.phytory/checks/` 或接入工作区既有的 `Makefile` / `package.json` 入口，并自动挂进**刹车 1** 在 `dsh` 只读沙箱里执行。绝不允许修改用户全局配置（如 `~/.gitconfig`、`/etc/...`）。在 Git 仓库里，只有在画布提案卡上完成二次显式勾选确认后，宿主才允许更新本地 `.git/hooks/pre-commit` 或 CI 配置。
3. **账本硬隔离**：严禁向 `/api/human-records` 或 `/api/human-decisions` 写入任何复盘记录或提案状态。

## 编写建议的优先级（遵循 writing-for-agents）

1. **确定性门禁优先于规范文字**：凡是能靠机器自动检查出来的错误（如占位符残留、禁用模式、缺失文件、可脚本化校验），优先写成 `.phytory/checks/<id>.json` **确定性门禁（Guardrail）**，而不是往 `AGENTS.md` 或 `CODING_STANDARDS.md` 里追加一句提醒。
2. **清理无效的 no-op 规则**：检查已有规范文件里缺乏可验证边界的空泛条款（例如「保持代码整洁」「请尽量注意不要犯错」），直接提出删除 diff，降低后续会话的上下文噪音。
3. **术语与百科各归其位**：新增或修订项目核心术语时，走 `GLOSSARY.md` 提案并经过冲突校验（遇到已有术语冲突必须等待用户明确授权修订）；阶段背景与经验教训记入**工作区百科**（`.phytory/wiki/`），不与术语表和 ADR 混写。

## 输出与回写步骤

1. 收集并脱敏历史日志（遮蔽密钥、认证头、私网地址与本机绝对路径）。
2. 对比现有规范和 `.phytory/checks/`，按 `critical > high > medium > low` 严重度排序生成 diff 提案。
3. 调用 `phytory_retro_propose` 落盘 `.phytory/artifacts/retros/<date>-<slug>.md`，把可勾选提案卡呈现给用户；后续仅由宿主对用户勾选批准的条目执行原子回写，并在需要时在刹车 1 只读沙箱里立刻试跑验证。
