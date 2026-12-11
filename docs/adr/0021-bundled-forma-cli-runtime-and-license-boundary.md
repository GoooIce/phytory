---
status: accepted
---

# 底座集成平台原生 Forma CLI 受管运行时与 MIT / GPLv3 聚合合规边界

本决策补充 [ADR-0007](./0007-manual-release-distribution-and-signing-boundary.md)（手动发布、Apple 公证、SignPath 签名与构建溯源）、[ADR-0008](./0008-minimal-local-domain-pack-kernel.md)（MIT 领域中立底座与本地最小领域包内核，其中明确保留底座 3D 素材预览）以及 [ADR-0019](./0019-domain-pack-mcp-and-quick-tasks-contract.md)（KV Cache 与上下文预算边界），确立 Phytory 桌面端将 Forma 无头 3D 建模引擎作为默认内置能力接入时的许可边界、平台分发形态、Agent 调用契约与降级策略。

上游 `wrong-nebula/forma` 自 `v0.4.2` 起协议由 MIT 变更为 `GPL-3.0-or-later`，且官方 Release 仅提供 Linux 静态 musl 二进制；而 Phytory 桌面端为 MIT 开源底座，正式发布目标为 `darwin-arm64` 与 `win32-x64`，并受 `scripts/check_base_compliance.mjs` 合规门禁与 `CODE_SIGNING_POLICY.md` 签名规则约束。对此，我们决定按以下四条边界落地：

1. **版本锁定与 MIT / GPL-3.0-or-later 独立进程聚合边界**：
   - 锁定维护分支 `GoooIce/forma` 的 `v0.4.6` 发布（commit `8d9642ae39773206580db5689ce049fe3597339b`，协议 `GPL-3.0-or-later`），该版本由公开 GitHub Actions 产出 `darwin-arm64`（arm64 thin Mach-O）与 `win32-x64`（静态 CRT，免 VC++ 运行库）原生包及 `SHA256SUMS.txt`。
   - 严格遵守 GPLv3 §5 独立程序聚合（aggregate）边界：仅随安装包分发未修改的独立原生可执行文件，并通过独立子进程调用，严禁将任何 GPL 代码静态/动态链接或复制进入 MIT 底座，亦严禁抄录上游同样受 GPL-3.0-or-later 约束的 `SKILL.md`（Phytory 配套技能须独立原创为 MIT 协议）。
   - 同步履行 GPLv3 §6 与仓库合规要求：在 `THIRD_PARTY_NOTICES.md` 与打包产物 `Contents/Resources/runtime/forma/LICENSE` 中保留完整 GPL-3.0 协议文本、版权与上游来源；在 `.github/workflows/release.yml` 中随 GitHub Release 一并附带经 SHA-256 校验的锁定版本源码归档（`forma-v0.4.6-source.tar.gz`）；在 `scripts/check_base_compliance.mjs` 中仅对显式声明的独立受管二进制清单增设精准白名单豁免（对标 `dsh-runtime` 弱 copyleft 豁免机制），不放宽 MIT 源码、npm/Python 依赖与 `.dsh/skills/` 的 copyleft 拦截。

2. **归入底座受管运行时并仅打包目标平台的单个 `forma` CLI 二进制**：
   - 将 Forma 定位为领域中立的**底座受管运行时（Base Managed Runtime）**，与只读 CPython 3.13 同级并列于 `Contents/Resources/runtime/forma/`，不引入「预装默认领域包」概念。
   - 新增 `packaging/forma-runtime/forma-standalone.json`（对标 `packaging/python-runtime/python-standalone.json`），锁定 `darwin-arm64`（`forma-macos-arm64.tar.gz`）、`win32-x64`（`forma-windows-x86_64.zip`）与对应源码归档的 URL、版本、commit SHA 及 SHA-256。
   - 新增 `scripts/build_forma_runtime.mjs` 按当前目标平台下载并校验对应压缩包，**仅提取单个 `forma` / `forma.exe` CLI 二进制**（丢弃压缩包内的 `forma-mcp`）与 `LICENSE` 写入 `.build/runtime/forma/` 并生成含文件 SHA-256 的 `runtime.json` 完整性清单。
   - 接入既有跨平台签名链：macOS 由 `scripts/sign_macos_runtime.mjs` 以 Developer ID 与 hardened runtime（`--options runtime --timestamp`）重签 `runtime/forma/forma`（覆盖上游 ad-hoc 签名）并随 `.app`/`.dmg` 完成公证与装订；Windows 将 `resources/runtime/forma/forma.exe` 加入 `scripts/package_desktop.mjs` 的 `win-core-pe-manifest.json` 核心 PE 清单（总核心 PE 数由 4 增至 5，仍满足 `< 10` 上限）。

3. **底座受管工具 `run_forma`、MIT 原创 `/forma` 技能与既有预览复用**：
   - 对齐 `run_statistical_chart`（`workbench/dsh/stat-chart-tool.mjs`），在底座 `ctx.tools` 注册紧凑单工具 `run_forma`（支持 `eval` / `render` / `draw` / `inspect` / `lint` / `spec`），经 `execFile`（`shell: false`）直接启动验签后的 `forma` 二进制，执行模型密钥环境变量剥离，并接入活跃任务登记与**实读回执（Tool-Read Receipt）**。
   - 强制工作区路径隔离：画布/会话已绑定本地工作区时，`run_forma` 将所有 `--out` / `--render` / `--draw` 输出路径与 `--allow-import-dir` 严格约束在工作区根目录内，拒绝路径穿越（`..`）与越界绝对路径；未绑定工作区时强制追加 `--no-fs` 并禁止落盘导出。同时向受管子进程环境暴露 `PHYTORY_FORMA_BIN` 供脚本按需调用，不前置修改全局 `PATH`。
   - 新增 MIT 原创**科研专项技能** `/forma`（`.dsh/skills/forma/SKILL.md` 及 `packages/workbench-protocols/src/phytory-skills-catalog.mjs` 中 `role: 'research-action'`、`invocationPolicy: 'composable'`），允许用户显式调用或 Agent 在 3D 零件、实验装置与结构图任务中按需组合调用。
   - 本次不新增专用前端 3D 交互卡片、独立建模面板或 `.step`/`.3mf` 前端解析器；落盘到工作区的 `.glb` / `.stl` / `.obj` / `.png` / `.svg` 直接复用现有 `Model3dPreviewView`、图片/矢量预览与**资料阅读器（Source Reader）**。

