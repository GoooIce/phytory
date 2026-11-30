---
status: accepted
---

# 人工向导密钥零经手边界（并废止应用内离线 HTML 沙箱桥接）

2026-11 修订（Spec #60 / Issue #63）：科研画布底座移除通用架构审计与状态化教学栈，废止应用内离线受限 HTML 沙箱桥接、本地内置 Mermaid 和 `audit:*` / `teach:*` 的 `postMessage` 协议，不再承担交互式 HTML 报告与课节的渲染或事件回传。

**人工向导**继续在 macOS/Windows 桌面端采用「密钥零经手（Host-Only Secret Handling）」模型。Agent 仅编排步骤定义与键名；所有敏感值输入、掩码展示与写入 `.env`、`credential-vault` 或 `gh secret` 全程由 Phytory 宿主直写，严禁进入 LLM 上下文或 `dsh` 会话日志。在 Git 仓写入 `.env` 前必须校验 `.gitignore` 忽略规则。此边界不随 HTML 沙箱移除而改变。

## Considered Options

- **仅输出 Bash `template.sh` 交由用户在外部终端运行**：可保留为脚本导出能力，但原生 Bash 脚本在 Windows 非命令行科研环境中可用性差，不能替代应用内人工向导。
- **将向导收集的凭证经对话表单回传给 Agent 再由 Agent 工具写入 `.env`**：无需单独做宿主表单写通道，但会导致明文密钥永久落入模型推理上下文与本地会话历史日志，违反凭证最小暴露原则。

## Consequences

- `.phytory/runtime/wizards/` 仅落盘步骤完成态、非敏感配置与键名清单（零明文密钥），断点续跑时由宿主实时探查 `.env` / `credential-vault` 键存在性决定自动跳步；若在 Git 工作区检测到 `.env` 未被 `.gitignore` 忽略，宿主阻断写入并提供一键补全 `.gitignore` 后继续。
- 人工向导的步骤定义、脚本导出、宿主敏感值写入与脱敏回执保留独立合约和验证；移除 HTML 沙箱及其桥接协议不得削弱明文密钥拒收、不可逆步骤边界确认或零密钥断点状态。
