---
status: accepted
---

# 领域包平台收敛为本地最小内核并禁止底座学科硬编码

Phytory（禾络）开源 MIT 底座必须保持领域中立，所有垂直学科逻辑（如 GWAS、特定基因组版本、特定组学或临床计算管线）一律通过外挂 `.phytorypack` 领域包承载。但此前仓库一方面在底座残留了无法触达的 GWAS/RSI 图件与玉米参考基因组硬编码（`B73 / AGPv4`），另一方面在尚无线上发布领域包的情况下提前在 `apps/desktop/src/domain-packs/` 构建了远端在线查更新、在线升级与多版本回滚机制，增加了桌面宿主安全审查与测试维护成本。

依据 Spec #60 / Issue #65，我们决定：（1）**彻底清除 MIT 底座内残留的学科硬编码**（GWAS/Manhattan/RSI 逻辑、样式与 `B73 / AGPv4` 默认基因组常量），并以合规检查脚本防止回流；（2）**将领域包平台冻结并瘦身为本地最小内核**，仅保留离线本地 `.phytorypack` 归档导入、`integrity.sha256` 全文件与路径穿越校验、`hostContractVersion` semver 检查、多包静态符号碰撞检测、隔离面板路由（`phytory-app://app/domain-packs/<packId>/*`）、受管 Python sidecar 生命周期管理与本地只读数据集绑定，移除远端在线更新（`checkUpdate`/`applyUpdate`）与多版本回滚（`rollback`）；升级或降级领域包统一通过重新导入目标版本 `.phytorypack` 完成。导入后需重启后台引擎；切换前保留上一版文件供当前运行中的隔离面板使用，不提供回滚入口。

既有冻结 `EvidenceRecord` 的原始载荷、图形声明与显式溯源字段继续只读保留；没有显式 `provenance.genomeVersion` 时显示 `not_recorded`，不推断默认基因组。通用森林图、人工署名账本兼容层与 3D 素材预览继续保留。账本隔离、凭据零经手、Markdown 真源，以及 ADR-0004 通过 `workflowHooks` 注册刹车 1 确定性门禁的边界不变。

## Considered Options

- **连同领域包装载平台一并整块删除**：虽可立刻再减少约 4,300 行代码，但会破坏 MIT 领域中立底座的唯一合规扩展口，导致垂直学科能力既无法留在底座、又无处迁出。
- **继续维持完整的领域包在线商店/远程更新/多版本回滚状态机**：在当前零已发布生产领域包阶段属于过早抽象，持续引入远程下载与版本切换状态机复杂度。

## Consequences

- 桌面端零远端领域包网络轮询，与零遥测、本地优先边界及 ADR-0007 手动分发原则保持一致。
- `fixtures/smoke-fixture-pack/` 与 `scripts/smoke_packaged_app.mjs` 继续作为领域包最小内核的打包验收基准。
- 领域包 `manifest.json` 的扩展能力收敛为纯静态隔离面板、受管只读 sidecar、声明式**科研专项技能**注册与刹车 1 声明式校验钩子（ADR-0004）；不再支持 `loopTemplates`/`factoryTemplates` 后台触发器模板（随 ADR-0006 修订废止），旧清单字段继续按 #61 规则 warning 后忽略。
