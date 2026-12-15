---
status: superseded
superseded_by: 0034-generative-exploration-artifacts-and-domain-pack-retirement.md
---

# 领域包开发套件分发模式、经典离线面板脚本与同级 MCP 模块打包契约

本决策扩展 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md)（MIT 底座领域中立与本地最小领域包内核）、[ADR-0017](./0017-domain-pack-local-kernel-wiring-contract.md)（`hostContractVersion 2.0.0` 接线契约）、[ADR-0019](./0019-domain-pack-mcp-and-quick-tasks-contract.md)（**领域包 MCP 服务**）、[ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md)（**受控资产路由**、**演示态**与**本地前置脱敏门禁**）及 [ADR-0023](./0023-domain-pack-showcase-views-and-cases.md)（全禾络三主题同步与离线隔离面板），解决多个独立外部**领域包**仓库并行演进时产生的打包器、卫生校验、隔离面板宿主桥接与 Node `stdio` MCP 运行时多份复制与行为漂移问题。

各外部生产**领域包**仓库与底座夹具（`fixtures/smoke-fixture-pack`）均以独立 Git 仓库运作，保持 `"dependencies": {}` 与纯 Node 离线 CI（不执行 `npm install`、不强依赖底座检出），且底座尚未对外发布 npm 包。此前各包各自拷贝 `frontmatter`、`zip-writer`、`packager`、`check_hygiene`、面板 `postMessage` 桥接与 JSON-RPC `stdio` 循环，已导致跨仓同步改包成本高企及多项现网盲区（例如面板 `.js` 语法检查遗漏、保留符号清单与底座脱节、MCP 帧格式与错误码漂移，以及人为禁止同级 `mcp/*.mjs` 导入迫使千行领域 schema 复制分叉）。我们决定确立以下三项跨仓架构边界：

1. **MIT 底座单一真源 + 外部仓 SHA 校验同步快照（领域包开发套件）**：
   - 在 MIT 底座新增零外部依赖、纯领域中立的 `packages/domain-pack-sdk/` 作为**领域包开发套件（Domain Pack SDK）**唯一真源，直接复用底座 `frontmatter`、`zip-archive`、`BASE_RESERVED_SYMBOLS`、`manifest-validator` 与 `confined-asset-contract` 等权威契约，严禁混入任何具体学科词根、数据或模型（继续受 `scripts/check_base_compliance.mjs` 硬性门禁约束）。
   - 各外部**领域包**仓库通过单一确定性同步命令将 SDK 冻结快照（含逐文件 SHA-256 校验清单）同步至仓内受控目录（如 `vendor/phytory-pack-sdk/`），继续维持外部仓 `"dependencies": {}` 与零 `npm install` 的纯 Node 离线 CI；Tier-2 冒烟与同步校验门禁强制核对外部仓快照与 MIT 底座真源逐字节一致。
   - SDK 导出接缝按标准 ESM 包组织，确保未来若将 `@phytory/domain-pack-sdk` 发布至 npm / 包仓库时，外部仓仅替换依赖获取方式而无需重写调用代码；最终打出的 `.phytorypack` 归档仅内联打包所需离线面板桥接与零依赖 MCP 运行时，保持零外部运行时依赖。

2. **隔离面板全仓统一采用零构建离线经典脚本（`<script defer>`）**：
   - 所有**领域包**隔离微面板（`<iframe sandbox="allow-scripts">`）统一在 `pack/panel/index.html` 中使用离线经典脚本（`<script defer src="...">`），禁用 `<script type="module">`，以保证在不透明源（`Origin: null`）、自定义协议与本地静态预览下零模块 CORS 差异，并使 SDK 只需提供单一离线经典面板客户端桥接运行时、由统一卫生门禁覆盖全部领域包。
   - 含复杂前端逻辑或三维渲染的外部**领域包**采用「入库经典 IIFE 第三方渲染包 + 零 DOM 副作用的双载无头控制器（浏览器 `<script defer>` 加载、Node 测试直接导入）+ 薄渲染适配器 + SDK 离线经典桥接」形态，在不引入外部仓构建依赖的前提下彻底退役假 DOM 沙箱与全局测试泄漏。

3. **废止 MCP 单文件自包含禁令，确立同级 `mcp/*.mjs` 打包与统一 `stdio` 协议契约**：
   - 允许随包本地 Node `stdio` **领域包 MCP 服务**在归档内 `mcp/` 目录下以相对路径导入同级辅助模块（如 SDK 共享零依赖 `stdio` 运行时与单一领域 schema 模块），所有同级文件均纳入 `.phytorypack` 的 `integrity.sha256` 全文件验签链与受管 `ELECTRON_RUN_AS_NODE=1` 运行时限域，仍严禁引用归档外路径或第三方 `node_modules`；废止人为的 `ERR_MCP_NOT_SELF_CONTAINED` 规则。
   - 统一 SDK 零依赖 Node `stdio` MCP 运行时行为：同时支持 `Content-Length` 与 NDJSON 双帧并按请求帧格式自动回声、强制有界 stdin 缓冲、退出前排空在途请求并抑制 `EPIPE`、未知 `tools/call` 工具名统一返回符合 MCP 规范的 JSON-RPC `-32602`（`Invalid params`，保留未知方法如 `server/discover` 返回 `-32601`）。

