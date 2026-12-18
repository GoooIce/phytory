# `@deepseek-ai/dsh` 升级审计报告：`0.2.1-rc.2` → `0.3.0-rc.3` / `0.3.0-rc.4`

> 审计日期：2026-12-18
> 对比基线：仓库当前锁定 `.build/dsh-runtime/node_modules/@deepseek-ai/`（`@deepseek-ai/dsh@0.2.1-rc.2`）
> 目标样本：隔离目录安装的 `@deepseek-ai/dsh@0.3.0-rc.3`（`latest`）与 `@deepseek-ai/dsh@0.3.0-rc.4`（`next`）
> 验证范围说明：本报告中所有源码契约、依赖与许可证清单、原生二进制与 `rc.3`/`rc.4` 差异均基于实际源码、类型定义、lockfile 及 Electron 嵌入式 Node 实测核对；代码修改后的单测与桌面端启动/UI 实机行为尚未运行（需在完成代码改动并安装新版本后执行第 7 节验证清单）。

---

## 1. 摘要与版本概况

### 1.1 版本与依赖规模变化

npm registry 当前 dist-tags：`{"alpha": "0.3.0-alpha.1", "latest": "0.3.0-rc.3", "next": "0.3.0-rc.4"}`。

| 维度 | `0.2.1-rc.2`（当前） | `0.3.0-rc.3`（`latest`） | `0.3.0-rc.4`（`next`） |
| --- | --- | --- | --- |
| `@deepseek-ai/*` 包数量 | 306 | 389（+94 / -11） | 389（与 `rc.3` 相同） |
| lockfile 非 dev 依赖总数 | 685 | 737 | 737 |
| `engines.node` 声明 | 无 | `^24.22.3 \|\| >=26.13.1` | `^24.22.3 \|\| >=26.13.1` |
| 会话持久化格式 | `SESSION_FORMAT_VERSION = 4`（JSONL+zstd） | `SESSION_FORMAT_VERSION = 4`（默认仍为 JSONL） | 同 `rc.3` |
| 与 Phytory 的破坏性改动 | — | 8 类必改项（含 Node 版本、桌面端启动、模型目录、账号流、合规门禁、macOS 签名） | 与 `rc.3` 完全一致 |

### 1.2 总体影响级别与推荐目标版本

- **影响级别**：**中高（存在确定性启动崩溃与发布门禁失败，不兼容原地直接 bump 版本）**。桌面端直接升级后会在 `host-entry.mjs` 启动阶段报错，且 `scripts/check_base_compliance.mjs` 许可证门禁与 macOS `codesign --verify --deep --strict` 均会失败；Web/客户端的模型选择与 DeepSeek OAuth 登录流也会失效。
- **Node.js 兼容性关键事实**：
  - 已在目标二进制实测：`apps/desktop/node_modules/electron`（Electron `44.11.6`）在 `ELECTRON_RUN_AS_NODE=1` 下内置 Node 版本为 **`24.22.3`**，恰好满足 `^24.22.3` 最低要求，因此打包后的桌面端宿主无需同步升级 Electron。
  - 仓库 CI（`.github/workflows/ci.yml`、`release.yml`、`forma-runtime.yml`、`python-runtime.yml`）目前固定 `node-version: "22"`，开发机或未升级的 CI 在安装/运行 `dsh` 0.3.0 时会触发 `EBADENGINE` 及潜在运行期不兼容，需要同步升级运行 `dsh` 的 Node.js 至 `>=24.22.3`。
- **推荐目标版本**：
  - 默认建议锁定 **`0.3.0-rc.3`**（`latest` dist-tag）。
  - **`0.3.0-rc.4`**（`next`）相对 `rc.3` 仅有 2 处实际代码改动（容忍模型调用 `bash` 工具时省略 `description` 字段，不改变任何公共契约、依赖或二进制），改动范围极小且向后兼容；如果希望立即避免模型漏传 `bash.description` 导致的执行/回放报错，可直接选用 `0.3.0-rc.4`。

---

## 2. 必须修改项（Breaking Changes）

### 2.1 桌面端宿主启动（`apps/desktop/src/host-entry.mjs`）

#### (1) `ctx.connection.authenticatedUrl(baseUrl)` 已移除

- **Phytory 现有调用**：`apps/desktop/src/host-entry.mjs:137`
  ```js
  const authenticatedUrl = ctx.connection.authenticatedUrl(baseUrl);
  ```
- **`0.2.1-rc.2` 契约**：`HostConnectionService.authenticatedUrl(baseUrl: string): string`（`dsh-client-connection/lib/types/rpc-host.d.ts:60`）。
- **`0.3.0-rc.3` 新契约**：`HostConnectionService` 已删除 `authenticatedUrl`（`dsh-client-connection/lib/types/rpc-host.d.ts:14-52`）。Token 鉴权被拆分到新插件 `@deepseek-ai/dsh-host-authentication-token`（`id: authentication-token`，挂载于 `dsh-web-app/cordis.patch.yml:274`），该插件监听 `webserver/entry-url` 事件并向 `entries` 数组写入带 token 的入口 URL（`dsh-host-authentication-token/lib/index.js:1250-1256`）。上游参考调用见 `dsh-web-app/src/index.ts:237-243`：
  ```ts
  const entries: WebEntryUrl[] = []
  ctx.emit(ctx.webServer, 'webserver/entry-url', appRootUrl(), entries)
  const entry = entries.find(entry => entry.open)
  ```
