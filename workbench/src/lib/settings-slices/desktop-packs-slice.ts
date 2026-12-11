/**
 * Settings Domain Slice 1: Desktop Domain Packs, Release Info & Write-Only Credentials (ADR-0008 / ADR-0017 / ADR-0019).
 *
 * Shared by Settings (`DesktopPacksAndReleaseSection`) and `App.tsx` (`DesktopStatusBanner`)
 * behind `HostEnvironmentPort` with referentially stable `useSyncExternalStore` snapshots.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  getDefaultHostEnvironmentPort,
  type DesktopCredentialStatusInfo,
  type DesktopPackBanner,
  type DesktopPackMcpServerSummary,
  type DesktopPackOptionalCredentialSummary,
  type DesktopPackSummary,
  type DesktopReleaseInfo,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';

export interface DegradedDesktopPack {
  readonly packId: string;
  readonly label: string;
}

export interface DesktopPackWarning {
  readonly code: string;
  readonly message: string;
  readonly totalDeclaredTools?: number;
  readonly budget?: number;
}

export type DesktopPackSummaryWithWarnings = DesktopPackSummary & {
  readonly warnings?: readonly DesktopPackWarning[];
};

const EMPTY_PACK_WARNINGS: readonly DesktopPackWarning[] = Object.freeze([]);

export function normalizeDesktopPackWarnings(raw: unknown): readonly DesktopPackWarning[] {
  if (!Array.isArray(raw) || raw.length === 0) return EMPTY_PACK_WARNINGS;
  const normalized: DesktopPackWarning[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const code = typeof rec.code === 'string' ? rec.code.trim() : '';
    const message = typeof rec.message === 'string' ? rec.message.trim() : '';
    if (!code || !message) continue;
    normalized.push(Object.freeze({
      code,
      message,
      ...(typeof rec.totalDeclaredTools === 'number' && Number.isFinite(rec.totalDeclaredTools)
        ? { totalDeclaredTools: rec.totalDeclaredTools }
        : {}),
      ...(typeof rec.budget === 'number' && Number.isFinite(rec.budget)
        ? { budget: rec.budget }
        : {}),
    }));
  }
  return normalized.length > 0 ? Object.freeze(normalized) : EMPTY_PACK_WARNINGS;
}

function normalizeDesktopPackSummary(pack: DesktopPackSummary): DesktopPackSummaryWithWarnings {
  const rawWarnings = (pack as DesktopPackSummaryWithWarnings).warnings;
  const warnings = normalizeDesktopPackWarnings(rawWarnings);
  if (warnings.length === 0 && rawWarnings === undefined) {
    return pack as DesktopPackSummaryWithWarnings;
  }
  return Object.freeze({
    ...pack,
    warnings,
  });
}

export interface DesktopPacksSnapshot {
  readonly hasBridge: boolean;
  readonly hasDomainPacksBridge: boolean;
  readonly hasReleaseInfoBridge: boolean;
  readonly packs: readonly DesktopPackSummaryWithWarnings[];
  readonly banners: readonly DesktopPackBanner[];
  readonly degradedPacks: readonly DegradedDesktopPack[];
  readonly releaseInfo: DesktopReleaseInfo | null;
  readonly releaseError: string | null;
  readonly packMessage: string | null;
  readonly lastImportWarnings: readonly DesktopPackWarning[];
  readonly credentialStatuses: Readonly<Record<string, DesktopCredentialStatusInfo>>;
  readonly credentialDrafts: Readonly<Record<string, string>>;
}

export interface DesktopPacksController {
  getSnapshot(): DesktopPacksSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  refreshPacks(): Promise<void>;
  loadReleaseInfo(): Promise<void>;
  importPack(): Promise<void>;
  setPackEnabled(packId: string, enabled: boolean): Promise<void>;
  bindDatasetSlot(packId: string, requirementId: string): Promise<void>;
  unbindDatasetSlot(packId: string, requirementId: string): Promise<void>;
  toggleMcpEnabled(packId: string, srv: DesktopPackMcpServerSummary): Promise<void>;
  toggleRemoteAuth(packId: string, srv: DesktopPackMcpServerSummary): Promise<void>;
  setCredentialDraft(credentialRef: string, value: string): void;
  savePackCredential(packId: string, cred: DesktopPackOptionalCredentialSummary): Promise<void>;
  clearPackCredential(packId: string, cred: DesktopPackOptionalCredentialSummary): Promise<void>;
  restartEngine(): Promise<void>;
  openReleasesPage(): Promise<void>;
}

export function deriveDegradedDesktopPacks(
  packs: readonly Pick<DesktopPackSummary, 'packId' | 'status' | 'sidecarStatus'>[],
  banners: readonly Pick<DesktopPackBanner, 'packId' | 'code'>[],
): DegradedDesktopPack[] {
  const flagged: DegradedDesktopPack[] = [];
  for (const p of packs) {
    if (
      p.status === 'incompatible_disabled'
      || p.status === 'data_missing'
      || p.status === 'data_mismatch'
      || p.status === 'circuit_open'
      || p.sidecarStatus === 'degraded'
    ) {
      const label = p.sidecarStatus === 'degraded' && p.status === 'ready'
        ? 'degraded'
        : (p.status || 'degraded');
      flagged.push({ packId: p.packId, label });
    }
  }
  for (const banner of banners) {
    if (
      banner.code === 'optional_data_mismatch'
      && !flagged.some((f) => f.packId === banner.packId && f.label === 'optional_data_mismatch')
    ) {
      flagged.push({ packId: banner.packId, label: 'optional_data_mismatch' });
    }
  }
  return flagged;
}

export interface SharedDesktopPacksState {
  readonly packs: readonly DesktopPackSummary[];
  readonly banners: readonly DesktopPackBanner[];
}

const EMPTY_SHARED_DESKTOP_PACKS_STATE: SharedDesktopPacksState = Object.freeze({
  packs: Object.freeze([]),
  banners: Object.freeze([]),
});

let sharedDesktopPacksBridgeRef: unknown = null;
let sharedDesktopPacksState: SharedDesktopPacksState = EMPTY_SHARED_DESKTOP_PACKS_STATE;
const sharedDesktopPacksListeners = new Set<() => void>();
let detachSharedDesktopStatus: (() => void) | null = null;
let sharedDesktopRefreshSeq = 0;

function emitSharedDesktopPacksState(): void {
  for (const listener of [...sharedDesktopPacksListeners]) {
    try {
      listener();
    } catch {
      /* subscriber owns errors */
    }
  }
}

