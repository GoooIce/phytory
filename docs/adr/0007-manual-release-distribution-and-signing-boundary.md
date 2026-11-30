---
status: accepted
---

# 桌面端采用 GitHub Releases 手动下载与校验分发并停用自研更新器

自研应用内更新器把多镜像回退、下载、安装安全窗口、启动恢复与发布策略耦合在一起，其维护成本超出科研画布底座的职责。依据 Spec #60 / Issue #64，停用自研应用内自动更新器、`mirrors.json` 及 `publish-feeds.yml`、`rollback-feed.yml`、`update-policy.yml` 三条 Pages feed/rollback/update-policy 工作流，采用「GitHub Releases 手动下载 + 强校验与签名保留」分发模型。

桌面端零后台更新轮询、下载或安装请求。设置页仅展示只读当前版本、手动下载与校验说明；用户主动点击后，通过主进程发送者校验和精确 URL 白名单，经 `shell.openExternal` 打开 `https://github.com/GoooIce/phytory/releases`。下载后，用户在安装前将文件 SHA-256 与同一 Release 的 `SHA256SUMS.txt` 核对。

`release.yml` 必须保留 macOS/Windows 安装包构建、macOS Developer ID 签名、公证与装订，以及 Windows 核心 PE 和 NSIS 安装包的 SignPath 签名链。`SIGNPATH_ENABLED` 不为 `true` 时，Windows 成品必须在发布说明与构建清单中明确标注 `win-unsigned`，不得声称已签名。最终 `SHA256SUMS.txt` 与 `build-manifest.json` 只能基于签名完成或明确未签名的最终成品生成；必须生成 build provenance attestation，并随 Release 附上证明包。

## Considered Options

- **继续维护自研更新器**：保留应用内便利性，但需持续维护镜像信任、更新状态机、任务锁、下载与安装恢复，偏离底座职责。
- **立即引入 `electron-updater`**：可减少自研代码，但本次仍会增加发布兼容、安装行为与迁移验证成本，不能直接等同于手动下载降级。
- **连同签名、哈希与证明一起删除**：虽然发布流更短，但会破坏下载来源、完整性与构建溯源校验，不接受。

## Consequences

- 桌面端启动与运行期间不发起后台更新网络请求，继续保持零遥测；升级由用户手动下载和安装，不再提供频道切换、远端更新策略或镜像回退。
- 不可变 GitHub Release 是桌面安装包唯一可信分发源。已发布版本不覆盖、不重写；错误成品通过新版本修正，仅允许重新准备尚未发布的 Draft。
- 签名、最终哈希、构建清单与 provenance 是独立于更新器的发布边界，不随分发界面简化而削弱。未签名标记不能替代签名，也不能省略哈希与证明。
- 废止历史占位编号 `ADR 0042` / `ADR 0043` 的更新器与多镜像分发约定，以本 ADR 为准。未来若恢复应用内更新，须基于 `electron-updater` 另立新 ADR，重新评估信任与安装边界。
- `--safe-mode`、数据结构降级保护、迁移前快照及退出/重启时的领域 sidecar 清理继续保留。账本隔离、凭据零经手与 Markdown 真源边界不变；领域包导入/更新机制不属于本次调整。
