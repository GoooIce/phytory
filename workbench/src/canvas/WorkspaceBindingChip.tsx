import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  readHostWorkspacesState,
  rememberCanvasWorkspace,
  resolveCanvasWorkspaceBinding,
  type HostWorkspaceSummary,
} from '../lib/canvas-workspace-selection.ts';
import { flushPendingExcerptsForProject } from '../lib/pending-excerpts.ts';
import {
  flushPendingImportedCopiesForProject,
  probeWorkspaceReferencePaths,
} from '../lib/materials/workspace-reference.ts';
import { readWorkspaceConvention } from '../lib/workspace-conventions.ts';
import { useWorkbench } from '../store.ts';
import { WorkspaceConventionDialog } from './WorkspaceConventionDialog.tsx';
import '../lib/host-bridge.ts';

function readInitialWorkspaces(): HostWorkspaceSummary[] {
  if (typeof window === 'undefined') return [];
  const state = readHostWorkspacesState(window.__dshThoughtDagHost?.researchMaterials);
  return state?.items ?? [];
}

function resolvePortalContainer(node: Node | null | undefined): ShadowRoot | HTMLElement | null {
  if (!node) return null;
  const root = node.getRootNode();
  if (root instanceof ShadowRoot) return root;
  if (root instanceof Document) return root.body;
  return null;
}

