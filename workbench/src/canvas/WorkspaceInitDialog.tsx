import { useEffect, useId, useRef, useState } from 'react';
import { rememberCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { initPhytoryWorkspaceApi } from '../lib/phytory-work-client.ts';
import { useWorkbench } from '../store.ts';

interface RegisteredWorkspace {
  workspaceId: string;
  title?: string;
  path?: string;
}

export function WorkspaceInitDialog() {
  const prompt = useWorkbench(state => state.workspaceInitPrompt);
  const projectId = useWorkbench(state => state.projectId);
  const boundWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const closeWorkspaceInitPrompt = useWorkbench(state => state.closeWorkspaceInitPrompt);
  const setPhytoryWorkspaceId = useWorkbench(state => state.setPhytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench(state => state.applyPhytorySnapshot);
  const notify = useWorkbench(state => state.notify);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [workspaces, setWorkspaces] = useState<RegisteredWorkspace[]>([]);
  const [selectedWs, setSelectedWs] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = prompt !== null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      const list = window.__dshThoughtDagHost?.researchMaterials?.listWorkspaces?.() ?? [];
      setWorkspaces(list);
      setSelectedWs(boundWorkspaceId || list[0]?.workspaceId || '');
      setError(null);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [open, boundWorkspaceId]);

  const handleInitialize = async () => {
    if (!selectedWs || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (projectId) {
        rememberCanvasWorkspace(projectId, selectedWs);
      }
      setPhytoryWorkspaceId(selectedWs);
      const snapshot = await initPhytoryWorkspaceApi(selectedWs);
      applyPhytorySnapshot(snapshot);
      notify('success', '已绑定本地工作区并初始化 .phytory/ 目录与 .gitignore');
      closeWorkspaceInitPrompt();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-workspace-init-dialog"
      aria-labelledby={titleId}
      data-workspace-init-dialog=""
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => {
        event.preventDefault();
        if (!busy) closeWorkspaceInitPrompt();
      }}
      onClose={event => {
        event.currentTarget.returnValue = '';
        if (!busy && useWorkbench.getState().workspaceInitPrompt !== null) {
          closeWorkspaceInitPrompt();
        }
      }}
    >
      {prompt ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">绑定并初始化本地工作区</h1>
          <p className="wb-confirm-summary">{prompt.reason}</p>
          <p className="wb-work-init-note">
            初始化会在所选本地目录下创建 <code>.phytory/</code> 两层目录与忽略 <code>runtime/</code> 的 <code>.phytory/.gitignore</code>，根目录既有的 <code>GLOSSARY.md</code> 和 <code>docs/adr/</code> 保持不变。自由探索用的思维节点不依赖此初始化。
          </p>
          <label className="wb-work-init-field">
            <span>选择本地工作区目录</span>
            <select
              value={selectedWs}
              disabled={busy || workspaces.length === 0}
              data-workspace-init-select=""
              onChange={event => setSelectedWs(event.currentTarget.value)}
            >
              {workspaces.length === 0 ? (
                <option value="">请先在桌面端打开或新建一个本地工作区目录</option>
              ) : (
                workspaces.map(ws => (
                  <option key={ws.workspaceId} value={ws.workspaceId}>
                    {ws.title ? `${ws.title}（${ws.path ?? ws.workspaceId}）` : (ws.path ?? ws.workspaceId)}
                  </option>
                ))
              )}
            </select>
          </label>
          {error ? <p className="wb-work-init-error" role="alert">{error}</p> : null}
          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-workspace-init-cancel=""
              onClick={closeWorkspaceInitPrompt}
            >
              暂不绑定（继续自由探索）
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy || !selectedWs}
              data-workspace-init-confirm=""
              onClick={() => void handleInitialize()}
            >
              {busy ? '初始化中…' : '绑定并初始化 .phytory/'}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
