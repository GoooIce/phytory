import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { readWorkspaceConvention, saveWorkspaceConvention } from '../lib/workspace-conventions.ts';
import { inheritedCanvasWorkspace, rememberCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { flushPendingExcerptsForProject } from '../lib/pending-excerpts.ts';
import { clearConventionDraft, readConventionDraft, writeConventionDraft } from '../lib/workspace-convention-draft.ts';
import { useWorkbench } from '../store.ts';
import '../lib/host-bridge.ts';

export function ResearchWorkspaceConvention() {
  const projectId = useWorkbench(state => state.source === 'project' && !state.readOnly ? state.projectId : null);
  const [open, setOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<{ left: number; top: number } | null>(null);
  const [portalRoot, setPortalRoot] = useState<ShadowRoot | Document | null>(null);
  const [workspaces, setWorkspaces] = useState<Array<{ workspaceId: string; title?: string }>>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [text, setText] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<{ projectId: string; workspaceId: string } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const ready = !!projectId && loaded?.projectId === projectId && loaded.workspaceId === workspaceId && !!workspaceId;

  const refreshWorkspaces = () => {
    try {
      const api = window.__dshThoughtDagHost?.researchMaterials;
      if (!api) throw new Error('宿主工作区列表不可用');
      setWorkspaces(api.listWorkspaces());
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  useEffect(() => {
    generation.current++;
    setLoaded(null); setText(''); setVersion(null); setError(''); setBusy(false);
    setWorkspaceId(projectId ? inheritedCanvasWorkspace(projectId, [], []) ?? '' : '');
  }, [projectId]);

  useLayoutEffect(() => {
    if (!open) return;
    refreshWorkspaces();
  }, [open]);

  useEffect(() => {
    setLoaded(null); setText(''); setVersion(null);
    if (!projectId || !workspaceId) return;
    let cancelled = false;
    void readWorkspaceConvention(workspaceId).then(value => {
      if (!cancelled) {
        setText(readConventionDraft(localStorage, projectId, workspaceId) ?? value?.text ?? '');
        setVersion(value?.version ?? null);
        setLoaded({ projectId, workspaceId });
        setError('');
      }
    }).catch(caught => { if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught)); });
    return () => { cancelled = true; };
  }, [projectId, workspaceId]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const path = event.composedPath();
      if (panelRef.current && path.includes(panelRef.current)) return;
      if (triggerRef.current && path.includes(triggerRef.current)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = () => {
    if (!open) {
      refreshWorkspaces();
      if (triggerRef.current) {
        const rect = triggerRef.current.getBoundingClientRect();
        setAnchorRect({
          left: Math.max(12, Math.min(rect.left, window.innerWidth - 376)),
          top: rect.bottom + 6,
        });
        setPortalRoot(triggerRef.current.getRootNode() as ShadowRoot | Document);
      }
    }
    setOpen(value => !value);
  };

  const save = async () => {
    if (!ready || busy) return;
    const currentGeneration = generation.current;
    setBusy(true);
    try {
      const result = await saveWorkspaceConvention(workspaceId, text);
      if (currentGeneration === generation.current && projectId) {
        clearConventionDraft(localStorage, projectId, workspaceId);
        setVersion(result.version);
        setError('');
      }
    } catch (caught) {
      if (currentGeneration === generation.current) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (currentGeneration === generation.current) setBusy(false);
    }
  };

  const activeWorkspace = workspaces.find(item => item.workspaceId === workspaceId);
  const target = portalRoot instanceof Document ? portalRoot.body : portalRoot;

  return (
    <div className="wb-workspace-convention nodrag nopan">
      <button
        ref={triggerRef}
        type="button"
        className="wb-toolbar-btn"
        aria-expanded={open}
        data-workspace-convention-trigger=""
        onClick={toggle}
      >
        <span>{activeWorkspace?.title ? `工作区 · ${activeWorkspace.title}` : '工作区与约定'}</span>
      </button>
      {open && anchorRect && target ? createPortal(
        <div
          ref={panelRef}
          className="wb-portal-popover wb-portal-popover--convention nodrag nopan nowheel"
          data-workspace-convention-panel=""
          style={{ left: anchorRect.left, top: anchorRect.top }}
          onClick={event => event.stopPropagation()}
        >
          <div className="wb-portal-popover-head">
            <span>画布工作区与约定</span>
            <button type="button" className="wb-toolbar-btn" onClick={() => setOpen(false)}>关闭</button>
          </div>
          <label>
            绑定工作区
            <select
              aria-label="工作区"
              disabled={busy || !projectId}
              value={workspaceId}
              onChange={event => {
                const next = event.currentTarget.value;
                try {
                  if (!projectId || next === workspaceId) return;
                  rememberCanvasWorkspace(projectId, next);
                  if (next) {
                    void flushPendingExcerptsForProject(projectId, next);
                  }
                  generation.current++;
                  setLoaded(null); setText(''); setVersion(null); setError(''); setWorkspaceId(next);
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : String(caught));
                }
              }}
            >
              <option value="">未绑定工作区</option>
              {workspaces.map(workspace => (
                <option key={workspace.workspaceId} value={workspace.workspaceId}>
                  {workspace.title || workspace.workspaceId}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-workspace-convention-create=""
            onClick={() => {
              setOpen(false);
              useWorkbench.getState().openWorkspaceInitPrompt({
                mode: 'onboarding',
                command: 'workspace-onboarding',
                reason: '新建一个本地工作区目录或选择已有本地目录，并可将其设为默认工作区。',
              });
            }}
          >
            + 建立或选择本地工作区
          </button>
          <label>
            研究口径与约定（所有节点共享）
            <textarea
              aria-label="约定内容"
              placeholder="记录本画布通用的数据口径、术语约定与输出要求…（Enter 保存，Shift+Enter 换行）"
              value={text}
              disabled={!ready || busy}
              onChange={event => {
                const next = event.currentTarget.value;
                setText(next);
                try {
                  if (projectId) writeConventionDraft(localStorage, projectId, workspaceId, next);
                  setError('');
                } catch {
                  setError('草稿无法保存在本浏览器，请先保存约定再离开');
                }
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                  event.preventDefault();
                  void save();
                }
              }}
            />
          </label>
          <div className="wb-portal-popover-foot">
            <span style={{ fontSize: 12, color: '#78716c' }} role="status">
              {version ? `已保存 · 第 ${version} 版` : workspaceId ? '尚未保存约定' : '请先选择工作区'}
            </span>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={!ready || busy}
              onClick={() => void save()}
            >
              {busy ? '保存中…' : '保存约定'}
            </button>
          </div>
          {error ? <p role="alert" style={{ margin: 0, color: '#b91c1c', fontSize: 12 }}>{error}</p> : null}
        </div>,
        target,
      ) : null}
    </div>
  );
}
