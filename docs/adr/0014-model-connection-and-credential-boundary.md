---
status: accepted
---

# 统一模型接入入口、Magpie 网关凭证写入与桌面端 DeepSeek 账号回环授权边界

本决策补充 [ADR-0005](./0005-offline-html-sandbox-and-host-only-wizard-secrets.md)（人工向导工作区 `.env` 密钥边界不受影响）与 [ADR-0010](./0010-canvas-chrome-hierarchy-and-execution-channel.md)（顶栏**执行通道**消费宿主已注册模型目录），并正式确立桌面端与 Web 端统一的**模型接入（Model Connection）**架构与凭证边界。

既有实现存在三处割裂：（1）桌面端按目录隔离策略将 `DSH_HOME` 独立在应用数据目录 `dsh-home` 且不读写 `~/.dsh`，导致外部 `magpie` 工具写入 `~/.dsh/settings.yaml` 的模型路由在桌面端不可见，应用内又缺少直接的 Magpie 接入表单；（2）桌面端运行时覆盖层（`apps/desktop/src/runtime-overlay.mjs`）禁用了 `deepseek-account`、`llm-deepseek-account` 与 `account-controller`，但左下角仍挂载上游 `dsh` 的 `ui-settings-account` 菜单，点击「登录」无后端承接，且即便启用也会因桌面端自定义协议源（`phytory-app://app`）未被 `dsh-deepseek-account-platform` 的 loopback 回调校验接受而失败；（3）上游首启引导弹窗与「更多 → 登录」两步入口在桌面端既偏离 Magpie 优先路径，又残留指向 DeepSeek 官方飞书问卷的「联系我们」。我们决定确立以下六项边界：

1. **保持桌面端与 `~/.dsh` 严格目录隔离，不隐式导入全局配置**：
   - 桌面端继续以应用隔离数据目录 `dsh-home` 与 OS 加密 `CredentialVault`（`secrets.enc`）作为唯一宿主存储，不读取也不迁移 `~/.dsh/settings.yaml` 或 `~/.dsh/.credentials.yaml`。
   - **网关凭证接入**以用户在 Phytory 接入弹窗中提交的 API 地址与密钥为唯一真源。
2. **Magpie 作为默认首屏网关接入路径（单路由优先、协议可切、保调优、有兜底）**：
   - 接入弹窗首屏默认提供 Magpie 表单（API 地址兼容远端 `https://` 与本机 `http://127.0.0.1:...` 网关 + 写只写 API 密钥），通过 `dsh` 标准 `settings.mutate` 与 `credentials.set` 在宿主 `llm-pi-ai` 写入单条 `magpie` 路由（默认协议 `openai-completions`，折叠提供 `openai-responses` 与 `anthropic-messages` 切换）。
   - 提交时由宿主经 `llm/discoverModels` 自动拉取 `/models` 列表；若网络、鉴权或 `/models` 禁用导致发现失败，留在表单内明确报错并展开「手动输入模型 ID」兜底字段（满足 `llm-pi-ai` 至少声明 1 个模型的校验约束）。
   - 编辑已有 `magpie` 路由（例如 Web 端已有带 `reasoningEfforts` / `contextWindow` / `compat` 调优的配置）时，按模型 ID 合并保留既有逐模型参数，不因改密钥或改地址粗暴清空调优项，并提供显式「重新拉取模型列表」操作。
   - 若接入前宿主尚无任何可用模型，接入 Magpie 成功后自动将宿主 `agent-default-model` 切至首个可用 Magpie 模型；若此前已有可用默认模型（如已登录 DeepSeek），保持原默认不强行覆盖。
3. **桌面端重新启用 DeepSeek 账号 OAuth 登录并修正回环回调源**：
   - 桌面端 `apps/desktop/src/runtime-overlay.mjs` 恢复启用 `deepseek-account`、`llm-deepseek-account` 与 `account-controller`，grant 与设备记录复用现有 `DesktopVaultCredentialProvider` 写入 OS 加密 `CredentialVault`（`secrets.enc`）。
   - 由 Phytory 自有登录交互调用 `account.startSignIn` 时，在桌面端从宿主注入的 `__DSH_TRANSPORT__.streamBaseUrl` 提取本机 loopback 源（`http://127.0.0.1:<port>`）作为回调源（Web 端沿用 `window.location.origin`），经系统浏览器完成 OAuth 授权。
   - **网关凭证接入**（Magpie）与**账号授权登录**（DeepSeek）在宿主内互不互斥，可同时存在并由画布**执行通道**按模型自由切换。
