---
status: accepted
---

# 退役安全模式并将桌面端凭据存储与启动恢复完全对齐 `dsh` 原生机制

本决策修订以下既有 ADR 的特定边界（各 ADR 其余条款继续有效）：修订 [ADR-0007](./0007-manual-release-distribution-and-signing-boundary.md)（废止保留 `--safe-mode` 与迁移前快照的条款，保留手动 GitHub Releases 分发、签名与校验基线）、[ADR-0014](./0014-model-connection-and-credential-boundary.md)（将桌面端凭据存储由 Electron `safeStorage` 加密 `CredentialVault` 修订为 `dsh` 原生 `@deepseek-ai/dsh-credentials-local`，保留桌面端独立 `dsh-home` 隔离、不读写 `~/.dsh` 及写只写边界）、[ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md) 与 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md)（移除**受控资产路由**上的全局 `safe_mode_active` 门禁及残留旧领域包痕迹）、[ADR-0031](./0031-desktop-native-menu-and-command-bridge.md)（从原生菜单「故障排查」移除「以安全模式重启…」与「打开备份目录」，从关于弹窗移除运行模式字段）以及 [ADR-0041](./0041-allow-first-read-paths-and-plaintext-local-data-with-policy-seams.md)（将第 3 条第 ① 项桌面端密钥存储统一收束至 `dsh` 原生 `0o600` 属主私有文件并保留 `ctx.credentials` 替换接缝，外部写操作与**受控桌面操控**的**运行时宿主审批**及 `blockSystemInput: true` 保持不变）。

在 [ADR-0034](./0034-generative-exploration-artifacts-and-domain-pack-retirement.md) 整体退役 `.phytorypack` 领域包体系后，桌面端仍遗留三组与 `dsh` 原生能力分叉且制造实际摩擦的自建机制：（1）`--safe-mode` 已失去原领域包停用对象，不仅在恢复页与关于弹窗残留「禁用全部领域包」文案、误拦**生成式微应用**所依赖的**受控资产路由**，还实际未跳过 `cordis.patch.yml` 用户补丁；（2）桌面端禁用 `dsh` 原生 `credentials` 插件并自建 Electron `safeStorage` 同步初始化 `CredentialVault`，导致 macOS 开发态或签名变动构建在冷启动即弹出钥匙串授权，点拒绝直接中断启动掉进恢复页；（3）桌面端另行维护了一套版本升级前整目录拷贝快照与目录隔离恢复流，而未复用 `@deepseek-ai/dsh-app-boot` 已内置的原生恢复原语 `sanitizeProfile`。为此，我们确立以下三项结构性决策：

1. **彻底退役安全模式（`--safe-mode`）并清扫旧领域包遗留文案**：
   - 全仓移除 `--safe-mode` 启动参数、`PHYTORY_SAFE_MODE` 环境变量、`phytory:recovery:restart-safe-mode` IPC、原生菜单「以安全模式重启…」、关于弹窗运行模式行、**受控资产路由**的 `403 safe_mode_active` 拦截、跨进程与前端全部 `safeMode` 分支，以及 `dsh-runtime-overlay` 中已无调用方的 `extraPatches` 参数。
   - [ADR-0040](./0040-desktop-voice-timeline-memory-cua-and-screen-ink-boundaries.md) 的**实时语音监听**、**桌面时间轴记忆**、**受控桌面操控**与**屏幕标注层**继续由其自身护栏保障：首次安装全部默认关闭、实验总开关门控、`blockSystemInput: true` 永久硬锁，以及顶栏与原生菜单「一键暂停全部感知与操控」。
   - 同步清扫工作台残留的旧领域包文案与死字段（包括 `workbench/src/lib/canvas-i18n/work-items.ts` 的领域包复现模板/探针文案与 `workbench/src/lib/session-canvas-handoff.ts` 的旧 `packId` 溯源行等）。

2. **桌面端凭据存储完全对齐 `dsh` 原生 `@deepseek-ai/dsh-credentials-local`**：
   - 取消桌面端运行时覆盖层对 `dsh` 原生 `credentials` 插件的禁用，整体移除自建的 `CredentialVault`（Electron `safeStorage` + `secrets.enc`）、`phytory-credentials` 覆盖插件与主进程 `credentials-rpc` 转发链，彻底消除应用启动与运行期的系统钥匙串授权弹窗。
   - 桌面端 API 密钥（`refs`）与 OAuth 令牌（`records`）直接由 `@deepseek-ai/dsh-credentials-local` 保存在桌面端隔离目录 `<dsh-home>/.credentials.yaml`（`0o600` 仅属主可读、POSIX 启动权限校验、原子写、不注入 Agent 环境变量），继续维持 [ADR-0014](./0014-model-connection-and-credential-boundary.md) 与 `~/.dsh` 的目录隔离及前端只写、零明文回读边界；**人工向导**的 `credential-vault` 写入/探测与设置页凭据区统一走 `dsh` 原生 `ctx.credentials`，并如实更新设置页存储说明。
   - **存量 `secrets.enc` 不做自动解密迁移**：直接忽略历史 `secrets.enc` 且不保留 `safeStorage` 兼容迁移代码，避免升级首启再弹一次钥匙串授权；存量用户按既有**模型接入**入口重新配置 Magpie 或登录 DeepSeek 即可写入 `.credentials.yaml`。

