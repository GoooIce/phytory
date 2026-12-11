import type {
  DesktopCredentialStatusInfo,
  DesktopPackMcpServerSummary,
  DesktopPackOptionalCredentialSummary,
  DesktopPackSummary,
  HostEnvironmentPort,
} from '../../lib/host-environment-port.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import {
  useDesktopPacksController,
  type DesktopPackWarning,
} from '../../lib/settings-slices/desktop-packs-slice.ts';

export type {
  DesktopCredentialStatusInfo,
  DesktopPackMcpServerSummary,
  DesktopPackOptionalCredentialSummary,
  DesktopPackWarning,
};

export function DesktopPackWarningsList({
  packId,
  warnings,
}: {
  packId: string;
  warnings?: readonly DesktopPackWarning[];
}) {
  const list = Array.isArray(warnings) ? warnings : [];
  if (list.length === 0) return null;
  return (
    <ul className="wb-runs-root-list" role="status" data-desktop-pack-warnings={packId}>
      {list.map((warning, idx) => (
        <li
          key={`${warning.code}-${idx}`}
          className="wb-index-warning"
          data-desktop-pack-warning={`${packId}:${warning.code}`}
        >
          {warning.code === 'mcp_tool_budget_exceeded'
            ? `MCP 工具预算告警：${warning.message}`
            : `${warning.code}：${warning.message}`}
        </li>
      ))}
    </ul>
  );
}

export interface DesktopPackMcpAndCredentialsPanelProps {
  pack: Pick<DesktopPackSummary, 'packId' | 'name' | 'mcpServers' | 'optionalCredentials'>;
  credentialStatuses: Readonly<Record<string, DesktopCredentialStatusInfo>>;
  credentialDrafts: Readonly<Record<string, string>>;
  onDraftChange: (credentialRef: string, value: string) => void;
  onToggleMcpEnabled: (packId: string, server: DesktopPackMcpServerSummary) => void;
  onToggleRemoteAuth: (packId: string, server: DesktopPackMcpServerSummary) => void;
  onSaveCredential: (packId: string, cred: DesktopPackOptionalCredentialSummary) => void;
  onClearCredential: (packId: string, cred: DesktopPackOptionalCredentialSummary) => void;
}

