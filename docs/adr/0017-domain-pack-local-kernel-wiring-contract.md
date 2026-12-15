---
status: superseded
superseded_by: 0034-generative-exploration-artifacts-and-domain-pack-retirement.md
---

# 领域包本地内核最小通用接线契约（hostContractVersion 2.0.0）

本决策扩展 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md) 与 [ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md)，冻结 Phytory MIT 底座面向外部 `.phytorypack` **领域包**的纯领域中立本地内核接线契约，并将 `DESKTOP_HOST_CONTRACT_VERSION` 从 `1.0.0` 直接升级至 `2.0.0`（当前零已发布生产领域包，不背负旧版 `dataset.json` 兼容债）。

现行 `1.0.0` 本地内核虽已具备离线归档验签、受管 Python 3.13 sidecar 监管、独立**数据集绑定**持久化与**工作区报表台**声明式扩展框架，但外部领域包在真实落地时存在四处结构性契约缺口：`sidecar-supervisor.mjs` 丢弃了已配置的绑定映射；打包态 Python `-I -B` 移除了 `versionDir` 的 `sys.path` 导致与开发态行为分裂；`dshPlugin.apply()` 早于 sidecar 启动且位于独立 `packagesDir` 无法导入底座内部模块，缺少官方动态端点服务，同时宿主在 `baseUrl: null` 时删除记录抹除了退避与熔断态；`.phytorypack` 内置 `skills/*/SKILL.md` 未零拷贝挂载进 `dsh` 技能发现与双模式 `/` 菜单。在不引入收费授权、在线商店或任何学科硬编码的前提下，我们决定确立以下四项外部契约：

1. **受管 Python sidecar 的数据集绑定透传与校验契约**：
   - **环境变量协议**：宿主启动受管 sidecar 时注入 `PHYTORY_DATASET_BINDINGS`（UTF-8 JSON 对象，仅包含**已通过启动预检校验**的槽位：`{ "<slotId>": { "path": "<absRealPath>", "schemaVersion": "<string|null>", "required": true|false } }`；无可用槽位时传 `{}`）与 `PHYTORY_DATASET_READONLY=1`，变量命名避开受管 Python 环境过滤的 `*_KEY` / `*_TOKEN` / `*_SECRET` 后缀。
   - **Markdown Frontmatter 版本入口与严格绑定校验**：`pack-manager.mjs` 的 `validateDatasetRequirement()` 统一采用 Markdown 文件首部 YAML frontmatter（`--- ... ---`）作为 `dataRequirements[].versionFile` 唯一格式（默认 `knowledge/index.md`），提取顶层标量 `schemaVersion` 与 `expectedSchemaVersion` 做精确字符串比对并同步写入 `PHYTORY_DATASET_BINDINGS`；彻底移除原未发布草案中的 `dataset.json` 与 `.json` 解析分支，不保留前向/旧格式兼容。`bindDataset` 拒绝未在 `manifest.dataRequirements` 声明的槽位，且目录校验失败时**默认拒绝落盘**并返回失败详情；同步支持显式解绑（`directoryPath: null`）；启动预检对**已绑定**的可选槽位（`required: false`）同样执行校验，校验失败不阻断 sidecar 启动，但**不透传**该槽位并输出降级横幅；绑定变更沿用 `ADR-0008` 的 `pendingRestart: true` 重启引擎生效语义，不做单包热重载。大文件可选 `checksums` 校验改为流式 SHA-256。
   - **打包态 `-I -B` 模块加载一致**：由 `sidecar-supervisor.mjs` 在受管启动包装中显式将 `versionDir` 注入 `sys.path`（仍禁用外部 `PYTHONPATH`），确保 `sidecar.entry` 与 `sidecar.module` 在开发态与打包态行为一致。