function publishSharedDesktopPacksState(
  bridgeRef: unknown,
  packs: readonly DesktopPackSummary[],
  banners: readonly DesktopPackBanner[],
): void {
  sharedDesktopPacksBridgeRef = bridgeRef;
  sharedDesktopPacksState = Object.freeze({
    packs: Object.freeze([...packs]),
    banners: Object.freeze([...banners]),
  });
  emitSharedDesktopPacksState();
}

export function readSharedDesktopPacksState(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): SharedDesktopPacksState {
  const domainPacks = env.getDesktopBridge()?.domainPacks;
  if (!domainPacks) return EMPTY_SHARED_DESKTOP_PACKS_STATE;
  if (sharedDesktopPacksBridgeRef !== domainPacks) {
    return EMPTY_SHARED_DESKTOP_PACKS_STATE;
  }
  return sharedDesktopPacksState;
}

function refreshSharedDesktopPacks(env: HostEnvironmentPort): void {
  const domainPacks = env.getDesktopBridge()?.domainPacks;
  if (!domainPacks?.list) return;
  const seq = ++sharedDesktopRefreshSeq;
  void domainPacks.list().then((res) => {
    if (seq !== sharedDesktopRefreshSeq) return;
    if (env.getDesktopBridge()?.domainPacks !== domainPacks) return;
    const nextPacks = Array.isArray(res?.packs) ? res.packs : [];
    const nextBanners = Array.isArray(res?.banners) ? res.banners : [];
    publishSharedDesktopPacksState(domainPacks, nextPacks, nextBanners);
  }).catch(() => {
    /* keep last known snapshot */
  });
}

export function subscribeSharedDesktopPacksHealth(
  listener: () => void,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): () => void {
  const domainPacks = env.getDesktopBridge()?.domainPacks;
  const needsBridgeAttach = Boolean(domainPacks) && (
    detachSharedDesktopStatus === null || sharedDesktopPacksBridgeRef !== domainPacks
  );
  if (needsBridgeAttach) {
    detachSharedDesktopStatus?.();
    detachSharedDesktopStatus = null;
    if (sharedDesktopPacksBridgeRef !== domainPacks) {
      sharedDesktopPacksBridgeRef = domainPacks;
      sharedDesktopPacksState = EMPTY_SHARED_DESKTOP_PACKS_STATE;
    }
    const offStatus = domainPacks?.onStatusChanged?.(() => {
      refreshSharedDesktopPacks(env);
    });
    detachSharedDesktopStatus = typeof offStatus === 'function' ? offStatus : (() => {});
    refreshSharedDesktopPacks(env);
  }
  sharedDesktopPacksListeners.add(listener);
  return () => {
    sharedDesktopPacksListeners.delete(listener);
    if (sharedDesktopPacksListeners.size === 0 && detachSharedDesktopStatus !== null) {
      const detach = detachSharedDesktopStatus;
      detachSharedDesktopStatus = null;
      detach();
    }
  };
}