3. **启动恢复页与恢复机制完全对齐 `dsh` 原生（`sanitizeProfile`）**：
   - 移除 Phytory 自建的升级前整目录快照（`pre-migration-*`）、`quarantineAndRestore` 隔离目录恢复机制、备份目录运维入口（原生菜单「打开备份目录」）与相关 IPC。
   - 启动异常进入只读恢复页（`recovery.html`）时，仅提供与 `dsh` 原生对齐的三项动作：
     - **「重新尝试启动」**：直接重新启动后台引擎，不修改任何配置与用户数据；
     - **「重置配置补丁并重启」**：调用 `@deepseek-ai/dsh-app-boot` 原生 `sanitizeProfile(binName, profileDir, bundles)`，在不加载插件与不解析坏补丁的前提下将损坏的 `desktop-profile/cordis.patch.yml` 重命名为同目录 `.bak-<timestamp>` 备份并恢复默认组合包列表，随后重启（不改动用户画布、工作区数据与 `$DSH_HOME/cordis.patch.yml`）；
     - **「打开日志目录」**：打开应用日志目录供排查具体故障。

## Considered Options

- **保留并重新定义安全模式（补齐 `userLayer: false` 跳过用户补丁并放行生成式微应用）**：虽能提供进程级降级排查态，但在 `.phytorypack` 退役且 `dsh` 原生已提供一次性非破坏修复原语 `sanitizeProfile()` 的前提下，继续在主进程、协议层、宿主与前端 20+ 文件中维护全局 `safeMode` 状态机及退出引导得不偿失。
- **保留 Electron `safeStorage` 加密 `secrets.enc`，改为「非机密元数据索引 + 按需延迟解密」**：可维持磁盘密文以阻挡同 UID Agent 本地命令直接 `cat` 读文件，但仍需维护独立于 `dsh` 的 `CredentialVault` + `credentials-rpc` 双轨栈，且开发态与非固定签名 macOS 构建在首次发对话时仍会触发钥匙串授权弹窗；优先收敛至 `dsh` 原生实现并通过 `ctx.credentials` 保留替换接缝。
- **为存量 `secrets.enc` 增加一次性自动解密迁移**：会在升级首次启动时再触发一次 macOS 钥匙串授权弹窗并滞留 `safeStorage` 兼容代码，与彻底消除启动期授权弹窗的目标冲突。
- **在恢复页同时保留自建 `pre-migration` 快照与 `quarantineAndRestore`**：每次版本号变动整目录拷贝 `data/` 与 `dsh-home/` 并在故障页保留重型目录替换操作，增加桌面壳自维护复杂度且偏离 `dsh` 轻量原生恢复模型。

## Consequences

- **桌面端与协议层大幅减法**：实施阶段需移除 `apps/desktop/src/credential-vault.mjs`、`apps/desktop/src/dsh-credentials-plugin.mjs`、`apps/desktop/src/snapshots.mjs`（升级快照与目录隔离恢复）及对应的 `credentials-rpc`、`safeMode` 与旧恢复 IPC；新增「重试启动」与「调用 `sanitizeProfile` 重置配置补丁并重启」恢复通道；更新 `apps/desktop/shell/recovery.html`、`apps/desktop/src/menu.mjs`、`apps/desktop/src/about-dialog.mjs`、`packages/workbench-protocols/src/dsh-runtime-overlay.mjs`、`packages/workbench-protocols/src/confined-asset-resolver.mjs`、设置页 `ModelsAndCredentialsSection.tsx` / `DesktopCapabilitiesSection.tsx`、`/wizard` 凭据路径及残留旧领域包文案与对应测试。
- **安全模型显式透明与策略接缝保留**：桌面端凭据威胁模型与 `dsh` CLI / Web 完全一致——依托 `0o600` 属主文件权限、POSIX 严格权限拒绝加载、操作系统账户隔离与全盘加密，以及「不向 Agent 暴露路径与环境变量」审慎边界，不以文件权限防同 UID 进程主动读取；设置页须如实说明为隔离 `dsh-home` 下的只写本机私有凭据文件，不再宣称「OS Keychain / DPAPI 加密」。未来若需同 UID 级密文隔离，仍可通过 `dsh` 的 `ctx.credentials` 接口平级替换凭据提供方，不影响上层**模型接入**与**人工向导**契约。
- **术语表同步核验**：[GLOSSARY.md](../../GLOSSARY.md) 中的**网关凭证接入**与**账号授权登录**词条均未绑定 `safeStorage` 实现细节，且未收录「安全模式」，本次无需改动词条。