4. **桌面端与 Web 端统一接管左下角入口与首启凭据引导**：
   - 在 `workbench/dsh/client.js` 中统一覆写 `settings.launcher` 与 `settings.onboarding`（`id: deepseek-official`）槽位，桌面端与 Web 端采用同一套交互与底层 `dsh` RPC 契约。
   - **未接入态**：左下角直接呈现显著的「登录 / 接入模型」主按钮，单击直接弹出接入弹窗（默认 Magpie 表单 + 清晰切换至「DeepSeek 账号登录」）；首启欢迎公告后若无任何可用模型，弹出同一套弹窗并提供「稍后配置」跳过入口。
   - **已接入态**：左下角展示当前连接状态（Magpie 状态 / DeepSeek 账号名），单击弹出紧凑管理菜单（管理 Magpie 配置、登录或退出 DeepSeek、打开宿主设置），移除上游菜单中指向 DeepSeek 官方飞书问卷的「联系我们」。
5. **写只写（Write-Only）密钥安全边界与设置页对齐**：
   - 接入表单收集的 Magpie 密钥仅通过宿主受认证写只写接口（`credentials/set`）落入本机凭证库（桌面端 OS 加密 `CredentialVault`，Web 端 `$DSH_HOME/.credentials.yaml`），严禁写入 `localStorage`、URL 或画布快照，且永不向渲染进程回读明文。
   - 再次打开编辑表单时密钥框始终留空，仅基于脱敏 `CredentialInfo` 显示已保存状态（留空保持不变），并提供「断开并清除 Magpie」一键删除路由与对应凭证键。
   - 同步更新 `workbench/src/evidence/SettingsRoute.tsx` 中「本机凭证保险库」卡片说明，将其原「不提供渲染进程直连 API Key 表单」措辞修订为反映写只写宿主机密通道模型，并提供直达接入弹窗的快捷按钮；[ADR-0005](./0005-offline-html-sandbox-and-host-only-wizard-secrets.md) 定义的人工向导工作区 `.env` 密钥边界保持不变。

## Considered Options

- **桌面端直接读取或自动迁移 `~/.dsh/settings.yaml` 与 `~/.dsh/.credentials.yaml`**：虽能让已有本机 `magpie` 用户的桌面端开箱出现模型，但破坏桌面端独立沙箱隔离承诺，且会把明文 `.credentials.yaml` 或外部 CLI 工具的变更耦合进桌面端状态，升级与排障边界模糊。
- **Magpie 默认按三协议同时创建 `magpie` / `magpie-responses` / `magpie-anthropic` 三条路由**：在多协议聚合网关上可覆盖按协议分流的模型，但对多数单一 OpenAI 兼容网关会造成重复路由与模型列表污染；采用单路由默认 + 折叠协议选择可在默认路径保持简洁，必要时仍可通过高级设置补齐多协议路由。
- **继续在桌面端禁用 `deepseek-account`，仅支持 DeepSeek API Key**：实现更小、无需处理系统浏览器 OAuth 回环回调，但无法满足用户直接用 DeepSeek 账号免手动复制 Key 登录的需求，且导致桌面端与 Web 端能力分裂。
- **静默跳过首次启动的凭据引导弹窗**：可让用户更快直达空白画布，但桌面端首次安装后无任何可用模型时，发起首个思维节点对话才会报错，打断初次体验；用统一的 Magpie/DeepSeek 弹窗承接并提供「稍后配置」可兼顾首次引导与免阻断浏览。

## Consequences

- `apps/desktop/src/runtime-overlay.mjs` 需移出 `deepseek-account`、`llm-deepseek-account` 与 `account-controller` 的禁用项，并同步更新 `apps/desktop/tests/credential-vault-and-runtime.test.mjs` 的断言与覆盖测试。
- `workbench/dsh/client.js` 需新增统一的**模型接入**弹窗与两态左下角入口（覆写 `settings.launcher` 与 `settings.onboarding` 的 `deepseek-official` 槽位），并在桌面端正确传递 `globalThis.__DSH_TRANSPORT__.streamBaseUrl` 的 origin 作为 OAuth 回调源。
- `workbench/src/evidence/SettingsRoute.tsx` 需更新本机凭证保险库说明文案并增加通过宿主桥接唤起模型接入弹窗的快捷入口。
- 实施 UI 改动前需按 `.agents/rules/stitch-workflow.md` 对齐弹窗与侧栏入口视觉，并在桌面端与 Web 端实机核验 Magpie 接入、模型拉取兜底、DeepSeek 浏览器 OAuth 回环回调与退出清理全链路。
