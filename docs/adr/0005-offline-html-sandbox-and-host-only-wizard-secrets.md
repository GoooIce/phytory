---
status: accepted
---

# 离线受限 HTML 沙箱桥接与人工向导密钥零经手边界

Phytory 桌面端在科研内网与离线场景下需要直接呈现两类 Agent 生成的交互式 HTML 成品（**架构深化审计报告**与**状态化学习工作区**交互课节），同时**人工向导**需要在 macOS/Windows 桌面端收集外部平台 API 密钥、凭证或受限参数并写入本地环境。我们决定确立两条不可绕过的宿主安全边界：（1）所有应用内交互式 HTML 成品一律禁用外网 CDN，由宿主注入本地内置 Mermaid 与基础排版样式并在无 `allow-same-origin`、阻断外网请求的 `<iframe sandbox="allow-scripts">` 内渲染，仅通过严格 schema 校验的三类白名单 `postMessage`（`audit:select-candidate`、`teach:navigate-local`、`teach:submit-quiz-summary`）与画布回传协作，同时保留系统浏览器打开兜底；（2）**人工向导**在桌面端采用「密钥零经手（Host-Only Secret Handling）」模型，Agent 仅编排步骤定义与键名，所有敏感值输入、掩码展示与写入 `.env`、`credential-vault` 或 `gh secret` 全程由 Phytory 宿主直写，严禁进入 LLM 上下文或 `dsh` 会话日志，并在 Git 仓写入 `.env` 前强制校验 `.gitignore` 忽略规则。

## Considered Options

- **直接沿用上游公开 CDN（Tailwind/Mermaid CDN）并在无隔离的 Webview/同源 iframe 中加载 HTML 报告与课节**：实现成本最低，但在离线或受限科研内网下页面直接失效，且 Agent 生成的任意脚本若与工作台同源即可越权触达宿主 IPC 与本地文件系统。
- **仅在外部系统浏览器打开 HTML、仅输出 Bash `template.sh` 交由用户在外部终端运行**：隔离彻底，但割裂画布内候选项讨论与测验回流闭环，且原生 Bash 脚本在 Windows 非命令行科研环境中可用性差。
- **将向导收集的凭证经对话表单回传给 Agent 再由 Agent 工具写入 `.env`**：无需单独做宿主表单写通道，但会导致明文密钥永久落入模型推理上下文与本地会话历史日志，违反凭证最小暴露原则。

## Consequences

- 宿主须随包维护一份本地 Mermaid 与基础样式资源，并在加载 `teach` 课节时由宿主安全装配同学习工作区 `./assets/` 资源，避免依赖 `allow-same-origin`。
- 沙箱 iframe 内点击外部链接不直接导航，统一经宿主确认后交由系统浏览器打开；载荷不符合白名单 schema 的 `postMessage` 一律 fail-closed 丢弃。
- `.phytory/runtime/wizards/` 仅落盘步骤完成态、非敏感配置与键名清单（零明文密钥），断点续跑时由宿主实时探查 `.env` / `credential-vault` 键存在性决定自动跳步；若在 Git 工作区检测到 `.env` 未被 `.gitignore` 忽略，宿主阻断写入并提供一键补全 `.gitignore` 后继续。
