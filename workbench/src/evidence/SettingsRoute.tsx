import type { DesktopReleaseInfo, DesktopReleaseInfoBridge } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { writeClipboardText } from '../lib/browser-compat.ts';
import { isImeComposing, preferredScrollBehavior } from '../lib/a11y.ts';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { resolveSettingsSectionCategory, type SettingsCategory } from '../lib/ui-slice.ts';
import { readCanvasStorage as get } from '../lib/shared-canvas-client.ts';
import { getHostDriftState, probeHostDriftOnce, subscribeHostDrift } from '../lib/dsh-host-drift.ts';
import { useWorkbench } from '../store.ts';
import { PROJECT_KEY_PREFIX, nodeLabel } from '../lib/model.ts';
import {
  defaultMaterialsHost,
  getHostModelConnectionSummary,
  hostVersion,
  listModels,
  listSessions,
  openHostModelConnection,
  type HostModel,
  type HostModelCatalog,
  type HostModelConnectionSummary,
  type HostModelDefault,
} from '../lib/host-bridge.ts';
import { getAvailableDshModelCatalog } from '../lib/canvas-turn/index.ts';
import { toCanvasModelId, toSettingsModelId } from '../lib/dsh-model-id.ts';
import {
  DEFAULT_AGENT_MODEL,
  DEFAULT_AUTO_TITLE_MODEL,
  DEFAULT_CARD_VIEW_FALLBACK_MODEL,
  normalizeAutoTitleModel,
  normalizeCardViewCustomEndpoint,
  normalizeCardViewFallbackModel,
  normalizeWorkbenchTheme,
  type CardViewDecisionStrategy,
  type WorkbenchLocale,
  type WorkbenchTheme,
} from '../lib/settings.ts';
import {
  defaultCanvasTitleClient,
  type TitleAuditEvent,
  type TitleAuditFetchResult,
  type TitleCallStatus,
} from '../lib/canvas-title-client.ts';
import {
  defaultCardInteractiveViewClient,
  type CardViewAuditEvent,
  type CardViewAuditSummary,
  type CardViewFetchResult,
  type CardViewModelsSnapshot,
} from '../lib/card-interactive-view-client.ts';
import {
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
  type ResolvedModelCatalogEntry,
} from '../lib/execution-channel.ts';
import {
  readHostWorkspacesState,
  resolveCanvasWorkspaceBinding,
  type HostWorkspaceSummary,
} from '../lib/canvas-workspace-selection.ts';
import { readWorkspaceConvention, saveWorkspaceConvention } from '../lib/workspace-conventions.ts';
import {
  clearConventionDraft,
  readConventionDraft,
  writeConventionDraft,
} from '../lib/workspace-conventions.ts';
import { EMPTY_ROLE_LIB, ROLE_TEMPLATES, effectiveRoles, parseRoleLib, removeCustomRole, setRoleHidden, upsertCustomRole, type RoleLib } from '../lib/roles.ts';
import { buildReadOnlyLink } from '../lib/readonly-link.ts';
import { Icon } from '../canvas/icons.tsx';
import { BRAND } from '../lib/brand.ts';
import { useDomainExtensions } from '../lib/domain-extensions.ts';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

const ROLE_LIB_KEY = 'phytory.roleLib';
const LEGACY_ROLE_LIB_KEY = 'thoughtdag.roleLib';
const ROLE_LIB_STATE_API = WORKBENCH_STATE_PATHS.roleLibrary;
const LEGACY_SECRET_KEYS = [`thoughtdag.${'providers'}`, `thoughtdag.${'judge'}`] as const;

function clearLegacySecretStorage(): void {
  try {
    const storage = window.localStorage;
    for (const key of LEGACY_SECRET_KEYS) {
      storage.removeItem(key);
    }
  } catch {
    /* private mode */
  }
}

function readRoleLib(): RoleLib {
  try {
    const raw = window.localStorage.getItem(ROLE_LIB_KEY) ?? window.localStorage.getItem(LEGACY_ROLE_LIB_KEY);
    return raw === null ? EMPTY_ROLE_LIB : parseRoleLib(JSON.parse(raw));
  } catch {
    return EMPTY_ROLE_LIB;
  }
}

function downloadText(filename: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const SETTINGS_CATEGORY_TABS: ReadonlyArray<{
  id: SettingsCategory;
  zh: string;
  en: string;
}> = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'models-workspace', zh: '模型与工作区', en: 'Models & Workspace' },
  { id: 'packs', zh: '领域包与数据集', en: 'Packs & Datasets' },
  { id: 'appearance', zh: '外观与引导', en: 'Appearance & Guide' },
  { id: 'advanced', zh: '高级与诊断', en: 'Advanced & Diagnostics' },
];

function SettingsHostDriftNotice() {
  const drift = useSyncExternalStore(subscribeHostDrift, getHostDriftState, getHostDriftState);
  useEffect(() => {
    void probeHostDriftOnce();
  }, []);
  if (!drift.drifted) return null;
  return (
    <div className="wb-index-warning" role="status" data-settings-host-drift="">
      {drift.message}（缺失路由：{drift.missingRoutes.join('、')}）
    </div>
  );
}

function evidenceCount(nodes: ReturnType<typeof useWorkbench.getState>['nodes']): number {
  return nodes.filter((node) => node.data.record !== null && node.data.record !== undefined).length;
}

interface DesktopPackDataRequirement {
  id: string;
  required?: boolean;
  description?: string;
  versionFile?: string;
  expectedSchemaVersion?: string;
}

interface DesktopPackOptionalMismatch {
  requirementId: string;
  status: string;
  reason: string;
}

interface DesktopPackBanner {
  packId: string;
  level?: string;
  code: string;
  requirementId?: string;
  message: string;
}

export interface DesktopPackMcpServerSummary {
  serverName: string;
  transport: 'stdio' | 'streamable-http';
  endpointScope: 'local_stdio' | 'loopback_http' | 'remote_https';
  runtime?: 'node' | 'python';
  url?: string;
  description?: string;
  readOnly?: boolean;
  declaredToolCount?: number;
  readOnlyToolCount?: number;
  enabled?: boolean;
  remoteAuthorized?: boolean;
  requiresRemoteAuthorization?: boolean;
}

export interface DesktopPackOptionalCredentialSummary {
  envVar: string;
  label: string;
  description?: string;
  credentialRef: string;
}

export interface DesktopCredentialStatusInfo {
  configured?: boolean;
  source?: string;
  writable?: boolean;
}

interface DesktopPackSummary {
  packId: string;
  name?: string;
  activeVersion?: string | null;
  enabled?: boolean;
  status?: string;
  statusReason?: string | null;
  sidecarStatus?: string | null;
  pendingRestart?: boolean;
  bindings?: Record<string, { directoryPath?: string; boundAt?: string }>;
  dataRequirements?: DesktopPackDataRequirement[];
  mcpServers?: DesktopPackMcpServerSummary[];
  optionalCredentials?: DesktopPackOptionalCredentialSummary[];
  optionalDataMismatches?: DesktopPackOptionalMismatch[];
}