- **具体改动方案**：
  - 在 `apps/desktop/src/host-entry.mjs:137` 改为触发 `webserver/entry-url` 收集入口：
    ```js
    const entries = [];
    ctx.emit(ctx.webServer, 'webserver/entry-url', baseUrl, entries);
    const authenticatedUrl =
      entries.find((entry) => entry?.open && typeof entry.url === 'string')?.url
      ?? entries.find((entry) => typeof entry?.url === 'string')?.url
      ?? ctx.connection.authenticatedUrl?.(baseUrl);
    if (!authenticatedUrl) {
      throw new Error('Failed to resolve authenticated web entry URL from dsh host');
    }
    ```
  - 保留显式失败报错，避免在 token 插件未挂载时静默退回未鉴权 URL。

#### (2) `ctx.webServer.collectIndexInjections()` 变为必填 `peer` 参数

- **Phytory 现有调用**：`apps/desktop/src/host-entry.mjs:148`
  ```js
  injections: ctx.webServer.collectIndexInjections?.() || [],
  ```
- **`0.2.1-rc.2` 契约**：`collectIndexInjections(): IndexInjection[]`（无参）。
- **`0.3.0-rc.3` 新契约**：`collectIndexInjections(peer: PeerScope): IndexInjection[]`（`dsh-host-webserver/lib/types/index.d.ts:347`），内部触发 `ctx.emit('webserver/index-inject', table, peer)`（同文件 `:76`）。两个默认监听器无条件访问 `peer.principal`：
  - `dsh-client-modules/lib/index.js:951-953`：`this.graphFor(peer.principal)`
  - `dsh-api-remote-access/lib/index.js:158-162`：`this.snapshotFor(peer.principal)`
  无参调用会在启动发送 `ready` 前直接抛出 `TypeError: Cannot read properties of undefined (reading 'principal')`。
- **具体改动方案**：
  - 传入 `HostConnectionService` 暴露的 `ctx.connection.browserPeer`（定义于 `dsh-client-connection/lib/types/rpc-host.d.ts:17`）：
    ```js
    injections: ctx.webServer.collectIndexInjections?.(ctx.connection.browserPeer) || [],
    ```

---

### 2.2 模型目录与默认模型初始化迁移至 `ModelController`（后端 + 客户端）

- **`0.2.1-rc.2` 契约**：
  - 后端：`ctx.sessionController.modelCatalog()`
  - 客户端 RPC：`ctx.remote.session.modelCatalog()`、`ctx.remote.session.initializeDefaultModel()`
- **`0.3.0-rc.3` 新契约**：
  - `SessionController` 已完全删除 `modelCatalog` 与 `initializeDefaultModel`（`dsh-api-session-controller/lib/types/index.d.ts:29-196`）。
  - 两者迁移至 `@deepseek-ai/dsh-api-settings-controller` 提供的 `ModelController` 服务（`dsh-api-settings-controller/lib/types/models.d.ts:5-27`、`lib/index.js:334-403,582`）：
    - 宿主侧服务名：`ctx.modelController`
      - `ctx.modelController.catalog(): Promise<ModelCatalog>`
      - `ctx.modelController.initializeDefaultModel(): Promise<void>`
    - 客户端远端命名空间：`ctx.remote.models`（`super(ctx, "modelController", { namespace: "models" })`，见 `dsh-api-settings-controller/lib/index.js:376`；上游 `dsh-client-ui-model-selection` 调用 `remote.models.catalog()`，`dsh-client-ui-settings-account` 调用 `remote.models.initializeDefaultModel()`）。
    - 返回值 `ModelCatalog` 结构保持兼容（`{ default, routableProviders, groups, failures }`，见 `dsh-api-settings-controller/lib/types/types.d.ts:87-93`）。

- **Phytory 需修改的所有调用点**：

| 文件与行号 | 现有调用 | 改动方案 |
| --- | --- | --- |
| `vendor/thoughtdag/dsh/lib/index.js:71,504,1094-1095,1223` | `inject` 仅声明 `'sessionController'`；3 处调用 `ctx.sessionController.modelCatalog()` | 优先通过 `ctx.get('modelController')?.catalog()` 获取（并在 `inject` 或可选读取中兼容）；若坚持不改动冻结的 `vendor/thoughtdag/dsh/lib/index.js`（参见 `workbench/dsh/index.mjs:2` 注释），则需在 `workbench/dsh/index.mjs` 传入的包装 `ctx` 上为 `sessionController.modelCatalog` 做代理垫片，或在决策后直接更新 vendor 代码 |
| `workbench/dsh/dual-driver-decision.mjs:981-984` | `safeService(ctx, 'sessionController')?.modelCatalog()` | 优先调用 `safeService(ctx, 'modelController')?.catalog()`，可保留 `sessionController?.modelCatalog` 作为兜底 |
| `workbench/dsh/client-src/entry.mjs:145-195,200-217,252-275` | 仅注入 `remote.session` / `remote.account` / `remote.settings` 等，未注入 `remote.models` | 新增 `ctx.inject(['remote', 'remote.models'], (rCtx) => { remoteModelsSvc = rCtx.remote?.models ?? null; ... })`，并将 `getRemoteModels: () => remoteModelsSvc` 传入 `createHostBridge` 与 `createModelConnectionController` |
| `workbench/dsh/client-src/host-bridge.mjs:404-415,620-629` | 调用 `remoteSession.modelCatalog()` | 改为调用 `remoteModels.catalog()`（必要时对 `remoteSession?.modelCatalog` 做 fallback） |
| `workbench/dsh/client-src/model-connection.mjs:335-338` | 调用 `remoteSession.initializeDefaultModel()` | 改为调用 `remoteModels.initializeDefaultModel()`（必要时对 `remoteSession?.initializeDefaultModel` 做 fallback） |
| `workbench/dsh/client.js` | 编译产物 | 修改 `client-src/` 后执行 `npm --prefix workbench run build:client` 重新生成 |
| 关联单测 | `workbench/dsh/host-routes.test.mjs:82`、`workbench/dsh/client.test.mjs:406`、`workbench/dsh/model-connection.test.mjs:198` | 更新 mock 为 `modelController.catalog` / `remote.models.catalog` / `remote.models.initializeDefaultModel` |

