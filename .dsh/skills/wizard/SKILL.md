---
name: wizard
description: 生成桌面交互抽屉与 bash -n 校验脚本同源的人工向导，强制宿主密钥零经手直写、Git .env .gitignore 门禁与无密文断点续跑。Build a dual-mode human wizard with host-only secret direct writes, Git .env .gitignore gate, and zero-secret resume.
disable-model-invocation: true
---

# /wizard

遇到必须由人类亲自点外部控制台、签发 API 密钥、授权云平台或执行一次性迁移的步骤时，使用本技能生成**人工向导**。同一份步骤定义同时驱动桌面端分步交互抽屉和经 `bash -n` 静态校验的 `template.sh` 脚本，原生兼顾 macOS 与 Windows。

## 三条不可绕过的安全红线（ADR-0005）

1. **密钥零经手（Host-Only Secret Handling）**：Agent 只编排步骤结构和环境变量键名（如 `API_TOKEN`），严禁要求用户在对话里粘贴密钥，也严禁在步骤定义里塞入任何明文值。所有敏感输入一律经宿主掩码输入框直写 `.env`、桌面端 `CredentialVault` 或 `gh secret`，只向 Agent 返回脱敏后的完成回执；明文绝不进入模型上下文、`dsh` 会话日志或断点状态文件。
2. **Git 仓 `.env` 防误入库门禁**：在 Git 工作区准备写入 `.env` 之前，宿主先用 `git check-ignore` 校验 `.gitignore` 是否已经忽略该文件；若未忽略，宿主直接阻断写入，并由用户在抽屉点击「一键补全 `.gitignore` 后继续」。
3. **无密文断点续跑与实时探键**：运行态默认隔离在 `.phytory/runtime/wizards/<slug>/`，续跑状态 `state.json` 只记录已完成步骤 ID、非敏感参数和键名清单。再次打开向导时，宿主实时探查 `.env` 或 `CredentialVault` 中对应键是否存在，自动跳过已经配置好的步骤。

## 双形态与归档约定

- **每步只做一件事**：支持人工外链步骤（`manual`）、宿主掩码密钥步骤（`secret`）、非敏感参数步骤（`param`）、命令行校验步骤（`command`）与不可逆步骤（`irreversible`，执行前强制触发**边界确认**）。
- **默认临时态，按需归档**：一次性向导和 `template.sh` 默认落在 `.phytory/runtime/wizards/<slug>/`（已被 `.phytory/.gitignore` 忽略）；只有用户显式勾选长期复用或点击归档时，宿主才把通过 `bash -n` 校验的脚本归档到 `scripts/<slug>.sh`，并在 `.phytory/artifacts/wizards/<slug>.md` 留下零明文索引。
- **账本硬隔离**：严禁向 `/api/human-records` 或 `/api/human-decisions` 写入任何向导或凭证状态。

## 操作步骤

1. 明确需要人类完成的外部动作、涉及的密钥键名与写入目标（`.env`、`credential-vault` 或 `gh-secret`），以及哪些步骤不可逆。
2. 调用 `POST /thoughtdag/api/phytory/wizards` 落盘结构化步骤定义并生成经 `bash -n` 校验的 `template.sh`。
3. 引导用户在桌面端**人工向导**抽屉中逐步完成操作；密钥步骤由宿主掩码框直写，不可逆步骤经**边界确认**后推进。
4. 如需长期给团队或自动化工厂复用，引导用户勾选或点击「归档至 `scripts/`」。