## Considered Options

- **立即发布 `@phytory/domain-pack-sdk` 至 npm / GitHub Packages 并要求所有外部仓运行 `npm ci`**：虽更接近常规 JS 包分发，但 MIT 底座当前尚未建立公开 npm 发布与私仓鉴权体系，且会破坏各外部领域包当前零 `npm install`、纯 Node 22 的极速离线 CI 边界；保留标准包接缝 + 同步快照可在今天零发布债落地并保留未来无痛切换路径。
- **使用 Git Submodule 或强制 `PHYTORY_BASE_DIR` 检出路径直接引用底座**：虽免去仓内快照目录，但会引入 submodule 指针漂移、私有仓跨仓 CI 令牌配置与离线单仓 `npm run check` 失效问题。
- **放开隔离面板 `<script type="module">` 并在卫生门禁中撤回经典脚本约束，或在外部仓引入 `esbuild` 构建步**：放开 `type="module"` 会让离线预览与不透明源沙箱持续面临模块 CORS 差异并迫使 SDK 维护双格式桥接；引入 `esbuild` 则会打破外部仓零 `npm install` 的纯 Node 离线 CI。
- **继续维持 MCP 单文件自包含禁令并通过构建期 bundler 拼接**：增加额外打包复杂度与源码行号偏移，而 MIT 底座解包目录已天然支持经 `integrity.sha256` 验签的同级 `mcp/*.mjs` 导入。

## Consequences

- **MIT 底座（`packages/domain-pack-sdk/`、`scripts/`、`fixtures/smoke-fixture-pack/`）**：需在 MIT 底座建立纯领域中立的 `packages/domain-pack-sdk/`（涵盖打包/归档/卫生校验、离线面板客户端桥接、零依赖 Node `stdio` MCP 运行时与 Tier-2 夹具）及确定性同步/漂移校验命令；`fixtures/smoke-fixture-pack/` 切换为第 4 个消费者适配器并同步更新其 `-32602` 未知工具断言。
- **外部领域包仓**：各外部仓引入受 SHA 校验的 `vendor/phytory-pack-sdk/` 快照并删除重复打包/卫生代码与重复 MCP/桥接循环，统一补齐离线 CI 与经典面板脚本约束，消除跨文件重复 schema 分叉。
- **术语同步**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 已同步新增**领域包开发套件（Domain Pack SDK）**术语。

## 修订记录（2026-12-11：唯一准入真源、多来源构建与运行时开发态存根）

为彻底消除宿主与 SDK 双份校验实现漂移、收拢多子域外部包适配器复杂度并消除跨仓 945 行 MCP 运行时噪声副本，修订补充以下四项边界：

1. **宿主契约模块原样快照与准入唯一真源**：`sync-sdk.mjs` 将 MIT 底座权威 `domain-mode-contract.mjs` 与零导入 `semver-contract.mjs` 逐字节原样快照至 `vendor/phytory-pack-sdk/`，并确定性渲染零外部导入数据模块 `phytory-skills-catalog.mjs`；SDK `packager.mjs` 直接调用 `validateDomainModeConfig`、`validateSkillFrontmatterObject`、`validateSkillFrontmatterConsistency`、`validateDomainPackSkillsIndex`、`validateDomainPackQuickTasksIndex`、`validateDomainPackMcpServers` 与 `parseSemver`/`isValidSemverRange`，删除重复 `SEMVER_RE` 及离线快照下始终为空的 `selfVerifyWithBase` 相对路径动态导入，保证「SDK 打包通过 ⇒ 宿主 `validateAndVerifyPackEntries` 通过」可验证不变量。
2. **移除 SDK 独有伴生保留名**：从 `reserved-symbols.mjs` 与 `sync-sdk.mjs` 移除 `RESERVED_COMPANION_SKILLS`，保留技能名清单完全派生自 MIT 底座权威技能目录（ADR-0008），保证宿主与 SDK 保留名拦截完全对称。
3. **唯一入口 `buildStandardDomainPack` 扩展声明式多来源 `skillSources[]` / `quickTaskSources[]`**：在保留单 `packDir` 作为 1 来源默认形态的前提下，支持多来源目录、显式排除清单与跨来源 `ERR_DUPLICATE_SKILL` 失败关闭检测；组级 `redactionGate: true` 采用**失败关闭叠加（fail-closed additive）**语义——敏感组内任务只能追加不能通过 `redactionGate: false` 关闭脱敏门禁。
4. **开发态单行 MCP 运行时重导出存根（「归档 ≠ 源码」的唯一受控例外）**：外部领域包仓内 `src/mcp/mcp-stdio-runtime.mjs` 改为单行开发态重导出存根（`export * from '../../vendor/phytory-pack-sdk/mcp-stdio-runtime.mjs';`），由 `sync-sdk.mjs` 写入并由 `sync-sdk --check` 与 `hygiene.mjs` 逐字节校验。打包阶段 `collectMcpServerFiles` 自动跳过该开发存根，由 `ensureSdkMcpRuntimeSibling` 向归档 `mcp/mcp-stdio-runtime.mjs` 注入规范零依赖运行时字节（非存根篡改副本仍以 `ERR_MCP_RUNTIME_DRIFT` 失败关闭）。该文件是本契约中「归档字节 ≠ 源码字节」的唯一受控例外。
