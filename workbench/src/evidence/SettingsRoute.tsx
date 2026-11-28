import { writeClipboardText } from '../lib/browser-compat.ts';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { readCanvasStorage as get } from '../lib/shared-canvas-client.ts';
import { getHostDriftState, probeHostDriftOnce, subscribeHostDrift } from '../lib/dsh-host-drift.ts';
import { useWorkbench } from '../store.ts';
import { PROJECT_KEY_PREFIX, nodeLabel } from '../lib/model.ts';
import {
  hostVersion,
  listModels,
  listSessions,
  whyMemories,
  whyStatus,
  whyTopics,
  saveWhyTopics,
  type HostModel,
  type WhyTopicsInfo,
} from '../lib/host-bridge.ts';
import { EMPTY_ROLE_LIB, ROLE_TEMPLATES, effectiveRoles, parseRoleLib, removeCustomRole, setRoleHidden, upsertCustomRole, type RoleLib } from '../lib/roles.ts';
import { memoryTopics } from '../lib/context.ts';
import { buildReadOnlyLink } from '../lib/readonly-link.ts';
import { listRunRoots, type RunRoot } from '../lib/runs/client.ts';
import { Icon } from '../canvas/icons.tsx';
import { BRAND } from '../lib/brand.ts';
import { getDomainApiBase, useDomainExtensions } from '../lib/domain-extensions.ts';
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

interface DesktopRscriptStatus {
  probed: boolean;
  available: boolean;
  executable: string | null;
  source: string | null;
  version: string | null;
  customPath: string | null;
}

interface DesktopPackSummary {
  packId: string;
  name?: string;
  activeVersion?: string | null;
  previousVersion?: string | null;
  enabled?: boolean;
  status?: string;
  pendingRestart?: boolean;
}

interface DesktopUpdaterState {
  phase: string;
  channel: 'stable' | 'beta';
  currentVersion: string;
  candidate?: { version: string; previouslyFailedOnDevice?: boolean } | null;
  progressPct?: number;
  lastErrorCode?: string | null;
  bannerNotice?: { title: string; detail: string } | null;
}

interface DesktopBridgeWindow extends Window {
  phytoryDesktop?: {
    runtime?: {
      rscriptStatus?: () => Promise<DesktopRscriptStatus | null>;
      setRscriptPath?: (customPath: string | null) => Promise<DesktopRscriptStatus>;
      reprobeRscript?: () => Promise<DesktopRscriptStatus>;
    };
    domainPacks?: {
      list?: () => Promise<{ ok?: boolean; packs?: DesktopPackSummary[] }>;
      importArchive?: (archivePath?: string, confirmed?: boolean) => Promise<Record<string, unknown>>;
      setEnabled?: (packId: string, enabled: boolean) => Promise<Record<string, unknown>>;
      rollback?: (packId: string) => Promise<Record<string, unknown>>;
      bindDataset?: (packId: string, requirementId: string, directoryPath?: string) => Promise<Record<string, unknown>>;
      restartEngine?: () => Promise<{ ok?: boolean }>;
      onStatusChanged?: (cb: () => void) => () => void;
    };
    updater?: {
      getState?: () => Promise<DesktopUpdaterState | null>;
      check?: (opts?: { manual?: boolean }) => Promise<DesktopUpdaterState>;
      download?: () => Promise<DesktopUpdaterState>;
      requestInstall?: () => Promise<DesktopUpdaterState>;
      cancelSafeWindow?: () => Promise<DesktopUpdaterState>;
      switchChannel?: (channel: 'stable' | 'beta') => Promise<DesktopUpdaterState>;
      onStateChanged?: (cb: (state: DesktopUpdaterState) => void) => () => void;
    };
  };
}