export function createDesktopPacksController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadRelease?: boolean;
    onStatusChanged?: () => void;
  } = {},
): DesktopPacksController {
  const loadRelease = options.loadRelease !== false;
  const listeners = new Set<() => void>();

  const readBridgeFlags = () => {
    const bridge = env.getDesktopBridge();
    const hasDomainPacksBridge = Boolean(bridge?.domainPacks);
    const hasReleaseInfoBridge = Boolean(bridge?.releaseInfo);
    return {
      bridge,
      hasBridge: Boolean(bridge),
      hasDomainPacksBridge,
      hasReleaseInfoBridge,
    };
  };

  const initialFlags = readBridgeFlags();
  let snapshot: DesktopPacksSnapshot = Object.freeze({
    hasBridge: initialFlags.hasBridge,
    hasDomainPacksBridge: initialFlags.hasDomainPacksBridge,
    hasReleaseInfoBridge: initialFlags.hasReleaseInfoBridge,
    packs: Object.freeze([]),
    banners: Object.freeze([]),
    degradedPacks: Object.freeze([]),
    releaseInfo: null,
    releaseError: null,
    packMessage: null,
    lastImportWarnings: EMPTY_PACK_WARNINGS,
    credentialStatuses: Object.freeze({}),
    credentialDrafts: Object.freeze({}),
  });

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const patchSnapshot = (patch: Partial<DesktopPacksSnapshot>) => {
    const flags = readBridgeFlags();
    snapshot = Object.freeze({
      ...snapshot,
      hasBridge: flags.hasBridge,
      hasDomainPacksBridge: flags.hasDomainPacksBridge,
      hasReleaseInfoBridge: flags.hasReleaseInfoBridge,
      ...patch,
    });
    emit();
  };

  const refreshCredentialStatuses = async (packList: readonly DesktopPackSummary[]): Promise<void> => {
    const describe = env.getDesktopBridge()?.credentials?.describe;
    if (!describe) return;
    const refs = new Set<string>();
    for (const p of packList) {
      for (const c of p.optionalCredentials ?? []) {
        if (c.credentialRef) refs.add(c.credentialRef);
      }
    }
    if (refs.size === 0) return;
    const entries = await Promise.all(
      [...refs].map(async (ref) => {
        try {
          const info = await describe(ref);
          return [ref, info] as const;
        } catch {
          return [ref, { configured: false, writable: false } as DesktopCredentialStatusInfo] as const;
        }
      }),
    );
    patchSnapshot({
      credentialStatuses: Object.freeze({
        ...snapshot.credentialStatuses,
        ...Object.fromEntries(entries),
      }),
    });
  };

  const refreshPacks = async (): Promise<void> => {
    const domainPacks = env.getDesktopBridge()?.domainPacks;
    const list = domainPacks?.list;
    if (!list) return;
    try {
      const res = await list();
      const nextPacks = Array.isArray(res?.packs)
        ? Object.freeze(res.packs.map(normalizeDesktopPackSummary))
        : snapshot.packs;
      const nextBanners = Array.isArray(res?.banners) ? Object.freeze([...res.banners]) : snapshot.banners;
      const nextDegraded = Object.freeze(deriveDegradedDesktopPacks(nextPacks, nextBanners));
      patchSnapshot({
        packs: nextPacks,
        banners: nextBanners,
        degradedPacks: nextDegraded,
      });
      if (env === getDefaultHostEnvironmentPort()) {
        publishSharedDesktopPacksState(domainPacks, nextPacks, nextBanners);
      }
      if (Array.isArray(res?.packs)) {
        await refreshCredentialStatuses(res.packs);
      }
    } catch {
      /* keep last known snapshot */
    }
  };

  const loadReleaseInfo = async (): Promise<void> => {
    const getRelease = env.getDesktopBridge()?.releaseInfo?.get;
    if (!getRelease) return;
    try {
      const info = await getRelease();
      patchSnapshot({ releaseInfo: info, releaseError: null });
    } catch {
      patchSnapshot({ releaseError: '无法读取当前版本，请重新打开设置。' });
    }
  };

  const start = (): (() => void) => {
    const bridge = env.getDesktopBridge();
    if (!bridge) return () => {};
    void refreshPacks();
    if (loadRelease) {
      void loadReleaseInfo();
    }
    const offPack = bridge.domainPacks?.onStatusChanged?.(() => {
      void refreshPacks();
      options.onStatusChanged?.();
    });
    return () => {
      offPack?.();
    };
  };

  const importPack = async (): Promise<void> => {
    const domainPacks = env.getDesktopBridge()?.domainPacks;
    const preview = await domainPacks?.importArchive?.(undefined, false);
    if (!preview || preview.canceled) return;
    if (preview.ok === false) {
      patchSnapshot({ packMessage: String(preview.error || '导入校验失败') });
      return;
    }
    const compat = preview.compatibility as { compatible?: boolean; reasons?: string[] } | undefined;
    if (compat?.compatible === false) {
      const reasons = Array.isArray(compat.reasons) && compat.reasons.length > 0
        ? compat.reasons.join('；')
        : '领域包与当前宿主契约不兼容';
      patchSnapshot({ packMessage: `导入已拦截：${reasons}` });
      return;
    }
    const archivePath = typeof preview.archivePath === 'string' ? preview.archivePath : '';
    const previewSummary = preview.summary as { packId?: string } | undefined;
    const previewPackId = typeof preview.packId === 'string'
      ? preview.packId
      : (typeof previewSummary?.packId === 'string' ? previewSummary.packId : '');
    const confirmed = await domainPacks?.importArchive?.(archivePath, true);
    const installedId = typeof confirmed?.packId === 'string' ? confirmed.packId : previewPackId;
    const importWarnings = confirmed?.ok
      ? normalizeDesktopPackWarnings(confirmed.warnings ?? preview.warnings)
      : EMPTY_PACK_WARNINGS;
    const warningSuffix = importWarnings.length > 0
      ? `；告警：${importWarnings.map((w) => w.message).join('；')}`
      : '';
    patchSnapshot({
      packMessage: confirmed?.ok
        ? `已安装 ${installedId}（需重启后台引擎生效）${warningSuffix}`
        : String(confirmed?.error || '安装失败'),
      lastImportWarnings: importWarnings,
    });
    await refreshPacks();
  };

  const setPackEnabled = async (packId: string, enabled: boolean): Promise<void> => {
    await env.getDesktopBridge()?.domainPacks?.setEnabled?.(packId, enabled);
    await refreshPacks();
  };

  const bindDatasetSlot = async (packId: string, requirementId: string): Promise<void> => {
    const res = await env.getDesktopBridge()?.domainPacks?.bindDataset?.(packId, requirementId, undefined);
    if (!res || res.canceled) return;
    patchSnapshot({
      packMessage: res.ok
        ? `已绑定数据槽位 ${requirementId}（需重启后台引擎生效）`
        : `数据槽位 ${requirementId} 绑定失败：${String(res.error || '目录校验未通过')}`,
    });
    await refreshPacks();
  };

  const unbindDatasetSlot = async (packId: string, requirementId: string): Promise<void> => {
    const res = await env.getDesktopBridge()?.domainPacks?.bindDataset?.(packId, requirementId, null);
    if (!res) return;
    patchSnapshot({
      packMessage: res.ok
        ? `已解绑数据槽位 ${requirementId}（需重启后台引擎生效）`
        : `数据槽位 ${requirementId} 解绑失败：${String(res.error || '操作失败')}`,
    });
    await refreshPacks();
  };

  const toggleMcpEnabled = async (packId: string, srv: DesktopPackMcpServerSummary): Promise<void> => {
    const res = await env.getDesktopBridge()?.domainPacks?.setMcpServerState?.(packId, srv.serverName, {
      enabled: !srv.enabled,
    });
    if (!res) return;
    patchSnapshot({
      packMessage: res.ok
        ? `已更新 MCP 服务 ${srv.serverName}（需重启后台引擎生效）`
        : `更新 MCP 服务失败：${String(res.error || '操作被拒绝')}`,
    });
    await refreshPacks();
  };

  const toggleRemoteAuth = async (packId: string, srv: DesktopPackMcpServerSummary): Promise<void> => {
    const nextAuth = !srv.remoteAuthorized;
    const res = await env.getDesktopBridge()?.domainPacks?.setMcpServerState?.(packId, srv.serverName, {
      remoteAuthorized: nextAuth,
      enabled: nextAuth,
    });
    if (!res) return;
    patchSnapshot({
      packMessage: res.ok
        ? `${nextAuth ? '已授权并启用' : '已撤销远端授权'} ${srv.serverName}（需重启后台引擎生效）`
        : `远端授权更新失败：${String(res.error || '操作被拒绝')}`,
    });
    await refreshPacks();
  };

  const setCredentialDraft = (credentialRef: string, value: string): void => {
    patchSnapshot({
      credentialDrafts: Object.freeze({
        ...snapshot.credentialDrafts,
        [credentialRef]: value,
      }),
    });
  };

  const savePackCredential = async (
    _packId: string,
    cred: DesktopPackOptionalCredentialSummary,
  ): Promise<void> => {
    const value = (snapshot.credentialDrafts[cred.credentialRef] ?? '').trim();
    if (!value) {
      patchSnapshot({ packMessage: `请输入 ${cred.envVar} 密钥值后再保存` });
      return;
    }
    try {
      const info = await env.getDesktopBridge()?.credentials?.set?.(cred.credentialRef, value);
      patchSnapshot({
        credentialDrafts: Object.freeze({ ...snapshot.credentialDrafts, [cred.credentialRef]: '' }),
        credentialStatuses: info
          ? Object.freeze({ ...snapshot.credentialStatuses, [cred.credentialRef]: info })
          : snapshot.credentialStatuses,
        packMessage: `已将 ${cred.envVar} 写入宿主安全凭证库（不回读明文，重启引擎或新会话生效）`,
      });
    } catch (err) {
      patchSnapshot({
        packMessage: `保存 ${cred.envVar} 失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const clearPackCredential = async (
    _packId: string,
    cred: DesktopPackOptionalCredentialSummary,
  ): Promise<void> => {
    try {
      const info = await env.getDesktopBridge()?.credentials?.unset?.(cred.credentialRef);
      patchSnapshot({
        credentialDrafts: Object.freeze({ ...snapshot.credentialDrafts, [cred.credentialRef]: '' }),
        credentialStatuses: info
          ? Object.freeze({ ...snapshot.credentialStatuses, [cred.credentialRef]: info })
          : snapshot.credentialStatuses,
        packMessage: `已清除 ${cred.envVar}，将降级为零密钥公开限额运行`,
      });
    } catch (err) {
      patchSnapshot({
        packMessage: `清除 ${cred.envVar} 失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const restartEngine = async (): Promise<void> => {
    await env.getDesktopBridge()?.domainPacks?.restartEngine?.();
  };

  const openReleasesPage = async (): Promise<void> => {
    patchSnapshot({ releaseError: null });
    try {
      const opened = await env.getDesktopBridge()?.releaseInfo?.openReleasesPage();
      if (!opened) {
        patchSnapshot({ releaseError: '无法打开 GitHub Releases，请稍后重试。' });
      }
    } catch {
      patchSnapshot({ releaseError: '无法打开 GitHub Releases，请稍后重试。' });
    }
  };

  const getSnapshot = (): DesktopPacksSnapshot => {
    const flags = readBridgeFlags();
    if (
      flags.hasBridge !== snapshot.hasBridge
      || flags.hasDomainPacksBridge !== snapshot.hasDomainPacksBridge
      || flags.hasReleaseInfoBridge !== snapshot.hasReleaseInfoBridge
    ) {
      snapshot = Object.freeze({
        ...snapshot,
        hasBridge: flags.hasBridge,
        hasDomainPacksBridge: flags.hasDomainPacksBridge,
        hasReleaseInfoBridge: flags.hasReleaseInfoBridge,
      });
    }
    return snapshot;
  };

  return {
    getSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start,
    refreshPacks,
    loadReleaseInfo,
    importPack,
    setPackEnabled,
    bindDatasetSlot,
    unbindDatasetSlot,
    toggleMcpEnabled,
    toggleRemoteAuth,
    setCredentialDraft,
    savePackCredential,
    clearPackCredential,
    restartEngine,
    openReleasesPage,
  };
}

export function useDesktopPacksController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadRelease?: boolean;
    onStatusChanged?: () => void;
  } = {},
): {
  snapshot: DesktopPacksSnapshot;
  controller: DesktopPacksController;
} {
  const loadRelease = options.loadRelease !== false;
  const onStatusChanged = options.onStatusChanged;
  const controller = useMemo(
    () => createDesktopPacksController(env, { loadRelease, onStatusChanged }),
    [env, loadRelease, onStatusChanged],
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => controller.start(), [controller]);
  return { snapshot, controller };
}
