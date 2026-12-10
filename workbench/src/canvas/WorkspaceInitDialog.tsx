import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ensureWorkspaceDirectory,
  fetchDefaultWorkspaceDirectory,
  rememberCanvasWorkspace,
  setDefaultWorkspaceId,
  setWorkspaceOnboardingDismissed,
} from '../lib/canvas-workspace-selection.ts';
import { initPhytoryWorkspaceApi } from '../lib/phytory-work-client.ts';
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import { useWorkbench } from '../store.ts';

interface RegisteredWorkspace {
  workspaceId: string;
  title?: string;
  path?: string;
}

type SetupKind = 'create' | 'existing';

function joinDisplayPath(parentDir: string, folderName: string, sep: string): string {
  const cleanParent = parentDir.trim().replace(/[\\/]+$/, '');
  const cleanName = folderName.trim();
  if (!cleanParent) return cleanName;
  if (!cleanName) return cleanParent;
  return `${cleanParent}${sep}${cleanName}`;
}

export function WorkspaceInitDialog() {
  const prompt = useWorkbench(state => state.workspaceInitPrompt);
  const projectId = useWorkbench(state => state.projectId);
  const source = useWorkbench(state => state.source);
  const projects = useWorkbench(state => state.projects);
  const boundWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const canvasBlocked = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const closeWorkspaceInitPrompt = useWorkbench(state => state.closeWorkspaceInitPrompt);
  const setPhytoryWorkspaceId = useWorkbench(state => state.setPhytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench(state => state.applyPhytorySnapshot);
  const createCanvas = useWorkbench(state => state.createCanvas);
  const notify = useWorkbench(state => state.notify);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [workspaces, setWorkspaces] = useState<RegisteredWorkspace[]>([]);
  const [selectedWs, setSelectedWs] = useState('');
  const [showSetup, setShowSetup] = useState(false);
  const [setupKind, setSetupKind] = useState<SetupKind>('create');
  const [parentDir, setParentDir] = useState('~/Phytory');
  const [folderName, setFolderName] = useState('default');
  const [pathSep, setPathSep] = useState('/');
  const [existingPath, setExistingPath] = useState('');
  const [initPhytory, setInitPhytory] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = prompt !== null && !canvasBlocked;
  const isOnboarding = prompt?.mode === 'onboarding';
  const canPickNativeDir = defaultMaterialsHost.canPickDirectory();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      let list: RegisteredWorkspace[] = [];
      try {
        const wsState = defaultMaterialsHost.getWorkspacesState();
        list = wsState?.phase === 'ready' ? wsState.items : defaultMaterialsHost.listWorkspaces();
      } catch {
        list = [];
      }
      setWorkspaces(list);
      setSelectedWs(boundWorkspaceId || list[0]?.workspaceId || '');
      setShowSetup(isOnboarding || list.length === 0);
      setSetupKind('create');
      setInitPhytory(true);
      setError(null);
      let cancelled = false;
      void fetchDefaultWorkspaceDirectory().then(suggestion => {
        if (cancelled || !suggestion) return;
        setParentDir(suggestion.defaultParentDir);
        setFolderName(suggestion.defaultName);
        setPathSep(suggestion.separator);
      });
      if (!dialog.open) dialog.showModal();
      return () => { cancelled = true; };
    }
    if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
    return undefined;
  }, [open, boundWorkspaceId, isOnboarding]);

  const previewPath = useMemo(
    () => joinDisplayPath(parentDir, folderName, pathSep),
    [parentDir, folderName, pathSep],
  );

  const handleDismiss = () => {
    if (busy) return;
    if (isOnboarding || workspaces.length === 0) {
      void setWorkspaceOnboardingDismissed(true);
    }
    closeWorkspaceInitPrompt();
  };

  const handlePickParentDir = async () => {
    if (busy) return;
    setError(null);
    try {
      const picked = await defaultMaterialsHost.pickDirectory();
      if (picked) setParentDir(picked);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const handlePickExistingDir = async () => {
    if (busy) return;
    setError(null);
    try {
      const picked = await defaultMaterialsHost.pickDirectory();
      if (picked) setExistingPath(picked);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const ensureCanvasForDefaultWorkspace = async (workspaceLabel: string, workspaceId: string): Promise<string | null> => {
    if (source === 'project' && projectId) return projectId;
    if (useWorkbench.getState().route === 'canvas' && source === 'corpus' && projects.length === 0) {
      const createdCanvasId = await createCanvas(workspaceLabel || '默认画布', {
        skipWorkspaceInitPrompt: true,
        workspaceId,
      });
      return createdCanvasId;
    }
    return projectId;
  };

  const handleCreateOrAdoptWorkspace = async () => {
    const live = useWorkbench.getState();
    if (busy || live.readOnly || live.presentation || live.switchingProject) return;
    if (!defaultMaterialsHost.canCreateWorkspace()) {
      setError('当前运行环境暂不支持直接创建工作区，请先在左侧工作区栏添加本地目录。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const dirResult = setupKind === 'create'
        ? await ensureWorkspaceDirectory({ parentDir: parentDir.trim(), name: folderName.trim() })
        : await ensureWorkspaceDirectory({ path: existingPath.trim() });

      const title = setupKind === 'create' ? folderName.trim() || dirResult.name : dirResult.name;
      const created = await defaultMaterialsHost.createWorkspace({ path: dirResult.path, title });
      const workspaceId = created.workspaceId;

      await setDefaultWorkspaceId(workspaceId);
      await setWorkspaceOnboardingDismissed(true);

      const targetProjectId = await ensureCanvasForDefaultWorkspace(created.title || title, workspaceId);
      if (targetProjectId) {
        rememberCanvasWorkspace(targetProjectId, workspaceId);
      }
      live.setSidebarWorkspaceFilter(workspaceId);
      if (live.route !== 'session' || !live.phytoryWorkspaceId) {
        setPhytoryWorkspaceId(workspaceId);
      }

      if (initPhytory) {
        const snapshot = await initPhytoryWorkspaceApi(workspaceId);
        applyPhytorySnapshot(snapshot);
      }

      notify(
        'success',
        initPhytory
          ? `已建立并加载默认工作区「${created.title || title}」，同时初始化 .phytory/ 目录`
          : `已建立并加载默认工作区「${created.title || title}」`,
      );
      closeWorkspaceInitPrompt();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const handleBindExisting = async () => {
    const live = useWorkbench.getState();
    if (!selectedWs || busy || live.readOnly || live.presentation || live.switchingProject) return;
    setBusy(true);
    setError(null);
    try {
      if (live.route === 'session') {
        live.setSessionModeWorkspace(selectedWs);
      }
      if (live.route !== 'session' || !live.phytoryWorkspaceId) {
        if (projectId) {
          rememberCanvasWorkspace(projectId, selectedWs);
        }
        setPhytoryWorkspaceId(selectedWs);
      }
      if (initPhytory) {
        const snapshot = await initPhytoryWorkspaceApi(selectedWs);
        applyPhytorySnapshot(snapshot);
        notify('success', '已绑定本地工作区并初始化 .phytory/ 目录与 .gitignore');
      } else {
        notify('success', '已绑定本地工作区');
      }
      closeWorkspaceInitPrompt();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const canSubmitSetup = setupKind === 'create'
    ? Boolean(parentDir.trim() && folderName.trim())
    : Boolean(existingPath.trim());

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-workspace-init-dialog"
      aria-labelledby={titleId}
      data-workspace-init-dialog=""
      data-workspace-dialog-mode={showSetup ? 'setup' : 'bind'}
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => {
        event.preventDefault();
        handleDismiss();
      }}
      onClose={event => {
        event.currentTarget.returnValue = '';
        if (!busy && useWorkbench.getState().workspaceInitPrompt !== null) {
          handleDismiss();
        }
      }}
    >
      {open && prompt ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">
            {showSetup ? '建立默认本地工作区' : '绑定并初始化本地工作区'}
          </h1>
          <p className="wb-confirm-summary">{prompt.reason}</p>

          {showSetup ? (
            <>
              <div className="wb-work-init-tabs" role="tablist" aria-label="工作区建立方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupKind === 'create'}
                  className={`wb-work-init-tab${setupKind === 'create' ? ' is-active' : ''}`}
                  data-workspace-setup-tab="create"
                  disabled={busy}
                  onClick={() => { setSetupKind('create'); setError(null); }}
                >
                  新建本地目录
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupKind === 'existing'}
                  className={`wb-work-init-tab${setupKind === 'existing' ? ' is-active' : ''}`}
                  data-workspace-setup-tab="existing"
                  disabled={busy}
                  onClick={() => { setSetupKind('existing'); setError(null); }}
                >
                  选择已有目录
                </button>
              </div>

              {setupKind === 'create' ? (
                <>
                  <label className="wb-work-init-field">
                    <span>工作区名称</span>
                    <input
                      type="text"
                      value={folderName}
                      disabled={busy}
                      placeholder="default"
                      data-workspace-setup-name=""
                      onChange={event => setFolderName(event.currentTarget.value)}
                    />
                  </label>
                  <label className="wb-work-init-field">
                    <span>存放位置</span>
                    <div className="wb-work-init-path-row">
                      <input
                        type="text"
                        value={parentDir}
                        disabled={busy}
                        placeholder="~/Phytory"
                        data-workspace-setup-parent=""
                        onChange={event => setParentDir(event.currentTarget.value)}
                      />
                      {canPickNativeDir ? (
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          disabled={busy}
                          data-workspace-pick-parent=""
                          onClick={() => void handlePickParentDir()}
                        >
                          更改位置
                        </button>
                      ) : null}
                    </div>
                  </label>
                  <div className="wb-work-init-preview" data-workspace-setup-preview="">
                    目标目录：{previewPath}
                  </div>
                </>
              ) : (
                <label className="wb-work-init-field">
                  <span>本地工作区路径</span>
                  <div className="wb-work-init-path-row">
                    <input
                      type="text"
                      value={existingPath}
                      disabled={busy}
                      placeholder="输入本地目录绝对路径，或点击右侧选择"
                      data-workspace-existing-path=""
                      onChange={event => setExistingPath(event.currentTarget.value)}
                    />
                    {canPickNativeDir ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        disabled={busy}
                        data-workspace-pick-existing=""
                        onClick={() => void handlePickExistingDir()}
                      >
                        选择目录…
                      </button>
                    ) : null}
                  </div>
                </label>
              )}

              {workspaces.length > 0 ? (
                <button
                  type="button"
                  className="wb-work-init-link-btn"
                  disabled={busy}
                  data-workspace-switch-to-bind=""
                  onClick={() => { setShowSetup(false); setError(null); }}
                >
                  改为从已有工作区列表中选择
                </button>
              ) : null}
            </>
          ) : (
            <>
              <label className="wb-work-init-field">
                <span>选择本地工作区目录</span>
                <select
                  value={selectedWs}
                  disabled={busy || workspaces.length === 0}
                  data-workspace-init-select=""
                  onChange={event => setSelectedWs(event.currentTarget.value)}
                >
                  {workspaces.map(ws => (
                    <option key={ws.workspaceId} value={ws.workspaceId}>
                      {ws.title ? `${ws.title}（${ws.path ?? ws.workspaceId}）` : (ws.path ?? ws.workspaceId)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="wb-work-init-link-btn"
                disabled={busy}
                data-workspace-switch-to-setup=""
                onClick={() => { setShowSetup(true); setError(null); }}
              >
                + 新建或选择其他本地目录
              </button>
            </>
          )}

          <label className="wb-work-init-check">
            <input
              type="checkbox"
              checked={initPhytory}
              disabled={busy}
              data-workspace-init-phytory-toggle=""
              onChange={event => setInitPhytory(event.currentTarget.checked)}
            />
            <span>
              同时初始化 <code>.phytory/</code> 目录与 <code>.gitignore</code>
              <small>
                开启后可立即使用接诊、立题、切片与文件监听；选择既有 Git 仓库且暂不想写入目录时可取消勾选。
              </small>
            </span>
          </label>

          {error ? <p className="wb-work-init-error" role="alert">{error}</p> : null}

          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-workspace-init-cancel=""
              onClick={handleDismiss}
            >
              {showSetup ? '暂不建立，先自由探索' : '暂不绑定（继续自由探索）'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy || (showSetup ? !canSubmitSetup : !selectedWs)}
              data-workspace-init-confirm=""
              onClick={() => void (showSetup ? handleCreateOrAdoptWorkspace() : handleBindExisting())}
            >
              {busy
                ? '处理中…'
                : showSetup
                  ? '建立并设为默认工作区'
                  : (initPhytory ? '绑定并初始化 .phytory/' : '绑定工作区')}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