2. **`dshPlugin` 官方只读 sidecar 服务契约与五态生命周期**：
   - **官方 Cordis 服务**：`dsh` 宿主全局层通过 `ctx.provide('phytorySidecars', ...)` 暴露纯只读发现与订阅服务（外置插件通过 `export const inject = ['tools', 'phytorySidecars']` 声明依赖），提供三个稳定方法：`getEndpoint(packId)`（返回 `{ packId, baseUrl: string | null, status, updatedAt } | null`）、`getBindings(packId)`（返回与 sidecar 透传同源的已过检槽位浅拷贝映射）与 `onChanged(packId, listener)`（返回 `dispose` 清理函数）。原有 `Symbol.for('phytory.sidecarEndpoints')` 退回内部存储细节，不再作为外置契约。
   - **五态状态机与空端点保留**：`DESKTOP_SIDECAR_STATUSES` 扩充为 `['starting', 'ready', 'restarting', 'degraded', 'stopped']`。宿主收到 `baseUrl: null` 时必须保留 `{ baseUrl: null, status, updatedAt }` 而不删除条目；sidecar 崩溃进入退避重启窗口时立即通知宿主 `status: 'restarting'` + `baseUrl: null` 截断死端口；熔断统一落 `degraded` 并对齐**工作区报表台**与刹车 1 钩子的降级判别，同时主进程向渲染进程推送 `DOMAIN_PACKS_STATUS_CHANGED`。

3. **领域包内置 `skills/` 零拷贝挂载与双端分层门控契约**：
   - **零拷贝只读挂载与强一致校验**：由 `thoughtdag` 宿主插件注入 `skills` 服务并注册通用只读 `domain-packs` `SkillProvider`，直接从解包目录 `packages/<packId>/versions/<semver>/skills/*/SKILL.md` 按需读盘并透传 `resourceBase: { kind: 'directory', path }`，严禁向用户工作区拷贝文件。领域包注册技能限定 `role: 'research-action'`；`manifest.json` 支持轻量索引指针（`skillsIndex` / `quickTasksIndex`，指向经 `integrity.sha256` 验签的包内 JSON 文件）与小包内联数组双形态，`manifest-validator.mjs` 强制校验名称符合 `dsh` 硬约束 `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`、校验全部声明条目与 `SKILL.md` frontmatter（`name`、`description`、`disable-model-invocation` 与 `invocationPolicy`）精确一致，并保留对底座 29 项保留技能、`ask-*`、退役名及其他已启用领域包的全局静态符号碰撞检测；同时在 `2.0.0` 下将 `BASE_RESERVED_SYMBOLS.presets` 补全为 `['standard', 'ptc', 'minimal', 'cordis']`，以顶层 `manifest.domainMode`（见 [ADR-0018](./0018-domain-mode-dynamic-skill-mounting.md)）取代旧 `workbenchExtensions.presets`。
   - **扁平 kebab-case 命名与工作区覆盖边界**：受 `dsh` 名称正则与斜杠手势解析限制，不支持 `:` 或 `/` 命名空间，采用不强制拼接 `<packId>-` 的扁平 kebab-case 命名配合全局静态防碰撞；允许工作区 `.dsh/skills/` 同名本地定制覆盖，但底座 `POST /thoughtdag/api/skills/check-invocation` 仍硬性守护 `user-only` 调用权红线。
   - **数据集就绪双端分层门控**：`manifest.skills[]` 新增通用字段 `requiredDatasetSlots?: string[]`（与 `reportPresets[].datasetRequirements` 同源）。当所需槽位未绑定或未通过启动校验时：**模型侧**（`<available_skills>`、`skill` 工具与 `SkillProvider` 激活）不暴露该技能，防止 Agent 在无数据时盲调报错；**用户侧**（**画布模式**与**会话模式** `/` 菜单及**工作区报表台**对应预设卡）保留条目可见并标为未就绪/禁用态，明确提示缺失槽位并引导至设置页完成**数据集绑定**。仅当 `requiresWorkspaceSignals` 不满足时彻底隐藏。

4. **兼容版本门禁与非 Python 领域包 `pythonMinor` 豁免**：
   - `DESKTOP_HOST_CONTRACT_VERSION` 由 `1.0.0` 升级为 `2.0.0`。鉴于当前尚无对外发布的生产领域包，不保留旧版 `dataset.json`（`.json`）`versionFile` 兼容分支；新领域包声明 `compatibleHostContract: "^2.0.0"`，在旧版底座导入时 fail-closed 拦截。
   - 当**领域包**既未声明 `sidecar` 又未声明 `runtime: "python"` 的**领域包 MCP 服务**（如纯技能包、纯静态扩展包或仅含 Node `stdio` MCP 的领域包，详见 [ADR-0019](./0019-domain-pack-mcp-and-quick-tasks-contract.md)）时，允许省略 `manifest.pythonMinor`；仅在声明了 `sidecar` 或 Python 运行时 MCP 服务时由 `manifest-validator.mjs` 与 `semver-contract.mjs` 强制校验 `pythonMinor` 与底座受管 Python 次版本一致，避免底座升级 Python 时误拦非 Python 领域包。

