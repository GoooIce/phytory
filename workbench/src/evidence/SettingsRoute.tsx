import type { DesktopReleaseInfo, DesktopReleaseInfoBridge } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { writeClipboardText } from '../lib/browser-compat.ts';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
import { getAvailableDshModelCatalog } from '../lib/dsh-canvas-session.ts';
import { toCanvasModelId, toSettingsModelId } from '../lib/dsh-model-id.ts';
import {
  DEFAULT_AGENT_MODEL,
  DEFAULT_AUTO_TITLE_MODEL,
  normalizeAutoTitleModel,
  type WorkbenchLocale,
} from '../lib/settings.ts';
import {
  defaultCanvasTitleClient,
  type TitleAuditEvent,
  type TitleAuditFetchResult,
  type TitleCallStatus,
} from '../lib/canvas-title-client.ts';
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
} from '../lib/workspace-convention-draft.ts';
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

const RELEASES = [
  { version: 'W5', date: '2026-10-24', items: ['iframe / dist-app / 消息桥 / 旧 focus panel 移除', 'native workbench 成为默认且唯一入口'] },
  { version: 'W4', date: '2026-10-24', items: ['设置 route：模型、角色、外观、备份、诊断、演示', '模型/角色进入 native /stream，凭据保持 host-local'] },
  { version: 'W3', date: '2026-10-24', items: ['研究起点、会话/trace、native chat、replay', 'recall / highlight / context composition'] },
  { version: 'W2', date: '2026-10-24', items: ['证据索引、inspector、specimen、移动 reader'] },
  { version: 'W1', date: '2026-10-24', items: ['画布核心：四类节点、语义缩放、undo/redo、timeline'] },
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

interface DesktopPackSummary {
  packId: string;
  name?: string;
  activeVersion?: string | null;
  enabled?: boolean;
  status?: string;
  pendingRestart?: boolean;
}

interface DesktopBridgeWindow extends Window {
  phytoryDesktop?: {
    domainPacks?: {
      list?: () => Promise<{ ok?: boolean; packs?: DesktopPackSummary[] }>;
      importArchive?: (archivePath?: string, confirmed?: boolean) => Promise<Record<string, unknown>>;
      setEnabled?: (packId: string, enabled: boolean) => Promise<Record<string, unknown>>;
      bindDataset?: (packId: string, requirementId: string, directoryPath?: string) => Promise<Record<string, unknown>>;
      restartEngine?: () => Promise<{ ok?: boolean }>;
      onStatusChanged?: (cb: () => void) => () => void;
    };
    releaseInfo?: DesktopReleaseInfoBridge;
  };
}


function DesktopPacksAndReleaseCard() {
  const bridge = typeof window !== 'undefined' ? (window as DesktopBridgeWindow).phytoryDesktop : undefined;
  const [packs, setPacks] = useState<DesktopPackSummary[]>([]);
  const [releaseInfo, setReleaseInfo] = useState<DesktopReleaseInfo | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [packMessage, setPackMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge) return undefined;
    const refreshPacks = () => {
      void bridge.domainPacks?.list?.().then((res) => {
        if (Array.isArray(res?.packs)) setPacks(res.packs);
      }).catch(() => {});
    };
    refreshPacks();
    void bridge.releaseInfo?.get().then(setReleaseInfo).catch(() => {
      setReleaseError('无法读取当前版本，请重新打开设置。');
    });
    const offPack = bridge.domainPacks?.onStatusChanged?.(refreshPacks);
    return () => { offPack?.(); };
  }, [bridge]);

  if (!bridge?.domainPacks && !bridge?.releaseInfo) return null;

  const importPack = async () => {
    const preview = await bridge.domainPacks?.importArchive?.(undefined, false);
    if (!preview || preview.canceled) return;
    if (preview.ok === false) {
      setPackMessage(String(preview.error || '导入校验失败'));
      return;
    }
    const confirmed = await bridge.domainPacks?.importArchive?.(String(preview.archivePath || ''), true);
    setPackMessage(confirmed?.ok ? `已安装 ${String(preview.packId)}（需重启后台引擎生效）` : String(confirmed?.error || '安装失败'));
    const next = await bridge.domainPacks?.list?.();
    if (Array.isArray(next?.packs)) setPacks(next.packs);
  };

  return (
    <>
      {bridge.domainPacks ? (
        <section className="wb-settings-card" data-settings-section="desktop-domain-packs">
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
          {packs.length === 0 ? (
            <div className="wb-index-state">当前未安装领域包</div>
          ) : (
            <ul className="wb-runs-root-list" data-desktop-packs-list="">
              {packs.map((pack) => (
                <li key={pack.packId}>
                  <strong>{pack.name || pack.packId}</strong>
                  <span>v{pack.activeVersion || '—'} · {pack.status || 'unknown'}{pack.pendingRestart ? '（待重启）' : ''}</span>
                  <button type="button" className="wb-link-btn" onClick={() => { void bridge.domainPacks?.setEnabled?.(pack.packId, pack.enabled === false); }}>
                    {pack.enabled === false ? '启用' : '禁用'}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {packMessage ? <div className="wb-index-note">{packMessage}</div> : null}
        </section>
      ) : null}
      {bridge.releaseInfo ? (
        <section className="wb-settings-card" data-settings-section="desktop-release">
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
                  && !event.nativeEvent.isComposing
                  && event.nativeEvent.keyCode !== 229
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
  const locale = useWorkbench((state) => state.locale);
  const setAgentModel = useWorkbench((state) => state.setAgentModel);
  const setAgentReasoningEffort = useWorkbench((state) => state.setAgentReasoningEffort);
  const setAgentRole = useWorkbench((state) => state.setAgentRole);
  const setPresentation = useWorkbench((state) => state.setPresentation);
  const tutorialDone = useWorkbench((state) => state.tutorialDone);
  const setTutorialDone = useWorkbench((state) => state.setTutorialDone);
  const openGuidedTutorial = useWorkbench((state) => state.openGuidedTutorial);
  const setPaper = useWorkbench((state) => state.setPaper);
  const setLocale = useWorkbench((state) => state.setLocale);
  const setRoute = useWorkbench((state) => state.setRoute);
  const requestFit = useWorkbench((state) => state.requestFit);
  const queueChatPrompt = useWorkbench((state) => state.queueChatPrompt);
  const notify = useWorkbench((state) => state.notify);

  const [modelCatalog, setModelCatalog] = useState<HostModelCatalog>({
    models: [HOST_DEFAULT_MODEL_OPTION],
    defaultSelection: null,
  });
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [apiModelCount, setApiModelCount] = useState(0);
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
        setApiModelCount(merged.apiModelCount);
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
<p>${escape(projectName ?? (source === 'corpus' ? '示例图集' : '当前画布'))} · ${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据</p>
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
      `${BRAND.displayName} 画布：${projectName ?? (source === 'corpus' ? '示例图集' : '当前画布')}`,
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

  const queue = (text: string) => {
    queueChatPrompt(text);
    setRoute('sessions');
  };

  return (
    <section className="wb-settings" data-settings-route="" aria-label="设置与辅助">
      <header className="wb-index-head">
        <div>
          <div className="wb-index-kicker">设置 / 辅助</div>
          <h1>模型、角色、数据与诊断</h1>
          <p>密钥与 Judge provider 留在 dsh host；这里只保存 UI 偏好，不写入证据。</p>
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

      <div className="wb-settings-grid">
        <section className="wb-settings-card" data-settings-section="models">
          <h2>模型与推理强度</h2>
          {modelError ? <div className="wb-index-warning" data-model-error="">{modelError}</div> : null}
          <label className="wb-settings-field">
            <span>原生 chat 模型</span>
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
              : `默认 ${defaultModel ?? 'not_recorded'} · ${apiModelCount} 个 API 模型未用于原生对话（对话统一由禾络本地引擎驱动）`}
          </p>
          <div className="wb-settings-tags">
            <span>{totalModelCount} 模型</span>
            {capabilities?.webSearch === true ? <span>web search</span> : null}
            {capabilities?.scholarSearch === true ? <span>scholar</span> : null}
            {capabilities?.vision === true ? <span>vision</span> : null}
          </div>
        </section>

        <AutoTitlingSettingsCard
          modelCatalog={modelCatalog}
          resolvedHostDefault={resolvedHostDefault}
          modelsLoading={modelsLoading}
          locale={locale}
        />

        <WorkspaceConventionsSettingsCard />

        <section className="wb-settings-card" data-settings-section="roles">
          <h2>角色</h2>
          <label className="wb-settings-field">
            <span>下一次 chat 的角色</span>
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
          <p className="wb-settings-note">{roles.length} 个可选角色；选择后作为 harness extraContext 注入下一次回合，不写入证据。</p>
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

        <section className="wb-settings-card" data-settings-section="keys">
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
            <dt>已注册模型</dt><dd>{totalModelCount > 0 ? `${totalModelCount} 个模型可用` : 'not_recorded'}</dd>
          </dl>
          <p className="wb-settings-note" data-search-exemption="">
            SearchToggles 豁免：原生对话运行本地 Agent 工具循环，web/scholar 搜索由引擎工具决定；
            模型网关与账号凭据统一经宿主只写接口托管（ADR-0014），人工向导工作区 .env 密钥边界继续遵循 ADR-0005。
          </p>
        </section>

        <section className="wb-settings-card" data-settings-section="execution-budget">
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

        <section className="wb-settings-card" data-settings-section="notifications">
          <h2>分支回答通知</h2>
          {notificationPermission === 'default' ? <button type="button" className="wb-toolbar-btn"
            onClick={() => { void Notification.requestPermission().then(setNotificationPermission)
              .catch(() => setNotificationPermission('unavailable')); }}>开启系统通知</button>
            : <p role="status">{notificationPermission === 'granted' ? '屏幕外的分支答完时，系统会逐条通知。'
              : notificationPermission === 'denied' ? '可在浏览器的网站设置中允许通知。' : '当前浏览器环境无法发送系统通知。'}</p>}
        </section>
        <section className="wb-settings-card" data-settings-section="appearance">
          <h2>外观</h2>
          <label className="wb-settings-field">
            <span>界面语言</span>
            <select value={locale} onChange={(event) => setLocale(event.target.value === 'en' ? 'en' : 'zh')} data-locale-select="">
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </label>
          <label className="wb-settings-field">
            <span>画布纸面</span>
            <select value={paper} onChange={(event) => setPaper(event.target.value === 'grid' ? 'grid' : 'plain')} data-paper-select="">
              <option value="plain">纸面</option>
              <option value="grid">网格</option>
            </select>
          </label>
          <p className="wb-settings-note">中英切换作用于工作台 shell/导航；证据正文保持原文。浅色主题固定；dark mode 不在本 goal 范围。</p>
        </section>

        <section className="wb-settings-card" data-settings-section="data">
          <h2>备份与分享</h2>
          <p className="wb-settings-note">当前：{projectName ?? (source === 'corpus' ? '示例图集' : '未命名')} · {nodes.length} 节点 · {edges.length} 边 · {evidence} 条主证据</p>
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
          <p className="wb-settings-note">fixture 记录随画布导出但保持 fixture 标记，不能作为论文证据引用。</p>
        </section>

        <section className="wb-settings-card" data-settings-section="presentation">
          <h2>演示</h2>
          <p className="wb-settings-note">隐藏工作台 chrome，只保留画布；画布同时进入只读。</p>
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

        <section className="wb-settings-card" data-settings-section="tutorial">
          <h2>教程</h2>
          <ol className="wb-settings-steps">
            <li>在「画布」点击「新建对话」或右键空白处创建思维节点；在顶栏选择全局默认执行模式与模型，右键单卡可按需覆盖。</li>
            <li>从节点右侧端口拖拽拉出分支追问，或导入本地文档/便签作为上下文连线引用。</li>
            <li>选中任意节点打开右侧详情抽屉，查看完整回答、多轮问答、图表与组合视图区块排序。</li>
            <li>从侧栏或卡片进入「会话」页查看只读轨迹、处理实时许可卡片，或将历史回合导入画布。</li>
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
          <h3 className="wb-settings-note">发布说明</h3>
          <ul className="wb-release-list" data-release-notes="">
            {RELEASES.map((release) => (
              <li key={release.version}>
                <strong>{release.version}</strong>
                <span>{release.date}</span>
                <span>{release.items.join('；')}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="wb-settings-card" data-settings-section="diagnostics">
          <h2>诊断</h2>
          {diagnosticsError ? <div className="wb-index-warning" data-diagnostics-error="">{diagnosticsError}</div> : null}
          <SettingsHostDriftNotice />
          <dl className="wb-settings-kv">
            <dt>plugin</dt><dd data-diagnostic-version="">{version?.version ?? 'not_recorded'}{version?.latest && version.latest !== version.version ? ` → ${version.latest}` : ''}</dd>
            <dt>sessions</dt><dd data-diagnostic-sessions="">{sessionCount ?? 'not_recorded'}</dd>
            <dt>bundle</dt><dd>workbench native (shadow root)</dd>
          </dl>
        </section>

        <section className="wb-settings-card" data-settings-section="operations">
          <h2>压缩 / 分叉 / 导入</h2>
          <p className="wb-settings-note">这些操作交由禾络本地会话引擎执行；画布工作台不直接调用模型。</p>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => queue('请把当前画布选中节点及其上游上下文压缩成一条可审计的摘要；保留 citation 与 stale/fixture 边界。')} data-operation-condense="">
              <Icon name="copy" />压缩到 chat
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => queue('请基于当前画布选中节点分叉出三个互补的研究方向，并说明每个方向需要的证据与风险。')} data-operation-fanout="">
              <Icon name="layout" />分叉到 chat
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => setRoute('sessions')} data-operation-import="">
              <Icon name="file" />导入会话
            </button>
          </div>
        </section>
        <DesktopPacksAndReleaseCard />
        <details className="wb-settings-about" data-settings-section="brand">
          <summary>关于 {BRAND.displayName}</summary>
          <p>连接科学证据、本地工作区与推理画布，展开可审计的研究探索。</p>
          <p>
            {domainExtensions.length > 0
              ? `已挂载领域包：${domainExtensions.map((extension) => extension.name).join('、')}。`
              : '当前运行在通用科研工作台底座模式（未挂载领域包）。'}
          </p>
        </details>
      </div>
    </section>
  );
}