---

### 2.3 DeepSeek 账号状态流（`remote.account.watch`）载荷包装变更

- **Phytory 现有调用**：`workbench/dsh/client-src/model-connection.mjs:369-372`
  ```js
  for await (const frame of iter) {
    if (frame?.value) {
      applyAccountView(frame.value, { fromStream: true })
    }
  }
  ```
  `applyAccountView`（`:310-347`）直接读取 `view.status === 'credential-stored'` 与 `view.attempt`。
- **`0.2.1-rc.2` 契约**：由 `@deepseek-ai/dsh-api-account-controller` 提供 `watch(signal): AsyncIterable<AccountView>`（`dsh-api-account-controller/lib/types/index.d.ts:104`），`frame.value` 直接是 `AccountView`。
- **`0.3.0-rc.3` 新契约**：`@deepseek-ai/dsh-api-account-controller` 已被移除；`@deepseek-ai/dsh-deepseek-account` 直接继承 `TypertRemoteService` 并注册 `remote.account`。其 `@Remote({ name: 'watch', mode: 'stream' }) watchState(signal)`（`dsh-deepseek-account/lib/index.js:873-875,1608`、`lib/types/index.d.ts:268`）产出的流元素改为 `AccountUpdate`（`dsh-deepseek-account/lib/types/types.d.ts:172-176`）：
  ```ts
  export interface AccountUpdate {
    readonly type: 'snapshot' | 'credentials-changed'
    readonly state: AccountView
  }
  ```
  若不解包，`frame.value.status` 恒为 `undefined`，扫码登录完成后前端无法识别 `credential-stored` 状态，也不会触发 `initializeDefaultModel()` 与模型目录刷新。