interface DesktopBridgeWindow extends Window {
  phytoryDesktop?: {
    domainPacks?: {
      list?: () => Promise<{ ok?: boolean; packs?: DesktopPackSummary[]; banners?: DesktopPackBanner[] }>;
      importArchive?: (archivePath?: string, confirmed?: boolean) => Promise<Record<string, unknown>>;
      setEnabled?: (packId: string, enabled: boolean) => Promise<Record<string, unknown>>;
      bindDataset?: (packId: string, requirementId: string, directoryPath?: string | null) => Promise<Record<string, unknown>>;
      setMcpServerState?: (
        packId: string,
        serverName: string,
        patch: { enabled?: boolean; remoteAuthorized?: boolean },
      ) => Promise<Record<string, unknown>>;
      restartEngine?: () => Promise<{ ok?: boolean }>;
      onStatusChanged?: (cb: () => void) => () => void;
    };
    credentials?: {
      describe?: (ref: string) => Promise<DesktopCredentialStatusInfo>;
      set?: (ref: string, value: string) => Promise<DesktopCredentialStatusInfo>;
      unset?: (ref: string) => Promise<DesktopCredentialStatusInfo>;
    };
    releaseInfo?: DesktopReleaseInfoBridge;
  };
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


function DesktopPacksAndReleaseCard({
  showPacks = true,
  showRelease = true,
  focusedSection = null,
  fallbackWhenEmpty = false,
  domainExtensions = [],
  locale = 'zh',
}: {
  showPacks?: boolean;
  showRelease?: boolean;
  focusedSection?: string | null;
  fallbackWhenEmpty?: boolean;
  domainExtensions?: ReadonlyArray<{ id: string; name?: string }>;
  locale?: WorkbenchLocale;
}) {
  const bridge = typeof window !== 'undefined' ? (window as DesktopBridgeWindow).phytoryDesktop : undefined;
  const [packs, setPacks] = useState<DesktopPackSummary[]>([]);
  const [banners, setBanners] = useState<DesktopPackBanner[]>([]);
  const [releaseInfo, setReleaseInfo] = useState<DesktopReleaseInfo | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [packMessage, setPackMessage] = useState<string | null>(null);
  const [credentialStatuses, setCredentialStatuses] = useState<Record<string, DesktopCredentialStatusInfo>>({});
  const [credentialDrafts, setCredentialDrafts] = useState<Record<string, string>>({});

  const refreshCredentialStatuses = useCallback((packList: DesktopPackSummary[]) => {
    const describe = bridge?.credentials?.describe;
    if (!describe) return;
    const refs = new Set<string>();
    for (const p of packList) {
      for (const c of p.optionalCredentials ?? []) {
        if (c.credentialRef) refs.add(c.credentialRef);
      }
    }
    if (refs.size === 0) return;
    void Promise.all(
      [...refs].map(async (ref) => {
        try {
          const info = await describe(ref);
          return [ref, info] as const;
        } catch {
          return [ref, { configured: false, writable: false }] as const;
        }
      }),
    ).then((entries) => {
      setCredentialStatuses((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
  }, [bridge]);

  const refreshPacks = useCallback(() => {
    void bridge?.domainPacks?.list?.().then((res) => {
      if (Array.isArray(res?.packs)) {
        setPacks(res.packs);
        refreshCredentialStatuses(res.packs);
      }
      if (Array.isArray(res?.banners)) setBanners(res.banners);
    }).catch(() => {});
  }, [bridge, refreshCredentialStatuses]);

  useEffect(() => {
    if (!bridge) return undefined;
    refreshPacks();
    void bridge.releaseInfo?.get().then(setReleaseInfo).catch(() => {
      setReleaseError('无法读取当前版本，请重新打开设置。');
    });
    const offPack = bridge.domainPacks?.onStatusChanged?.(refreshPacks);
    return () => { offPack?.(); };
  }, [bridge, refreshPacks]);

  if (!bridge?.domainPacks && !bridge?.releaseInfo) {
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

  const importPack = async () => {
    const preview = await bridge.domainPacks?.importArchive?.(undefined, false);
    if (!preview || preview.canceled) return;
    if (preview.ok === false) {
      setPackMessage(String(preview.error || '导入校验失败'));
      return;
    }
    const compat = preview.compatibility as { compatible?: boolean; reasons?: string[] } | undefined;
    if (compat?.compatible === false) {
      const reasons = Array.isArray(compat.reasons) && compat.reasons.length > 0
        ? compat.reasons.join('；')
        : '领域包与当前宿主契约不兼容';
      setPackMessage(`导入已拦截：${reasons}`);
      return;
    }
    const archivePath = typeof preview.archivePath === 'string' ? preview.archivePath : '';
    const previewSummary = preview.summary as { packId?: string } | undefined;
    const previewPackId = typeof preview.packId === 'string'
      ? preview.packId
      : (typeof previewSummary?.packId === 'string' ? previewSummary.packId : '');
    const confirmed = await bridge.domainPacks?.importArchive?.(archivePath, true);
    const installedId = typeof confirmed?.packId === 'string' ? confirmed.packId : previewPackId;
    setPackMessage(confirmed?.ok ? `已安装 ${installedId}（需重启后台引擎生效）` : String(confirmed?.error || '安装失败'));
    refreshPacks();
  };

  const bindDatasetSlot = async (packId: string, requirementId: string) => {
    const res = await bridge.domainPacks?.bindDataset?.(packId, requirementId, undefined);
    if (!res || res.canceled) return;
    if (res.ok) {
      setPackMessage(`已绑定数据槽位 ${requirementId}（需重启后台引擎生效）`);
    } else {
      setPackMessage(`数据槽位 ${requirementId} 绑定失败：${String(res.error || '目录校验未通过')}`);
    }
    refreshPacks();
  };

  const unbindDatasetSlot = async (packId: string, requirementId: string) => {
    const res = await bridge.domainPacks?.bindDataset?.(packId, requirementId, null);
    if (!res) return;
    if (res.ok) {
      setPackMessage(`已解绑数据槽位 ${requirementId}（需重启后台引擎生效）`);
    } else {
      setPackMessage(`数据槽位 ${requirementId} 解绑失败：${String(res.error || '操作失败')}`);
    }
    refreshPacks();
  };

  const toggleMcpEnabled = async (packId: string, srv: DesktopPackMcpServerSummary) => {
    const res = await bridge.domainPacks?.setMcpServerState?.(packId, srv.serverName, {
      enabled: !srv.enabled,
    });
    if (!res) return;
    setPackMessage(
      res.ok
        ? `已更新 MCP 服务 ${srv.serverName}（需重启后台引擎生效）`
        : `更新 MCP 服务失败：${String(res.error || '操作被拒绝')}`,
    );
    refreshPacks();
  };

  const toggleRemoteAuth = async (packId: string, srv: DesktopPackMcpServerSummary) => {
    const nextAuth = !srv.remoteAuthorized;
    const res = await bridge.domainPacks?.setMcpServerState?.(packId, srv.serverName, {
      remoteAuthorized: nextAuth,
      enabled: nextAuth,
    });
    if (!res) return;
    setPackMessage(
      res.ok
        ? `${nextAuth ? '已授权并启用' : '已撤销远端授权'} ${srv.serverName}（需重启后台引擎生效）`
        : `远端授权更新失败：${String(res.error || '操作被拒绝')}`,
    );
    refreshPacks();
  };

  const savePackCredential = async (_packId: string, cred: DesktopPackOptionalCredentialSummary) => {
    const value = (credentialDrafts[cred.credentialRef] ?? '').trim();
    if (!value) {
      setPackMessage(`请输入 ${cred.envVar} 密钥值后再保存`);
      return;
    }
    try {
      const info = await bridge.credentials?.set?.(cred.credentialRef, value);
      setCredentialDrafts((prev) => ({ ...prev, [cred.credentialRef]: '' }));
      if (info) {
        setCredentialStatuses((prev) => ({ ...prev, [cred.credentialRef]: info }));
      }
      setPackMessage(`已将 ${cred.envVar} 写入宿主安全凭证库（不回读明文，重启引擎或新会话生效）`);
    } catch (err) {
      setPackMessage(`保存 ${cred.envVar} 失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const clearPackCredential = async (_packId: string, cred: DesktopPackOptionalCredentialSummary) => {
    try {
      const info = await bridge.credentials?.unset?.(cred.credentialRef);
      setCredentialDrafts((prev) => ({ ...prev, [cred.credentialRef]: '' }));
      if (info) {
        setCredentialStatuses((prev) => ({ ...prev, [cred.credentialRef]: info }));
      }
      setPackMessage(`已清除 ${cred.envVar}，将降级为零密钥公开限额运行`);
    } catch (err) {
      setPackMessage(`清除 ${cred.envVar} 失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <>
      {showPacks && bridge.domainPacks ? (
        <section
          className="wb-settings-card"
          data-settings-section="desktop-domain-packs"
          data-settings-focused={focusedSection === 'desktop-domain-packs' ? 'true' : undefined}
          tabIndex={focusedSection === 'desktop-domain-packs' ? -1 : undefined}
        >
          <h2>领域包（.phytorypack）</h2>
          <p className="wb-settings-note">通过重新导入本地 .phytorypack 升级或降级领域包；导入、启停与数据集绑定需重启后台引擎生效。</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => { void importPack(); }} data-desktop-pack-import="">
              导入 .phytorypack
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => { void bridge.domainPacks?.restartEngine?.(); }} data-desktop-restart-engine="">
              重启后台引擎
            </button>
          </div>
          {banners.length > 0 ? (
            <div className="wb-index-warning" role="status" data-desktop-pack-banners="">
              {banners.map((banner, idx) => (
                <div key={`${banner.packId}-${banner.code}-${banner.requirementId ?? idx}`} data-desktop-pack-banner={banner.code}>
                  {banner.message}
                </div>
              ))}
            </div>
          ) : null}
          {packs.length === 0 ? (
            <div className="wb-index-state">当前未安装领域包</div>
          ) : (
            <ul className="wb-runs-root-list" data-desktop-packs-list="">
              {packs.map((pack) => {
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
                      onClick={() => {
                        void bridge.domainPacks?.setEnabled?.(pack.packId, pack.enabled === false).then(() => {
                          refreshPacks();
                        });
                      }}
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
                                onClick={() => { void bindDatasetSlot(pack.packId, req.id); }}
                              >
                                {boundPath ? '重新绑定' : '绑定目录'}
                              </button>
                              {boundPath ? (
                                <button
                                  type="button"
                                  className="wb-link-btn"
                                  data-desktop-pack-unbind={`${pack.packId}:${req.id}`}
                                  onClick={() => { void unbindDatasetSlot(pack.packId, req.id); }}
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
                    <DesktopPackMcpAndCredentialsPanel
                      pack={pack}
                      credentialStatuses={credentialStatuses}
                      credentialDrafts={credentialDrafts}
                      onDraftChange={(ref, val) => {
                        setCredentialDrafts((prev) => ({ ...prev, [ref]: val }));
                      }}
                      onToggleMcpEnabled={(pid, srv) => { void toggleMcpEnabled(pid, srv); }}
                      onToggleRemoteAuth={(pid, srv) => { void toggleRemoteAuth(pid, srv); }}
                      onSaveCredential={(pid, cred) => { void savePackCredential(pid, cred); }}
                      onClearCredential={(pid, cred) => { void clearPackCredential(pid, cred); }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          {packMessage ? <div className="wb-index-note" data-desktop-pack-message="">{packMessage}</div> : null}
        </section>
      ) : null}
      {showRelease && bridge.releaseInfo ? (
        <section
          className="wb-settings-card"
          data-settings-section="desktop-release"
          data-settings-focused={focusedSection === 'desktop-release' ? 'true' : undefined}
          tabIndex={focusedSection === 'desktop-release' ? -1 : undefined}
        >
          <h2>桌面端版本与下载</h2>
          <dl className="wb-settings-kv">
            <dt>当前版本</dt><dd>{releaseInfo ? `v${releaseInfo.currentVersion}` : '暂不可用'}</dd>
          </dl>
          <p className="wb-settings-note">请前往 GitHub Releases 手动下载新版本，安装前核对同一版本的 SHA256SUMS.txt。桌面端不会在后台检查或下载更新。</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => {
              setReleaseError(null);
              void bridge.releaseInfo?.openReleasesPage().then((opened) => {
                if (!opened) setReleaseError('无法打开 GitHub Releases，请稍后重试。');
              }).catch(() => { setReleaseError('无法打开 GitHub Releases，请稍后重试。'); });
            }}>
              前往 GitHub Releases
            </button>
          </div>
          {releaseError ? <div className="wb-index-warning" role="status">{releaseError}</div> : null}
        </section>
      ) : null}
    </>
  );
}

const HOST_DEFAULT_MODEL_OPTION: HostModel = {
  id: DEFAULT_AGENT_MODEL,
  name: '宿主默认模型',
  provider: 'dsh',
};

function isRoutableHostModel(model: HostModel): boolean {
  return model.id === DEFAULT_AGENT_MODEL || model.id.includes('::') || model.id.startsWith('harness/');
}

function mergeUnifiedModelCatalog(
  catalog: HostModelCatalog | null,
  httpPayload: {
    models: HostModel[];
    default: string | null;
    defaultSelection: HostModelDefault | null;
    capabilities: Record<string, unknown> | null;
  } | null,
): {
  catalog: HostModelCatalog;
  routableCount: number;
  apiModelCount: number;
  totalCount: number;
  defaultLabel: string | null;
} {
  const byId = new Map<string, HostModel>();
  byId.set(DEFAULT_AGENT_MODEL, HOST_DEFAULT_MODEL_OPTION);

  const ingest = (list: readonly HostModel[] | undefined) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!entry || !isRoutableHostModel(entry)) continue;
      const canonicalId = toCanvasModelId(entry.id);
      if (canonicalId === DEFAULT_AGENT_MODEL) continue;
      if (!byId.has(canonicalId)) {
        byId.set(canonicalId, { ...entry, id: canonicalId });
      }
    }
  };

  ingest(catalog?.models);
  ingest(httpPayload?.models);

  const models = [...byId.values()];
  const defaultSelection = catalog?.defaultSelection ?? catalog?.default ?? httpPayload?.defaultSelection ?? null;
  const apiModelCount = (httpPayload?.models ?? []).filter((entry) => !isRoutableHostModel(entry)).length;
  const routableCount = Math.max(0, models.length - 1);
  const totalCount = Math.max(routableCount, httpPayload?.models.length ?? 0);
  const defaultLabel = defaultSelection?.provider && defaultSelection?.model
    ? `${defaultSelection.provider}::${defaultSelection.model}`
    : (httpPayload?.default ?? null);

  return {
    catalog: { models, defaultSelection },
    routableCount,
    apiModelCount,
    totalCount,
    defaultLabel,
  };
}

function formatSettingsModelOptionLabel(
  model: HostModel,
  resolvedDefault: ResolvedModelCatalogEntry,
  catalog: HostModelCatalog,
  locale: WorkbenchLocale,
): string {
  if (model.id === DEFAULT_AGENT_MODEL) {
    const base = locale === 'en' ? 'Host default model' : '宿主默认模型';
    const defaultName = resolvedDefault.model
      ? shortModelDisplayName(resolvedDefault.model, locale)
      : (catalog.defaultSelection?.model ? shortModelDisplayName(catalog.defaultSelection.model, locale) : null);
    if (!defaultName) return base;
    return locale === 'en' ? `${base} (${defaultName})` : `${base}（${defaultName}）`;
  }
  const trimmedName = model.name.trim();
  if (!trimmedName || trimmedName === model.id) return model.id;
  if (model.providerName && !trimmedName.includes(model.providerName)) {
    return `${trimmedName} · ${model.providerName}`;
  }
  return trimmedName;
}

function safeReadSettingsConventionDraft(scope: string, workspaceId: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return readConventionDraft(localStorage, scope, workspaceId);
  } catch {
    return null;
  }
}

function safeWriteSettingsConventionDraft(scope: string, workspaceId: string, text: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    writeConventionDraft(localStorage, scope, workspaceId, text);
    return true;
  } catch {
    return false;
  }
}

function safeClearSettingsConventionDraft(scope: string, workspaceId: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    clearConventionDraft(localStorage, scope, workspaceId);
  } catch {
    /* ignore storage errors */
  }
}

function readSettingsWorkspaces(): HostWorkspaceSummary[] {
  if (typeof window === 'undefined') return [];
  const state = readHostWorkspacesState(defaultMaterialsHost);
  return state?.items ?? [];
}

function WorkspaceConventionsSettingsCard() {
  const projectId = useWorkbench((state) => state.projectId);
  const canvasBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const draftScope = projectId && projectId.trim() ? projectId : 'global';

  const [workspaces, setWorkspaces] = useState<HostWorkspaceSummary[]>(readSettingsWorkspaces);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('');
  const [bindingTick, setBindingTick] = useState(0);
  const [syncTick, setSyncTick] = useState(0);
  const [text, setText] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [loadedWorkspaceId, setLoadedWorkspaceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const generationRef = useRef(0);

  const refreshWorkspaces = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const state = readHostWorkspacesState(defaultMaterialsHost);
      if (state) {
        setWorkspaces(state.items);
        setError('');
      }
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    refreshWorkspaces();
    const unsubscribeHost = defaultMaterialsHost.subscribeWorkspaces(() => {
      refreshWorkspaces();
      setBindingTick((tick) => tick + 1);
    });
    const onBindingChanged = () => {
      refreshWorkspaces();
      setBindingTick((tick) => tick + 1);
    };
    const onConventionSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string }>).detail;
      if (detail?.source !== 'settings') {
        setSyncTick((tick) => tick + 1);
      }
    };
    window.addEventListener('wb-workspace-bound', onBindingChanged);
    window.addEventListener('wb-default-workspace-changed', onBindingChanged);
    window.addEventListener('wb-workspace-convention-saved', onConventionSaved);
    return () => {
      unsubscribeHost?.();
      window.removeEventListener('wb-workspace-bound', onBindingChanged);
      window.removeEventListener('wb-default-workspace-changed', onBindingChanged);
      window.removeEventListener('wb-workspace-convention-saved', onConventionSaved);
    };
  }, [refreshWorkspaces]);

  const boundWorkspaceId = useMemo(() => {
    if (!projectId) return undefined;
    void workspaces;
    void bindingTick;
    return resolveCanvasWorkspaceBinding(projectId, [], []).workspaceId;
  }, [projectId, workspaces, bindingTick]);

  const preferredWorkspaceId = useMemo(() => {
    if (workspaces.length === 0) return '';
    if (boundWorkspaceId && workspaces.some((ws) => ws.workspaceId === boundWorkspaceId)) {
      return boundWorkspaceId;
    }
    return workspaces[0]?.workspaceId ?? '';
  }, [workspaces, boundWorkspaceId]);

  const activeWorkspaceId = selectedWorkspaceId && workspaces.some((ws) => ws.workspaceId === selectedWorkspaceId)
    ? selectedWorkspaceId
    : preferredWorkspaceId;

  const ready = Boolean(activeWorkspaceId) && loadedWorkspaceId === activeWorkspaceId;

  useEffect(() => {
    generationRef.current += 1;
    setLoadedWorkspaceId(null);
    setText('');
    setVersion(null);
    setError('');
    setBusy(false);

    if (!activeWorkspaceId) return undefined;
    let cancelled = false;
    void readWorkspaceConvention(activeWorkspaceId)
      .then((value) => {
        if (cancelled) return;
        const draft = safeReadSettingsConventionDraft(draftScope, activeWorkspaceId);
        setText(draft ?? value?.text ?? '');
        setVersion(value?.version ?? null);
        setLoadedWorkspaceId(activeWorkspaceId);
        setError('');
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, draftScope, syncTick]);

  const save = useCallback(async () => {
    if (!ready || busy || !activeWorkspaceId) return;
    const currentGeneration = generationRef.current;
    setBusy(true);
    try {
      const result = await saveWorkspaceConvention(activeWorkspaceId, text);
      if (currentGeneration !== generationRef.current) return;
      safeClearSettingsConventionDraft(draftScope, activeWorkspaceId);
      setVersion(result.version);
      setError('');
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('wb-workspace-convention-saved', {
          detail: { workspaceId: activeWorkspaceId, version: result.version, source: 'settings' },
        }));
      }
    } catch (caught: unknown) {
      if (currentGeneration === generationRef.current) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      if (currentGeneration === generationRef.current) {
        setBusy(false);
      }
    }
  }, [ready, busy, activeWorkspaceId, text, draftScope]);

  return (
    <section className="wb-settings-card" data-settings-section="workspace-conventions">
      <div className="wb-settings-card-head">
        <h2>工作区约定</h2>
        <button
          type="button"
          className="wb-toolbar-btn wb-settings-convention-refresh"
          data-settings-convention-refresh=""
          onClick={refreshWorkspaces}
        >
          <Icon name="refresh" />刷新
        </button>
      </div>
      <p className="wb-settings-note">
        按本地工作区跨画布共享的口径与输出规范；提交对话时快照注入上下文，与科研存证记录隔离。
      </p>

      {workspaces.length === 0 ? (
        <div className="wb-settings-convention-empty" data-settings-convention-empty="">
          <p className="wb-settings-note">
            当前还没有已注册的本地工作区。建立或选择本地工作区后，可在此统一查看和修改跨画布共享的工作区约定。
          </p>
          <div className="wb-settings-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-settings-convention-create=""
              disabled={canvasBlocked}
              onClick={() => {
                const live = useWorkbench.getState();
                if (live.readOnly || live.presentation || live.switchingProject) return;
                live.openWorkspaceInitPrompt({
                  mode: 'onboarding',
                  command: 'workspace-onboarding',
                  reason: '新建一个本地工作区目录或选择已有本地目录，并可将其设为默认工作区。',
                });
              }}
            >
              + 建立或选择本地工作区
            </button>
          </div>
        </div>
      ) : (
        <>
          <label className="wb-settings-field">
            <span>目标工作区</span>
            <select
              value={activeWorkspaceId}
              disabled={busy}
              onChange={(event) => setSelectedWorkspaceId(event.currentTarget.value)}
              data-settings-convention-workspace-select=""
            >
              {workspaces.map((ws) => (
                <option key={ws.workspaceId} value={ws.workspaceId}>
                  {ws.title || ws.workspaceId}{ws.workspaceId === boundWorkspaceId ? '（当前画布已绑定）' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="wb-settings-field">
            <span>共享口径与输出规范</span>
            <textarea
              className="wb-settings-convention-textarea"
              rows={5}
              value={text}
              disabled={!ready || busy}
              placeholder="记录该工作区跨画布共享的数据口径、术语约定与输出要求…（Enter 保存，Shift+Enter 换行）"
              data-settings-convention-textarea=""
              onChange={(event) => {
                const next = event.currentTarget.value;
                setText(next);
                if (safeWriteSettingsConventionDraft(draftScope, activeWorkspaceId, next)) {
                  setError('');
                } else {
                  setError('草稿无法保存在本浏览器，请先保存约定再离开');
                }
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter'
                  && !event.shiftKey
                  && !isImeComposing(event)
                ) {
                  event.preventDefault();
                  void save();
                }
              }}
            />
          </label>
          <div className="wb-settings-convention-foot">
            <span className="wb-settings-convention-status" role="status" data-settings-convention-status="">
              {version ? `已保存 · 第 ${version} 版` : '尚未保存约定'}
            </span>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-settings-convention-save=""
              disabled={!ready || busy}
              onClick={() => { void save(); }}
            >
              {busy ? '保存中…' : '保存约定'}
            </button>
          </div>
        </>
      )}

      {error ? (
        <div className="wb-index-warning" role="alert" data-settings-convention-error="">
          {error}
        </div>
      ) : null}
    </section>
  );
}

function formatAuditTimestamp(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 19);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatAuditTargetKind(kind: TitleAuditEvent['targetKind'], locale: WorkbenchLocale): string {
  if (locale === 'en') {
    if (kind === 'canvas') return 'Canvas';
    if (kind === 'frame') return 'Frame';
    return 'Node';
  }
  if (kind === 'canvas') return '画布';
  if (kind === 'frame') return '区域框';
  return '节点';
}

function formatAuditStatusLabel(status: TitleCallStatus, locale: WorkbenchLocale): string {
  if (locale === 'en') {
    switch (status) {
      case 'renamed': return 'Renamed';
      case 'kept': return 'Kept';
      case 'locked': return 'Locked';
      case 'fallback': return 'Fallback';
      case 'error': return 'Error';
    }
  }
  switch (status) {
    case 'renamed': return '已命名';
    case 'kept': return '保持';
    case 'locked': return '已锁定';
    case 'fallback': return '占位回退';
    case 'error': return '异常';
  }
}

export function AutoTitlingSettingsCard({
  modelCatalog,
  resolvedHostDefault,
  modelsLoading,
  locale,
  initialAuditResult = null,
}: {
  modelCatalog: HostModelCatalog;
  resolvedHostDefault: ResolvedModelCatalogEntry;
  modelsLoading: boolean;
  locale: WorkbenchLocale;
  initialAuditResult?: TitleAuditFetchResult | null;
}) {
  const autoTitleEnabled = useWorkbench((state) => state.autoTitleEnabled);
  const autoTitleModel = useWorkbench((state) => state.autoTitleModel);
  const setAutoTitleEnabled = useWorkbench((state) => state.setAutoTitleEnabled);
  const setAutoTitleModel = useWorkbench((state) => state.setAutoTitleModel);

  const [auditResult, setAuditResult] = useState<TitleAuditFetchResult | null>(initialAuditResult);
  const [auditLoading, setAuditLoading] = useState(initialAuditResult === null);

  const loadAudit = useCallback(() => {
    setAuditLoading(true);
    void defaultCanvasTitleClient.fetchAuditSummary(16)
      .then((result) => setAuditResult(result))
      .finally(() => setAuditLoading(false));
  }, []);

  useEffect(() => {
    if (initialAuditResult !== null) return undefined;
    loadAudit();
    return undefined;
  }, [initialAuditResult, loadAudit]);

  const overrideOptions = useMemo(
    () => modelCatalog.models.filter((entry) => entry.id !== DEFAULT_AGENT_MODEL),
    [modelCatalog.models],
  );
  const selectedCanvasModel = useMemo(() => {
    const normalized = normalizeAutoTitleModel(autoTitleModel);
    if (!normalized) return DEFAULT_AUTO_TITLE_MODEL;
    const canvasId = toCanvasModelId(normalized);
    return canvasId === DEFAULT_AGENT_MODEL ? DEFAULT_AUTO_TITLE_MODEL : canvasId;
  }, [autoTitleModel]);
  const hasSelectedInCatalog = selectedCanvasModel === DEFAULT_AUTO_TITLE_MODEL
    || overrideOptions.some((entry) => entry.id === selectedCanvasModel);

  const defaultShortName = resolvedHostDefault.model
    ? shortModelDisplayName(resolvedHostDefault.model, locale)
    : (modelCatalog.defaultSelection?.model ? shortModelDisplayName(modelCatalog.defaultSelection.model, locale) : null);
  const defaultOptionLabel = locale === 'en'
    ? (defaultShortName ? `Follow host default model (lowest effort · ${defaultShortName})` : 'Follow host default model (lowest effort)')
    : (defaultShortName ? `跟随宿主默认模型（最低推理强度 · ${defaultShortName}）` : '跟随宿主默认模型（最低推理强度）');

  const recentEvents = useMemo(() => {
    if (!auditResult || !auditResult.ok) return [];
    return [...auditResult.data.recentEvents].reverse().slice(0, 8);
  }, [auditResult]);

  return (
    <section className="wb-settings-card" data-settings-section="auto-titling">
      <div className="wb-settings-card-head">
        <h2>{locale === 'en' ? 'Auto-Titling' : '自动命名'}</h2>
        <button
          type="button"
          className="wb-toolbar-btn wb-settings-convention-refresh"
          data-auto-title-audit-refresh=""
          disabled={auditLoading}
          onClick={loadAudit}
        >
          <Icon name="refresh" />{locale === 'en' ? 'Refresh usage' : '刷新用量'}
        </button>
      </div>

      <label className="wb-settings-toggle-row" data-auto-title-toggle-row="">
        <span className="wb-settings-toggle-copy">
          <strong>{locale === 'en' ? 'Background semantic auto-titling' : '画布与思维节点后台自动命名'}</strong>
          <span className="wb-settings-note">
            {locale === 'en'
              ? 'Synthesizes concise titles after a Thought Node completes or a canvas crosses its evolution threshold. Locked titles and historical canvases are never overwritten.'
              : '新思维节点完成后与画布达到演化阈值时，通过宿主轻量模型自动生成语义标题；已手改锁定的标题与历史存量不受影响。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={autoTitleEnabled}
            onChange={(event) => setAutoTitleEnabled(event.currentTarget.checked)}
            aria-label={locale === 'en' ? 'Enable background auto-titling' : '启用画布与思维节点后台自动命名'}
            data-auto-title-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      {!autoTitleEnabled ? (
        <div className="wb-auto-title-notice" role="status" data-auto-title-disabled-notice="">
          {locale === 'en'
            ? 'Background model naming is paused. New Thought Nodes and canvases use local deterministic fallback titles with zero LLM calls.'
            : '已关闭后台模型命名调用；新建思维节点与画布仅启用本地确定性占位标题，零后台模型开销。'}
        </div>
      ) : null}

      <label className="wb-settings-field">
        <span>{locale === 'en' ? 'Lightweight model override' : '轻量命名模型覆写'}</span>
        <select
          value={selectedCanvasModel}
          onChange={(event) => {
            const val = event.currentTarget.value.trim();
            setAutoTitleModel(val === '' ? DEFAULT_AUTO_TITLE_MODEL : toSettingsModelId(val));
          }}
          disabled={modelsLoading}
          data-auto-title-model-select=""
        >
          <option value="" data-auto-title-model-option="">
            {defaultOptionLabel}
          </option>
          {overrideOptions.map((model) => (
            <option key={model.id} value={model.id} data-auto-title-model-option={model.id}>
              {formatSettingsModelOptionLabel(model, resolvedHostDefault, modelCatalog, locale)}
            </option>
          ))}
          {!hasSelectedInCatalog && selectedCanvasModel !== '' ? (
            <option key={selectedCanvasModel} value={selectedCanvasModel} data-auto-title-model-option={selectedCanvasModel}>
              {selectedCanvasModel}
            </option>
          ) : null}
        </select>
      </label>
      <p className="wb-settings-note">
        {locale === 'en'
          ? 'Always runs with zero tools, lowest reasoning effort, and strict output limits; leave default to follow host default model.'
          : '后台命名固定零工具调用、最低推理强度与严格输出上限；默认跟随宿主默认模型，可按需指定更轻快的模型。'}
      </p>

      <div className="wb-auto-title-audit" data-auto-title-audit="">
        <div className="wb-auto-title-audit-head">
          <span>{locale === 'en' ? 'Redacted usage & status ledger' : '脱敏状态与 token 用量汇总'}</span>
          <span className="wb-auto-title-audit-tag">
            {autoTitleEnabled ? (locale === 'en' ? 'Enabled' : '已开启') : (locale === 'en' ? 'Local fallback only' : '仅本地占位')}
          </span>
        </div>

        {auditLoading && auditResult === null ? (
          <div className="wb-auto-title-empty" data-auto-title-audit-loading="">
            {locale === 'en' ? 'Loading redacted audit summary…' : '正在读取脱敏命名账本…'}
          </div>
        ) : !auditResult || !auditResult.ok ? (
          <div className="wb-auto-title-offline" role="status" data-auto-title-audit-offline="">
            {locale === 'en'
              ? 'Host lightweight titling service is offline or unavailable; local deterministic fallback remains active.'
              : '当前无法连接宿主轻命名服务（离线或路由未就绪）；自动命名将静默回退至本地确定性占位。'}
          </div>
        ) : (
          <>
            <dl className="wb-auto-title-stats" data-auto-title-audit-stats="">
              <div className="wb-auto-title-stat" data-auto-title-stat="calls">
                <dt>{locale === 'en' ? 'Total calls' : '累计调用'}</dt>
                <dd>{auditResult.data.totalCalls.toLocaleString()}</dd>
              </div>
              <div className="wb-auto-title-stat" data-auto-title-stat="renamed-kept">
                <dt>{locale === 'en' ? 'Renamed / Kept' : '重命名 / 保持'}</dt>
                <dd>{auditResult.data.renamedCount.toLocaleString()} / {auditResult.data.keptCount.toLocaleString()}</dd>
              </div>
              <div className="wb-auto-title-stat" data-auto-title-stat="fallback-error">
                <dt>{locale === 'en' ? 'Fallback / Error' : '占位 / 异常'}</dt>
                <dd>{auditResult.data.fallbackCount.toLocaleString()} / {auditResult.data.errorCount.toLocaleString()}</dd>
              </div>
              <div className="wb-auto-title-stat" data-auto-title-stat="tokens">
                <dt>{locale === 'en' ? 'Tokens (in / out)' : 'Token（入 / 出）'}</dt>
                <dd>{auditResult.data.totalInputTokens.toLocaleString()} / {auditResult.data.totalOutputTokens.toLocaleString()}</dd>
              </div>
            </dl>

            {recentEvents.length === 0 ? (
              <div className="wb-auto-title-empty" data-auto-title-audit-empty="">
                {locale === 'en'
                  ? 'No recent naming calls recorded yet. Only redacted status, timing, and token counts are stored.'
                  : '暂无近期命名调用记录（仅记录脱敏状态、耗时与 token 用量，不保存对话原文）。'}
              </div>
            ) : (
              <ul className="wb-auto-title-events" data-auto-title-audit-events="">
                {recentEvents.map((ev, index) => (
                  <li key={`${ev.timestamp}-${ev.targetKind}-${index}`} className="wb-auto-title-event" data-auto-title-audit-row="">
                    <span className="wb-auto-title-event-time">{formatAuditTimestamp(ev.timestamp)}</span>
                    <span className="wb-auto-title-event-kind">{formatAuditTargetKind(ev.targetKind, locale)}</span>
                    <span className={`wb-auto-title-badge is-${ev.status}`}>{formatAuditStatusLabel(ev.status, locale)}</span>
                    <span className="wb-auto-title-event-model" title={ev.model ?? 'local'}>{ev.model ?? 'local'}</span>
                    <span className="wb-auto-title-event-metrics">
                      {ev.durationMs}ms · {ev.inputTokens}/{ev.outputTokens}
                    </span>
                    <span className="wb-auto-title-event-reason">{ev.reason}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="wb-settings-note wb-auto-title-privacy">
              {locale === 'en'
                ? 'Audit ledger stores only redacted status codes, model IDs, latency, and token counts — zero conversation text.'
                : '账本仅记录脱敏状态码、模型、耗时与 token 计数，绝不保存或展示对话原文。'}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

const CARD_VIEW_STRATEGY_OPTIONS: ReadonlyArray<{
  value: CardViewDecisionStrategy;
  labelZh: string;
  labelEn: string;
}> = [
  { value: 'auto', labelZh: '自动优选（Magpie 优先，自动回退）', labelEn: 'Auto (Magpie first, fallback)' },
  { value: 'magpie_only', labelZh: '仅用 Magpie 决策模型', labelEn: 'Magpie decision model only' },
  { value: 'custom_systemone', labelZh: '独立 System One 端点', labelEn: 'Custom System One endpoint' },
];

function formatCardViewEndpointOrigin(endpoint: string): string | null {
  const normalized = normalizeCardViewCustomEndpoint(endpoint);
  if (!normalized) return null;
  try {
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

function formatCardViewAuditOutcome(ev: CardViewAuditEvent, locale: WorkbenchLocale): string {
  if (ev.status === 'upgraded') {
    const widgets = ev.selectedWidgets.length > 0 ? ev.selectedWidgets.join(' + ') : ev.reason;
    return locale === 'en' ? `Upgraded (${widgets})` : `升级 (${widgets})`;
  }
  if (ev.status === 'kept_compact') {
    return locale === 'en' ? `Compact (${ev.reason})` : `保持精简 (${ev.reason})`;
  }
  if (ev.status === 'fallback') {
    return locale === 'en' ? `Fallback (${ev.reason})` : `兜底回退 (${ev.reason})`;
  }
  return locale === 'en' ? `Error (${ev.reason})` : `异常 (${ev.reason})`;
}

export function CardInteractiveViewSettingsCard({
  modelCatalog,
  resolvedHostDefault,
  modelsLoading,
  locale,
  initialModelsResult = null,
  initialAuditResult = null,
}: {
  modelCatalog: HostModelCatalog;
  resolvedHostDefault: ResolvedModelCatalogEntry;
  modelsLoading: boolean;
  locale: WorkbenchLocale;
  initialModelsResult?: CardViewFetchResult<CardViewModelsSnapshot> | null;
  initialAuditResult?: CardViewFetchResult<CardViewAuditSummary> | null;
}) {
  const cardInteractiveViewEnabled = useWorkbench((state) => state.cardInteractiveViewEnabled);
  const cardViewDecisionStrategy = useWorkbench((state) => state.cardViewDecisionStrategy);
  const cardViewDecisionModel = useWorkbench((state) => state.cardViewDecisionModel);
  const cardViewFallbackModel = useWorkbench((state) => state.cardViewFallbackModel);
  const cardViewCustomEndpoint = useWorkbench((state) => state.cardViewCustomEndpoint);
  const setCardInteractiveViewEnabled = useWorkbench((state) => state.setCardInteractiveViewEnabled);
  const setCardViewDecisionStrategy = useWorkbench((state) => state.setCardViewDecisionStrategy);
  const setCardViewDecisionModel = useWorkbench((state) => state.setCardViewDecisionModel);
  const setCardViewFallbackModel = useWorkbench((state) => state.setCardViewFallbackModel);
  const setCardViewCustomEndpoint = useWorkbench((state) => state.setCardViewCustomEndpoint);

  const [modelsResult, setModelsResult] = useState<CardViewFetchResult<CardViewModelsSnapshot> | null>(initialModelsResult);
  const [modelsProbing, setModelsProbing] = useState(initialModelsResult === null);
  const [auditResult, setAuditResult] = useState<CardViewFetchResult<CardViewAuditSummary> | null>(initialAuditResult);
  const [auditLoading, setAuditLoading] = useState(initialAuditResult === null);

  const [manualInputOpen, setManualInputOpen] = useState(false);
  const [manualModelDraft, setManualModelDraft] = useState(cardViewDecisionModel);
  const [endpointOpenUser, setEndpointOpenUser] = useState(
    cardViewDecisionStrategy === 'custom_systemone' || cardViewCustomEndpoint.trim() !== '',
  );
  const [endpointDraft, setEndpointDraft] = useState(cardViewCustomEndpoint);
  const [endpointError, setEndpointError] = useState<string | null>(null);

  const probeDecisionModels = useCallback((refresh: boolean) => {
    setModelsProbing(true);
    void defaultCardInteractiveViewClient.fetchModels({ refresh })
      .then((result) => setModelsResult(result))
      .finally(() => setModelsProbing(false));
  }, []);

  const loadAudit = useCallback(() => {
    setAuditLoading(true);
    void defaultCardInteractiveViewClient.fetchAudit({ limit: 16 })
      .then((result) => setAuditResult(result))
      .finally(() => setAuditLoading(false));
  }, []);

  useEffect(() => {
    if (initialModelsResult !== null) return undefined;
    let cancelled = false;
    void defaultCardInteractiveViewClient.fetchModels({ refresh: false })
      .then((result) => {
        if (!cancelled) setModelsResult(result);
      })
      .finally(() => {
        if (!cancelled) setModelsProbing(false);
      });
    return () => { cancelled = true; };
  }, [initialModelsResult]);

  useEffect(() => {
    if (initialAuditResult !== null) return undefined;
    let cancelled = false;
    void defaultCardInteractiveViewClient.fetchAudit({ limit: 16 })
      .then((result) => {
        if (!cancelled) setAuditResult(result);
      })
      .finally(() => {
        if (!cancelled) setAuditLoading(false);
      });
    return () => { cancelled = true; };
  }, [initialAuditResult]);

  const modelsData = modelsResult?.ok ? modelsResult.data : null;
  const magpieConnected = Boolean(modelsData?.magpieConnected);
  const decisionModels = useMemo(() => modelsData?.decisionModels ?? [], [modelsData]);
  const llmFallbackAvailable = Boolean(modelsData?.llmFallbackAvailable);

  const trimmedSelectedDecisionModel = cardViewDecisionModel.trim();
  const effectiveSelectedDecisionModel = trimmedSelectedDecisionModel !== ''
    ? trimmedSelectedDecisionModel
    : (decisionModels[0]?.id ?? '');
  const hasManualOverrideOutsideCatalog = trimmedSelectedDecisionModel !== ''
    && !decisionModels.some((entry) => entry.id === trimmedSelectedDecisionModel);

  const savedEndpointOrigin = formatCardViewEndpointOrigin(cardViewCustomEndpoint);
  const isEndpointDisclosureOpen = endpointOpenUser || cardViewDecisionStrategy === 'custom_systemone';

  // Routing chain status pills
  const magpieTierState: { tone: 'ready' | 'warn' | 'muted'; label: string } = decisionModels.length > 0
    ? {
        tone: 'ready',
        label: locale === 'en'
          ? `Ready · ${decisionModels.length} models`
          : `已就绪 · ${decisionModels.length} 个模型`,
      }
    : magpieConnected
      ? {
          tone: 'warn',
          label: locale === 'en' ? 'No decision models found' : '未探测到决策模型',
        }
      : {
          tone: 'muted',
          label: locale === 'en' ? 'Disconnected' : '未连接',
        };

  const magpieReadyForAuto = magpieConnected && (decisionModels.length > 0 || trimmedSelectedDecisionModel !== '');
  const llmTierState: { tone: 'active' | 'muted'; label: string } = (
    cardViewDecisionStrategy === 'magpie_only' || cardViewDecisionStrategy === 'custom_systemone'
  )
    ? { tone: 'muted', label: locale === 'en' ? 'Disabled' : '未启用' }
    : !magpieReadyForAuto && llmFallbackAvailable
      ? { tone: 'active', label: locale === 'en' ? 'Active' : '当前生效' }
      : { tone: 'muted', label: locale === 'en' ? 'Standby' : '待命' };

  const auditStatusPill: { tone: 'native' | 'fallback' | 'local'; label: string } = !cardInteractiveViewEnabled
    ? { tone: 'local', label: locale === 'en' ? 'Local compact preview only' : '仅本地限高预览' }
    : cardViewDecisionStrategy === 'custom_systemone'
      ? (savedEndpointOrigin
          ? { tone: 'native', label: locale === 'en' ? 'Native decision active' : '原生决策已激活' }
          : { tone: 'local', label: locale === 'en' ? 'Local compact preview only' : '仅本地限高预览' })
      : magpieReadyForAuto
        ? { tone: 'native', label: locale === 'en' ? 'Native decision active' : '原生决策已激活' }
        : (cardViewDecisionStrategy === 'auto' && llmFallbackAvailable)
          ? { tone: 'fallback', label: locale === 'en' ? 'Lightweight fallback ready' : '轻量兜底待命' }
          : { tone: 'local', label: locale === 'en' ? 'Local compact preview only' : '仅本地限高预览' };

  const overrideOptions = useMemo(
    () => modelCatalog.models.filter((entry) => entry.id !== DEFAULT_AGENT_MODEL),
    [modelCatalog.models],
  );
  const selectedFallbackCanvasModel = useMemo(() => {
    const normalized = normalizeCardViewFallbackModel(cardViewFallbackModel);
    if (!normalized) return DEFAULT_CARD_VIEW_FALLBACK_MODEL;
    const canvasId = toCanvasModelId(normalized);
    return canvasId === DEFAULT_AGENT_MODEL ? DEFAULT_CARD_VIEW_FALLBACK_MODEL : canvasId;
  }, [cardViewFallbackModel]);
  const hasSelectedFallbackInCatalog = selectedFallbackCanvasModel === DEFAULT_CARD_VIEW_FALLBACK_MODEL
    || overrideOptions.some((entry) => entry.id === selectedFallbackCanvasModel);

  const recentEvents = useMemo(() => {
    if (!auditResult || !auditResult.ok) return [];
    return [...auditResult.data.recentEvents].reverse().slice(0, 8);
  }, [auditResult]);

  const applyManualModel = () => {
    const trimmed = manualModelDraft.trim();
    setCardViewDecisionModel(trimmed);
    setManualModelDraft(trimmed);
  };

  const clearManualModel = () => {
    setManualModelDraft('');
    setCardViewDecisionModel('');
  };

  const applyCustomEndpoint = () => {
    const trimmed = endpointDraft.trim();
    if (trimmed === '') {
      setEndpointError(null);
      setEndpointDraft('');
      setCardViewCustomEndpoint('');
      return;
    }
    const normalized = normalizeCardViewCustomEndpoint(trimmed);
    if (!normalized) {
      setEndpointError(
        locale === 'en'
          ? 'Enter a valid http(s) URL without embedded credentials or query strings (e.g. http://127.0.0.1:8094).'
          : '仅支持不含账号密码与查询参数的 http(s) 地址（例如 http://127.0.0.1:8094）。',
      );
      return;
    }
    setEndpointError(null);
    setEndpointDraft(normalized);
    setCardViewCustomEndpoint(normalized);
  };

  const clearCustomEndpoint = () => {
    setEndpointError(null);
    setEndpointDraft('');
    setCardViewCustomEndpoint('');
  };

  return (
    <section
      className="wb-settings-card wb-card-view-settings-card"
      data-settings-section="card-interactive-view"
    >
      <div className="wb-settings-card-head">
        <h2>{locale === 'en' ? 'Card Interactive View & Decision Models' : '卡面交互视图与决策模型'}</h2>
        <span
          className={`wb-auto-title-audit-tag${auditStatusPill.tone === 'fallback' ? ' is-fallback' : auditStatusPill.tone === 'local' ? ' is-local' : ''}`}
          data-card-view-audit-status-pill=""
        >
          {auditStatusPill.label}
        </span>
      </div>

      <label className="wb-settings-toggle-row" data-card-view-toggle-row="">
        <span className="wb-settings-toggle-copy">
          <strong>
            {locale === 'en'
              ? 'Auto-decide Card Interactive View after Thought Node completes'
              : '思维节点完成后自动决策卡面交互视图'}
          </strong>
          <span className="wb-settings-note">
            {locale === 'en'
              ? 'Long answers stay height-clamped on canvas; the decision model only picks up to 2 existing Markdown structural blocks in place without rewriting scientific prose.'
              : '长回答在画布一律控高收束；仅由决策模型从既有 Markdown 结构块中挑选最多 2 块就地呈现，绝不改写科研正文，完整原文始终保留于右侧详情。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={cardInteractiveViewEnabled}
            onChange={(event) => setCardInteractiveViewEnabled(event.currentTarget.checked)}
            aria-label={locale === 'en' ? 'Enable automatic Card Interactive View decision' : '启用思维节点完成后自动决策卡面交互视图'}
            data-card-view-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      {!cardInteractiveViewEnabled ? (
        <div className="wb-auto-title-notice" role="status" data-card-view-disabled-notice="">
          {locale === 'en'
            ? 'Background Card Interactive View decisions are paused; long answers use local deterministic height-clamped preview with zero model calls.'
            : '已关闭后台卡面交互决策；长回答在画布仅启用本地确定性限高预览，零后台模型开销。'}
        </div>
      ) : null}

      <details
        className="wb-card-view-advanced-details"
        data-card-view-advanced-details=""
      >
        <summary className="wb-card-view-advanced-summary">
          <span className="wb-card-view-disclosure-left">
            <Icon name="chevron-right" className="wb-card-view-disclosure-chevron" />
            <strong>
              {locale === 'en'
                ? 'Decision probe, routing strategy & usage ledger'
                : '决策模型探测、引擎策略与脱敏用量明细'}
            </strong>
          </span>
          <span className="wb-card-view-disclosure-status">
            {locale === 'en' ? 'Advanced' : '高级详情'}
          </span>
        </summary>
        <div className="wb-card-view-advanced-body">
          <div className="wb-card-view-head-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-settings-convention-refresh"
              data-card-view-models-refresh=""
              disabled={modelsProbing}
              onClick={() => probeDecisionModels(true)}
            >
              <Icon name="spotlight" />{locale === 'en' ? 'Re-probe decision models' : '重新探测决策模型'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-settings-convention-refresh"
              data-card-view-audit-refresh=""
              disabled={auditLoading}
              onClick={loadAudit}
            >
              <Icon name="chart" />{locale === 'en' ? 'Refresh usage' : '刷新用量'}
            </button>
          </div>

          <div className="wb-card-view-routing-chain" data-card-view-routing-chain="">
            <span className="wb-card-view-chain-tier" data-card-view-tier="magpie">
              <span
                className={`wb-card-view-chain-dot${magpieTierState.tone === 'ready' ? ' is-ready' : magpieTierState.tone === 'warn' ? ' is-warn' : ''}`}
                aria-hidden="true"
              />
              <span className="wb-card-view-chain-label is-primary">
                {locale === 'en'
                  ? 'Primary · Magpie Dedicated Decision Model'
                  : '首选 · Magpie 专用决策模型'}
              </span>
              <span
                className={`wb-card-view-chain-pill${magpieTierState.tone === 'ready' ? ' is-ready' : ''}`}
                data-card-view-tier-pill="magpie"
              >
                {magpieTierState.label}
              </span>
            </span>
            <span className="wb-card-view-chain-arrow" aria-hidden="true">→</span>
            <span className="wb-card-view-chain-tier" data-card-view-tier="llm">
              <span
                className={`wb-card-view-chain-dot${llmTierState.tone === 'active' ? ' is-warn' : ''}`}
                aria-hidden="true"
              />
              <span className="wb-card-view-chain-label">
                {locale === 'en'
                  ? 'Fallback · Lightweight Chat Model'
                  : '兜底 · 轻量对话模型'}
              </span>
              <span
                className={`wb-card-view-chain-pill${llmTierState.tone === 'active' ? ' is-active-fallback' : ''}`}
                data-card-view-tier-pill="llm"
              >
                {llmTierState.label}
              </span>
            </span>
            <span className="wb-card-view-chain-arrow" aria-hidden="true">→</span>
            <span className="wb-card-view-chain-tier" data-card-view-tier="local">
              <span className="wb-card-view-chain-label">
                {locale === 'en' ? 'Offline Guard · Local Clamped Preview' : '离线保底 · 本地限高预览'}
              </span>
            </span>
          </div>

          <div className="wb-card-view-group">
            <span className="wb-card-view-group-label" id="wb-card-view-strategy-heading">
              {locale === 'en' ? 'Decision Engine Strategy' : '决策引擎策略'}
            </span>
            <div
              className="wb-card-view-strategy-group"
              role="radiogroup"
              aria-labelledby="wb-card-view-strategy-heading"
              data-card-view-strategy-group=""
            >
              {CARD_VIEW_STRATEGY_OPTIONS.map((option) => {
                const active = cardViewDecisionStrategy === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`wb-card-view-strategy-btn${active ? ' is-active' : ''}`}
                    data-card-view-strategy={option.value}
                    onClick={() => setCardViewDecisionStrategy(option.value)}
                  >
                    {locale === 'en' ? option.labelEn : option.labelZh}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="wb-card-view-group">
            <div className="wb-card-view-group-head">
              <span className="wb-card-view-group-label" id="wb-card-view-model-heading">
                {locale === 'en' ? 'Primary Decision Model' : '首选决策模型'}
              </span>
              <span className="wb-card-view-group-count">
                {decisionModels.length} MODELS
              </span>
            </div>

            <div
              className="wb-card-view-model-list"
              role="radiogroup"
              aria-labelledby="wb-card-view-model-heading"
              data-card-view-model-list=""
            >
              {decisionModels.length > 0 ? (
                decisionModels.map((model, index) => {
                  const isSelected = effectiveSelectedDecisionModel === model.id;
                  const showRecommended = isSelected || (effectiveSelectedDecisionModel === '' && index === 0);
                  return (
                    <button
                      key={model.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      className={`wb-card-view-model-row${isSelected ? ' is-selected' : ''}`}
                      data-card-view-model-option={model.id}
                      onClick={() => {
                        setCardViewDecisionModel(model.id);
                        setManualModelDraft(model.id);
                      }}
                    >
                      <span className="wb-card-view-model-main">
                        <span className="wb-card-view-radio" aria-hidden="true">
                          <span className="wb-card-view-radio-inner" />
                        </span>
                        <span className="wb-card-view-model-id">{model.id}</span>
                        <span className={`wb-card-view-model-tag${model.isGroup ? ' is-group' : ''}`}>
                          {model.isGroup
                            ? (locale === 'en' ? 'Decision group' : '决策路由组')
                            : (locale === 'en' ? 'Magpie decision' : 'Magpie 决策')}
                        </span>
                      </span>
                      {showRecommended ? (
                        <span className="wb-card-view-model-rec">
                          {locale === 'en' ? 'Single-pass forward · Recommended' : '零生成单次前向 · 推荐'}
                        </span>
                      ) : null}
                    </button>
                  );
                })
              ) : (
                <div className="wb-auto-title-empty" data-card-view-model-empty="">
                  {modelsProbing && modelsResult === null
                    ? (locale === 'en' ? 'Probing Magpie decision models…' : '正在探测 Magpie 专用决策模型…')
                    : !modelsResult || !modelsResult.ok
                      ? (locale === 'en'
                          ? 'Could not reach decision-model discovery service; automatic fallback to lightweight chat model or local preview remains active.'
                          : '暂时无法连接决策模型探测服务；自动优选模式下将按需回退至轻量对话模型或本地限高预览。')
                      : magpieConnected
                        ? (locale === 'en'
                            ? `Connected to Magpie (${modelsData?.magpieOrigin ?? 'local gateway'}) with 0 dedicated decision models found; Auto mode falls back to the lightweight chat model.`
                            : `已连接 Magpie（${modelsData?.magpieOrigin ?? '本地网关'}），但未探测到专用决策模型；自动优选模式下将继续自动回退至轻量对话模型。`)
                        : (locale === 'en'
                            ? 'Magpie is not connected. Auto mode automatically falls back to the lightweight chat model.'
                            : '尚未连接 Magpie 网关；当前「自动优选」模式将继续自动回退至轻量对话模型。')}
                </div>
              )}
            </div>

            {hasManualOverrideOutsideCatalog ? (
              <div className="wb-card-view-manual-active" data-card-view-manual-model-active="">
                <span>
                  {locale === 'en' ? 'Manual decision model active: ' : '当前已启用手动决策模型：'}
                  <code className="font-mono">{trimmedSelectedDecisionModel}</code>
                </span>
                <button
                  type="button"
                  className="wb-link-btn"
                  onClick={clearManualModel}
                >
                  {locale === 'en' ? 'Clear' : '清除'}
                </button>
              </div>
            ) : null}

            <button
              type="button"
              className="wb-card-view-manual-toggle"
              aria-expanded={manualInputOpen}
              data-card-view-manual-model-toggle=""
              onClick={() => setManualInputOpen((open) => !open)}
            >
              {locale === 'en'
                ? '+ Enter decision model ID manually (fallback when probe is empty)'
                : '+ 手动输入决策模型 ID（探测为空时兜底）'}
            </button>

            {manualInputOpen ? (
              <div className="wb-card-view-manual-panel" data-card-view-manual-model-panel="">
                <input
                  type="text"
                  value={manualModelDraft}
                  onChange={(event) => setManualModelDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter'
                      && !isImeComposing(event)
                    ) {
                      event.preventDefault();
                      applyManualModel();
                    }
                  }}
                  placeholder="例如 clef-flash 或 bailian/decision-model-preview"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label={locale === 'en' ? 'Manual decision model ID' : '手动输入决策模型 ID'}
                  data-card-view-manual-model-input=""
                />
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-card-view-manual-model-apply=""
                  onClick={applyManualModel}
                >
                  {locale === 'en' ? 'Apply' : '应用'}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-card-view-manual-model-clear=""
                  onClick={clearManualModel}
                >
                  {locale === 'en' ? 'Clear' : '清除'}
                </button>
              </div>
            ) : null}

            <p className="wb-settings-note">
              {locale === 'en'
                ? 'Magpie decision models are kept separate from ordinary chat dropdowns and reuse saved write-only Magpie credentials.'
                : 'Magpie 决策模型不混入普通聊天模型下拉框，复用已保存的写只写 Magpie 凭证。'}
            </p>
          </div>

          <label className="wb-settings-field">
            <span>{locale === 'en' ? 'Fallback lightweight chat model' : '兜底轻量对话模型'}</span>
            <select
              value={selectedFallbackCanvasModel}
              onChange={(event) => {
                const val = event.currentTarget.value.trim();
                setCardViewFallbackModel(val === '' ? DEFAULT_CARD_VIEW_FALLBACK_MODEL : toSettingsModelId(val));
              }}
              disabled={modelsLoading}
              data-card-view-fallback-model-select=""
            >
              <option value="" data-card-view-fallback-model-option="">
                {locale === 'en'
                  ? 'Follow auto-titling lightweight model (used when no decision model is configured)'
                  : '跟随自动命名轻量模型（未配置决策模型时自动启用）'}
              </option>
              {overrideOptions.map((model) => (
                <option key={model.id} value={model.id} data-card-view-fallback-model-option={model.id}>
                  {formatSettingsModelOptionLabel(model, resolvedHostDefault, modelCatalog, locale)}
                </option>
              ))}
              {!hasSelectedFallbackInCatalog && selectedFallbackCanvasModel !== '' ? (
                <option
                  key={selectedFallbackCanvasModel}
                  value={selectedFallbackCanvasModel}
                  data-card-view-fallback-model-option={selectedFallbackCanvasModel}
                >
                  {selectedFallbackCanvasModel}
                </option>
              ) : null}
            </select>
          </label>
          <p className="wb-settings-note">
            {locale === 'en'
              ? 'When Magpie is disconnected or has no decision model, automatically runs zero-tool lowest-effort structured routing using the lightweight chat model.'
              : '未接入 Magpie 或未启用决策模型时（如仅登录 DeepSeek 账号），自动以零工具、最低推理强度输出同构枚举判定。'}
          </p>

          <details
            className="wb-card-view-disclosure"
            open={isEndpointDisclosureOpen}
            onToggle={(event) => {
              setEndpointOpenUser(event.currentTarget.open);
            }}
            data-card-view-custom-endpoint-disclosure=""
          >
            <summary className="wb-card-view-disclosure-summary">
              <span className="wb-card-view-disclosure-left">
                <Icon name="chevron-right" className="wb-card-view-disclosure-chevron" />
                <strong>
                  {locale === 'en'
                    ? 'Standalone LAN Decision Service Endpoint (Advanced Optional)'
                    : '独立局域网决策服务端点（高级可选）'}
                </strong>
              </span>
              <span className="wb-card-view-disclosure-status" data-card-view-custom-endpoint-status="">
                {savedEndpointOrigin
                  ? (locale === 'en' ? `Configured · ${savedEndpointOrigin}` : `已配置 · ${savedEndpointOrigin}`)
                  : (locale === 'en' ? 'Not configured · Direct local service' : '未配置 · 可直连局域网决策服务')}
              </span>
            </summary>
            <div className="wb-card-view-disclosure-body">
              <div className="wb-card-view-endpoint-row">
                <input
                  type="url"
                  value={endpointDraft}
                  onChange={(event) => {
                    setEndpointDraft(event.currentTarget.value);
                    if (endpointError) setEndpointError(null);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter'
                      && !isImeComposing(event)
                    ) {
                      event.preventDefault();
                      applyCustomEndpoint();
                    }
                  }}
                  placeholder="http://127.0.0.1:8094"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label={locale === 'en' ? 'Standalone decision service endpoint URL' : '独立局域网决策服务端点地址'}
                  aria-invalid={endpointError ? 'true' : undefined}
                  data-card-view-custom-endpoint-input=""
                />
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-card-view-custom-endpoint-save=""
                  onClick={applyCustomEndpoint}
                >
                  {locale === 'en' ? 'Save endpoint' : '保存端点'}
                </button>
                {endpointDraft.trim() !== '' || savedEndpointOrigin !== null ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-card-view-custom-endpoint-clear=""
                    onClick={clearCustomEndpoint}
                  >
                    {locale === 'en' ? 'Clear' : '清除'}
                  </button>
                ) : null}
              </div>
              {endpointError ? (
                <p className="wb-card-view-endpoint-error" role="alert" data-card-view-custom-endpoint-error="">
                  {endpointError}
                </p>
              ) : null}
              <p className="wb-settings-note">
                {locale === 'en'
                  ? 'Only http(s) URLs without embedded credentials are accepted; standalone endpoint calls never forward host Magpie credentials.'
                  : '仅接受不含账号密码的 http(s) 本机或局域网地址；独立端点调用绝不转发宿主 Magpie 凭证。'}
              </p>
            </div>
          </details>

          <div className="wb-auto-title-audit" data-card-view-audit="">
            <div className="wb-auto-title-audit-head">
              <span>{locale === 'en' ? 'Redacted decision status & usage ledger' : '脱敏决策状态与用量汇总'}</span>
            </div>

            {auditLoading && auditResult === null ? (
              <div className="wb-auto-title-empty" data-card-view-audit-loading="">
                {locale === 'en' ? 'Loading redacted decision ledger…' : '正在读取脱敏决策账本…'}
              </div>
            ) : !auditResult || !auditResult.ok ? (
              <div className="wb-auto-title-offline" role="status" data-card-view-audit-offline="">
                {locale === 'en'
                  ? 'Host card decision service is offline or unavailable; long answers remain safely height-clamped locally.'
                  : '当前无法连接宿主卡面决策服务（离线或路由未就绪）；画布长回答将继续启用本地确定性限高预览。'}
              </div>
            ) : (
              <>
                <dl className="wb-card-view-stats" data-card-view-audit-stats="">
                  <div className="wb-auto-title-stat" data-card-view-stat="calls">
                    <dt>{locale === 'en' ? 'Total decisions' : '累计决策'}</dt>
                    <dd>{auditResult.data.totalCalls.toLocaleString()}</dd>
                  </div>
                  <div className="wb-auto-title-stat" data-card-view-stat="upgraded-compact">
                    <dt>{locale === 'en' ? 'Upgraded / Compact' : '升级交互 / 保持精简'}</dt>
                    <dd>
                      {auditResult.data.upgradedCount.toLocaleString()} / {auditResult.data.keptCompactCount.toLocaleString()}
                    </dd>
                  </div>
                  <div className="wb-auto-title-stat" data-card-view-stat="fallback-error">
                    <dt>{locale === 'en' ? 'Fallback / Error' : '兜底回退 / 异常'}</dt>
                    <dd>
                      {auditResult.data.fallbackCount.toLocaleString()} / {auditResult.data.errorCount.toLocaleString()}
                    </dd>
                  </div>
                  <div className="wb-auto-title-stat" data-card-view-stat="latency-tokens">
                    <dt>{locale === 'en' ? 'Avg latency / Input tokens' : '平均耗时 / 输入 Token'}</dt>
                    <dd>
                      {auditResult.data.avgDurationMs.toLocaleString()} ms · {auditResult.data.totalInputTokens.toLocaleString()}
                    </dd>
                  </div>
                </dl>

                {recentEvents.length === 0 ? (
                  <div className="wb-auto-title-empty" data-card-view-audit-empty="">
                    {locale === 'en'
                      ? 'No recent card view decisions recorded yet. Only redacted status, driver, timing, and token counts are stored.'
                      : '暂无近期卡面决策记录（仅记录脱敏状态、驱动类型、耗时与 token 计数，不保存对话原文）。'}
                  </div>
                ) : (
                  <ul className="wb-card-view-events" data-card-view-audit-events="">
                    {recentEvents.map((ev, index) => (
                      <li
                        key={`${ev.timestamp}-${ev.driver}-${index}`}
                        className="wb-card-view-event"
                        data-card-view-audit-row=""
                      >
                        <span className="wb-card-view-event-main">
                          <span className="wb-auto-title-event-time">{formatAuditTimestamp(ev.timestamp)}</span>
                          <span className={`wb-card-view-driver-pill is-${ev.driver}`}>{ev.driver}</span>
                          <span className="wb-auto-title-event-model" title={ev.model ?? 'local'}>
                            {ev.model ?? 'local'}
                          </span>
                          <span>{ev.durationMs}ms</span>
                          <span className="wb-card-view-event-outcome">
                            {formatCardViewAuditOutcome(ev, locale)}
                          </span>
                        </span>
                        <span className={`wb-card-view-event-dot is-${ev.status}`} aria-hidden="true" />
                      </li>
                    ))}
                  </ul>
                )}

                <p className="wb-settings-note wb-auto-title-privacy">
                  {locale === 'en'
                    ? 'Audit ledger stores only redacted status codes, driver type, model ID, latency, and token counts — never raw conversation text.'
                    : '账本仅记录脱敏状态码、驱动类型、模型、耗时与 token 计数，绝不保存对话原文。'}
                </p>
              </>
            )}
          </div>
        </div>
      </details>
    </section>
  );
}

/**
 * Native aux/settings route. UI preferences live in localStorage and role
 * library persists via host state; credentials live strictly in the host
 * OS keychain / credential vault and never enter renderer memory or localStorage.
 */
export function SettingsRoute() {
  const domainExtensions = useDomainExtensions();
  const [notificationPermission, setNotificationPermission] = useState(() =>
    typeof Notification === 'undefined' ? 'unavailable' : Notification.permission);
  const source = useWorkbench((state) => state.source);
  const projectId = useWorkbench((state) => state.projectId);
  const projectName = useWorkbench((state) => state.projectName);
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentReasoningEffort = useWorkbench((state) => state.agentReasoningEffort);
  const agentRole = useWorkbench((state) => state.agentRole);
  const presentation = useWorkbench((state) => state.presentation);
  const executionBudget = useWorkbench((state) => state.executionBudget);
  const setExecutionBudget = useWorkbench((state) => state.setExecutionBudget);
  const paper = useWorkbench((state) => state.paper);
  const theme = useWorkbench((state) => state.theme);
  const locale = useWorkbench((state) => state.locale);
  const setAgentModel = useWorkbench((state) => state.setAgentModel);
  const setAgentReasoningEffort = useWorkbench((state) => state.setAgentReasoningEffort);
  const setAgentRole = useWorkbench((state) => state.setAgentRole);
  const setPresentation = useWorkbench((state) => state.setPresentation);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const tutorialDone = useWorkbench((state) => state.tutorialDone);
  const setTutorialDone = useWorkbench((state) => state.setTutorialDone);
  const openGuidedTutorial = useWorkbench((state) => state.openGuidedTutorial);
  const setPaper = useWorkbench((state) => state.setPaper);
  const setTheme = useWorkbench((state) => state.setTheme);
  const setLocale = useWorkbench((state) => state.setLocale);
  const setRoute = useWorkbench((state) => state.setRoute);
  const settingsCategory = useWorkbench((state) => state.settingsCategory);
  const settingsFocusSection = useWorkbench((state) => state.settingsFocusSection);
  const setSettingsCategory = useWorkbench((state) => state.setSettingsCategory);
  const clearSettingsFocusSection = useWorkbench((state) => state.clearSettingsFocusSection);
  const requestFit = useWorkbench((state) => state.requestFit);
  const notify = useWorkbench((state) => state.notify);
  const settingsRootRef = useRef<HTMLElement>(null);
  const [focusedSection, setFocusedSection] = useState<string | null>(settingsFocusSection);

  const [modelCatalog, setModelCatalog] = useState<HostModelCatalog>({
    models: [HOST_DEFAULT_MODEL_OPTION],
    defaultSelection: null,
  });
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [totalModelCount, setTotalModelCount] = useState(0);
  const [capabilities, setCapabilities] = useState<Record<string, unknown> | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [connectionSummary, setConnectionSummary] = useState<HostModelConnectionSummary | null>(() => getHostModelConnectionSummary());
  const [version, setVersion] = useState<{ version: string | null; latest: string | null } | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [sessionCount, setSessionCount] = useState<number | null>(null);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [roleStatus, setRoleStatus] = useState<string | null>(null);
  const [roleLib, setRoleLibState] = useState<RoleLib>(readRoleLib);
  const [newRole, setNewRole] = useState({ id: '', name: '', prompt: '' });
  const roles = useMemo(() => effectiveRoles('zh', roleLib), [roleLib]);
  const evidence = evidenceCount(nodes);

  const saveRoleLib = (next: RoleLib) => {
    setRoleLibState(next);
    try { window.localStorage.setItem(ROLE_LIB_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    if (typeof fetch === 'function') {
      void fetch(ROLE_LIB_STATE_API, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(next),
      }).catch(() => {});
    }
  };

  const addCustomRole = () => {
    const next = upsertCustomRole(roleLib, newRole);
    if (next === roleLib) {
      setRoleStatus('角色 ID、名称和 prompt 都不能为空。');
      return;
    }
    saveRoleLib(next);
    setAgentRole({ id: newRole.id.trim(), name: newRole.name.trim(), prompt: newRole.prompt.trim() });
    setNewRole({ id: '', name: '', prompt: '' });
    setRoleStatus('自定义角色已添加，并选为下一次 chat 的角色。');
  };

  const toggleBuiltin = (id: string, visible: boolean) => {
    const next = setRoleHidden(roleLib, id, !visible);
    saveRoleLib(next);
    if (!visible && agentRole?.id === id) setAgentRole(null);
  };

  const deleteCustom = (id: string) => {
    saveRoleLib(removeCustomRole(roleLib, id));
    if (agentRole?.id === id) setAgentRole(null);
  };

  const loadModels = useCallback(() => {
    setModelsLoading(true);
    setModelError(null);
    void Promise.allSettled([getAvailableDshModelCatalog(), listModels()])
      .then(([catalogRes, httpRes]) => {
        const catalogPayload = catalogRes.status === 'fulfilled' ? catalogRes.value : null;
        const httpPayload = httpRes.status === 'fulfilled' ? httpRes.value : null;
        const merged = mergeUnifiedModelCatalog(catalogPayload, httpPayload);
        setModelCatalog(merged.catalog);
        setDefaultModel(merged.defaultLabel);
        setTotalModelCount(merged.totalCount);
        setCapabilities(httpPayload?.capabilities ?? null);
        if (httpRes.status === 'rejected' && merged.routableCount === 0) {
          setModelError(httpRes.reason instanceof Error ? httpRes.reason.message : String(httpRes.reason));
        }
      })
      .finally(() => setModelsLoading(false));
  }, []);

  const loadDiagnostics = useCallback(() => {
    setDiagnosticsError(null);
    void Promise.allSettled([hostVersion(), listSessions()])
      .then(([verRes, sessRes]) => {
        const errors: string[] = [];
        if (verRes.status === 'fulfilled') setVersion({ version: verRes.value.version, latest: verRes.value.latest });
        else errors.push(verRes.reason instanceof Error ? verRes.reason.message : String(verRes.reason));
        if (sessRes.status === 'fulfilled') {
          setSessionCount(sessRes.value.sessions.length);
          if (sessRes.value.error) errors.push(sessRes.value.error);
        } else {
          errors.push(sessRes.reason instanceof Error ? sessRes.reason.message : String(sessRes.reason));
        }
        if (errors.length > 0) setDiagnosticsError(errors.join('；'));
      });
  }, []);

  useEffect(() => {
    clearLegacySecretStorage();
    loadModels();
    loadDiagnostics();
    setConnectionSummary(getHostModelConnectionSummary());
    const onModelConnectionChanged = () => {
      setConnectionSummary(getHostModelConnectionSummary());
      loadModels();
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('phytory-model-connection-changed', onModelConnectionChanged);
    }
    if (typeof fetch === 'function') {
      void fetch(ROLE_LIB_STATE_API, { credentials: 'same-origin', cache: 'no-store' })
        .then(async (res) => {
          if (!res.ok) return;
          const hostLib = parseRoleLib(await res.json());
          const localLib = readRoleLib();
          const hostIds = new Set(hostLib.custom.map((entry) => entry.id));
          const mergedCustom = [...hostLib.custom, ...localLib.custom.filter((entry) => !hostIds.has(entry.id))];
          const mergedHidden = [...new Set([...hostLib.hidden, ...localLib.hidden])];
          const merged: RoleLib = { custom: mergedCustom, hidden: mergedHidden };
          setRoleLibState(merged);
          try { window.localStorage.setItem(ROLE_LIB_KEY, JSON.stringify(merged)); } catch { /* ignore */ }
          const hostNeedsBackfill = mergedCustom.length > hostLib.custom.length
            || mergedHidden.length > hostLib.hidden.length;
          if (hostNeedsBackfill) {
            void fetch(ROLE_LIB_STATE_API, {
              method: 'PUT',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION, ...merged }),
            }).catch(() => {});
          }
        })
        .catch(() => {});
    }
    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('phytory-model-connection-changed', onModelConnectionChanged);
      }
    };
  }, [loadModels, loadDiagnostics]);

  const selectedModel = toCanvasModelId(agentModel);
  const modelOptions = modelCatalog.models;
  const hasSelectedInCatalog = modelOptions.some((model) => model.id === selectedModel);
  const resolvedHostDefault = useMemo(
    () => resolveModelCatalogEntry(DEFAULT_AGENT_MODEL, modelCatalog),
    [modelCatalog],
  );
  const resolvedEntry = useMemo(
    () => resolveModelCatalogEntry(selectedModel, modelCatalog),
    [selectedModel, modelCatalog],
  );
  const localizedEfforts = useMemo(
    () => resolvedEntry.efforts.map((effort) => localizeReasoningEffortOption(effort, locale)),
    [resolvedEntry.efforts, locale],
  );
  const effectiveReasoningEffort = reconcileReasoningEffort(agentReasoningEffort, resolvedEntry);
  const defaultEffortFallbackName = resolvedEntry.defaultEffort
    ? resolvedEntry.efforts.find((item) => item.id === resolvedEntry.defaultEffort)?.name
    : undefined;
  const defaultEffortLabel = resolvedEntry.defaultEffort
    ? localizeReasoningEffortLabel(resolvedEntry.defaultEffort, defaultEffortFallbackName, locale)
    : null;

  const exportSnapshot = async () => {
    const raw = source === 'project' && projectId !== null
      ? await get(PROJECT_KEY_PREFIX + projectId).catch(() => undefined)
      : undefined;
    const payload = {
      schema_version: 1,
      exported_at: new Date().toISOString(),
      project: { id: projectId, name: projectName, source },
      counts: { nodes: nodes.length, edges: edges.length, evidence },
      graph: raw === undefined
        ? { version: 1, state: { nodes, edges } }
        : raw,
    };
    downloadText(`${BRAND.filePrefix}-canvas-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 2));
    setShareStatus(`已导出 ${nodes.length} 节点 / ${edges.length} 边 / ${evidence} 条证据。`);
  };

  const exportHtml = () => {
    const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character] ?? character);
    const rows = nodes.map((node) => {
      const record = node.data.record;
      return `<tr><td>${escape(node.id)}</td><td>${escape(nodeLabel(node.data))}</td><td>${escape(record?.summary ?? node.data.evidenceSummary)}</td><td>${escape(record?.validation?.state ?? node.data.validation ?? '')}</td></tr>`;
    }).join('\n');
    const html = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>${BRAND.displayName} 画布备份</title>
<style>body{font:14px/1.6 system-ui,sans-serif;margin:24px;color:#1f2937}table{border-collapse:collapse;width:100%}th,td{border:1px solid #e5e7eb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f9fafb}code{font:12px ui-monospace,monospace}</style></head>
<body><h1>${BRAND.displayName} 画布备份</h1>
<p>${escape(projectName ?? (tutorialActive ? '教程导览' : source === 'corpus' ? '默认画布' : '当前画布'))} · ${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据</p>
<p>fixture 记录保持离线样例标记，不能作为论文证据引用。此文件不含 API key 或 Judge 凭据。</p>
<table><thead><tr><th>节点</th><th>发现/标题</th><th>证据摘要</th><th>回答校验</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>`;
    downloadText(`${BRAND.filePrefix}-canvas-${new Date().toISOString().slice(0, 10)}.html`, html, 'text/html');
    setShareStatus(`已导出 HTML：${nodes.length} 节点 / ${edges.length} 边 / ${evidence} 条证据。`);
  };

  const shareSummary = async () => {
    const findings = nodes
      .map((node) => node.data.record?.summary)
      .filter((value): value is string => typeof value === 'string' && value !== '')
      .slice(0, 5);
    const text = [
      `${BRAND.displayName} 画布：${projectName ?? (tutorialActive ? '教程导览' : source === 'corpus' ? '默认画布' : '当前画布')}`,
      `${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据`,
      ...findings.map((finding) => `- ${finding}`),
      'fixture 示例不可引用/导出为论文证据。',
    ].join('\n');
    try {
      await writeClipboardText(text);
      setShareStatus('分享摘要已复制。');
    } catch {
      setShareStatus('复制失败；请手动选择摘要。');
    }
  };

  const copyReadOnlyLink = async () => {
    try {
      const link = buildReadOnlyLink(nodes, edges);
      await writeClipboardText(link);
      setShareStatus(`只读链接已复制（${link.length} 字符）；打开后禁用编辑。`);
      notify('success', '只读链接已复制。');
    } catch (error) {
      setShareStatus(error instanceof Error ? error.message : String(error));
      notify('error', '只读链接生成失败。');
    }
  };

  const enterPresentation = () => {
    setPresentation(true);
    setRoute('canvas');
    requestFit();
  };

  useEffect(() => {
    if (!settingsFocusSection) return undefined;
    setFocusedSection(settingsFocusSection);
    const targetSection = settingsFocusSection;
    const rafId = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(() => {
          const el = settingsRootRef.current?.querySelector<HTMLElement>(
            `[data-settings-section="${CSS.escape(targetSection)}"]`,
          );
          if (el) {
            el.scrollIntoView?.({ behavior: preferredScrollBehavior(), block: 'start' });
            if (!el.hasAttribute('tabindex')) {
              el.setAttribute('tabindex', '-1');
            }
            el.focus?.({ preventScroll: true });
          }
          clearSettingsFocusSection();
        })
      : null;
    if (rafId === null) {
      clearSettingsFocusSection();
    }
    return () => {
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [settingsFocusSection, settingsCategory, clearSettingsFocusSection]);

  const showSection = (sectionId: string): boolean => (
    settingsCategory === 'all' || resolveSettingsSectionCategory(sectionId) === settingsCategory
  );

  const handleCategoryTabKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const currentId = (event.target as HTMLElement).dataset.settingsCategoryTab as SettingsCategory | undefined;
    const currentIndex = SETTINGS_CATEGORY_TABS.findIndex((tab) => tab.id === currentId);
    if (currentIndex < 0) return;
    let nextIndex: number | null = null;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SETTINGS_CATEGORY_TABS.length - 1;
    else if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % SETTINGS_CATEGORY_TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + SETTINGS_CATEGORY_TABS.length) % SETTINGS_CATEGORY_TABS.length;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = SETTINGS_CATEGORY_TABS[nextIndex];
    setSettingsCategory(nextTab.id);
    setFocusedSection(null);
    const btn = event.currentTarget.querySelector<HTMLButtonElement>(
      `[data-settings-category-tab="${nextTab.id}"]`,
    );
    btn?.focus();
    btn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  return (
    <section
      ref={settingsRootRef}
      className="wb-settings"
      data-settings-route=""
      data-settings-active-category={settingsCategory}
      aria-label="设置与辅助"
    >
      <header className="wb-index-head">
        <div>
          <div className="wb-index-kicker">{locale === 'en' ? 'Settings' : '设置'}</div>
          <h1>{locale === 'en' ? 'Models, Packs, Appearance & Diagnostics' : '模型、领域包、外观与诊断'}</h1>
          <p>
            {locale === 'en'
              ? 'API keys and model credentials stay locally on this device and are never written into research evidence.'
              : '密钥与模型凭证仅保存在本机，不会写入研究存证。'}
          </p>
        </div>
        <div className="wb-index-actions">
          <button type="button" className="wb-toolbar-btn" onClick={loadModels} disabled={modelsLoading} data-settings-refresh-models="">
            <Icon name="refresh" />模型
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={loadDiagnostics} data-settings-refresh-diagnostics="">
            <Icon name="refresh" />诊断
          </button>
        </div>
      </header>

      <div className="wb-settings-cat-bar">
        <nav
          className="wb-settings-cat-nav"
          role="tablist"
          aria-label={locale === 'en' ? 'Settings categories' : '设置分类'}
          data-settings-category-nav=""
          onKeyDown={handleCategoryTabKeyDown}
        >
          {SETTINGS_CATEGORY_TABS.map((tab) => {
            const active = settingsCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className="wb-settings-cat-tab"
                data-settings-category-tab={tab.id}
                onClick={(event) => {
                  setSettingsCategory(tab.id);
                  setFocusedSection(null);
                  event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                }}
              >
                {locale === 'en' ? tab.en : tab.zh}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="wb-settings-grid" role="tabpanel" aria-label={locale === 'en' ? 'Settings content' : '设置内容'}>
        {showSection('models') ? (
        <section
          className="wb-settings-card"
          data-settings-section="models"
          data-settings-focused={focusedSection === 'models' ? 'true' : undefined}
        >
          <h2>模型与推理强度</h2>
          {modelError ? <div className="wb-index-warning" data-model-error="">{modelError}</div> : null}
          <label className="wb-settings-field">
            <span>原生对话模型</span>
            <select
              value={selectedModel}
              onChange={(event) => {
                const nextCanvasId = toCanvasModelId(event.target.value);
                setAgentModel(toSettingsModelId(nextCanvasId));
                const nextResolved = resolveModelCatalogEntry(nextCanvasId, modelCatalog);
                const reconciled = reconcileReasoningEffort(agentReasoningEffort, nextResolved);
                if (reconciled !== agentReasoningEffort) {
                  setAgentReasoningEffort(reconciled);
                }
              }}
              disabled={modelsLoading}
              data-model-select=""
            >
              {modelOptions.map((model) => (
                <option key={model.id} value={model.id} data-model-option={model.id}>
                  {formatSettingsModelOptionLabel(model, resolvedHostDefault, modelCatalog, locale)}
                </option>
              ))}
              {!hasSelectedInCatalog ? (
                <option key={selectedModel} value={selectedModel} data-model-option={selectedModel}>
                  {selectedModel}
                </option>
              ) : null}
            </select>
          </label>
          {resolvedEntry.supportsReasoning ? (
            <label className="wb-settings-field">
              <span>{locale === 'en' ? 'Default reasoning effort' : '默认推理强度'}</span>
              <select
                value={effectiveReasoningEffort}
                onChange={(event) => setAgentReasoningEffort(event.target.value)}
                disabled={modelsLoading}
                data-reasoning-effort-select=""
              >
                <option value="">
                  {defaultEffortLabel
                    ? (locale === 'en' ? `Follow model default (${defaultEffortLabel})` : `跟随模型默认（${defaultEffortLabel}）`)
                    : (locale === 'en' ? 'Follow model default' : '跟随模型默认')}
                </option>
                {localizedEfforts.map((effort) => (
                  <option key={effort.id} value={effort.id} data-reasoning-effort-option={effort.id}>
                    {effort.name ?? effort.id}{effort.description ? ` · ${effort.description}` : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="wb-settings-field">
              <span>{locale === 'en' ? 'Default reasoning effort' : '默认推理强度'}</span>
              <p className="wb-settings-note wb-settings-effort-unsupported" data-reasoning-effort-unsupported="">
                {locale === 'en' ? 'Current model does not support adjusting reasoning effort' : '当前模型不支持调节推理强度'}
              </p>
            </div>
          )}
          <p className="wb-settings-note">
            {modelsLoading
              ? '读取模型目录…'
              : `当前默认模型：${defaultModel ?? '未记录'}（已接入 ${totalModelCount} 个可用模型）`}
          </p>
          <div className="wb-settings-tags">
            <span>{totalModelCount} 模型</span>
            {capabilities?.webSearch === true ? <span>web search</span> : null}
            {capabilities?.scholarSearch === true ? <span>scholar</span> : null}
            {capabilities?.vision === true ? <span>vision</span> : null}
          </div>
        </section>
        ) : null}

        {showSection('auto-titling') ? (
          <AutoTitlingSettingsCard
            modelCatalog={modelCatalog}
            resolvedHostDefault={resolvedHostDefault}
            modelsLoading={modelsLoading}
            locale={locale}
          />
        ) : null}

        {showSection('card-interactive-view') ? (
          <CardInteractiveViewSettingsCard
            modelCatalog={modelCatalog}
            resolvedHostDefault={resolvedHostDefault}
            modelsLoading={modelsLoading}
            locale={locale}
          />
        ) : null}

        {showSection('workspace-conventions') ? (
          <WorkspaceConventionsSettingsCard />
        ) : null}

        {showSection('roles') ? (
        <section
          className="wb-settings-card"
          data-settings-section="roles"
          data-settings-focused={focusedSection === 'roles' ? 'true' : undefined}
        >
          <h2>角色</h2>
          <label className="wb-settings-field">
            <span>下一次对话的角色</span>
            <select
              value={agentRole?.id ?? ''}
              onChange={(event) => {
                const role = roles.find((entry) => entry.id === event.target.value);
                setAgentRole(role === undefined ? null : { id: role.id, name: role.name, prompt: role.prompt });
              }}
              data-role-select=""
            >
              <option value="">无角色</option>
              {roles.map((role) => <option key={role.id} value={role.id}>{role.name}{role.builtin ? '' : '（自定义）'}</option>)}
            </select>
          </label>
          <p className="wb-settings-note">{roles.length} 个可选角色；选择后将作为附加视角提示应用于下一次对话，不写入研究存证。</p>
          {agentRole ? <pre className="wb-settings-prompt" data-role-prompt="" tabIndex={0}>{agentRole.prompt}</pre> : null}
          <details className="wb-role-editor" data-role-editor="">
            <summary>管理角色库</summary>
            <div className="wb-role-form">
              <label className="wb-settings-field">
                <span>角色 ID</span>
                <input value={newRole.id} onChange={(event) => setNewRole({ ...newRole, id: event.target.value })} placeholder="lab-pi" data-role-new-id="" />
              </label>
              <label className="wb-settings-field">
                <span>名称</span>
                <input value={newRole.name} onChange={(event) => setNewRole({ ...newRole, name: event.target.value })} placeholder="实验室 PI" data-role-new-name="" />
              </label>
              <label className="wb-settings-field">
                <span>Prompt</span>
                <textarea value={newRole.prompt} onChange={(event) => setNewRole({ ...newRole, prompt: event.target.value })} rows={3} data-role-new-prompt="" />
              </label>
              <button type="button" className="wb-toolbar-btn" onClick={addCustomRole} data-role-add="">添加并选用</button>
            </div>
            <div className="wb-role-lib">
              <span className="wb-settings-note">内置角色</span>
              {ROLE_TEMPLATES.map((role) => (
                <label key={role.id} className="wb-role-check">
                  <input
                    type="checkbox"
                    checked={!roleLib.hidden.includes(role.id)}
                    onChange={(event) => toggleBuiltin(role.id, event.target.checked)}
                    data-role-toggle={role.id}
                  />
                  {role.nameZh}
                </label>
              ))}
              <span className="wb-settings-note">自定义角色</span>
              {roleLib.custom.length === 0 ? <span className="wb-settings-note">还没有自定义角色。</span> : roleLib.custom.map((role) => (
                <span key={role.id} className="wb-role-custom">
                  {role.name}
                  <button type="button" className="wb-link-btn" onClick={() => deleteCustom(role.id)} data-role-delete={role.id}>删除</button>
                </span>
              ))}
            </div>
            {roleStatus ? <div className="wb-index-note" data-role-status="">{roleStatus}</div> : null}
          </details>
        </section>
        ) : null}

        {showSection('keys') ? (
        <section
          className="wb-settings-card"
          data-settings-section="keys"
          data-settings-focused={focusedSection === 'keys' ? 'true' : undefined}
        >
          <div className="wb-settings-card-head">
            <h2>本机凭证保险库与模型接入</h2>
            {typeof window !== 'undefined' && typeof window.__dshThoughtDagHost?.openModelConnection === 'function' ? (
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-settings-open-model-connection=""
                onClick={() => { openHostModelConnection({ tab: 'magpie' }); }}
              >
                管理模型接入
              </button>
            ) : null}
          </div>
          <p className="wb-settings-note">
            所有模型密钥与账号授权令牌均经宿主只写通道保存在本机凭证保险库（OS Keychain / DPAPI），绝不写入浏览器 localStorage，也不向渲染进程回读明文。
          </p>
          <dl className="wb-settings-kv" data-credential-vault-status="">
            <dt>存储位置</dt><dd>宿主本机凭证保险库（OS 加密）</dd>
            <dt>浏览器存储</dt><dd>零明文密钥（只写通道，已自动清理历史残留）</dd>
            <dt>Magpie 网关</dt>
            <dd data-credential-magpie-status="">
              {connectionSummary?.magpie.connected
                ? `${connectionSummary.magpie.baseURL}（${connectionSummary.magpie.modelCount} 个模型）`
                : '未接入'}
            </dd>
            <dt>DeepSeek 账号</dt>
            <dd data-credential-deepseek-status="">
              {connectionSummary?.deepseek.signedIn
                ? (connectionSummary.deepseek.label ? `已登录 · ${connectionSummary.deepseek.label}` : '已登录')
                : '未登录'}
            </dd>
            <dt>已注册模型</dt><dd>{totalModelCount > 0 ? `${totalModelCount} 个模型可用` : '未记录'}</dd>
          </dl>
          <p className="wb-settings-note" data-search-exemption="">
            检索边界说明：原生对话运行本地 Agent 工具循环，网络与学术检索由当前启用的工具按需调用；模型网关与账号凭据统一由本机只写凭证库托管。
          </p>
        </section>
        ) : null}

        {showSection('execution-budget') ? (
        <section
          className="wb-settings-card"
          data-settings-section="execution-budget"
          data-settings-focused={focusedSection === 'execution-budget' ? 'true' : undefined}
        >
          <h2>执行预算默认设置</h2>
          <p className="wb-settings-note">配置新任务执行时的默认调用上限与超时约束，支持本地持久化。</p>
          <div className="wb-settings-field-row">
            <label className="wb-settings-field">
              <span>最大调用次数 (maxCalls)</span>
              <input
                type="number"
                min={1}
                max={100}
                value={executionBudget.maxCalls}
                onChange={(event) => {
                  const val = parseInt(event.target.value, 10);
                  if (Number.isFinite(val) && val > 0) {
                    setExecutionBudget({ ...executionBudget, maxCalls: val });
                  }
                }}
                data-budget-max-calls=""
              />
            </label>
            <label className="wb-settings-field">
              <span>超时限制（秒）</span>
              <input
                type="number"
                min={10}
                max={3600}
                value={Math.round(executionBudget.deadlineMs / 1000)}
                onChange={(event) => {
                  const secs = parseInt(event.target.value, 10);
                  if (Number.isFinite(secs) && secs > 0) {
                    setExecutionBudget({ ...executionBudget, deadlineMs: secs * 1000 });
                  }
                }}
                data-budget-deadline-secs=""
              />
            </label>
          </div>
        </section>
        ) : null}

        {showSection('notifications') ? (
        <section
          className="wb-settings-card"
          data-settings-section="notifications"
          data-settings-focused={focusedSection === 'notifications' ? 'true' : undefined}
        >
          <h2>分支回答通知</h2>
          {notificationPermission === 'default' ? <button type="button" className="wb-toolbar-btn"
            onClick={() => { void Notification.requestPermission().then(setNotificationPermission)
              .catch(() => setNotificationPermission('unavailable')); }}>开启系统通知</button>
            : <p role="status">{notificationPermission === 'granted' ? '屏幕外的分支答完时，系统会逐条通知。'
              : notificationPermission === 'denied' ? '可在浏览器的网站设置中允许通知。' : '当前浏览器环境无法发送系统通知。'}</p>}
        </section>
        ) : null}

        {showSection('appearance') ? (
        <section
          className="wb-settings-card"
          data-settings-section="appearance"
          data-settings-focused={focusedSection === 'appearance' ? 'true' : undefined}
        >
          <h2>外观</h2>
          <label className="wb-settings-field">
            <span>工作台主题</span>
            <select
              value={theme}
              onChange={(event) => setTheme(normalizeWorkbenchTheme(event.target.value))}
              data-theme-select=""
            >
              <option value="archival-light">档案浅屏（默认 · 暖白档案纸）</option>
              <option value="precision-dark">精密暗屏（低眩光暗岩工作台）</option>
              <option value="command-dark">指挥暗屏（深海高对比演示风格）</option>
            </select>
          </label>
          <div className="wb-settings-theme-grid" role="group" aria-label="快捷切换工作台主题" data-settings-theme-grid="">
            {([
              { id: 'archival-light', name: '档案浅屏', desc: '暖白纸面 · 植物深绿', badge: '默认' },
              { id: 'precision-dark', name: '精密暗屏', desc: '暗岩哑光 · 翡翠细线', badge: '低眩光' },
              { id: 'command-dark', name: '指挥暗屏', desc: '深海蓝黑 · 高对比投影', badge: '演示推荐' },
            ] as Array<{ id: WorkbenchTheme; name: string; desc: string; badge: string }>).map((item) => {
              const active = theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`wb-settings-theme-card${active ? ' is-active' : ''}`}
                  data-settings-theme-option={item.id}
                  aria-pressed={active}
                  onClick={() => setTheme(item.id)}
                >
                  <span className="wb-settings-theme-card-head">
                    <span className={`wb-theme-swatch wb-theme-swatch--${item.id}`} aria-hidden="true" />
                    <span className="wb-settings-theme-card-name">{item.name}</span>
                    <span className="wb-settings-theme-card-badge">{item.badge}</span>
                  </span>
                  <span className="wb-settings-theme-card-desc">{item.desc}</span>
                </button>
              );
            })}
          </div>
          <label className="wb-settings-field">
            <span>{locale === 'en' ? 'Interface language' : '界面语言'}</span>
            <select
              value={locale}
              onChange={(event) => setLocale(event.target.value === 'en' ? 'en' : 'zh')}
              aria-describedby="wb-locale-beta-note"
              data-locale-select=""
            >
              <option value="zh">中文</option>
              <option value="en">English (Beta)</option>
            </select>
          </label>
          <p id="wb-locale-beta-note" className="wb-settings-note" data-locale-beta-note="">
            {locale === 'en'
              ? 'English (Beta): covers navigation and shell chrome; some settings and domain pack panels remain in Chinese (英文界面当前为 Beta，部分设置项与领域包面板仍保留中文)。'
              : 'English (Beta) 目前覆盖导航与工作台壳层，部分设置项与领域包面板仍为中文（English UI is currently in Beta; some settings and domain pack panels remain in Chinese）。'}
          </p>
          <label className="wb-settings-field">
            <span>画布纸面</span>
            <select value={paper} onChange={(event) => setPaper(event.target.value === 'grid' ? 'grid' : 'plain')} data-paper-select="">
              <option value="plain">纸面</option>
              <option value="grid">网格</option>
            </select>
          </label>
          <p className="wb-settings-note">
            中英切换作用于工作台导航与壳层，证据正文保持原文；工作台主题全局覆盖导航栏、画布、会话报表台与弹窗，并实时同步至已挂载的领域包隔离面板（面板默认跟随宿主，允许局部或场景覆写）。
          </p>
        </section>
        ) : null}

        {showSection('data') ? (
        <section
          className="wb-settings-card"
          data-settings-section="data"
          data-settings-focused={focusedSection === 'data' ? 'true' : undefined}
        >
          <h2>备份与分享</h2>
          <p className="wb-settings-note">当前：{projectName ?? (tutorialActive ? '教程导览' : source === 'corpus' ? '默认画布' : '未命名画布')} · {nodes.length} 节点 · {edges.length} 边 · {evidence} 条主证据</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => { void exportSnapshot(); }} data-export-snapshot="">
              <Icon name="file" />导出画布 JSON
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={exportHtml} data-export-html="">
              <Icon name="book" />导出画布 HTML
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => { void shareSummary(); }} data-share-summary="">
              <Icon name="copy-clipboard" />复制分享摘要
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => { void copyReadOnlyLink(); }} data-share-link="">
              <Icon name="link" />复制只读链接
            </button>
          </div>
          {shareStatus ? <div className="wb-index-note" data-share-status="">{shareStatus}</div> : null}
          <p className="wb-settings-note">示例记录随画布导出但保持只读示例标记，不能作为正式论文证据引用。</p>
        </section>
        ) : null}

        {showSection('presentation') ? (
        <section
          className="wb-settings-card"
          data-settings-section="presentation"
          data-settings-focused={focusedSection === 'presentation' ? 'true' : undefined}
        >
          <h2>演示</h2>
          <p className="wb-settings-note">隐藏工作台导航栏，只保留画布；画布同时进入只读。</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={enterPresentation} data-enter-presentation="">
              <Icon name="book" />进入演示模式
            </button>
            {presentation ? (
              <button type="button" className="wb-toolbar-btn" onClick={() => setPresentation(false)} data-exit-presentation="">
                退出演示
              </button>
            ) : null}
          </div>
        </section>
        ) : null}

        {showSection('tutorial') ? (
        <section
          className="wb-settings-card"
          data-settings-section="tutorial"
          data-settings-focused={focusedSection === 'tutorial' ? 'true' : undefined}
        >
          <h2>教程</h2>
          <ol className="wb-settings-steps">
            <li>在「画布」点击「新建对话」或右键空白处创建思维节点；在顶栏选择全局默认执行模式与模型，右键单卡可按需覆盖。</li>
            <li>从节点右侧端口拖拽拉出分支追问，或导入本地文档/便签作为上下文连线引用。</li>
            <li>选中任意节点打开右侧详情抽屉，查看完整回答、多轮问答、图表与组合视图区块排序。</li>
            <li>从顶栏或节点菜单进入「会话模式」，在中栏工作区报表台查看预设报表与分析图，并在右侧线性对话栏继续追问或将结论发送到画布。</li>
          </ol>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" onClick={() => openGuidedTutorial()} data-settings-open-tutorial="">
              <Icon name="book" />打开教程导览画布
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => setTutorialDone(!tutorialDone)} data-tutorial-toggle="">
              <Icon name="check" />{tutorialDone ? '重置教程状态' : '标记教程已完成'}
            </button>
            <span className="wb-pill wb-pill--material">{tutorialDone ? '已完成' : '未完成'}</span>
          </div>
        </section>
        ) : null}

        {showSection('diagnostics') ? (
        <section
          className="wb-settings-card"
          data-settings-section="diagnostics"
          data-settings-focused={focusedSection === 'diagnostics' ? 'true' : undefined}
        >
          <h2>诊断</h2>
          {diagnosticsError ? <div className="wb-index-warning" data-diagnostics-error="">{diagnosticsError}</div> : null}
          <SettingsHostDriftNotice />
          <dl className="wb-settings-kv">
            <dt>版本</dt><dd data-diagnostic-version="">{version?.version ?? '未记录'}{version?.latest && version.latest !== version.version ? ` → ${version.latest}` : ''}</dd>
            <dt>本地会话</dt><dd data-diagnostic-sessions="">{sessionCount ?? '未记录'}</dd>
            <dt>运行模式</dt><dd>原生工作台（隔离样式域）</dd>
          </dl>
        </section>
        ) : null}

        {showSection('operations') ? (
        <section
          className="wb-settings-card"
          data-settings-section="operations"
          data-settings-focused={focusedSection === 'operations' ? 'true' : undefined}
        >
          <h2>会话导入</h2>
          <p className="wb-settings-note">将已有本地会话导入当前工作台，在会话模式或画布中继续整理研究脉络。</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => setRoute('session')} data-operation-import="">
              <Icon name="file" />导入会话
            </button>
          </div>
        </section>
        ) : null}

        <DesktopPacksAndReleaseCard
          showPacks={showSection('desktop-domain-packs')}
          showRelease={showSection('desktop-release')}
          focusedSection={focusedSection}
          fallbackWhenEmpty={settingsCategory === 'packs'}
          domainExtensions={domainExtensions}
          locale={locale}
        />

        {showSection('brand') ? (
        <details
          className="wb-settings-about"
          data-settings-section="brand"
          data-settings-focused={focusedSection === 'brand' ? 'true' : undefined}
        >
          <summary>关于 {BRAND.displayName}</summary>
          <p>连接科学证据、本地工作区与推理画布，展开可审计的研究探索。</p>
          <p>
            {domainExtensions.length > 0
              ? `已挂载领域包：${domainExtensions.map((extension) => extension.name).join('、')}。`
              : '当前运行在通用工作台模式（未挂载领域包）。'}
          </p>
        </details>
        ) : null}
      </div>
    </section>
  );
}