function DesktopRscriptCard() {
  const desktopRuntime = (typeof window !== 'undefined' ? (window as DesktopBridgeWindow).phytoryDesktop?.runtime : undefined);
  const [status, setStatus] = useState<DesktopRscriptStatus | null>(null);
  const [customInput, setCustomInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (desktopRuntime?.rscriptStatus) {
      void desktopRuntime.rscriptStatus().then((res) => {
        if (res) {
          setStatus(res);
          setCustomInput(res.customPath ?? '');
        }
      }).catch(() => {});
    }
  }, [desktopRuntime]);

  if (!desktopRuntime) return null;

  const applyCustomPath = async () => {
    if (!desktopRuntime.setRscriptPath) return;
    setBusy(true);
    setMessage(null);
    try {
      const next = await desktopRuntime.setRscriptPath(customInput.trim() || null);
      setStatus(next);
      setMessage(next.available ? `已探测到 ${next.version ?? 'Rscript'}` : '已保存路径，未探测到可执行 Rscript（auto 模式将静默降级至内置 Python）');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const reprobe = async () => {
    if (!desktopRuntime.reprobeRscript) return;
    setBusy(true);
    setMessage(null);
    try {
      const next = await desktopRuntime.reprobeRscript();
      setStatus(next);
      setMessage(next.available ? `已探测到 ${next.version ?? 'Rscript'}` : '未探测到本机 Rscript（auto 模式将静默降级至内置 Python）');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="wb-settings-card" data-settings-section="desktop-runtime">
      <h2>桌面运行环境与 Rscript</h2>
      <p className="wb-settings-note">
        内置只读 Python 3.13 默认可用；若本机安装了 Rscript，可在此覆写路径或重新探测。
      </p>
      <dl className="wb-settings-kv">
        <dt>Rscript</dt>
        <dd data-desktop-rscript-status="">
          {status?.available
            ? `${status.version ?? 'available'} (${status.source ?? 'detected'})`
            : '未探测到（engine="auto" 将静默降级至 Python）'}
        </dd>
      </dl>
      <div className="wb-topic-form">
        <input
          value={customInput}
          onChange={(event) => setCustomInput(event.target.value)}
          placeholder="可选自定义 Rscript 绝对路径"
          data-desktop-rscript-input=""
        />
        <button type="button" className="wb-toolbar-btn" disabled={busy} onClick={() => { void applyCustomPath(); }} data-desktop-rscript-save="">
          保存路径
        </button>
        <button type="button" className="wb-toolbar-btn" disabled={busy} onClick={() => { void reprobe(); }} data-desktop-rscript-reprobe="">
          重新探测
        </button>
      </div>
      {message ? <div className="wb-index-note" data-desktop-rscript-message="">{message}</div> : null}
    </section>
  );
}

function DesktopPacksAndUpdaterCard() {
  const bridge = typeof window !== 'undefined' ? (window as DesktopBridgeWindow).phytoryDesktop : undefined;
  const [packs, setPacks] = useState<DesktopPackSummary[]>([]);
  const [updaterState, setUpdaterState] = useState<DesktopUpdaterState | null>(null);
  const [packMessage, setPackMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge) return undefined;
    const refreshPacks = () => {
      void bridge.domainPacks?.list?.().then((res) => {
        if (Array.isArray(res?.packs)) setPacks(res.packs);
      }).catch(() => {});
    };
    refreshPacks();
    void bridge.updater?.getState?.().then((st) => {
      if (st) setUpdaterState(st);
    }).catch(() => {});
    const offPack = bridge.domainPacks?.onStatusChanged?.(refreshPacks);
    const offUpd = bridge.updater?.onStateChanged?.((st) => setUpdaterState(st));
    return () => { offPack?.(); offUpd?.(); };
  }, [bridge]);

  if (!bridge?.domainPacks && !bridge?.updater) return null;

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
          <p className="wb-settings-note">独立于通用工作台底座，启停、升级、数据集绑定与 N-1 回滚需重启后台引擎生效。</p>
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
                  {pack.previousVersion ? (
                    <button type="button" className="wb-link-btn" onClick={() => { void bridge.domainPacks?.rollback?.(pack.packId); }}>
                      回滚 v{pack.previousVersion}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {packMessage ? <div className="wb-index-note">{packMessage}</div> : null}
        </section>
      ) : null}
      {bridge.updater ? (
        <section className="wb-settings-card" data-settings-section="desktop-updater">
          <h2>桌面端自动更新</h2>
          <dl className="wb-settings-kv">
            <dt>当前版本</dt><dd>v{updaterState?.currentVersion ?? '0.1.0'}</dd>
            <dt>更新频道</dt><dd>{updaterState?.channel === 'beta' ? '内测版（beta）' : '稳定版（stable）'}</dd>
            <dt>状态</dt><dd>{updaterState?.phase ?? 'idle'}{updaterState?.candidate ? `（v${updaterState.candidate.version}）` : ''}</dd>
          </dl>
          <div className="wb-settings-actions">
            <button type="button" className="wb-toolbar-btn" onClick={() => { void bridge.updater?.switchChannel?.(updaterState?.channel === 'beta' ? 'stable' : 'beta'); }}>
              切换为{updaterState?.channel === 'beta' ? '稳定版' : '内测版'}
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={() => { void bridge.updater?.check?.({ manual: true }); }}>
              立即检查更新
            </button>
            {updaterState?.phase === 'available' ? (
              <button type="button" className="wb-toolbar-btn" onClick={() => { void bridge.updater?.download?.(); }}>
                确认下载 v{updaterState.candidate?.version}
              </button>
            ) : null}
            {updaterState?.phase === 'ready' ? (
              <button type="button" className="wb-toolbar-btn" onClick={() => { void bridge.updater?.requestInstall?.(); }}>
                重启并安装
              </button>
            ) : null}
            {updaterState?.phase === 'queued_safe_window' ? (
              <button type="button" className="wb-toolbar-btn" onClick={() => { void bridge.updater?.cancelSafeWindow?.(); }}>
                取消安全窗口排队
              </button>
            ) : null}
          </div>
          {updaterState?.bannerNotice ? (
            <div className="wb-index-warning" role="status">{updaterState.bannerNotice.title}：{updaterState.bannerNotice.detail}</div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/**
 * Native aux/settings route. UI preferences live in localStorage and role
 * library persists via host state; credentials live strictly in the host
 * OS keychain / credential vault and never enter renderer memory or localStorage.
 */
export function SettingsRoute() {
  const domainExtensions = useDomainExtensions();
  const domainApiBase = getDomainApiBase();
  const [notificationPermission, setNotificationPermission] = useState(() =>
    typeof Notification === 'undefined' ? 'unavailable' : Notification.permission);
  const source = useWorkbench((state) => state.source);
  const projectId = useWorkbench((state) => state.projectId);
  const projectName = useWorkbench((state) => state.projectName);
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentRole = useWorkbench((state) => state.agentRole);
  const presentation = useWorkbench((state) => state.presentation);
  const tutorialDone = useWorkbench((state) => state.tutorialDone);
  const paper = useWorkbench((state) => state.paper);
  const locale = useWorkbench((state) => state.locale);
  const setAgentModel = useWorkbench((state) => state.setAgentModel);
  const setAgentRole = useWorkbench((state) => state.setAgentRole);
  const setPresentation = useWorkbench((state) => state.setPresentation);
  const setTutorialDone = useWorkbench((state) => state.setTutorialDone);
  const setPaper = useWorkbench((state) => state.setPaper);
  const setLocale = useWorkbench((state) => state.setLocale);
  const setRoute = useWorkbench((state) => state.setRoute);
  const requestFit = useWorkbench((state) => state.requestFit);
  const queueChatPrompt = useWorkbench((state) => state.queueChatPrompt);
  const notify = useWorkbench((state) => state.notify);

  const [models, setModels] = useState<HostModel[]>([]);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<Record<string, unknown> | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [version, setVersion] = useState<{ version: string | null; latest: string | null } | null>(null);
  const [why, setWhy] = useState<Record<string, unknown> | null>(null);
  const [memories, setMemories] = useState<unknown>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [sessionCount, setSessionCount] = useState<number | null>(null);
  const [runRoots, setRunRoots] = useState<RunRoot[]>([]);
  const [runRootsError, setRunRootsError] = useState<string | null>(null);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [roleStatus, setRoleStatus] = useState<string | null>(null);
  const [topicsInfo, setTopicsInfo] = useState<WhyTopicsInfo | null>(null);
  const [newTopic, setNewTopic] = useState({ name: '', description: '' });
  const [topicStatus, setTopicStatus] = useState<string | null>(null);
  const [roleLib, setRoleLibState] = useState<RoleLib>(readRoleLib);
  const [newRole, setNewRole] = useState({ id: '', name: '', prompt: '' });
  const roles = useMemo(() => effectiveRoles('zh', roleLib), [roleLib]);
  const topics = useMemo(() => memoryTopics(memories), [memories]);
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

  const refreshTopics = async () => {
    try {
      setTopicsInfo(await whyTopics());
    } catch (error) {
      setTopicStatus(error instanceof Error ? error.message : String(error));
    }
  };

  const addManagedTopic = async () => {
    if (newTopic.name.trim() === '') {
      setTopicStatus('topic 名称不能为空。');
      return;
    }
    setTopicStatus('保存中…');
    try {
      await saveWhyTopics([
        ...(topicsInfo?.topics ?? []).map((topic) => ({ id: topic.id, name: topic.name, description: topic.description })),
        { name: newTopic.name.trim(), description: newTopic.description.trim() },
      ]);
      setNewTopic({ name: '', description: '' });
      await refreshTopics();
      setTopicStatus('topic 已保存到 why 索引。');
    } catch (error) {
      setTopicStatus(error instanceof Error ? error.message : String(error));
    }
  };

  const removeManagedTopic = async (id: string) => {
    setTopicStatus('保存中…');
    try {
      await saveWhyTopics((topicsInfo?.topics ?? [])
        .filter((topic) => topic.id !== id)
        .map((topic) => ({ id: topic.id, name: topic.name, description: topic.description })));
      await refreshTopics();
      setTopicStatus('topic 已删除。');
    } catch (error) {
      setTopicStatus(error instanceof Error ? error.message : String(error));
    }
  };

  const loadModels = () => {
    setModelsLoading(true);
    setModelError(null);
    void listModels()
      .then((payload) => {
        setModels(payload.models);
        setDefaultModel(payload.default);
        setCapabilities(payload.capabilities);
      })
      .catch((caught: unknown) => {
        setModelError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => setModelsLoading(false));
  };

  const loadDiagnostics = () => {
    setDiagnosticsError(null);
    void Promise.allSettled([hostVersion(), whyStatus(), listSessions()])
      .then(async ([verRes, whyRes, sessRes]) => {
        const errors: string[] = [];
        if (verRes.status === 'fulfilled') setVersion({ version: verRes.value.version, latest: verRes.value.latest });
        else errors.push(verRes.reason instanceof Error ? verRes.reason.message : String(verRes.reason));
        const whyLoaded = whyRes.status === 'fulfilled' && whyRes.value.loaded === true;
        if (whyRes.status === 'fulfilled') setWhy(whyRes.value);
        else errors.push(whyRes.reason instanceof Error ? whyRes.reason.message : String(whyRes.reason));
        if (sessRes.status === 'fulfilled') {
          setSessionCount(sessRes.value.sessions.length);
          if (sessRes.value.error) errors.push(sessRes.value.error);
        } else {
          errors.push(sessRes.reason instanceof Error ? sessRes.reason.message : String(sessRes.reason));
        }
        if (whyLoaded) {
          const [memRes, topicRes] = await Promise.allSettled([whyMemories(), whyTopics()]);
          if (memRes.status === 'fulfilled') setMemories(memRes.value);
          else errors.push(memRes.reason instanceof Error ? memRes.reason.message : String(memRes.reason));
          if (topicRes.status === 'fulfilled') setTopicsInfo(topicRes.value);
        } else {
          setMemories(null);
          setTopicsInfo(null);
        }
        if (errors.length > 0) setDiagnosticsError(errors.join('；'));
      });
  };

  useEffect(() => {
    clearLegacySecretStorage();
    loadModels();
    loadDiagnostics();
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
  }, []);

  useEffect(() => {
    if (!domainApiBase) {
      setRunRoots([]);
      setRunRootsError(null);
      return;
    }
    void listRunRoots()
      .then((roots) => { setRunRoots(roots); setRunRootsError(null); })
      .catch((caught: unknown) => setRunRootsError(caught instanceof Error ? caught.message : String(caught)));
  }, [domainApiBase]);

  const harnessModels = models.filter((model) => model.id.startsWith('harness/'));
  const apiModels = models.filter((model) => !model.id.startsWith('harness/'));
  const modelOptions = harnessModels.some((model) => model.id === 'harness/agent')
    ? harnessModels
    : [{ id: 'harness/agent', name: 'Harness agent', provider: 'harness' }, ...harnessModels];
  const selectedModel = modelOptions.some((model) => model.id === agentModel) ? agentModel : modelOptions[0]?.id ?? 'harness/agent';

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
          <h2>模型</h2>
          {modelError ? <div className="wb-index-warning" data-model-error="">{modelError}</div> : null}
          <label className="wb-settings-field">
            <span>原生 chat 模型</span>
            <select
              value={selectedModel}
              onChange={(event) => setAgentModel(event.target.value)}
              disabled={modelsLoading}
              data-model-select=""
            >
              {modelOptions.map((model) => (
                <option key={model.id} value={model.id} data-model-option={model.id}>{model.name} · {model.id}</option>
              ))}
            </select>
          </label>
          <p className="wb-settings-note">
            {modelsLoading ? '读取模型目录…' : `默认 ${defaultModel ?? 'not_recorded'} · ${apiModels.length} 个 API 模型未用于原生 chat（chat 只走 dsh agent loop）`}
          </p>
          <div className="wb-settings-tags">
            <span>{models.length} 模型</span>
            {capabilities?.webSearch === true ? <span>web search</span> : null}
            {capabilities?.scholarSearch === true ? <span>scholar</span> : null}
            {capabilities?.vision === true ? <span>vision</span> : null}
          </div>
        </section>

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
          <h2>本机凭证保险库（只读状态）</h2>
          <p className="wb-settings-note">
            所有模型 API Key 与访问凭据仅保存在宿主受保护的本机凭证保险库（OS Keychain / DPAPI），绝不写入浏览器 localStorage 或暴露给渲染进程内存。
          </p>
          <dl className="wb-settings-kv" data-credential-vault-status="">
            <dt>存储位置</dt><dd>宿主本机凭证保险库（OS 加密）</dd>
            <dt>浏览器存储</dt><dd>零明文密钥（已自动清理历史残留）</dd>
            <dt>已注册模型</dt><dd>{models.length > 0 ? `${models.length} 个模型可用` : 'not_recorded'}</dd>
          </dl>
          <p className="wb-settings-note" data-search-exemption="">
            SearchToggles 豁免：native chat 运行 dsh agent loop，web/scholar 搜索由 host agent 工具决定；
            不提供渲染进程直连 API Key 表单（ADR 0039）。
          </p>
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
            <li>从「研究」选择实体或配对，发送前检查 preview。</li>
            <li>在「画布」查看证据 chip；选中节点打开 inspector 的统计与 attempts。</li>
            <li>在「证据」索引筛选/导出；fixture 默认排除。</li>
            <li>在「会话」用 native chat 继续，approval 会显示在 composer 上方。</li>
          </ol>
          <div className="wb-settings-actions">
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
            <dt>why</dt><dd>{why === null ? 'not_recorded' : why.loaded === true ? 'loaded' : `unavailable${typeof why.error === 'string' ? `: ${why.error}` : ''}`}</dd>
            <dt>sessions</dt><dd data-diagnostic-sessions="">{sessionCount ?? 'not_recorded'}</dd>
            <dt>memory</dt><dd>{Array.isArray(memories) ? `${memories.length} 条` : memories === null ? 'not_recorded' : typeof memories === 'object' ? 'object returned' : String(memories)}</dd>
            <dt>bundle</dt><dd>workbench native (shadow root)</dd>
          </dl>
          <details>
            <summary>why 原始状态</summary>
            <pre className="wb-settings-json" tabIndex={0}>{JSON.stringify(why, null, 2)}</pre>
          </details>
        </section>

        <section className="wb-settings-card" data-settings-section="memory">
          <h2>记忆</h2>
          <p className="wb-settings-note">只读 why-layer 记忆索引；不自动进入任何证据或上下文。</p>
          {topics.length > 0 ? (
            <div className="wb-settings-tags" data-memory-topics="">
              {topics.map((topic) => <span key={topic}>{topic}</span>)}
            </div>
          ) : null}
          <div className="wb-topic-manager" data-topic-manager="">
            <div className="wb-settings-note">Topics（写入 why 索引）</div>
            <div className="wb-settings-tags">
              {(topicsInfo?.topics ?? []).map((topic) => (
                <span key={topic.id} data-topic-chip={topic.id}>
                  {topic.name}{topic.count === undefined ? '' : ` · ${topic.count}`}
                  <button type="button" className="wb-link-btn" onClick={() => { void removeManagedTopic(topic.id); }} data-topic-delete={topic.id}>删除</button>
                </span>
              ))}
            </div>
            <div className="wb-topic-form">
              <input value={newTopic.name} onChange={(event) => setNewTopic({ ...newTopic, name: event.target.value })} placeholder="topic 名称" data-topic-new-name="" />
              <input value={newTopic.description} onChange={(event) => setNewTopic({ ...newTopic, description: event.target.value })} placeholder="描述（可选）" data-topic-new-description="" />
              <button type="button" className="wb-toolbar-btn" onClick={() => { void addManagedTopic(); }} data-topic-add="">添加 topic</button>
            </div>
            {topicStatus ? <div className="wb-index-note" data-topic-status="">{topicStatus}</div> : null}
          </div>
          <pre className="wb-settings-json" tabIndex={0} data-memory-json="">{JSON.stringify(memories, null, 2) ?? 'null'}</pre>
        </section>

        {domainApiBase ? (
          <section className="wb-settings-card" data-settings-section="runs">
            <h2>运行记录（只读）</h2>
            <p className="wb-settings-note">默认根与显式添加的根；浏览器只看到标签和计数，不接收文件路径。run 记录在「运行」查看。</p>
            {runRootsError !== null ? (
              <div className="wb-index-warning" role="alert" data-run-roots-error="">读取失败：{runRootsError}</div>
            ) : null}
            {runRoots.length === 0 && runRootsError === null ? (
              <div className="wb-index-state" data-run-roots-empty="">没有可读取的运行根。</div>
            ) : (
              <ul className="wb-runs-root-list" data-settings-run-roots="">
                {runRoots.map((root) => (
                  <li key={root.id} data-settings-run-root={root.id}>
                    <span className="wb-runs-root-shape" aria-hidden="true">{root.available ? '■' : '▧'}</span>
                    <strong>{root.label}</strong>
                    <span>{root.kind === 'default' ? '默认根' : '显式添加'}</span>
                    <span>{root.available ? `${root.run_count} runs` : `不可用（${root.reason ?? 'unknown'}）`}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="wb-settings-note">配置由 host 环境变量完成：GENIEYUMI_RUNS_ROOT（默认根）与 GENIEYUMI_RUNS_ROOTS（多个显式根）。</p>
            <div className="wb-settings-actions">
              <button type="button" className="wb-toolbar-btn" onClick={() => setRoute('runs')} data-settings-open-runs="">打开运行记录</button>
            </div>
          </section>
        ) : null}

        <section className="wb-settings-card" data-settings-section="operations">
          <h2>压缩 / 分叉 / 导入</h2>
          <p className="wb-settings-note">这些操作交给 dsh agent，由 native chat 执行；工作台不直接调模型。</p>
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
        <DesktopRscriptCard />
        <DesktopPacksAndUpdaterCard />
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