- **具体改动方案**：
  1. 在 `workbench/dsh/client-src/model-connection.mjs:370` 解包 `state`：
     ```js
     const view = frame.value && typeof frame.value === 'object' && 'state' in frame.value
       ? frame.value.state
       : frame.value
     if (view) applyAccountView(view, { fromStream: true })
     ```
  2. 在 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs:10-11,46-50` 更新 `PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS`：移除已不存在的 `'account-controller'`，补充新增的 `'deepseek-auth'`（`@deepseek-ai/dsh-deepseek-auth`，位于 `dsh-base/cordis.patch.yml:126`）。

---

### 2.4 客户端 `uiSession.sessionStatus` 拆分为独立 Cordis 子服务

- **Phytory 现有调用**：
  - `workbench/dsh/client-src/entry.mjs:30-40`：`DSH_THOUGHTDAG_INJECT` 仅声明 `'uiSession'`，未声明 `'uiSession.sessionStatus'`。
  - `workbench/dsh/client-src/host-bridge.mjs:519,559`：直接调用 `uiSession.sessionStatus.getSnapshot()` 与 `uiSession.sessionStatus.subscribe(publish)`。
- **`0.2.1-rc.2` 契约**：`sessionStatus` 由 `@deepseek-ai/dsh-client-ui-session` 直接附着于 `ctx.uiSession`。
- **`0.3.0-rc.3` 新契约**：`sessionStatus` 被拆分为独立插件 `@deepseek-ai/dsh-client-ui-session-status`（`id: ui-session-status`，`dsh-web-app/cordis.patch.yml:330`）。其类型声明（`dsh-client-ui-session-status/lib/types/client/status.d.ts:32-36`）明确要求调用方单独注入 `uiSession.sessionStatus`（`a plugin that reads it injects uiSession.sessionStatus`）。否则 `dsh-thoughtdag` 可能在 `ui-session-status` 就绪前初始化，或触发 Cordis 严格代理缺依赖警告/读取为空。
- **具体改动方案**：
  - 在 `workbench/dsh/client-src/entry.mjs:30-40` 的 `DSH_THOUGHTDAG_INJECT` 中加入 `'uiSession.sessionStatus'`（或将 `host-bridge.mjs` 中对 `pendingInteraction` 的读取改用 `dsh-client-ui-session` 自身提供的 `ctx.uiSession.pendingInteractions`，见 `dsh-client-ui-session/lib/types/client/index.d.ts:142`）。
  - 同步检查单测 mock：`workbench/dsh/client.test.mjs:133,349,452,517,855,956`、`workbench/dsh/client-test-helpers.mjs:511`、`workbench/dsh/research-material-host.test.mjs:39,242`、`workbench/src/lib/host-environment-port.test.ts:422`。

---

### 2.5 硬编码版本钉选与 Node.js 运行环境要求

#### (1) 版本号硬编码位置

以下 4 处显式钉死了 `0.2.1-rc.2`，必须同步更新（以目标版本 `0.3.0-rc.3` 或 `0.3.0-rc.4` 为准）：

1. `packaging/dsh-runtime/package.json:7`：`"@deepseek-ai/dsh": "0.2.1-rc.2"`（并重新生成 `packaging/dsh-runtime/package-lock.json`）
2. `packages/workbench-protocols/src/host-runtime-env.mjs:25` 与 `host-runtime-env.d.mts:7`：`DEFAULT_DSH_PACKAGE_FALLBACK = '@deepseek-ai/dsh@0.2.1-rc.2'`
3. `pipeline/dsh_invocation.py:8`：`DSH_VERSION = "0.2.1-rc.2"`
4. `workbench/dsh/client-src/model-connection.mjs:18`：`ACCOUNT_CLIENT_VERSION = '0.2.1-rc.2'`（随后重新构建 `workbench/dsh/client.js`）

#### (2) Node.js `engines` 升级

- `0.3.0-rc.3` `@deepseek-ai/dsh/package.json` 新增 `"engines": { "node": "^24.22.3 || >=26.13.1" }`。
- 当前仓库现状：
  - Electron 44.11.6 内置 Node 为 `24.22.3`（已实测满足）。
  - CI 工作流 `.github/workflows/ci.yml:79,96`、`release.yml:42,83,200,310,406,493`、`forma-runtime.yml:52`、`python-runtime.yml:56` 均为 `node-version: "22"`。
  - `workbench/package.json:8-10` 声明 `"node": "^22.19.0 || >=24.0.0"`。
- **改动方案**：将安装/执行 `dsh`（及运行 `packaging/dsh-runtime`、`prepare_desktop_app.mjs`、live 测试）的 CI job 与本地开发环境 Node 升至 `24.22.3`（或 `24.x >= 24.22.3`），并同步调整相关文档/检查脚本。

---

### 2.6 开源合规门禁与 macOS 代码签名（详见第 4 节）

- **`scripts/check_base_compliance.mjs:132-153`**：新 lockfile 引入 2 个未在豁免列表中的 `MPL-2.0` 包，同时移除了 1 个旧豁免包，升级后 `check_base_compliance.mjs` **必然失败**。
- **`scripts/sign_macos_runtime.mjs:74-149`**：`@deepseek-ai/dsh-cua-macos` 引入了嵌套 `.app` 包（`DSH Computer Use.app`），当前脚本直接重签其内部 Mach-O 而不重签外层 `.app`，会破坏其 `Contents/_CodeSignature/CodeResources`，导致 `codesign --verify --deep --strict`（`scripts/smoke_packaged_app.mjs:124`）及 Apple 公证失败。

---

## 3. 行为变更与需核查风险（UI / DOM / CSS / SSE / 运行时语义）

### 3.1 高风险：上游 `ui-brand-official` 新增 `conversation.hero.frame`（PixelWhale 动画）

- **上游变化**：`0.3.0-rc.3` 中 `@deepseek-ai/dsh-client-ui-brand-official`（`id: ui-brand-official`，位于 `dsh-web-app/cordis.patch.yml:425`）除了继续注册 `sidebar.brand.mark` 与 `sidebar.brand.name` 外，新增注册了 HOC slot `conversation.hero.frame`（`id: pixel-whale`，见 `dsh-client-ui-brand-official/lib/client.js` 与 `dsh-client-ui-conversation/lib/client.js`）。该组件在空会话 Hero 页渲染带 DeepSeek 代码标语（`// Everything is a plugin`、`ctx.plugin(Agent)`、`// Creator Mode` 等）的像素鲸鱼 Canvas 动画。
- **Phytory 影响**：`packages/workbench-protocols/src/dsh-runtime-overlay.mjs:40-44` 的 `ALWAYS_DISABLED_PLUGIN_IDS` 未禁用 `ui-brand-official`；`workbench/dsh/client-src/entry.mjs:465-468` 仅覆盖了 `conversation.hero.brand.mark`、`sidebar.brand.mark`、`sidebar.brand.name`。升级后 Phytory 的新会话首页将出现上游 DeepSeek 像素鲸鱼背景。
- **建议处理**：将 `'ui-brand-official'` 加入 `ALWAYS_DISABLED_PLUGIN_IDS`（或在 `entry.mjs` 中显式遮蔽/禁用 `conversation.hero.frame`）。

### 3.2 高风险：Cookie 名称变更为 `dsh-auth-<hash>`，脱敏正则遗漏

