import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ensureWorkspaceDirectory,
  fetchDefaultWorkspaceDirectory,
  setDefaultWorkspaceId,
  setWorkspaceOnboardingDismissed,
} from '../lib/canvas-workspace-selection.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { initPhytoryWorkspaceApi } from '../lib/phytory-work-client.ts';
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import { getWorkspaceDialogCopy } from '../lib/canvas-specialty-i18n.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';

interface RegisteredWorkspace {
  workspaceId: string;
  title?: string;
  path?: string;
}

type SetupKind = 'create' | 'existing';

export interface WorkspaceInitCreateInput {
  setupKind: SetupKind;
  parentDir: string;
  folderName: string;
  existingPath: string;
  initPhytory: boolean;
  preserveActiveCanvasBinding?: boolean;
}

export interface WorkspaceInitBindExistingInput {
  selectedWorkspaceId: string;
  initPhytory: boolean;
  preserveActiveCanvasBinding?: boolean;
}

function joinDisplayPath(parentDir: string, folderName: string, sep: string): string {
  const cleanParent = parentDir.trim().replace(/[\\/]+$/, '');
  const cleanName = folderName.trim();
  if (!cleanParent) return cleanName;
  if (!cleanName) return cleanParent;
  return `${cleanParent}${sep}${cleanName}`;
}

export async function executeWorkspaceInitCreateOrAdopt(
  input: WorkspaceInitCreateInput,
): Promise<string | null> {
  const live = useWorkbench.getState();
  const copy = getWorkspaceDialogCopy(live.locale).init;
  if (!canWriteGraph(live, 'graph-edit').ok) return null;
  if (!defaultMaterialsHost.canCreateWorkspace()) {
    throw new Error(copy.errorCannotCreate);
  }
  const preserveCanvasBinding = input.preserveActiveCanvasBinding === true;
  const dirResult = input.setupKind === 'create'
    ? await ensureWorkspaceDirectory({ parentDir: input.parentDir.trim(), name: input.folderName.trim() })
    : await ensureWorkspaceDirectory({ path: input.existingPath.trim() });

  const title = input.setupKind === 'create' ? input.folderName.trim() || dirResult.name : dirResult.name;
  const created = await defaultMaterialsHost.createWorkspace({ path: dirResult.path, title });
  const workspaceId = created.workspaceId;

  await setDefaultWorkspaceId(workspaceId);
  await setWorkspaceOnboardingDismissed(true);

  if (preserveCanvasBinding) {
    live.setSidebarWorkspaceFilter(workspaceId);
    if (input.initPhytory) {
      const snapshot = await initPhytoryWorkspaceApi(workspaceId);
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(workspaceId, snapshot);
    }
  } else {
    let targetProjectId = live.projectId;
    if (live.source === 'project' && live.projectId) {
      targetProjectId = live.projectId;
    } else if (live.route === 'canvas' && live.source === 'corpus' && live.projects.length === 0) {
      targetProjectId = await live.createCanvas(created.title || title || copy.defaultCanvasTitle, {
        skipWorkspaceInitPrompt: true,
        workspaceId,
      });
    }
    if (targetProjectId) {
      defaultWorkspaceBindingCoordinator.bindProjectWorkspace(targetProjectId, workspaceId);
    }
    live.setSidebarWorkspaceFilter(workspaceId);
    if ((live.route !== 'session' || !useWorkbench.getState().phytoryWorkspaceId) && useWorkbench.getState().phytoryWorkspaceId !== workspaceId) {
      live.setPhytoryWorkspaceId(workspaceId);
    }
    if (input.initPhytory) {
      const snapshot = await initPhytoryWorkspaceApi(workspaceId);
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(workspaceId, snapshot);
    }
  }

  live.notify(
    'success',
    input.initPhytory
      ? copy.notifyCreatedWithInit(created.title || title)
      : copy.notifyCreatedOnly(created.title || title),
  );
  live.closeWorkspaceInitPrompt();
  return workspaceId;
}

export async function executeWorkspaceInitBindExisting(
  input: WorkspaceInitBindExistingInput,
): Promise<boolean> {
  const live = useWorkbench.getState();
  const copy = getWorkspaceDialogCopy(live.locale).init;
  if (!input.selectedWorkspaceId || !canWriteGraph(live, 'graph-edit').ok) return false;
  const preserveCanvasBinding = input.preserveActiveCanvasBinding === true;

  if (preserveCanvasBinding) {
    live.setSidebarWorkspaceFilter(input.selectedWorkspaceId);
    if (input.initPhytory) {
      const snapshot = await initPhytoryWorkspaceApi(input.selectedWorkspaceId);
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(input.selectedWorkspaceId, snapshot);
      live.notify('success', copy.notifySwitchedWithInit);
    } else {
      live.notify('success', copy.notifySwitchedOnly);
    }
  } else {
    if (live.route === 'session') {
      live.setSessionModeWorkspace(input.selectedWorkspaceId);
    }
    if (live.route !== 'session' || !live.phytoryWorkspaceId) {
      if (live.projectId) {
        defaultWorkspaceBindingCoordinator.bindProjectWorkspace(live.projectId, input.selectedWorkspaceId);
      }
      if (useWorkbench.getState().phytoryWorkspaceId !== input.selectedWorkspaceId) {
        live.setPhytoryWorkspaceId(input.selectedWorkspaceId);
      }
    }
    if (input.initPhytory) {
      const snapshot = await initPhytoryWorkspaceApi(input.selectedWorkspaceId);
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(input.selectedWorkspaceId, snapshot);
      live.notify('success', copy.notifyBoundWithInit);
    } else {
      live.notify('success', copy.notifyBoundOnly);
    }
  }
  live.closeWorkspaceInitPrompt();
  return true;
}

