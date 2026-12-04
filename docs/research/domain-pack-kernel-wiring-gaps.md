# Phytory 本地领域包内核现状与最小通用接线缺口调研

- **调研工单**：[`GoooIce/phytory#147`](https://github.com/GoooIce/phytory/issues/147)（隶属**探索地图** [`#146`](https://github.com/GoooIce/phytory/issues/146)，服务下游决策票 [`#150`](https://github.com/GoooIce/phytory/issues/150)）
- **调研基线提交**：`b26b0a8e00e582d4c0e10b32f1a4aa6bca346e54`（`main`）
- **验证范围**：本文所有结论均基于仓库现行源码与本地 `.build/dsh-runtime/node_modules/@deepseek-ai/`（`@deepseek-ai/dsh@0.2.1-rc.2`）运行时源码核实；未修改代码或执行运行时实测。

---

## 摘要结论

Phytory MIT 底座已具备完整的离线 `.phytorypack` 归档验签、版本化安装、独立**数据集绑定**持久化、受管 Python 3.13 sidecar 进程监管、**工作区报表台**只读转发及刹车 1 声明式钩子框架（`ADR-0008`、`ADR-0016`）。但在将真实只读 DuckDB/Parquet **领域包**端到端接通时，底座存在以下结构性断口与运行时硬边界：

1. **数据集绑定与动态 sidecar 端点链路存在 4 处核心断口**：
   - `controller.mjs:670` 已把 `bindings` 放入启动规格，但 `sidecar-supervisor.mjs:178-181` 彻底丢弃该字段，仅向 Python 子进程传递 `PHYTORY_PACK_ID` 与 `PHYTORY_PACK_DIR`。
   - `host-entry.mjs:139-141` 在收到 `baseUrl: null`（含熔断 `degraded` 与停止 `stopped`）时直接 `delete(packId)`，抹除熔断状态；且 `sidecar-supervisor.mjs:257-265` 在退避重启窗口不通知宿主，导致宿主短期持有已崩溃进程的死地址。
   - `main.mjs:268-273` 先完成 `dsh` 启动（所有 `dshPlugin.apply()` 已执行完毕）再拉起 sidecar；宿主内动态端点仅存于内部全局符号 `Symbol.for('phytory.sidecarEndpoints')`，`ctx` 上没有面向外置 `dshPlugin` 的正式 Cordis 服务。
   - 前端设置页 `SettingsRoute.tsx:196-225` 未渲染**数据集绑定**交互入口，`controller.mjs:187-205` 未返回 `dataRequirements` 摘要，且 `main.mjs` 从未向 `DOMAIN_PACKS_STATUS_CHANGED` 推送变更。
2. **领域包技能未接入 `dsh` 运行时，而 `dsh` 原生支持零拷贝只读挂载**：
   - `@deepseek-ai/dsh-skill`（宿主全局平面）原生提供 `ctx.skills.registerProvider(create)`（官方范例见 `dsh-skill-office` / `dsh-skill-badge`），可在**不向用户工作区复制任何文件**的前提下，将只读解包目录 `packages/<packId>/versions/<semver>/skills/<name>/SKILL.md` 挂入 `dsh` 技能发现、`<skill_content>` 注入、`skill` 工具与 `GET /thoughtdag/api/skills`，并由 `dsh-tool-skill` 原生执行 `disable-model-invocation`（`user-only`）拦截。
   - **关键硬约束**：`dsh-skill` 与 `dsh-tool-skill` 强制技能名必须为纯 kebab-case（`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`），**不支持 `:` 冒号或 `/` 斜杠命名空间**；且 `dsh-web-app` 在全局层禁用了 `skill-filesystem` 而由各预设各自挂载，预设层同名条目会覆盖全局层。
   - 当前底座既无 `ctx.skills.registerProvider` 实现，又未把领域包技能元数据从 `controller.mjs` → `runtime-overlay.mjs` → `workbench/dsh/skills.mjs` 贯通，导致 `/thoughtdag/api/skills` 与 `POST /check-invocation` 完全看不到领域包技能，用户在 `/` 菜单点选后 `dsh` 也不会注入正文。
3. **DuckDB / Parquet 只读 sidecar 面临 5 项隐藏硬边界**：
   - 打包态 Python 使用 `-I -B`（开发态为 `-s -B -E`），`-I` 将脚本目录与 `cwd` 从 `sys.path` 剥离，会导致 `sidecar.module` 与同目录相对 import 仅在打包态失败。
   - 打包态 CPython 3.13.18 仅含 `requirements.txt` 中的 13 个包（`duckdb==2.0.1`、`fastapi==0.165.0`、`uvicorn==0.55.0` 等），`packaging/python-runtime/smoke.py:40-45` **显式禁止 `pyarrow`**，且 `.phytorypack` ZIP 解析器禁止 `.so/.dylib/.pyd` 等原生二进制。
   - `python-runtime.mjs:18,36-40` 对 `extraEnv` 同样剥离 `*_TOKEN` / `*_SECRET` / `*_KEY` 环境变量。
   - `pack-manager.mjs:302` 校验 `dataRequirements[].checksums` 时调用 `readFile(target)` 整文件读入内存，遇 >2 GiB 数据文件会触发 OOM / `ERR_FS_FILE_TOO_LARGE`。
   - `@deepseek-ai/dsh-tools` 强制 `tools.register()` 声明 `output: { schema, render }`（现行 `fixtures/smoke-fixture-pack/dsh/plugin.mjs` 缺失该声明与 `inject = ['tools']`）；外置 `dshPlugin` 位于 `packagesDir` 下，无法 import 仓库或 `dsh-runtime/node_modules`。

---

## 一、数据集绑定与动态 sidecar 端点链路

### 1.1 现行端到端数据流（按调用顺序）

| 阶段 | 源码位置 | 实际传递内容与行为 |
| :--- | :--- | :--- |
| 1. 持久化绑定 | `apps/desktop/src/domain-packs/pack-manager.mjs:92-110`<br>`apps/desktop/src/main.mjs:463-481`<br>`apps/desktop/src/domain-packs/controller.mjs:609-653` | 通过 `phytory:domain-packs:bind-dataset` IPC 校验非软链接目录，写入 `<packagesDir>/bindings.json`（格式 `{ schemaVersion: 1, bindings: { [packId]: { [requirementId]: { directoryPath, boundAt } } } }`），并标记 `record.pendingRestart = true`。与 `state.json` 及**画布工作区绑定**完全解耦。 |
| 2. 启动预检与配置生成 | `apps/desktop/src/main.mjs:206-254`<br>`apps/desktop/src/domain-packs/controller.mjs:222-448`<br>`apps/desktop/src/runtime-overlay.mjs:14-97` | `prepareForBoot()` 读取 `bindings.json`，对 `manifest.dataRequirements` 中 `req.required !== false` 的槽位执行 `validateDatasetRequirement()`，产出 `dataStatus`（`ready` / `data_missing` / `data_mismatch`）与 `skipSidecar = dataStatus !== 'ready' \|\| !manifest.sidecar`（`controller.mjs:374-397`）。随后通过 `extraPatches` 将 `{ packId, packDir, bindings: packBindings, dataReady, examples, skills, recordValidators }` 注入 `manifest.dshPlugin` 的静态 `config`（`controller.mjs:419-439`）。 |
| 3. 启动宿主 `dsh` | `apps/desktop/src/main.mjs:256-270`<br>`apps/desktop/src/host-supervisor.mjs:90-244`<br>`apps/desktop/src/host-entry.mjs:68-178` | `hostSupervisor.start()` 启动子进程并等待 `ready`。此时 `thoughtdag` 与所有领域包的 `dshPlugin.apply(ctx, config)` 均已完成执行；**sidecar 尚未启动**。 |
| 4. 拉起受管 sidecar | `apps/desktop/src/main.mjs:273`<br>`apps/desktop/src/domain-packs/controller.mjs:655-677`<br>`apps/desktop/src/domain-packs/sidecar-supervisor.mjs:162-237` | `controller.startSidecars()` 组装 `specs.push({ packId, versionDir, sidecar, bindings: runtime.bindings \|\| {} })`（`controller.mjs:666-671`）传给 `sidecarSupervisor.startAll()`。`sidecarSupervisor` 分配 `127.0.0.1` 临时端口、启动 Python 进程、每 `50ms` 轮询 `${baseUrl}${healthPath}`（默认超时 `10_000ms`），就绪后调用 `hostSupervisor.updateSidecarEndpoint({ packId, baseUrl, status: 'ready' })`（`sidecar-supervisor.mjs:230-234`）。 |
| 5. 崩溃退避与熔断 | `apps/desktop/src/domain-packs/sidecar-supervisor.mjs:239-275,313-344` | 异常退出时在 `60_000ms` 滑动窗口内以指数退避（`250ms` → `500ms` → `1000ms`）最多重启 `3` 次（优先复用旧端口）；超过上限进入 `entry.status = 'circuit_open'`、`entry.baseUrl = null`，并向宿主发送 `{ packId, baseUrl: null, status: 'degraded' }`（`247-251`）。`stopAll()` 时发送 `{ packId, baseUrl: null, status: 'stopped' }`（`334-338`）。 |
| 6. Main → Host IPC 同步 | `packages/workbench-protocols/src/desktop-ipc-contract.mjs:21,82-89,122-129`<br>`apps/desktop/src/host-supervisor.mjs:330-335`<br>`apps/desktop/src/host-entry.mjs:132-154`<br>`workbench/dsh/active-tasks-registry.mjs:7,56-61` | `hostSupervisor.updateSidecarEndpoint()` 通过 Node IPC 发送 `sidecar-endpoint-update`（允许状态仅 `'ready' \| 'degraded' \| 'stopped'`）。`host-entry.mjs` 写入进程内全局符号 `globalThis[Symbol.for('phytory.sidecarEndpoints')]`（`Map`），并调用 `bootedCtx?.emit?.('phytory/sidecar-endpoint-updated', { packId, baseUrl, status })`，返回 `sidecar-endpoint-ack`。 |
| 7. 宿主消费方读取 | `workbench/dsh/workspace-reports.mjs:44,1208-1225,1365-1367,1426-1436`<br>`workbench/dsh/workflow-hooks.mjs:26,264-276` | 两者均直接调用内部导出 `getSharedSidecarEndpoints().get(packId)` 读取 `{ baseUrl, status }`，校验 loopback 后向 sidecar 发起带只读请求头（`x-phytory-report-readonly: 1` / `x-phytory-brake1-readonly: 1`）的 HTTP 请求。 |

### 1.2 精确断点清单

#### 断点 1：`sidecar-supervisor.mjs` 彻底丢弃 `spec.bindings`（核心断链）
- **源码证据**：`apps/desktop/src/domain-packs/controller.mjs:666-671` 已显式将 `bindings: runtime.bindings || {}` 放入 `spec`；但 `apps/desktop/src/domain-packs/sidecar-supervisor.mjs:173-183` 在调用 `spawnPythonFn` 时：
  ```js
  extraEnv: {
    PHYTORY_PACK_ID: entry.packId,
    PHYTORY_PACK_DIR: entry.spec.versionDir,
  },
  ```
  完全未读取 `entry.spec.bindings`，也未通过环境变量或 CLI 参数透传给 Python 进程。
- **后果**：受管 sidecar 启动后无法知晓用户绑定的**领域数据包**目录路径；即便多槽位数据均已通过校验，sidecar 也无路可读。

#### 断点 2：`host-entry.mjs` 在 `baseUrl === null` 时删除记录，导致 `degraded` / `stopped` 状态语义丢失
- **源码证据**：
  - `apps/desktop/src/host-entry.mjs:132-141`：当 `msg.baseUrl` 为假（`null`）时直接执行 `sidecarEndpoints.delete(msg.packId)`，而不是保留 `{ baseUrl: null, status: msg.status, updatedAt }`。
  - `packages/workbench-protocols/src/desktop-ipc-contract.mjs:21` 定义 `DESKTOP_SIDECAR_STATUSES = ['ready', 'degraded', 'stopped']`（不包含 `'circuit_open'`）。
  - `workbench/dsh/workspace-reports.mjs:1211-1217,1429-1435` 判断 `epStatus === 'circuit_open' || epStatus === 'degraded'` 并按 `epStatus === 'circuit_open'` 给出熔断文案。由于 `delete` 抹除了记录且 IPC 契约从未发送 `'circuit_open'`，**熔断分支永远无法命中**，报表台只能一律退化为「未就绪（`unavailable`）」。
  - `workbench/dsh/workflow-hooks.mjs:265-276` 同样无法区分 sidecar 是未配置、未启动还是已熔断，统一返回 `evidence: 'sidecar_not_ready'`。

#### 断点 3：`sidecar-supervisor.mjs` 在退避重启窗口未通知宿主，残留已失效的 `ready` 端点
- **源码证据**：`apps/desktop/src/domain-packs/sidecar-supervisor.mjs:199-205,257-274` 在子进程意外退出进入 `restarting` 退避期（最多 3 次，退避 `250ms + 500ms + 1000ms` 加上每次最高 `startupTimeoutMs` 健康探测时间）期间，既未清空 `entry.baseUrl` 也未调用 `notifyHost`。
- **后果**：崩溃后至熔断或重启成功前的数秒至数十秒内，`host-entry.mjs` 中的 `sidecarEndpoints` 仍对外宣告旧端口为 `status: 'ready'`，导致 `dshPlugin`、报表台与刹车 1 校验向已死端口或新占用端口发请求。

#### 断点 4：`dshPlugin` 缺少正式、稳定的 sidecar 端点访问契约（时序 + 模块隔离双重断口）
- **时序断口**：`apps/desktop/src/main.mjs:268-273` 先等待 `hostSupervisor.start()` 完成（此时 Cordis 已执行完所有 `dshPlugin.apply(ctx, config)`），再启动 sidecar；因此 `dshPlugin` 的 `config` 永远不会携带动态 `baseUrl`。
- **隔离断口**：外置领域包解包在 `<packagesDir>/<packId>/versions/<semver>/`（`apps/desktop/src/domain-packs/pack-manager.mjs:68-70`），位于仓库和 `dsh-runtime/node_modules` 之外，**不能 `import` `workbench/dsh/active-tasks-registry.mjs` 或 `@deepseek-ai/*` 裸包**。
- **契约缺失**：当前 `workbench/dsh/index.mjs` 与 `host-entry.mjs` 未通过 Cordis `ctx.provide(...)`（参考 `@deepseek-ai/cordis/lib/index.js:793-823`）暴露任何官方 sidecar 服务。唯一存在的是内部符号 `globalThis[Symbol.for('phytory.sidecarEndpoints')]` 与无契约事件 `bootedCtx?.emit?.('phytory/sidecar-endpoint-updated', ...)`（且若插件晚于事件订阅则无初值回放）。
- **工具注册契约偏差**：`fixtures/smoke-fixture-pack/dsh/plugin.mjs:3-13` 未声明 `export const inject = ['tools']`，且注册对象缺少 `parameters` 与 `output: { schema, render }`。而在真实 `@deepseek-ai/dsh-tools/lib/index.js:2974-2978` 中，`register(definition)` 会直接对缺失 `output.render` 或非法 `output.schema` 抛出 `TypeError`。

#### 断点 5：可选数据槽位跳过校验，且 `bindDataset` 对未声明/校验失败的绑定依然落盘
- **源码证据**：
  - `apps/desktop/src/domain-packs/controller.mjs:378-386`：`if (req.required === false) continue;`——即使用户为 `required: false` 的可选槽位绑定了目录，启动预检也完全跳过 `validateDatasetRequirement()`，既不验文件/版本也不向 sidecar 或 `dshPlugin` 报告该可选槽位是否有效。
  - `apps/desktop/src/domain-packs/controller.mjs:621-649`：`bindDataset` 对未在 `manifest.dataRequirements` 声明的 `requirementId` 放行，且即使 `validation.ok === false`（例如 `data_mismatch`），仍将绑定写入 `bindings.json` 并返回 `{ ok: true, validation, pendingRestart: true }`。

#### 断点 6：主进程侧状态推送与桌面设置页绑定 UI 未闭合
- **源码证据**：
  - `DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_STATUS_CHANGED` 已在 `desktop-ipc-contract.mjs:51`、`preload.cjs:26,69` 与 `SettingsRoute.tsx:175` 接通监听，但 `apps/desktop/src/main.mjs` 中**没有任何发送者**（未订阅 `sidecarSupervisor.on('status-changed' / 'circuit-open')` 并转发至 `mainWindow.webContents.send(...)`）。
  - `controller.mjs:187-205` 的 `buildSummariesFromState` 未返回 `manifest.dataRequirements`（槽位 ID、名称、是否必填与校验详情）；`workbench/src/evidence/SettingsRoute.tsx:148,196-225` 虽声明了 `bindDataset` 类型却未渲染任何数据槽位绑定按钮与状态展示。
  - 旁证缺陷：`SettingsRoute.tsx:182-189` 在确认导入时读取 `preview.archivePath` 与 `preview.packId`，但 `controller.mjs:506-513` 预览响应未回传 `archivePath`（且 `packId` 位于 `preview.summary.packId`），导致 `main.mjs:447` 二次弹出系统文件选择框。

#### 断点 7：工作区报表台未执行 `reportPresets` 的信号与数据集前提过滤
- **源码证据**：`workspace-report-stage-contract.mjs:1041-1066` 校验并保留了领域包 `reportPresets[].workspaceSignals` 与 `datasetRequirements`，但 `workbench/dsh/workspace-reports.mjs:1422-1457` 在 `handleList` 中从未按工作区信号或**数据集绑定**状态过滤或降级卡片（仅把 `workspaceSignals` 放进 `provenance` 并丢弃 `datasetRequirements`；`isolated-panel` 模式预设在 `data_missing` 时仍显示 `status: 'ready'`）。

---

## 二、领域包技能挂载机制（`dsh` 运行时与 `/` 菜单全链路）

### 2.1 `dsh` 运行时原生只读技能注册能力

依据本地 `.build/dsh-runtime/node_modules/@deepseek-ai/` 源码，`dsh` 技能体系由三层组成：
1. **服务注册层 `@deepseek-ai/dsh-skill`**（`lib/index.js:119-413`）：在 `dsh-base/cordis.patch.yml:308-309` 挂载于**宿主全局平面（host plane）**，提供分层 `SkillRegistry`（`ctx.skills`）。
2. **目录扫描提供者 `@deepseek-ai/dsh-skill-filesystem`**（`lib/index.js:45-188`）：在 `dsh-web-app/cordis.patch.yml:514-515` 中，**全局层行被显式禁用（`disabled: true`）**，改由各 Agent 预设（如 `dsh-web-app/presets/standard.patch.yml:37-40`）各自挂载在预设作用域内。
3. **模型与用户执行层 `@deepseek-ai/dsh-tool-skill`**（`lib/index.js:784-965`）：挂在预设层，负责注册 `skill` 工具、向模型注入 `<available_skills>` 目录、拦截用户消息中的 `/<name>` 手势并注入 `<skill_content>`。

`dsh` 原生提供 **3 种零拷贝只读技能挂载途径**，特性对比如下：

| 途径 | 核心接口与源码位置 | 优缺点与适用性评估 |
| :--- | :--- | :--- |
| **A. 宿主全局层 `ctx.skills.registerProvider(create)`**（官方推荐） | `dsh-skill/lib/index.js:147-183`<br>官方范例：`dsh-skill-office/lib/index.js:58-102`、`dsh-skill-badge/lib/index.js:10-51` | - **零拷贝只读**：`list(options)` 返回候选摘要，`get(candidate, options)` 按需从 `packages/<packId>/versions/<semver>/skills/<name>/SKILL.md` 直接读盘（走 Node `fs/promises`，绕过工作区 `ctx.fs` 沙箱限制）。<br>- **自动解析伴生资源**：设置 `resourceBase: { kind: 'directory', path: <absSkillDir> }` 后，`renderSkillContent()`（`dsh-skill/lib/index.js:57-81`）会在 `<skill_resources>` 块中输出 `Base directory for this skill: <absSkillDir>`，技能引用的 `references/` 或只读脚本可直接定位到解包目录。<br>- **跨预设生效 + 可动态刷新**：注册在 `this.layers.global`，所有挂载 `tool-skill` 的预设（`standard`、`ptc` 等）自动可见；支持 `control.invalidate()` 主动刷新缓存与 Cordis 生命周期自动卸载。<br>- **原生调用权生效**：按技能声明返回 `invocation: { modelInvocable, userInvocable }`，由 `dsh-tool-skill` 原生拦截。 |
| **B. 宿主全局层 `ctx.skills.register(skill)`** | `dsh-skill/lib/index.js:193-215` | - 仅适合少量内存常驻技能：注册时必须一次性载入完整 `content`（固定 `provider: 'runtime'`、`rank: 250`），不能按 `options.cwd` 或数据集状态在 `list(options)` 阶段动态决定显隐。 |
| **C. 配置 `dsh-skill-filesystem` 的 `customSkillDirs` / `bundledSkillDir`** | `dsh-skill-filesystem/lib/index.js:30-43,78-85,165-186,618-622,712-715` | - **不推荐**：① 宿主层 `skill-filesystem` 在 `dsh-web-app` 已被禁用，修改预设内行会污染所有预设配置；② `customSkillDirs` 会对每个只读不可变包目录开启 `chokidar` 监视器，且其 `trustedHost` 标记为 `false`，经 `ctx.fs` 沙箱读取包目录可能被拒绝；③ `bundledSkillDir`（或 `DSH_BUNDLED_SKILL_DIR`）仅支持单个目录路径，无法承接多个独立解包的领域包，且不携带 `packId` / `role` / 数据集就绪门控元数据。 |

### 2.2 `dsh` 层级合并、命名文法与调用权硬约束

1. **名称文法硬限制（对 #150 影响极大）**：
   - `dsh-skill/lib/index.js:17,29-31,454,466,481` 硬性校验：
     `const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;`
   - `dsh-tool-skill/lib/index.js:1101` 硬性匹配用户斜杠手势：
     `const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g;`
   - **结论**：`dsh` 技能名**只能使用小写字母、数字和单连字符（kebab-case）**，**绝不支持 `:` 冒号（如 `<packId>:<skill>`）、`/` 斜杠或 `_` 下划线**。若采用冒号命名空间，`SkillRegistry.validateCandidate` 会直接抛错导致整个 provider 被跳过（`dsh-skill/lib/index.js:354,360`），且用户输入的 `/<packId>:<skill>` 不会被 `SKILL_GESTURE` 识别。防碰撞命名空间只能采用 kebab-case 前缀（例如 `<pack-prefix>-<skill-name>`）配合 `manifest-validator.mjs` 静态碰撞检查。
   - 同时，`packages/workbench-protocols/src/phytory-skills-catalog.mjs:16-32,498-499,564-577` 禁止使用 `ask-*`（`ask-phytory` 除外）、退役技能名及 4 个上游杂项名。

2. **全局层 vs 预设层覆盖顺序**：
   - `dsh-skill/lib/index.js:298-311` 按 `[this.layers.global, ...this.layers.chainLayers(options.scope)]` 依次写入 `merged` `Map`，**后层同名覆盖前层**（层内按 `rank` 升序，数值越小越优先：`project-dsh=100 < project-agents=200 < runtime=250 < custom=300 < user-dsh=400 < user-agents=500 < bundled=600`）。
   - 因为 `dsh-web-app` 将 `skill-filesystem` 放在 `preset-standard` 层，宿主全局层注册的领域包技能（无论 `rank` 设为多少）会被预设层同名文件（包括用户工作区 `.dsh/skills/` 和用户主目录 `~/.dsh/skills/`）覆盖。这意味着工作区可按需覆写领域包技能，但也要求命名规范有足够区分度以防被 `~/.dsh/skills/` 意外遮蔽。

3. **原生调用权（`user-only` / `composable`）双端校验**：
   - **在 `dsh` 运行时层**：`dsh-tool-skill/lib/index.js:875,878,945` 对 `invocation.modelInvocable === false` 的技能执行三重硬拦截——① 从 `<available_skills>` 系统提示词中剔除；② 模型调用 `skill` 工具时在摘要和完整定义两步均抛错拒绝；③ 仅当人类消息（`message.source.kind === 'user'`）直接携带 `/<name>` 且 `isUserInvocable(skill) === true` 时，才在 `agent/pre-step` 注入 `<skill_content>`（`896-930`）。
   - **Frontmatter 语法注意**：若复用或对齐 `dsh-skill-filesystem/lib/index.js:852-865` 约定，`SKILL.md` frontmatter 的禁用模型调用键名**必须**为 kebab-case `disable-model-invocation: true`（如 `.dsh/skills/lit-review/SKILL.md:4`），`disableModelInvocation` / `modelInvocable` / `userInvocable` 等 camelCase 键会被直接拒绝。
   - **在 Phytory 宿主 API 层**：`GET /thoughtdag/api/skills` 与 `POST /thoughtdag/api/skills/check-invocation`（`workbench/dsh/skills.mjs:172-294`）依赖 `buildEffectiveSkillsCatalog({ workspaceSignals, domainSkills })` 与 `assertSkillInvocationAllowed()`；其中**不在 catalog 中的未知技能默认 `isUserOnly = false`**（`phytory-skills-catalog.mjs:586-588`），因此领域包技能的 `invocationPolicy` 必须同时注入 `dsh` `SkillRegistry`（用于模型侧硬拦截）和 `skills.mjs` 的 `domainSkills` 源（用于 `/thoughtdag/api/skills` 菜单元数据与 `/check-invocation`）。

### 2.3 当前底座技能挂载的精确断口

| 断口编号 | 源码位置 | 现状与失效表现 |
| :--- | :--- | :--- |
| **S1. 无 `ctx.skills.registerProvider` 实现** | `workbench/dsh/index.mjs:37,63-95`<br>`workbench/dsh/skills.mjs:123-161` | `thoughtdag` 插件未在 `inject` 声明 `'skills'`，也未向 `ctx.skills` 注册任何只读领域包技能 provider。已安装 `.phytorypack` 的 `skills/*/SKILL.md` 从未进入 `dsh` 的 `SkillRegistry`。用户在画布或会话输入 `/<domain-skill>` 后，`dsh-tool-skill` 的 `ctx.skills.get()` 返回 `undefined`，**指令正文完全不会注入模型上下文**；`composable` 技能也不会出现在 `<available_skills>` 或被 `skill` 工具加载。 |
| **S2. 元数据在 `controller → runtime-overlay → skills.mjs` 链路断裂** | `apps/desktop/src/domain-packs/controller.mjs:93-97,145-154,433`<br>`apps/desktop/src/runtime-overlay.mjs:69-83`<br>`workbench/dsh/skills.mjs:196-198` | `controller.mjs:95-96` 生成 `descriptor.slashSkills` 时若无 `workbenchExtensions.slashSkills` 仅保留 `{ name }`，丢失 `path`、`role`、`invocationPolicy`、`titleZh`、`description`、`requiresWorkspaceSignals`、`domainPackId` 等字段；`runtime-overlay.mjs:71-82` 仅传 `domainExtensions` 给 `thoughtdag` 而从未传 `domainSkills` / `getDomainSkills`；`domain-extensions.mjs` 也未像 `reportPresets` / `workflowHooks` 那样把技能注册进共享表供 `skills.mjs` 读取。结果：`GET /thoughtdag/api/skills` 与 `POST /check-invocation` 对所有领域包技能「失明」，且 `POST /check-invocation` 会误放行领域包 `user-only` 技能。 |
| **S3. `manifest-validator.mjs` 技能校验过松** | `apps/desktop/src/domain-packs/manifest-validator.mjs:302-311,485-495` | 仅校验 `manifest.skills` 为数组且 `skill.path` 在 ZIP 内存在；未校验 `skill.name` 符合 `dsh` `SKILL_NAME` 正则（`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`）、未校验 `SKILL.md` frontmatter 的 `name`/`description`/`disable-model-invocation` 合法性及与 `manifest` 声明的 `invocationPolicy` 一致性，也未阻止 `ask-*` 或退役名。 |
| **S4. 信号检测与会话模式前端不一致** | `workbench/dsh/skills.mjs:36-45`<br>`workbench/src/session/SessionChatPane.tsx:120-135,602-605`<br>`workbench/src/canvas/ResearchCanvasDraftInput.tsx:137-139,360` | `detectWorkspaceSignals(cwd)` 目前仅检测 `.git` 一种信号，无数据集就绪信号（如按 pack/slot 派生的只读信号）；且**会话模式**的 `SessionChatPane.tsx:132-133,604` 丢弃了 `/thoughtdag/api/skills` 返回的 `workspaceSignals`，未传给 `groupAndFilterSlashSkills()`（而**画布模式**的 `ResearchCanvasDraftInput.tsx` 有传入）。 |
| **S5. `inferSkillSource` 与 `/api/skills` 归类细节** | `workbench/dsh/host-utils.mjs:263-271`<br>`workbench/dsh/skills.mjs:255-286`<br>`workbench/src/lib/canvas-slash-skills.ts:116-129,220-239` | `inferSkillSource()` 仅识别 `user-dsh` / `user-agents` / `project-dsh` / `project-agents`，其余落为 `'unknown'`；但 `skills.mjs:255` 会优先信任 `skill.source`，且 `canvas-slash-skills.ts:117-118` 只要 `catalogByName` 命中或 `role === 'research-action'` 就会归入「科研专项技能」组。若 provider 显式返回 `source: 'domain-pack:<packId>'` 并将元数据同步入 `skills.mjs` 的 `domainSkills`，画布与会话双端 `/` 菜单即可无缝归组且无需在前端走 `includeCatalogDefaults` 兜底伪造条目。 |

---

## 三、DuckDB / Parquet 只读 sidecar 运行边界与隐藏限制

### 3.1 `.phytorypack` 归档与 `manifest.json` 校验硬约束

| 维度 | 源码位置 | 硬约束 / 隐藏限制 |
| :--- | :--- | :--- |
| **ZIP 归档格式与安全** | `apps/desktop/src/domain-packs/zip-archive.mjs:12-14,44-83,126-196` | 仅标准 ZIP（禁止 ZIP64、多卷、加密、符号链接、重复路径、路径穿越）；单文件上限 **64 MiB**，解压总上限 **256 MiB**；**严禁任何原生二进制文件**（`.so` / `.so.*` / `.dylib` / `.pyd` / `.dll` / `.exe` / `.node`）。这意味着**领域包**本体不可夹带编译态 Python 扩展，也不可塞入大体积科学数据。 |
| **全文件完整性** | `apps/desktop/src/domain-packs/manifest-validator.mjs:346-409` | 根目录必须含 `manifest.json` 与 `integrity.sha256`；归档内每一份非 `integrity.sha256` 文件与校验清单双向 1:1 匹配 SHA-256。 |
| **版本兼容与符号碰撞** | `apps/desktop/src/domain-packs/semver-contract.mjs:161-204`<br>`apps/desktop/src/domain-packs/manifest-validator.mjs:19-34,411-558`<br>`packages/workbench-protocols/src/desktop-ipc-contract.mjs:7-8` | `compatibleHostContract` 须满足 `1.0.0`；`pythonMinor` 须精确等于 `"3.13"`；静态碰撞检查覆盖 6 类符号（`dsh_tool`、`preset`、`slash_command`、`nav_slot`、`report_preset`、`stage_action`），不得与底座保留集（7 工具 / 29 **禾络技能** / 4 导航槽 / 4 基础**舞台动作** / `standard` 预设）或其他已启用**领域包**冲突。 |
| **`dataRequirements` 校验与大文件 OOM 风险** | `apps/desktop/src/domain-packs/pack-manager.mjs:189-310` | 绑定目录必须为绝对路径、非软链接真实目录；`requiredFiles` 仅认静态相对普通文件路径（禁止 symlink 与 glob）；`expectedSchemaVersion` 仅支持**精确字符串相等**（默认读 `dataset.json` 的 `schemaVersion`）。<br>**隐藏陷阱（`pack-manager.mjs:302`）**：`requirement.checksums` 使用 `createHash('sha256').update(await readFile(target))` **整文件读入单个 Node `Buffer`**。若把多 GB 的 `.duckdb`/`.parquet` 文件列入 `checksums`，大于 2 GiB 时会直接触发 V8 `ERR_FS_FILE_TOO_LARGE` 报错，几百 MB 也会在每次桌面启动 `prepareForBoot()` 造成主进程内存与冷启动尖峰。 |
| **`reportPresets` 契约与载荷护栏** | `packages/workbench-protocols/src/workspace-report-stage-contract.mjs:58-62,127-153,170-190,980-1175,1782-1828,2172-2318`<br>`workbench/dsh/workspace-reports.mjs:1208-1346` | 强制 `readOnly: true`（未知字段 fail-closed）；`sidecar` 模式要求 `manifest.sidecar` 存在，`endpoint` 以 `/` 开头，`method` 仅 `GET`/`POST`，`timeoutMs` 限于 **`500..30000ms`**（默认 `10000ms`）；返回载荷经 `normalizeReportStageCard` 严格校验：`table.rows <= 500`（`MAX_REPORT_QUERY_ROWS`）、`table.columns <= 100`、`blocks <= 24`，并递归拦截任何 HTML 标签（含 `<span>`/`<p>`/`<table>` 等常见标签）、事件属性、危险 URI 及 `html`/`rawHtml`/`script` 等键名（生物注释文本若含尖括号伪标签需转义或避免触发 `UNSAFE_HTML_TAG_RE`）。 |
| **`stageActions` 契约** | `packages/workbench-protocols/src/workspace-report-stage-contract.mjs:68,212-253,1357-1699`<br>`workbench/dsh/stage-action-tool.mjs:18-123` | 名称须匹配 `<packId>:<actionName>`（`actionName` 为 `^[a-z][a-z0-9_]{0,63}$`）；`parameters` 须为**扁平** JSON Schema（`type: 'object'`、`additionalProperties: false`、最多 24 个属性，仅支持 `string`/`number`/`integer`/`boolean` 与原始元素 `array`，`maxItems <= 100`，字符串 `maxLength <= 500`，**不支持嵌套 `object`**）；强制 `readOnly: true`。 |
| **`isolatedPanels` 沙箱与静态资产限制** | `apps/desktop/src/domain-packs/pack-manager.mjs:26-38,312-364`<br>`apps/desktop/src/protocol-proxy.mjs:213-226`<br>`workbench/src/evidence/IsolatedDomainPanel.tsx:44-49,84-146,172-180` | 静态资源仅从 `panel/` 目录提供且限于固定 MIME 白名单（`.html/.htm/.js/.mjs/.css/.svg/.json/.woff2/.png/.ico/.txt`，无 `.wasm`/`.parquet`）；前端以 `<iframe sandbox="allow-scripts">` 渲染（无 `allow-same-origin`，origin 为 opaque `'null'`），面板内脚本**不能直接携带凭证访问宿主 API 或跨源直连 sidecar**，只能通过窄白名单 `postMessage`（下行：`phytory:panel-init`、`phytory:stage-action`；上行：`phytory:panel-ready`、`phytory:navigate-route`、`phytory:focus-node`）通信。 |
| **`workflowHooks`（刹车 1 校验器）** | `packages/workbench-protocols/src/workflow-hooks-contract.mjs:23-69,162-290,408-469`<br>`workbench/dsh/workflow-hooks.mjs:46-123,258-330` | 纯声明式三槽（`triageMatchers`、`brake1Validators`、`diagnosticProbes`），禁止 `module`/`script`/`code`/`handler` 等动态字段。`brake1Validators` 的 `sidecar` 模式支持 `GET`/`POST`，超时上限 **`30_000ms`**（默认 `15_000ms`），POST 载荷固定为 `{ readOnly: true, sliceCwd, workspaceRoot, outputs, slice }`，返回 fail-closed 仅认 `{ status: 'pass' \| 'fail' \| 'not_run', summary, evidence?, logs? }`；执行前后对 `.phytory/work/`、`.phytory/out-of-scope/`、`.git/hooks/` 和工作区根 `*.sqlite*` 做 SHA-256 快照与越权回滚。 |
| **`dshPlugin` 运行时要求** | `apps/desktop/src/domain-packs/manifest-validator.mjs:165-172`<br>`.build/dsh-runtime/node_modules/@deepseek-ai/dsh-tools/lib/index.js:2974-2983` | `dshPlugin.entry` 作为 ESM 在 `packages/<packId>/versions/<semver>/` 加载，不能 import 仓库内部文件或 `dsh-runtime/node_modules` 裸包；通过 `ctx.tools.register()` 注册的工具**必须**声明合法 JSON Schema `parameters` 与 `output: { schema, render }`，且应导出 `inject = ['tools', ...]` 避免初始化竞态；所有工具调用自然受 `dsh` **运行时宿主审批**与 `tools.guard` 约束。 |

### 3.2 受管 Python 3.13 运行时硬边界

1. **固定依赖集与 `pyarrow` 硬禁用**：
   - `packaging/python-runtime/python-standalone.json:4-5` 锁定单一只读 CPython **3.13.18**（`darwin-arm64`、`win32-x64`）。
   - `requirements.txt:1-13` 与 `packaging/python-runtime/requirements-*.lock` 精确锁定 13 项基础依赖及传递依赖，核心版本为：`duckdb==2.0.1`、`numpy==2.5.5`、`pandas==3.1.1`、`scipy==1.18.1`、`scikit-learn==1.9.1`、`fastapi==0.165.0`、`uvicorn==0.55.0`、`pydantic==2.14.4`、`starlette==1.10.0`、`jsonschema==4.26.0`、`python-docx`、`openpyxl`、`python-pptx`、`Pillow`、`lxml`。
   - **`pyarrow` 显式禁止**（`packaging/python-runtime/smoke.py:40-45`：`raise AssertionError("pyarrow must NOT be present in the desktop runtime")`）。因此 DuckDB/Parquet sidecar **禁止**使用 `pandas.read_parquet()`、`pyarrow` 或 `duckdb.Relation.arrow()`，必须通过 DuckDB 内置 Parquet 引擎（`read_parquet(...)`）配 `.fetchall()` / `.fetchnumpy()` / `.df()` 读取（底座参照实现见 `workbench/dsh/db-probe.py:91-154` 与 `workbench/dsh/workspace-reports.py:309-365`）。
   - 未预装 `biopython`、`pysam`、`polars`、`statsmodels`、`networkx`、`matplotlib` 等第三方包；受 `.phytorypack` 禁止原生二进制限制，领域包只能使用上述 13 包 + Python 3.13 标准库 + 纯 Python 模块。

2. **`-I -B` 只读解释器参数带来的打包态 vs 开发态行为分歧**：
   - `apps/desktop/src/python-runtime.mjs:103` 在 `bundled` 模式固定传递 `flags: ['-I', '-B']`，而 `120,136,148` 在 `dev-env` / `dev-venv` / `system-fallback` 模式传递 `['-s', '-B', '-E']`。
   - **关键差异**：CPython `-I`（isolated mode）不仅等价于 `-E -s`（忽略 `PYTHONPATH` 等所有 `PYTHON*` 环境变量及用户 site-packages），还会**把脚本所在目录和当前工作目录 `cwd`（`versionDir`）从 `sys.path` 中移除**。
   - **直接后果**：
     - 使用 `sidecar.module`（`sidecar-supervisor.mjs:171` 执行 `-m uvicorn <module>`）在打包态 `-I -B` 下**无法从 `cwd` 导入领域包自身的 Python 模块**；
     - 使用 `sidecar.entry`（如 `sidecar/app.py`）若直接做同目录相对或包内 `import`，在开发态（`-s -B -E`）正常，到了打包态（`-I -B`）会直接报 `ModuleNotFoundError`，除非入口脚本首部显式将 `PHYTORY_PACK_DIR`（或 `Path(__file__).resolve().parent`）插入 `sys.path`。
   - `-B` + `PYTHONDONTWRITEBYTECODE=1` 禁止写 `.pyc`；且解包目录与**领域数据包**目录均按只读对待，DuckDB 临时溢写目录须指向可写临时目录（如 `TMPDIR`）或使用纯内存连接挂只读视图，严禁尝试在 `PHYTORY_PACK_DIR` 或数据目录内创建 `.wal` / `.tmp` 文件。

3. **环境变量过滤与命名避坑**：
   - `apps/desktop/src/python-runtime.mjs:11-48` 的 `buildManagedPythonEnv` 会剥离 5 个精确模型密钥变量及所有匹配 `/(?:_API_KEY|_SECRET(?:_KEY)?|_ACCESS_TOKEN|_AUTH_TOKEN|_TOKEN)$/i` 的变量，且**同时作用于 `baseEnv` 与 `extraEnv`（`36-40` 行）**！
   - **重要警示**：后续为受管 sidecar 透传**数据集绑定**（或任意本地控制环境变量）时，变量名**不得**以 `_TOKEN`、`_SECRET`、`_KEY` 结尾，否则会被 `python-runtime.mjs:37` 静默删除。
   - 强制注入的 BLAS 线程上限：`OMP_NUM_THREADS=2`、`OPENBLAS_NUM_THREADS=2`、`MKL_NUM_THREADS=2`、`VECLIB_MAXIMUM_THREADS=2`、`NUMEXPR_NUM_THREADS=2`（`42-46` 行）。注意 DuckDB 并行线程不受上述 BLAS 变量约束，sidecar 自身应在连接初始化时显式配置 `SET threads` 与 `SET memory_limit`，避免查询大 Parquet 时占满桌面端 CPU/内存。

4. **DuckDB 只读隔离、启动超时与孤儿进程护栏**：
   - **DuckDB `enable_external_access` 陷阱**：`workbench/dsh/workspace-reports.py:318,350` 对单文件查询先建临时表/视图再 `SET enable_external_access = false`。在长期驻留的多 Parquet **领域数据包** sidecar 中，若连接初始化时过早执行 `SET enable_external_access = false`，会同时阻断后续按需 `read_parquet(...)`；因此应采用固定参数化查询模板（不接受外部自由 SQL）+ Python 侧严格 `realpath` 边界校验 + DuckDB `read_only=True` / `allowed_directories`（或预建视图后锁死外部访问）。
   - **启动超时与健康探针**：`sidecar-supervisor.mjs:19,167` 默认 `startupTimeoutMs = 10_000ms`（可在 `manifest.sidecar.startupTimeoutMs` 调大），超时会直接杀进程并计入 60s 内 3 次熔断配额。因此 sidecar 启动与 `/health` 必须轻量，不可在启动阶段同步扫描大体积 Parquet 数据。
   - **跨平台孤儿清理**：macOS/Linux 上 `sidecar-supervisor.mjs:182` 保持 `stdin` 管道打开，sidecar 须像 `fixtures/smoke-fixture-pack/sidecar/app.py:31-50` 启动 daemon 线程阻塞读 `sys.stdin.buffer`，遇 EOF 立即 `os._exit(0)`；Windows 由 `apps/desktop/src/domain-packs/win-job-object.mjs` 的 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 负责清理。

5. **开源底座合规门禁（`scripts/check_base_compliance.mjs`）**：
   - `BASE_TARGET_PATHS`（`32-73` 行）扫描 `packages/workbench-protocols/src`、`workbench/src`、`workbench/dsh`、`apps/desktop/src`、`fixtures/smoke-fixture-pack`、`packaging/python-runtime`、`.dsh/skills` 等全部底座源码。
   - 任何落入 `GoooIce/phytory` 的通用接线补齐必须保持 100% 领域中立与 OSI 宽松许可合规：零学科/玉米/GWAS 硬编码（`163-183` 行）、零 `relation-plugin/` 引用（`724` 行）、零私有网络或个人绝对路径（`185-192` 行）、零旧 `HL` 术语（`194-202` 行）、严禁写入**人工署名账本**或**假设裁定账本** `/api/human-(?:records|decisions)`（`204-241,780-793` 行）、且不得引入非允许许可证依赖（`91-146` 行）。

---

## 四、面向下游决策票 `#150` 的最小通用接线决策输入

下表将上述一手事实映射回 [`#150`](https://github.com/GoooIce/phytory/issues/150) 的 4 项待决问题：

| `#150` 决策议题 | 一手源码事实与最小通用修补焦点 | 需在 `#150` 拍板的关键点 |
| :--- | :--- | :--- |
| **1. 受管 Python sidecar 的数据集绑定透传契约** | `controller.mjs:670` 已传入 `spec.bindings`，但 `sidecar-supervisor.mjs:178-181` 未透传；`pack-manager.mjs:302` 的 `checksums` 整文件读入内存存在大文件 OOM 隐患；`controller.mjs:379` 跳过可选槽位校验；`python-runtime.mjs:37` 会过滤 `*_TOKEN`/`*_KEY`/`*_SECRET`。 | ① 环境变量命名与多槽位 JSON 结构（如 `PHYTORY_DATASET_BINDINGS` JSON 映射 + 只读声明标志，避开密钥正则）；② 仅透传通过校验的槽位（并明确可选槽位校验策略）；③ 绑定变更仍沿用 `pendingRestart: true` 重启生效语义，同时补齐设置页绑定入口与 `checksums` 流式哈希（或文档化限制）。 |
| **2. `dshPlugin` 与动态 sidecar 端点的官方访问契约** | `main.mjs:268-273` 决定 sidecar 晚于 `dshPlugin.apply()` 启动；`host-entry.mjs:139-141` `delete(packId)` 抹除 `degraded`/`stopped`；`sidecar-supervisor.mjs:257-265` 退避重启期不通知宿主；外置 `dshPlugin` 不能 import 底座内部模块。 | ① 在宿主全局层通过 Cordis `ctx.provide('phytorySidecars', ...)`（或命名等效服务）提供只读 `getEndpoint(packId)` / `getStatus(packId)` / `onChanged(packId, listener)`；② 修复 `host-entry.mjs` 保留 `{ baseUrl: null, status }` 而不是 `delete`，对齐 `workspace-reports.mjs` 的 `degraded` 判别并决定是否新增 `'restarting'` 状态；③ 更新 `smoke-fixture-pack/dsh/plugin.mjs` 示范 `inject` 与 `output: { schema, render }` 完整契约。 |
| **3. 领域包内置 `skills/` 挂载进 `dsh` 的正式契约** | `dsh-skill` 原生支持全局层 `ctx.skills.registerProvider(create)` 零拷贝读盘 + `resourceBase` 目录锚点 + `dsh-tool-skill` 原生 `modelInvocable` 拦截；**强制 kebab-case 技能名（禁 `:`）**；当前 `thoughtdag` 无 provider、`skills.mjs` 未接通 `domainSkills`、`SessionChatPane` 丢弃 `workspaceSignals`。 | ① 由底座 `thoughtdag`（注入 `skills` 服务）统一注册只读 `domain-packs` `SkillProvider`，读取已启用领域包 `manifest.skills[]` 对应 `SKILL.md` 并透传 `resourceBase`；② 确立 kebab-case 防碰撞命名约束并在 `manifest-validator.mjs` 补齐 `SKILL_NAME` 与 frontmatter 一致性校验；③ 统一把领域包技能元数据与数据集就绪信号注入 `GET /thoughtdag/api/skills`、`POST /check-invocation` 与双模式 `/` 菜单。 |
| **4. ADR 边界裁定** | `ADR-0008`（`docs/adr/0008-minimal-local-domain-pack-kernel.md`）已确立本地最小**领域包**内核范围（离线导入、全文件校验、受管 Python sidecar、本地只读**数据集绑定**、声明式**科研专项技能**与刹车 1 钩子）；`ADR-0016` 扩展了 `reportPresets` 与 `stageActions`。上述缺口均为已有内核承诺的本地接线闭环，不引入远程商店、授权计费或学科逻辑。 | 建议在 `#150` 明确：纯通用本地接线补齐是否作为 `ADR-0008` 的实施补充记录（或因新增 Cordis `phytorySidecars` 服务契约与环境变量协议而写入轻量契约附录，并同步升级或保持 `hostContractVersion` 语义，例如 `1.0.0` → `1.1.0` 满足现有 `^1.0.0` 兼容范围）。 |

---

## 附：一手参考源码索引

- 桌面领域包内核：`apps/desktop/src/domain-packs/controller.mjs`、`manifest-validator.mjs`、`pack-manager.mjs`、`sidecar-supervisor.mjs`、`semver-contract.mjs`、`zip-archive.mjs`、`win-job-object.mjs`
- 桌面宿主与运行时：`apps/desktop/src/main.mjs`、`host-supervisor.mjs`、`host-entry.mjs`、`runtime-overlay.mjs`、`python-runtime.mjs`、`protocol-proxy.mjs`、`preload.cjs`、`paths.mjs`、`dsh-credentials-plugin.mjs`
- `dsh` 宿主桥接：`workbench/dsh/index.mjs`、`skills.mjs`、`domain-extensions.mjs`、`active-tasks-registry.mjs`、`workspace-reports.mjs`、`workspace-reports.py`、`db-probe.mjs`、`db-probe.py`、`workflow-hooks.mjs`、`stage-action-tool.mjs`、`host-utils.mjs`、`client.js`
- 工作台前端与共享协议：`packages/workbench-protocols/src/desktop-ipc-contract.mjs`、`phytory-skills-catalog.mjs`、`workspace-report-stage-contract.mjs`、`workflow-hooks-contract.mjs`；`workbench/src/lib/canvas-slash-skills.ts`、`domain-extensions.ts`、`workbench/src/evidence/IsolatedDomainPanel.tsx`、`SettingsRoute.tsx`、`workbench/src/canvas/ResearchCanvasDraftInput.tsx`、`workbench/src/session/SessionChatPane.tsx`
- 打包、合规与夹具：`requirements.txt`、`packaging/python-runtime/python-standalone.json`、`smoke.py`、`requirements-darwin-arm64.lock`、`requirements-win32-x64.lock`、`scripts/check_base_compliance.mjs`、`fixtures/smoke-fixture-pack/`、`docs/adr/0008-minimal-local-domain-pack-kernel.md`、`docs/adr/0016-dual-mode-workbench-and-workspace-report-stage.md`
- 本地 `dsh` 宿主运行时（`@deepseek-ai/dsh@0.2.1-rc.2`，`.build/dsh-runtime/node_modules/@deepseek-ai/`）：`dsh-skill/lib/index.js`、`dsh-skill-filesystem/lib/index.js`、`dsh-tool-skill/lib/index.js`、`dsh-skill-office/lib/index.js`、`dsh-skill-badge/lib/index.js`、`dsh-tools/lib/index.js`、`dsh-base/cordis.patch.yml`、`dsh-web-app/cordis.patch.yml`、`dsh-web-app/presets/standard.patch.yml`、`dsh-api-session-controller/lib/index.js`、`cordis/lib/index.js`