4. **打包态 fail-closed、开发态软降级与双平台冒烟门禁**：
   - 打包态（`isPackaged`）下 `apps/desktop/src/forma-runtime.mjs` 仅接受 `Contents/Resources/runtime/forma/runtime.json` 并校验 SHA-256，缺失或篡改即失败；将 Forma 真机执行冒烟（`eval` + `.glb`/`.png` 导出校验）纳入 `scripts/smoke_packaged_app.mjs`，并新增 `.github/workflows/forma-runtime.yml` 在 `macos-15` 与 `windows-latest` 上独立验证双平台运行时。
   - 非打包开发态依次回退 `.build/runtime/forma/` → `PHYTORY_FORMA_BIN` → 系统 `PATH` 中的 `forma`；全缺失时不阻断桌面端离线启动与非 Forma 常规测试，仅在调用 `run_forma` 时返回明确提示（引导执行 `node scripts/build_forma_runtime.mjs`）。

## Considered Options

- **锁定上游最后一个 MIT 版本 `v0.4.1`**：可避免 GPLv3 §6 源码随发与合规白名单豁免，但会永久失去 `v0.4.2+` 的渐开线齿轮 `gear`、参数宏 `def`、列表推导、Windows/macOS 跨平台修复与内核健壮性加固，且无法跟进后续版本。
- **在 Phytory `release.yml` 内直接用 Rust 源码现场编译**：虽然无需外部预编译包，但在 `GoooIce/forma@v0.4.6` 已于公开 GitHub Actions 产出带 `SHA256SUMS.txt` 的双平台原生包后，改为锁定预编译成品可免去 Phytory CI 与本地开发对 Rust 工具链的依赖，且与 `python-standalone.json` 模式保持同构。
- **同时打包并常驻挂载 `forma-mcp`**：可获得跨轮内存 `Scene` 与 `tx` 回滚，但每平台体积翻倍且多出一个待签二进制；常驻全局模式会给所有非 3D 对话增加 ~900 token 工具定义开销，且单进程共享内存状态在多画布并发会话下存在串状态与无目录隔离的写盘风险。
- **把 Forma 包装成「预装默认领域包」**：会迫使 [ADR-0008](./0008-minimal-local-domain-pack-kernel.md) / [ADR-0019](./0019-domain-pack-mcp-and-quick-tasks-contract.md) 新增内置领域包发现、不可卸载与版本覆盖语义，且 3D 几何建模与底座已保留的 `Model3dPreviewView` 同属跨学科通用能力，不必绑定到单一学科领域模式。
- **不注册 `run_forma` 工具，仅注入 Shell `PATH`**：虽可做到零工具 schema token，但 Windows Shell 引号与多行脚本转义脆弱、每次调用都触发通用 Shell 审批，且无法在宿主层统一施加工作区输出路径隔离与结构化**实读回执**。
- **同步新增画布专用 3D 产物卡片或在 `make dev` 启动时强制联网下载**：前者扩大本次前端范围且底座已有 `Model3dPreviewView` 可直接消费 `.glb`/`.stl`/`.obj`；后者会破坏离线开发与无关单测体验。

## Consequences

- **打包与签名面（`packaging/forma-runtime/`、`scripts/`、`.github/workflows/`）**：需新增 `forma-standalone.json`、`build_forma_runtime.mjs`、`smoke_forma_runtime.mjs` 与 `forma-runtime.yml`，并在 `prepare_desktop_app.mjs`、`sign_macos_runtime.mjs`、`package_desktop.mjs`、`smoke_packaged_app.mjs` 与 `release.yml` 接通 `runtime/forma/` 装配、macOS 重签公证、Windows 核心 PE 签名（5/9）及 Release 对应源码附带。
- **合规与法务面（`scripts/check_base_compliance.mjs`、`THIRD_PARTY_NOTICES.md`、`CODE_SIGNING_POLICY.md`）**：合规脚本须对 `forma-standalone.json` 的独立二进制聚合白名单做精确锁死（校验声明协议、路径边界、对应源码信息与 `THIRD_PARTY_NOTICES.md` 披露），防止任何非白名单 GPL/copyleft 依赖混入底座；`CODE_SIGNING_POLICY.md` 同步注明聚合分发的未修改 OSI/GPLv3 独立二进制边界。
- **宿主与技能面（`apps/desktop/src/`、`workbench/dsh/`、`packages/workbench-protocols/src/`、`.dsh/skills/forma/`）**：新增 `forma-runtime.mjs`（解析与 SHA-256 校验）、`forma-tool.mjs`（`run_forma` 路径隔离与执行封装）、`runtime-overlay.mjs` 与 `index.mjs` 接线，以及 MIT 原创 `/forma` **科研专项技能**注册。
- **术语一致性**：根目录 [GLOSSARY.md](../../GLOSSARY.md) 已同步增补**底座受管运行时（Base Managed Runtime）**，正式替代口头「默认组件」表述。