export function WorkspaceBindingChip() {
  const projectId = useWorkbench((state) => state.projectId);
  const source = useWorkbench((state) => state.source);
  const readOnly = useWorkbench((state) => state.readOnly);
  const presentation = useWorkbench((state) => state.presentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const locale = useWorkbench((state) => state.locale);

  const [open, setOpen] = useState(false);
  const [conventionDialogOpen, setConventionDialogOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<{ left: number; top: number } | null>(null);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const [workspaces, setWorkspaces] = useState<HostWorkspaceSummary[]>(readInitialWorkspaces);
  const [bindingTick, setBindingTick] = useState(0);
  const [conventionVersion, setConventionVersion] = useState<number | null>(null);
  const [error, setError] = useState('');

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const editableProjectId = source === 'project' && !readOnly && !presentation && !switchingProject ? projectId : null;

  const refreshWorkspaces = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const state = readHostWorkspacesState(window.__dshThoughtDagHost?.researchMaterials);
      if (state) {
        setWorkspaces(state.items);
        setError('');
      }
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, []);

  // Capture ShadowRoot / body portal target once mounted (avoiding ref reads during render).
  useLayoutEffect(() => {
    const resolved = resolvePortalContainer(triggerRef.current);
    if (resolved) setPortalTarget(resolved);
  }, [editableProjectId]);

  // Subscribe immediately on mount so the workspace title populates without waiting for a click.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    refreshWorkspaces();
    const unsubscribeHost = window.__dshThoughtDagHost?.researchMaterials?.subscribeWorkspaces?.(() => {
      refreshWorkspaces();
      setBindingTick((tick) => tick + 1);
    });
    const onBindingChanged = () => {
      refreshWorkspaces();
      setBindingTick((tick) => tick + 1);
    };
    window.addEventListener('wb-workspace-bound', onBindingChanged);
    window.addEventListener('wb-default-workspace-changed', onBindingChanged);
    return () => {
      unsubscribeHost?.();
      window.removeEventListener('wb-workspace-bound', onBindingChanged);
      window.removeEventListener('wb-default-workspace-changed', onBindingChanged);
    };
  }, [refreshWorkspaces]);

  useEffect(() => {
    setOpen(false);
    setConventionDialogOpen(false);
    setError('');
  }, [editableProjectId]);

  const binding = useMemo(() => {
    if (!editableProjectId) {
      return { workspaceId: undefined, source: 'none' as const, explicitlyUnbound: false };
    }
    // `workspaces` & `bindingTick` trigger re-resolution when host list or canvas binding updates.
    void workspaces;
    void bindingTick;
    return resolveCanvasWorkspaceBinding(editableProjectId, [], []);
  }, [editableProjectId, workspaces, bindingTick]);

  const workspaceId = binding.workspaceId ?? '';
  const activeWorkspace = workspaces.find((item) => item.workspaceId === workspaceId) ?? null;
  const activeTitle = activeWorkspace?.title?.trim() || workspaceId;

  // Read convention version lazily when bound workspace changes or popover opens.
  useEffect(() => {
    if (!workspaceId) {
      setConventionVersion(null);
      return undefined;
    }
    let cancelled = false;
    void readWorkspaceConvention(workspaceId)
      .then((value) => {
        if (!cancelled) setConventionVersion(value?.version ?? null);
      })
      .catch(() => {
        if (!cancelled) setConventionVersion(null);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, open]);

  // Keep convention version badge in sync if saved from Settings or Dialog.
  useEffect(() => {
    if (typeof window === 'undefined' || !workspaceId) return undefined;
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string; version?: number }>).detail;
      if (detail?.workspaceId === workspaceId && typeof detail.version === 'number') {
        setConventionVersion(detail.version);
      }
    };
    window.addEventListener('wb-workspace-convention-saved', onSaved);
    return () => {
      window.removeEventListener('wb-workspace-convention-saved', onSaved);
    };
  }, [workspaceId]);

  // Dismiss binding popover on outside click or Escape.
  useEffect(() => {
    if (!open) return undefined;
    const onMouseDown = (event: MouseEvent) => {
      const path = event.composedPath();
      if (panelRef.current && path.includes(panelRef.current)) return;
      if (triggerRef.current && path.includes(triggerRef.current)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!editableProjectId) return null;

  const isEn = locale === 'en';
  const chipLabel = workspaceId
    ? activeTitle
    : (isEn ? 'Unbound workspace' : '未绑定工作区');
  const tooltipText = workspaceId
    ? (isEn
      ? `Bound workspace: ${activeTitle} (click to switch or edit shared convention)`
      : `当前画布绑定工作区「${activeTitle}」（点击切换或编辑共享约定）`)
    : (isEn
      ? 'Unbound workspace (click to bind a local workspace)'
      : '当前画布未绑定工作区（点击绑定本地工作区）');

  const togglePopover = () => {
    if (!open) {
      refreshWorkspaces();
      if (triggerRef.current) {
        const rect = triggerRef.current.getBoundingClientRect();
        setAnchorRect({
          left: Math.max(12, Math.min(rect.left, window.innerWidth - 360)),
          top: rect.bottom + 6,
        });
        const resolved = resolvePortalContainer(triggerRef.current);
        if (resolved) setPortalTarget(resolved);
      }
    }
    setOpen((prev) => !prev);
  };

  const hasCurrentInList = !workspaceId || workspaces.some((item) => item.workspaceId === workspaceId);

  return (
    <div className="wb-workspace-chip-wrap nodrag nopan">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-workspace-chip${workspaceId ? '' : ' is-unbound'}`}
        data-header-workspace-chip=""
        data-workspace-binding-state={workspaceId ? 'bound' : 'unbound'}
        data-tooltip={open ? undefined : tooltipText}
        aria-label={tooltipText}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={togglePopover}
      >
        <svg
          className="wb-workspace-chip-icon"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.25 4.25A1.25 1.25 0 0 1 3.5 3h3l1.35 1.5h4.65a1.25 1.25 0 0 1 1.25 1.25v6A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25v-7.5Z" />
        </svg>
        <span className="wb-workspace-chip-label">{chipLabel}</span>
        <svg
          className="wb-workspace-chip-chevron"
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
        </svg>
      </button>

      {open && anchorRect && portalTarget ? createPortal(
        <div
          ref={panelRef}
          className="wb-portal-popover wb-portal-popover--workspace nodrag nopan nowheel"
          role="dialog"
          aria-label={isEn ? 'Canvas workspace binding' : '画布工作区绑定'}
          data-workspace-binding-popover=""
          style={{ left: anchorRect.left, top: anchorRect.top }}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="wb-portal-popover-head">
            <span>{isEn ? 'Canvas workspace binding' : '画布工作区绑定'}</span>
            <button type="button" className="wb-toolbar-btn" onClick={() => setOpen(false)}>
              {isEn ? 'Close' : '关闭'}
            </button>
          </div>

          <p className="wb-workspace-popover-desc">
            {isEn
              ? 'Applies only to this canvas’s @path reference sources, work-item source of truth, and new session working directory.'
              : '仅作用于当前画布的 @path 引用资料、工作项真源与新建会话目录。'}
          </p>

          <label className="wb-workspace-popover-field">
            <span>{isEn ? 'Bound workspace' : '绑定工作区'}</span>
            <select
              aria-label="绑定工作区"
              data-workspace-binding-select=""
              value={workspaceId}
              onChange={(event) => {
                const next = event.currentTarget.value;
                try {
                  if (next === workspaceId) return;
                  rememberCanvasWorkspace(editableProjectId, next);
                  if (next) {
                    void flushPendingExcerptsForProject(editableProjectId, next);
                    void flushPendingImportedCopiesForProject(editableProjectId, next).then((flushed) => {
                      if (flushed.size > 0) {
                        useWorkbench.getState().notify('success', `已将 ${flushed.size} 份导入副本同步至工作区，@path 已生效`);
                      }
                    }).catch(() => {}).finally(() => {
                      void probeWorkspaceReferencePaths(editableProjectId, next, { includeHash: true }).catch(() => {});
                    });
                  }
                  setError('');
                  setBindingTick((tick) => tick + 1);
                } catch (caught: unknown) {
                  setError(caught instanceof Error ? caught.message : String(caught));
                }
              }}
            >
              <option value="">{isEn ? 'Unbound workspace' : '未绑定工作区'}</option>
              {workspaces.map((ws) => (
                <option key={ws.workspaceId} value={ws.workspaceId}>
                  {ws.title || ws.workspaceId}
                </option>
              ))}
              {!hasCurrentInList ? (
                <option value={workspaceId}>{activeTitle}</option>
              ) : null}
            </select>
          </label>

          <button
            type="button"
            className="wb-toolbar-btn wb-workspace-popover-create"
            data-workspace-binding-create=""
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

          {error ? (
            <p role="alert" className="wb-workspace-popover-error">
              {error}
            </p>
          ) : null}

          <div className="wb-workspace-popover-divider" aria-hidden="true" />

          <div className="wb-workspace-popover-foot">
            <button
              type="button"
              className="wb-workspace-convention-entry"
              data-workspace-open-convention=""
              disabled={!workspaceId}
              onClick={() => {
                if (!workspaceId) return;
                setOpen(false);
                setConventionDialogOpen(true);
              }}
            >
              <span className="wb-workspace-convention-entry-label">
                {workspaceId
                  ? (isEn ? `Edit “${activeTitle}” shared convention…` : `编辑「${activeTitle}」共享约定…`)
                  : (isEn ? 'Bind a workspace to edit shared convention' : '绑定工作区后可编辑共享约定')}
              </span>
              {workspaceId && conventionVersion !== null ? (
                <span
                  className="wb-workspace-convention-badge"
                  data-workspace-convention-version={conventionVersion}
                >
                  v{conventionVersion}
                </span>
              ) : null}
            </button>
          </div>
        </div>,
        portalTarget,
      ) : null}

      <WorkspaceConventionDialog
        open={conventionDialogOpen && Boolean(workspaceId)}
        workspaceId={workspaceId}
        workspaceTitle={activeTitle}
        projectId={editableProjectId}
        portalTarget={portalTarget}
        onClose={() => {
          setConventionDialogOpen(false);
          requestAnimationFrame(() => {
            triggerRef.current?.focus({ preventScroll: true });
          });
        }}
        onSaved={(nextVersion) => {
          setConventionVersion(nextVersion);
        }}
      />
    </div>
  );
}