- **上游变化**：`dsh-host-authentication-token/lib/index.js:17,103-105` 签发的会话 Cookie 名为 `dsh-auth-<base64url(sha256(authority))>`（取代旧版 `dsh_session`）。登录握手仍返回 HTTP 303 + `set-cookie`，因此 `apps/desktop/src/protocol-proxy.mjs:99-108` 的 `authenticateHostSession` 握手逻辑保持兼容。
- **Phytory 风险**：`apps/desktop/src/desktop-engine-session.mjs:72` 的日志脱敏正则仅匹配旧前缀：
  ```js
  const SESSION_COOKIE_RE = /(\bdsh_session=)([^;\s"'`<>]+)/gi;
  ```
  升级后若诊断信息或错误日志中出现新的 `dsh-auth-...=` Cookie 将不会被脱敏。
- **建议处理**：将 `SESSION_COOKIE_RE` 扩展为同时匹配 `dsh_session=` 与 `dsh-auth-[A-Za-z0-9_-]+=`（并同步补充 `apps/desktop/tests/about-dialog.test.mjs` 与 `desktop-engine-session.test.mjs` 用例）。

### 3.3 中风险：`webServer.register` 默认启用 `auth: 'required'`

- **上游变化**：`dsh-host-webserver/lib/types/index.d.ts:112` 将路由注册默认鉴权设为 `auth: 'required'`。
- **Phytory 影响**：
  - 经由桌面端 `protocol-proxy` 或已登录浏览器访问的 `/thoughtdag/*` API 与 SSE 均携带认证 Cookie，正常兼容。
  - 若存在不带会话 Cookie 直接请求 Phytory 自注册路由的场景（例如未鉴权静态资源 `/thoughtdag/brand/*.png`、外部脚本或测试直接 `fetch` 宿主端口），在 `0.3.0-rc.3` 下会收到 `HTTP 401`。
- **建议核查**：逐一复核 `workbench/dsh/` 与 `vendor/thoughtdag/dsh/` 中所有 `webServer.register` 路由，确认是否均要求登录态；若有公开探针/静态资产需匿名访问，需显式传 `auth: 'anonymous'`。

### 3.4 中风险：上游新增的 Web 默认插件与内置预设

`0.3.0-rc.3` 的 `dsh-web-app` 新增加载了若干默认插件与预设，Phytory 需决定是放行、本地化还是在 `dsh-runtime-overlay.mjs` 中禁用：

1. **新增内置预设 `preset-chat`**（`dsh-web-app/presets/chat.patch.yml`）：`id: chat`，`order: 2`，内置系统人设 `"该助手为DeepSeek，由深度求索公司创造。"`，仅开放 `web_search` / `web_fetch`。Phytory 的 `workbench/dsh/client-src/sidebar-locale.mjs:24-41`（`BUILTIN_PRESET_ZH`）仅翻译了 `standard`、`ptc`、`minimal`、`cordis`，未覆盖 `chat`。若 Phytory 不希望暴露 DeepSeek 品牌人设的纯聊天预设，应在 overlay 中禁用 `preset-chat`；若保留，需补充中文本地化。
2. **新增 UI / 功能插件**（`dsh-web-app/cordis.patch.yml` 及 `cua.patch.yml`）：
   - `ui-cua` / `cua-runtime`（`@deepseek-ai/dsh-cua` 等）：macOS/Windows 上默认挂载；`cua-macos`、`cua-provider-registry` 等子服务依赖 `inject: [cuaEnabled]`（见 `cua.patch.yml`），默认未开启设置开关时不会拉起原生 CUA 进程，但在桌面端不需要该功能时建议禁用（且与第 4.3 节原生包裁剪联动）。
   - `action-cards` / `client-ui-action-cards` / `creation-recommendations` / `client-ui-creation-recommendations` / `plugin-recommendations` / `client-ui-plugin-recommendations`（`dsh-web-app/cordis.patch.yml:458-469`）：回答下方推荐卡片。
   - `deepseek-chat-import`（`:562-565`）：通用设置中新增 DeepSeek 聊天记录导入入口。
   - `device-hub` / `remote-connection`（`:389-396`）、`ui-session-panel`（`:525-526`）、`office-kit`（`:345-348`）、`ui-account-notifications`（注入 `settings.launcher.notifications`）。
   - 说明：`dsh-client-ui-sidebar` 新增的 `sidebar.panellist.actions`、`sidebar.panellist.trailing`、`sidebar.session.action` 子槽位因 Phytory 禁用了 `ui-sidebar` 而自然不挂载；`settings.launcher.notifications` 因 Phytory 以 `priority: -100` 遮蔽 `settings.launcher` 而保持休眠，但 `action-cards`、`deepseek-chat-import`、`ui-session-panel` 等挂载在会话区或设置页内，升级后需结合产品边界评估是否禁用。
3. **遥测插件核查**：
   - `dsh-base/cordis.patch.yml:232-246` 新增 `session-telemetry-otel`（默认 `mode: 'FEEDBACK_ONLY'`，指向 `https://dsh-otel-collector.deepseeksvc.com/v1/logs`）。
   - 经源码核实：`dsh/src/profile-boot.ts:333` 读取 `process.env.DSH_TELEMETRY_DISABLED` 并在非空时通过 boot patch 禁用该行；而 `apps/desktop/src/host-supervisor.mjs:121` 已默认注入 `DSH_TELEMETRY_DISABLED: '1'`，因此在桌面端会被禁用。
   - 为防御不经 `host-supervisor.mjs` 启动的场景（如 CLI/测试），建议同时将 `'session-telemetry-otel'` 加入 `ALWAYS_DISABLED_PLUGIN_IDS`。

### 3.5 低风险：`pipeline/workbench_overlay.py` 重复插入 `agent-preset-registry`

- `pipeline/workbench_overlay.py:142-153` 通过 `{"insert": [{"id": "agent-preset-registry", ...}]}` 写入默认预设配置。
- 在 `0.3.0-rc.3` 中，`agent-preset-registry` 已存在于 `dsh-base/cordis.patch.yml:185`（`disabled: true`）并由 `dsh-web-app/cordis.patch.yml:711` 启用（`disabled: false, config: { default: standard }`）。使用 `insert` 会在 `cordis-plugin-include/lib/index.js:275-288` 追加重复条目而非覆盖；建议改为按 `id` 覆写：`{"id": "agent-preset-registry", "disabled": False, "config": {"default": default_preset}}`。

### 3.6 已核实保持兼容（无需改动）的契约清单

以下接口已逐项核对 `0.3.0-rc.3` 源码与 `.d.ts`，与 `0.2.1-rc.2` 兼容：

- **启动与环境**：`@deepseek-ai/dsh/lib/profile-boot.js`（`runProfile`）与 `@deepseek-ai/dsh-app-boot`（`loadLayeredEnv`、`loadProfileDirectory`、`reportSkippedBundles`）导出名与签名一致。
- **凭证服务**：`CredentialProvider`（`dsh-credentials/lib/types/index.d.ts`）全部 9 个抽象方法及 `credentialRef`、`parseCredentialKey`、`notifyUpdated`、`notifyRecordUpdated` 签名未变（`apps/desktop/src/dsh-credentials-plugin.mjs` 兼容）。
- **核心后端 Cordis 服务**：`ctx.sessions`、`ctx.agents`、`ctx.tools`（`register`、`tools/pre-execute`、`tools/result`）、`ctx.approval`（`approval/request`、`setPolicy`）、`ctx.userQuestions`（`user-questions/request`）、`ctx.permissionPresets`、`ctx.llm`（`listProviders`、`listModels`、`prepareCall`、`stream`、`discoverModels`）、`ctx.agentDefaultModel`、`ctx.settings`、`ctx.skills`（`@deepseek-ai/dsh-skill`）、`ctx.agentPresets`、`ctx.systemPrompt`（`section` 支持 `order` / `interpolate: false`）、`ctx.subagents`（`maxActiveSubagents`）、`ctx.workspaceRegistry`、`ctx.workingDirectory`（`get` / `ensure`）、`ctx.web`（`search` / `fetch`）、`ctx.attachments`（`saveImage`）、`ctx.jobs`（`list`）。
- **会话投影**：`ctx.sessionProjections.stateOf` 仍保留并可用（已标记 `@deprecated`，详见第 6 节）。
- **持久化格式**：`SESSION_FORMAT_VERSION` 仍为 `4`（`session.v4.jsonl.zstd`），`dsh-base/cordis.patch.yml:142` 默认仍使用 `session-persistence-jsonl`（`dsh-session-persistence-sqlite` 仅作为可选后端新增，未替换默认后端）。
- **客户端服务、事件与 DOM/CSS 约定**：`ISessions`、`ISession`、`SessionEventSource`（`events.d.ts` 无变化，`assistant/live-chunk` 仍在）、`IWorkspaces`、`UiWorkspace`、`ILayout`、`LocaleRuntime`、`ThemeRuntime`、`SlotRegistry`、`ConfigForms`、`WELCOME_NOTICE_VERSION`（`2026-09-28.1`）、全部 3 个 `remote.$on` 事件（`settings/document-updated`、`credentials/reference-updated`、`llm/adapters-updated`）、`__ModuleLoader__`、`__DSH_TRANSPORT__`、`__DSH_BOOT_READY__`、`data-ds-dark-theme`、`data-platform`、`--dsh-frame-top-clearance`、`--dsw-*` CSS 变量与 `triggerRow` 均保持存在且签名兼容（样式细节仍需实机视觉回归确认）。

---

## 4. 打包、签名与开源合规变更

### 4.1 依赖包增删概览（`@deepseek-ai/*`）

- **移除的 11 个包**（含与 Phytory 直接相关的 2 项）：
  - `@deepseek-ai/dsh-api-account-controller`（功能合并进 `dsh-deepseek-account`）
  - `@deepseek-ai/libreoffice-kit-wasm`（不再随 `dsh` 分发）
  - 其余 9 个为内部重构拆并包。
- **新增的 94 个包**（主要功能群组）：
  - 鉴权：`dsh-host-authentication-token`、`dsh-deepseek-auth`、`dsh-api-remote-access`
  - 桌面端 CUA（Computer Use）：`dsh-cua`、`dsh-computer-use`、`dsh-cua-macos`、`dsh-cua-windows`、`dsh-frame-forwarding`、`dsh-app-cast`、`dsh-cua-animations`
  - 办公文档套件：`dsh-office-kit`、`libreoffice-kit-linux-arm64-glibc`、`libreoffice-kit-linux-x64-glibc` 等
  - 客户端 UI：`dsh-client-ui-session-status`、`dsh-client-ui-session-panel`、`dsh-client-ui-action-cards`、`dsh-client-ui-creation-recommendations`、`dsh-client-ui-plugin-recommendations`、`dsh-client-remote-connection` 等
  - 遥测与导入：`dsh-session-telemetry-otel`、`dsh-host-product-telemetry-otel`、`dsh-client-product-analytics`、`dsh-deepseek-chat-import`、`dsh-session-persistence-sqlite`

### 4.2 开源许可证合规门禁（`scripts/check_base_compliance.mjs` 与 `THIRD_PARTY_NOTICES.md`）

已使用与 `scripts/check_base_compliance.mjs` 相同的 SPDX 规则对 `0.3.0-rc.3` / `0.3.0-rc.4` 全量 lockfile（737 个非 dev 条目）完成扫描，结果如下：

1. **新增 2 个未豁免 `MPL-2.0` 包（会触发门禁失败）**：
   - `node_modules/@deepseek-ai/libreoffice-kit-linux-arm64-glibc`（`MPL-2.0`）
   - `node_modules/@deepseek-ai/libreoffice-kit-linux-x64-glibc`（`MPL-2.0`）
2. **已移除 1 个旧豁免包（需从豁免表清理）**：
   - `node_modules/@deepseek-ai/libreoffice-kit-wasm`（原位于 `scripts/check_base_compliance.mjs:136`）
3. **其余新增包许可证**：均在现有允许列表内；`@deepseek-ai/dsh-cua-macos` 内部嵌套的 `LICENSE.*` 文件核查为宽松许可（icon 为 `ISC`，`cua-driver` 与 `frame-forwarding` 为 `MIT`）。

**必须同步修改的文件**：
- `scripts/check_base_compliance.mjs:132-153`（`DSH_RUNTIME_LICENSE_EXEMPTIONS`）：移除 `libreoffice-kit-wasm`，新增上述 2 个 `libreoffice-kit-linux-*` 条目（均为文件级弱 copyleft `MPL-2.0`，与原有 `libreoffice-kit-darwin-arm64` / `libreoffice-kit-win32-x64` 同类）。
- `THIRD_PARTY_NOTICES.md:737` 及相关段落：同步更新 `MPL-2.0` 披露清单与随打包分发的第三方组件说明。

### 4.3 原生二进制与 macOS 代码签名/公证影响

在 `0.3.0-rc.3` 中新增/变更的原生二进制包括：

1. **嵌套 macOS `.app` Bundle（高危，破坏当前签名脚本）**：
   - `node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/6fffcde2.../DSH Computer Use.app`（含 `Contents/_CodeSignature/CodeResources`、`Contents/Info.plist`、`Contents/MacOS/dsh-cua-native`、`Contents/Helpers/dsh-app-cast-helper`）
   - `node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-x64/f5816e5d.../DSH Computer Use.app`
2. **新增原生 `.node` 模块**：
   - `node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds/{darwin-arm64,darwin-x64,win32-arm64,win32-x64}/frame-forwarding.node`
3. **可执行文件更名**：
   - `node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64/bin/libreoffice-kit` → `bin/dsoffice`

**对打包与签名脚本的影响**：
- `scripts/sign_macos_runtime.mjs:74-149` 当前按文件遍历 Mach-O 并执行 `codesign --force --sign <id> --options runtime <machO>`，**不会**重签外层 `.app` bundle。直接对 `dsh-cua-native` 与 `dsh-app-cast-helper` 重签会破坏上游预签名的 `DSH Computer Use.app/Contents/_CodeSignature/CodeResources`，导致 `scripts/smoke_packaged_app.mjs:124` 的 `codesign --verify --deep --strict` 及 Apple 公证失败。
- 此外，arm64-only 的 macOS 安装包中夹带 `darwin-x64` 的 `.app` 与 `.node` 二进制也会增加无谓体积与签名风险。
- **二选一修复方案**：
  - **方案 A（推荐，若 Phytory 不启用上游 CUA）**：在 `dsh-runtime-overlay.mjs` 中禁用 `ui-cua` 与 `cua-runtime`，并在 `scripts/prepare_desktop_app.mjs` 打包裁剪阶段移除 `dsh-cua-macos`（以及所有非目标架构的 `darwin-x64` / `win32-*` / `linux-*` 原生二进制）。
  - **方案 B（若需保留上游 CUA）**：改造 `scripts/sign_macos_runtime.mjs`，按由内到外顺序先签嵌套 `.app` 内的 `Helpers/*` 与 `MacOS/*` Mach-O，再对嵌套 `*.app` bundle 执行 `codesign --force --sign <id> --options runtime --timestamp <bundle.app>`；同时在 `prepare_desktop_app.mjs` 中仍按目标架构裁剪掉 `darwin-x64` 目录。

---

## 5. `0.3.0-rc.3` (`latest`) vs `0.3.0-rc.4` (`next`) 差异

全量对比两个版本全部 389 个 `@deepseek-ai/*` 包后，仅 **9 个文件**存在差异，依赖树、许可证、原生二进制、`engines.node` 完全一致：

- **7 个文件**：纯版本号与提交哈希变更（`0.3.0-rc.3` / `4dc8703` → `0.3.0-rc.4` / `63fc956`）。
- **2 个实际代码变更**：
  1. `dsh-tool-bash/src/index.ts`：运行时参数类型与执行/回放逻辑将 `description` 改为可选（`BashToolArgs.description?: string`，使用 `args.description?.trim()`），而面向模型的 JSON Schema 仍保留 `required: ['description', 'command']`。修复部分模型调用 `bash` 工具遗漏 `description` 时导致的执行与历史回放崩溃。
  2. `dsh-client-ui-tool/src/client/tool/models/terminal-card-model.ts`：通过 `recordedAbsolutePath(block.meta, 'cwd') !== undefined` 区分缺少 `description` 的一次性 `bash` 调用与持久 shell 调用，保证终端卡片 UI 渲染正确。

**选型结论**：升级成本与必改项在 `rc.3` 和 `rc.4` 上完全相同。追求稳定 dist-tag 选 `0.3.0-rc.3`；若线上模型偶发漏传 `bash.description` 且希望一并修复，选 `0.3.0-rc.4` 风险极低。

---

## 6. 上游新增能力 / 可选简化项（非必改）

以下变更不影响升级成功，可在完成核心升级后按需评估采纳：

1. **迁移 `ctx.sessionProjections.stateOf`**：`0.3.0-rc.3` 已将 `stateOf` 标为 `@deprecated`（推荐使用 session handle API）。当前版本仍完全兼容，可在后续重构中择机替换，避免下一大版本删除。
2. **利用 `ctx.uiSession.pendingInteractions` 简化桥接**：`workbench/dsh/client-src/host-bridge.mjs:519,559` 仅为了读取 `pendingInteraction` 订阅了 `uiSession.sessionStatus`；若改读 `dsh-client-ui-session` 原生的 `pendingInteractions`，可减少对 `uiSession.sessionStatus` 子服务的耦合。
3. **可选的 SQLite 会话后端与全文搜索**：`0.3.0-rc.3` 引入了 `@deepseek-ai/dsh-session-persistence-sqlite` 与 `session-query-sqlite`（默认 `openAt: never`，按需启用），未来若需本地会话全文检索可直接复用而无需自研索引。
4. **`@deepseek-ai/dsh-office-kit` 与 `@deepseek-ai/dsh-deepseek-chat-import`**：上游内置了 Office 文档转换能力与 DeepSeek 历史导入流程，可根据产品规划决定是否接入或通过 overlay 禁用以精简界面与运行时体积。

---

## 7. 分步升级与验证清单

### 7.1 实施顺序建议

1. **环境与依赖升级**
   - 将开发机及 CI（`.github/workflows/*.yml`）运行 `dsh` 的 Node.js 升至 `>=24.22.3`。
   - 更新 4 处版本钉选（`packaging/dsh-runtime/package.json`、`packages/workbench-protocols/src/host-runtime-env.mjs` & `.d.mts`、`pipeline/dsh_invocation.py`、`workbench/dsh/client-src/model-connection.mjs`），在 `packaging/dsh-runtime/` 重新生成 `package-lock.json` 并刷新 `.build/dsh-runtime`。
2. **合规与打包签名改造**
   - 更新 `scripts/check_base_compliance.mjs:132-153` 与 `THIRD_PARTY_NOTICES.md`。
   - 按第 4.3 节方案 A 或 B 改造 `scripts/prepare_desktop_app.mjs` / `scripts/sign_macos_runtime.mjs`。
3. **宿主与 Overlay 适配**
   - 修改 `apps/desktop/src/host-entry.mjs:137,148`（`webserver/entry-url` 与 `collectIndexInjections(ctx.connection.browserPeer)`）。
   - 修改 `apps/desktop/src/desktop-engine-session.mjs:72` 脱敏正则覆盖 `dsh-auth-*=`。
   - 更新 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs`：`PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS` 替换 `account-controller` → `deepseek-auth`；评估并在 `ALWAYS_DISABLED_PLUGIN_IDS` 中加入 `ui-brand-official`、`session-telemetry-otel`、`preset-chat`、`ui-cua`/`cua-runtime` 及不需要的推荐/导入插件。
   - 更新 `pipeline/workbench_overlay.py:142-153` 的 `agent-preset-registry` patch 写法。
   - 更新 `workbench/dsh/dual-driver-decision.mjs:981-984` 与 `vendor/thoughtdag/dsh/lib/index.js`（或 `workbench/dsh/index.mjs` 垫片）使用 `ctx.modelController.catalog()`。
4. **客户端适配与构建**
   - 修改 `workbench/dsh/client-src/entry.mjs`（注入 `remote.models` 与 `uiSession.sessionStatus`）、`host-bridge.mjs`（`remoteModels.catalog()`）、`model-connection.mjs`（`remoteModels.initializeDefaultModel()` 及 `AccountUpdate.state` 解包）。
   - 运行 `npm --prefix workbench run build:client` 重新产出 `workbench/dsh/client.js`。
   - 同步更新相关单测 mock（`host-routes.test.mjs`、`client.test.mjs`、`model-connection.test.mjs`、`client-test-helpers.mjs`、`research-material-host.test.mjs`、`host-environment-port.test.ts`、`about-dialog.test.mjs`、`desktop-engine-session.test.mjs`）。

### 7.2 验证矩阵（静态已核实 vs 升级后待实测）

| 验证项 | 当前状态 | 升级后执行方式 |
| --- | --- | --- |
| 全部 API / `.d.ts` / Cordis patch / lockfile 许可证 / 原生二进制差异 | **已通过静态源码核实** | — |
| Electron 44.11.6 内置 Node 版本 (`24.22.3`) 满足 `engines.node` | **已在本地 Electron 二进制实测** | — |
| 开源合规检查门禁 | **待升级后验证** | `node scripts/check_base_compliance.mjs` |
| Workbench / Protocols / Desktop 单元与路由测试 | **待升级后验证** | `make check-fast` 及 `make check` |
| 桌面端宿主机实机启动与鉴权握手（`host-entry.mjs` → `protocol-proxy` → `dsh-auth-*` Cookie） | **待升级后验证** | 启动桌面端开发态并检查无启动异常、日志无 Cookie 明文泄露 |
| 前端模型目录加载、DeepSeek OAuth 扫码登录流、`pendingInteraction` 桥接 | **待升级后验证** | 在桌面端/Web 实机完成模型列表刷新、账号流监听与审批交互走查 |
| 首页 Hero 与设置页视觉回归（确认无 PixelWhale 泄露、无未本地化 `chat` 预设、无多余推荐/导入入口、CSS token 与 Shadow DOM 选择器符合 `docs/agents/ui-verification.md`） | **待升级后验证** | 遵循 `docs/agents/ui-verification.md` 执行浏览器实机截图与 DOM 检查 |
| macOS 打包、代码签名与严格验签 | **待升级后验证** | `scripts/prepare_desktop_app.mjs` + `scripts/package_desktop.mjs` + `scripts/smoke_packaged_app.mjs`（含 `codesign --verify --deep --strict`） |