export function DesktopPackMcpAndCredentialsPanel({
  pack,
  credentialStatuses,
  credentialDrafts,
  onDraftChange,
  onToggleMcpEnabled,
  onToggleRemoteAuth,
  onSaveCredential,
  onClearCredential,
}: DesktopPackMcpAndCredentialsPanelProps) {
  const mcpServers = Array.isArray(pack.mcpServers) ? pack.mcpServers : [];
  const optionalCredentials = Array.isArray(pack.optionalCredentials) ? pack.optionalCredentials : [];
  if (mcpServers.length === 0 && optionalCredentials.length === 0) return null;

  return (
    <div className="wb-settings-pack-mcp-wrap" data-desktop-pack-mcp-panel={pack.packId}>
      {mcpServers.length > 0 ? (
        <ul className="wb-runs-root-list" data-desktop-pack-mcp-servers={pack.packId}>
          {mcpServers.map((srv) => {
            const scopeLabel = srv.endpointScope === 'remote_https'
              ? '远端 HTTPS'
              : srv.endpointScope === 'loopback_http'
                ? '本机回环 HTTP'
                : `本地 stdio (${srv.runtime || 'managed'})`;
            const isRemote = srv.requiresRemoteAuthorization === true || srv.endpointScope === 'remote_https';
            const toggleDisabled = isRemote && !srv.remoteAuthorized;
            return (
              <li key={srv.serverName} data-desktop-pack-mcp-server={`${pack.packId}:${srv.serverName}`}>
                <span>
                  <strong>{srv.serverName}</strong>
                  {` · ${scopeLabel}`}
                  {srv.readOnly ? ` · 只读工具 ${srv.readOnlyToolCount ?? 0}` : ' · 需运行时审批'}
                  {srv.url ? ` · ${srv.url}` : ''}
                  {isRemote && !srv.remoteAuthorized ? ' · 未授权远端连接' : ''}
                </span>
                {isRemote ? (
                  <button
                    type="button"
                    className="wb-link-btn"
                    data-desktop-pack-mcp-remote-auth={`${pack.packId}:${srv.serverName}`}
                    onClick={() => { onToggleRemoteAuth(pack.packId, srv); }}
                  >
                    {srv.remoteAuthorized ? '撤销远端授权' : '授权连接远端 HTTPS'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="wb-link-btn"
                  disabled={toggleDisabled}
                  data-desktop-pack-mcp-toggle={`${pack.packId}:${srv.serverName}`}
                  onClick={() => { onToggleMcpEnabled(pack.packId, srv); }}
                >
                  {srv.enabled ? '停用服务' : '启用服务'}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {optionalCredentials.length > 0 ? (
        <ul className="wb-runs-root-list" data-desktop-pack-credentials={pack.packId}>
          {optionalCredentials.map((cred) => {
            const info = credentialStatuses[cred.credentialRef];
            const configured = info?.configured === true;
            const draft = credentialDrafts[cred.credentialRef] ?? '';
            return (
              <li key={cred.envVar} data-desktop-pack-credential={`${pack.packId}:${cred.envVar}`}>
                <span>
                  <strong>{cred.label}</strong>
                  {` (${cred.envVar}) · `}
                  {configured ? '已配置（写只写安全库，不回读明文）' : '未配置（零密钥公开限额运行）'}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder="输入可选密钥（仅写入不回显）"
                  value={draft}
                  data-desktop-pack-cred-input={`${pack.packId}:${cred.envVar}`}
                  onChange={(e) => { onDraftChange(cred.credentialRef, e.target.value); }}
                />
                <button
                  type="button"
                  className="wb-link-btn"
                  data-desktop-pack-cred-save={`${pack.packId}:${cred.envVar}`}
                  onClick={() => { onSaveCredential(pack.packId, cred); }}
                >
                  保存密钥
                </button>
                {configured ? (
                  <button
                    type="button"
                    className="wb-link-btn"
                    data-desktop-pack-cred-clear={`${pack.packId}:${cred.envVar}`}
                    onClick={() => { onClearCredential(pack.packId, cred); }}
                  >
                    清除
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function DesktopPacksAndReleaseSection({
  showPacks = true,
  showRelease = true,
  focusedSection = null,
  fallbackWhenEmpty = false,
  domainExtensions = [],
  locale = 'zh',
  env,
}: {
  showPacks?: boolean;
  showRelease?: boolean;
  focusedSection?: string | null;
  fallbackWhenEmpty?: boolean;
  domainExtensions?: ReadonlyArray<{ id: string; name?: string }>;
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
}) {
  const { snapshot, controller } = useDesktopPacksController(env);

  if (!snapshot.hasDomainPacksBridge && !snapshot.hasReleaseInfoBridge) {
    if (!fallbackWhenEmpty || !showPacks) return null;
    const isEn = locale === 'en';
    return (
      <section
        className="wb-settings-card"
        data-settings-section="desktop-domain-packs"
        data-settings-focused={focusedSection === 'desktop-domain-packs' ? 'true' : undefined}
        tabIndex={focusedSection === 'desktop-domain-packs' ? -1 : undefined}
      >
        <h2>{isEn ? 'Domain Packs (.phytorypack)' : '领域包（.phytorypack）'}</h2>
        <p className="wb-settings-note">
          {isEn
            ? 'Local .phytorypack installation and dataset slot binding are managed inside the Phytory Desktop runtime.'
            : '本地 .phytorypack 领域包的导入、启停与数据集槽位绑定由 Phytory 桌面端管理。'}
        </p>
        {domainExtensions.length > 0 ? (
          <ul className="wb-runs-root-list" data-desktop-packs-list="">
            {domainExtensions.map((ext) => (
              <li key={ext.id} data-desktop-pack-item={ext.id}>
                <strong>{ext.name || ext.id}</strong>
                <span>{isEn ? 'Mounted in current host' : '当前宿主已挂载'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="wb-index-state">
            {isEn ? 'No domain packs mounted in the current session' : '当前运行环境未挂载领域包'}
          </div>
        )}
      </section>
    );
  }

  return (
    <>
      {showPacks && snapshot.hasDomainPacksBridge ? (
        <section
          className="wb-settings-card"
          data-settings-section="desktop-domain-packs"
          data-settings-focused={focusedSection === 'desktop-domain-packs' ? 'true' : undefined}
          tabIndex={focusedSection === 'desktop-domain-packs' ? -1 : undefined}
        >
          <h2>领域包（.phytorypack）</h2>
          <p className="wb-settings-note">通过重新导入本地 .phytorypack 升级或降级领域包；导入、启停与数据集绑定需重启后台引擎生效。</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => { void controller.importPack(); }} data-desktop-pack-import="">
              导入 .phytorypack
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => { void controller.restartEngine(); }} data-desktop-restart-engine="">
              重启后台引擎
            </button>
          </div>
          {snapshot.banners.length > 0 ? (
            <div className="wb-index-warning" role="status" data-desktop-pack-banners="">
              {snapshot.banners.map((banner, idx) => (
                <div key={`${banner.packId}-${banner.code}-${banner.requirementId ?? idx}`} data-desktop-pack-banner={banner.code}>
                  {banner.message}
                </div>
              ))}
            </div>
          ) : null}
          {snapshot.packs.length === 0 ? (
            <div className="wb-index-state">当前未安装领域包</div>
          ) : (
            <ul className="wb-runs-root-list" data-desktop-packs-list="">
              {snapshot.packs.map((pack) => {
                const reqs = Array.isArray(pack.dataRequirements) ? pack.dataRequirements : [];
                const mismatchByReq = new Map(
                  (pack.optionalDataMismatches ?? []).map((item) => [item.requirementId, item]),
                );
                return (
                  <li key={pack.packId} data-desktop-pack-item={pack.packId}>
                    <strong>{pack.name || pack.packId}</strong>
                    <span>
                      v{pack.activeVersion || '—'} · {pack.status || 'unknown'}
                      {pack.sidecarStatus ? ` · sidecar:${pack.sidecarStatus}` : ''}
                      {pack.pendingRestart ? '（待重启）' : ''}
                    </span>
                    <button
                      type="button"
                      className="wb-link-btn"
                      onClick={() => { void controller.setPackEnabled(pack.packId, pack.enabled === false); }}
                    >
                      {pack.enabled === false ? '启用' : '禁用'}
                    </button>
                    {reqs.length > 0 ? (
                      <ul className="wb-runs-root-list" data-desktop-pack-datasets={pack.packId}>
                        {reqs.map((req) => {
                          const boundPath = pack.bindings?.[req.id]?.directoryPath;
                          const mismatch = mismatchByReq.get(req.id);
                          return (
                            <li key={req.id} data-desktop-pack-dataset-slot={`${pack.packId}:${req.id}`}>
                              <span>
                                <strong>{req.id}</strong>
                                {req.required === false ? '（可选）' : '（必需）'}
                                {boundPath ? ` · ${boundPath}` : ' · 未绑定'}
                              </span>
                              <button
                                type="button"
                                className="wb-link-btn"
                                data-desktop-pack-bind={`${pack.packId}:${req.id}`}
                                onClick={() => { void controller.bindDatasetSlot(pack.packId, req.id); }}
                              >
                                {boundPath ? '重新绑定' : '绑定目录'}
                              </button>
                              {boundPath ? (
                                <button
                                  type="button"
                                  className="wb-link-btn"
                                  data-desktop-pack-unbind={`${pack.packId}:${req.id}`}
                                  onClick={() => { void controller.unbindDatasetSlot(pack.packId, req.id); }}
                                >
                                  解绑
                                </button>
                              ) : null}
                              {mismatch ? (
                                <span className="wb-index-warning" role="status" data-desktop-pack-optional-mismatch={req.id}>
                                  可选槽位校验降级：{mismatch.reason}
                                </span>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    <DesktopPackWarningsList packId={pack.packId} warnings={pack.warnings} />
                    <DesktopPackMcpAndCredentialsPanel
                      pack={pack}
                      credentialStatuses={snapshot.credentialStatuses}
                      credentialDrafts={snapshot.credentialDrafts}
                      onDraftChange={(ref, val) => controller.setCredentialDraft(ref, val)}
                      onToggleMcpEnabled={(pid, srv) => { void controller.toggleMcpEnabled(pid, srv); }}
                      onToggleRemoteAuth={(pid, srv) => { void controller.toggleRemoteAuth(pid, srv); }}
                      onSaveCredential={(pid, cred) => { void controller.savePackCredential(pid, cred); }}
                      onClearCredential={(pid, cred) => { void controller.clearPackCredential(pid, cred); }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          {snapshot.packMessage ? <div className="wb-index-note" data-desktop-pack-message="">{snapshot.packMessage}</div> : null}
          {snapshot.lastImportWarnings.length > 0 ? (
            <ul className="wb-runs-root-list" role="status" data-desktop-pack-import-warnings="">
              {snapshot.lastImportWarnings.map((warning, idx) => (
                <li
                  key={`${warning.code}-${idx}`}
                  className="wb-index-warning"
                  data-desktop-pack-import-warning={warning.code}
                >
                  {warning.code === 'mcp_tool_budget_exceeded'
                    ? `MCP 工具预算告警：${warning.message}`
                    : `${warning.code}：${warning.message}`}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      {showRelease && snapshot.hasReleaseInfoBridge ? (
        <section
          className="wb-settings-card"
          data-settings-section="desktop-release"
          data-settings-focused={focusedSection === 'desktop-release' ? 'true' : undefined}
          tabIndex={focusedSection === 'desktop-release' ? -1 : undefined}
        >
          <h2>桌面端版本与下载</h2>
          <dl className="wb-settings-kv">
            <dt>当前版本</dt><dd>{snapshot.releaseInfo ? `v${snapshot.releaseInfo.currentVersion}` : '暂不可用'}</dd>
          </dl>
          <p className="wb-settings-note">请前往 GitHub Releases 手动下载新版本，安装前核对同一版本的 SHA256SUMS.txt。桌面端不会在后台检查或下载更新。</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => { void controller.openReleasesPage(); }}>
              前往 GitHub Releases
            </button>
          </div>
          {snapshot.releaseError ? <div className="wb-index-warning" role="status">{snapshot.releaseError}</div> : null}
        </section>
      ) : null}
    </>
  );
}