export function WorkspaceInitDialog() {
  const locale = useWorkbench(state => state.locale);
  const copy = getWorkspaceDialogCopy(locale).init;
  const prompt = useWorkbench(state => state.workspaceInitPrompt);
  const boundWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const canvasBlocked = useWorkbench(state => !canWriteGraph(state, 'graph-edit').ok);
  const closeWorkspaceInitPrompt = useWorkbench(state => state.closeWorkspaceInitPrompt);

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
  const preserveActiveCanvasBinding = prompt?.preserveActiveCanvasBinding === true;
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

  const handleCreateOrAdoptWorkspace = async () => {
    const live = useWorkbench.getState();
    if (busy || !canWriteGraph(live, 'graph-edit').ok) return;
    setBusy(true);
    setError(null);
    try {
      await executeWorkspaceInitCreateOrAdopt({
        setupKind,
        parentDir,
        folderName,
        existingPath,
        initPhytory,
        preserveActiveCanvasBinding,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const handleBindExisting = async () => {
    const live = useWorkbench.getState();
    if (!selectedWs || busy || !canWriteGraph(live, 'graph-edit').ok) return;
    setBusy(true);
    setError(null);
    try {
      await executeWorkspaceInitBindExisting({
        selectedWorkspaceId: selectedWs,
        initPhytory,
        preserveActiveCanvasBinding,
      });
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
            {showSetup ? copy.titleSetup : copy.titleBind}
          </h1>
          <p className="wb-confirm-summary">{prompt.reason}</p>

          {showSetup ? (
            <>
              <div className="wb-work-init-tabs" role="tablist" aria-label={copy.tabsAriaLabel}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupKind === 'create'}
                  className={`wb-work-init-tab${setupKind === 'create' ? ' is-active' : ''}`}
                  data-workspace-setup-tab="create"
                  disabled={busy}
                  onClick={() => { setSetupKind('create'); setError(null); }}
                >
                  {copy.tabCreate}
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
                  {copy.tabExisting}
                </button>
              </div>

              {setupKind === 'create' ? (
                <>
                  <label className="wb-work-init-field">
                    <span>{copy.nameLabel}</span>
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
                    <span>{copy.locationLabel}</span>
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
                          {copy.changeLocationBtn}
                        </button>
                      ) : null}
                    </div>
                  </label>
                  <div className="wb-work-init-preview" data-workspace-setup-preview="">
                    {copy.targetDirPreview(previewPath)}
                  </div>
                </>
              ) : (
                <label className="wb-work-init-field">
                  <span>{copy.existingPathLabel}</span>
                  <div className="wb-work-init-path-row">
                    <input
                      type="text"
                      value={existingPath}
                      disabled={busy}
                      placeholder={copy.existingPathPlaceholder}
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
                        {copy.browseDirBtn}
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
                  {copy.switchToBindBtn}
                </button>
              ) : null}
            </>
          ) : (
            <>
              <label className="wb-work-init-field">
                <span>{copy.selectWorkspaceLabel}</span>
                <select
                  value={selectedWs}
                  disabled={busy || workspaces.length === 0}
                  data-workspace-init-select=""
                  onChange={event => setSelectedWs(event.currentTarget.value)}
                >
                  {workspaces.map(ws => (
                    <option key={ws.workspaceId} value={ws.workspaceId}>
                      {ws.title ? copy.workspaceOptionLabel(ws.title, ws.path ?? ws.workspaceId) : (ws.path ?? ws.workspaceId)}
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
                {copy.switchToSetupBtn}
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
              {copy.initPhytoryBefore}<code>.phytory/</code>{copy.initPhytoryBetween}<code>.gitignore</code>
              <small>
                {copy.initPhytoryHelp}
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
              {showSetup ? copy.dismissSetupBtn : copy.dismissBindBtn}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy || (showSetup ? !canSubmitSetup : !selectedWs)}
              data-workspace-init-confirm=""
              onClick={() => void (showSetup ? handleCreateOrAdoptWorkspace() : handleBindExisting())}
            >
              {busy
                ? copy.busyBtn
                : showSetup
                  ? copy.confirmSetupBtn
                  : (initPhytory ? copy.confirmBindWithInitBtn : copy.confirmBindOnlyBtn)}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