## Considered Options

- **保留 `dataset.json` 作为默认格式或双轨兼容 `.json` + `.md` frontmatter**：会迫使外部采用纯文本 Markdown 知识目录契约的数据包额外维护一份重复的 `dataset.json` 适配头，或在零历史生产包阶段白白背负双解析器分支。

- **允许 `bindDataset` 对校验失败目录先行落盘或引入单包 sidecar 热重载**：前者会污染 `bindings.json` 并在下次启动制造模糊告警；后者会与已在启动期固定的 `dshPlugin` 配置、技能目录与报表预设产生状态分裂，违背 `ADR-0008` 最小本地内核边界。
- **通过事件总线、静态 `config.baseUrl` 或托管代理 `fetch()` 暴露 sidecar 端点**：静态 `config` 受 `dsh` 先于 sidecar 启动的时序限制无法获取动态端口；纯事件总线缺少同步初值读取；在底座额外封装 HTTP 客户端抽象会增加不必要的契约耦合，而纯发现/订阅服务足以让插件直接使用 Node 原生 `fetch`。
- **强制 `<packId>-<skill>` 前缀命名空间**：虽可进一步压缩与用户主目录技能的撞名概率，但会显著拉长 `/` 斜杠命令输入长度，在已有全局静态碰撞检查与学科词根命名的前提下收益不及可用性成本。
- **数据集未就绪时在 `/` 菜单与报表台双端彻底隐藏领域包技能与预设**：会破坏用户刚导入 `.phytorypack` 尚未绑定数据时的可发现性，易误判为领域包加载失败；改为模型侧隐藏 + 用户侧未就绪引导态可同时避免模型误调与用户困惑。
- **保持 `hostContractVersion` 为 `1.0.0` 且仅在 `ADR-0008` 末尾追加附录**：会令新领域包无法在导入期静态区分底座是否已具备绑定透传与 `phytorySidecars` 服务，且会把新契约混入 `ADR-0008` 既有的历史瘦身裁定中。

## Consequences

- **桌面宿主与协议层（`apps/desktop/src/`、`packages/workbench-protocols/src/`）**：后续实施切片需将 `DESKTOP_HOST_CONTRACT_VERSION` 升至 `2.0.0`，扩充 `DESKTOP_SIDECAR_STATUSES` 为 5 态，升级 `sidecar-supervisor.mjs`、`controller.mjs`、`pack-manager.mjs`（切换 `versionFile` 为 Markdown YAML frontmatter、默认 `knowledge/index.md`、移除 `.json` 分支并改流式 SHA-256）、`manifest-validator.mjs` 与 `semver-contract.mjs`（无 `sidecar` 且无 `python` 运行时 MCP 时豁免 `pythonMinor`）、`host-entry.mjs` 与 `main.mjs`，并补齐设置页数据槽位绑定/解绑 UI 与 `DOMAIN_PACKS_STATUS_CHANGED` 推送。
- **`dsh` 桥接与双模式工作台（`workbench/dsh/`、`workbench/src/`）**：`thoughtdag` 需注入 `skills` 并提供 `phytorySidecars` Cordis 服务与 `domain-packs` `SkillProvider`，贯通 `GET /thoughtdag/api/skills`、`POST /check-invocation`、`workspace-reports.mjs` 的 `datasetRequirements`/`workspaceSignals` 过滤，以及补齐 `SessionChatPane.tsx` 丢失的 `workspaceSignals` 与双模式 `/` 菜单的未就绪提示态。
- **夹具与合规验证**：`fixtures/smoke-fixture-pack/` 需更新为 `^2.0.0` 完整示范（包含 `manifest.domainMode`、动态 `skillsIndex`/`quickTasks`、本地桩 Node `stdio` MCP、`inject = ['tools', 'phytorySidecars']`、`output: { schema, render }`、Markdown frontmatter `versionFile`、`PHYTORY_DATASET_BINDINGS` 读取与 `skills/` 挂载），且全部底座改动须继续通过 `scripts/check_base_compliance.mjs` 领域中立门禁（同步扩展拦截外部生信/学科资产硬编码泄漏）；同步更新 `apps/desktop/tests/domain-packs-lifecycle.test.mjs` 中的 `versionFile` 单测夹具。
