import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import {
  WorkspaceListPopover,
  computeWorkspacePopoverPosition,
  resolvePortalContainer,
  restorePopoverTriggerFocus,
  type WorkspacePopoverCoords,
} from '../components/WorkspaceListPopover.tsx';
import { WorkspaceConventionDialog } from './WorkspaceConventionDialog.tsx';
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import { getDefaultHostEnvironmentPort } from '../lib/host-environment-port.ts';

function readInitialWorkspaces(): HostWorkspaceSummary[] {
  if (typeof window === 'undefined') return [];
  const state = readHostWorkspacesState(defaultMaterialsHost);
  return state?.items ?? [];
}

export function WorkspaceBindingChip({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const projectId = useWorkbench((state) => state.projectId);
  const source = useWorkbench((state) => state.source);
  const readOnly = useWorkbench((state) => state.readOnly);
  const presentation = useWorkbench((state) => state.presentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const locale = useWorkbench((state) => state.locale);

  const [open, setOpen] = useState(defaultOpen);
  const [conventionDialogOpen, setConventionDialogOpen] = useState(false);
  const [anchorCoords, setAnchorCoords] = useState<WorkspacePopoverCoords | null>(null);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const [workspaces, setWorkspaces] = useState<HostWorkspaceSummary[]>(readInitialWorkspaces);
  const [bindingTick, setBindingTick] = useState(0);
  const [conventionVersion, setConventionVersion] = useState<number | null>(null);
  const [error, setError] = useState('');

  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const editableProjectId = source === 'project' && !readOnly && !presentation && !switchingProject ? projectId : null;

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

  // Capture ShadowRoot / body portal target once mounted (avoiding ref reads during render).
  useLayoutEffect(() => {
    const resolved = resolvePortalContainer(triggerRef.current);
    if (resolved) setPortalTarget(resolved);
  }, [editableProjectId]);

  // Subscribe immediately on mount so the workspace title populates without waiting for a click.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    refreshWorkspaces();
    const unsubscribeHost = defaultMaterialsHost.subscribeWorkspaces(() => {
      refreshWorkspaces();
      setBindingTick((tick) => tick + 1);
    });
    const env = getDefaultHostEnvironmentPort();
    const onBindingChanged = () => {
      refreshWorkspaces();
      setBindingTick((tick) => tick + 1);
    };
    const offBound = env.events.onWorkspaceBound(onBindingChanged);
    const offDefault = env.events.onDefaultWorkspaceChanged(onBindingChanged);
    return () => {
      unsubscribeHost?.();
      offBound();
      offDefault();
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
    if (!workspaceId) return undefined;
    const env = getDefaultHostEnvironmentPort();
    return env.events.onWorkspaceConventionSaved((detail) => {
      if (detail?.workspaceId === workspaceId && typeof detail.version === 'number') {
        setConventionVersion(detail.version);
      }
    });
  }, [workspaceId]);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, []);

  if (!editableProjectId) return null;

  const isEn = locale === 'en';
  const chipLabel = workspaceId
    ? activeTitle
    : (isEn ? 'Unbound workspace' : '未绑定工作区');
  const tooltipText = workspaceId
    ? (isEn ? `Workspace: ${activeTitle}` : `画布工作区：${activeTitle}`)
    : (isEn ? 'Bind local workspace' : '绑定本地工作区');
  const ariaLabel = workspaceId
    ? (isEn ? `${activeTitle} — switch canvas workspace` : `${activeTitle}，切换画布工作区`)
    : (isEn ? 'Unbound workspace — bind local workspace' : '未绑定工作区，绑定本地工作区');

  const openPopoverFromTrigger = () => {
    refreshWorkspaces();
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setAnchorCoords(
        computeWorkspacePopoverPosition(rect, { width: window.innerWidth, height: window.innerHeight }),
      );
      const resolved = resolvePortalContainer(triggerRef.current);
      if (resolved) setPortalTarget(resolved);
    }
    setOpen(true);
  };

  const togglePopover = () => {
    if (!open) {
      openPopoverFromTrigger();
    } else {
      restorePopoverTriggerFocus(triggerRef.current);
      setOpen(false);
    }
  };

  const handleSelectWorkspace = (next: string): boolean => {
    try {
      if (next !== workspaceId) {
        rememberCanvasWorkspace(editableProjectId, next);
        if (next) {
          void flushPendingExcerptsForProject(editableProjectId, next);
          void flushPendingImportedCopiesForProject(editableProjectId, next).then((flushed) => {
            if (flushed.size > 0) {
              useWorkbench.getState().notify(
                'success',
                isEn
                  ? `Synced ${flushed.size} imported ${flushed.size === 1 ? 'copy' : 'copies'} to workspace; @path is now active`
                  : `已将 ${flushed.size} 份导入副本同步至工作区，@path 已生效`,
              );
            }
          }).catch(() => {}).finally(() => {
            void probeWorkspaceReferencePaths(editableProjectId, next, { includeHash: true }).catch(() => {});
          });
        }
        setError('');
        setBindingTick((tick) => tick + 1);
      }
      return true;
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return false;
    }
  };

  return (
    <div className="wb-workspace-chip-wrap nodrag nopan">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-workspace-chip${workspaceId ? '' : ' is-unbound'}`}
        data-header-workspace-chip=""
        data-workspace-binding-state={workspaceId ? 'bound' : 'unbound'}
        data-tooltip={open ? undefined : tooltipText}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? popoverId : undefined}
        onClick={togglePopover}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            openPopoverFromTrigger();
          }
        }}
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

      <WorkspaceListPopover
        open={open}
        locale={locale}
        triggerRef={triggerRef}
        portalTarget={portalTarget}
        coords={anchorCoords}
        id={popoverId}
        popoverDataAttr="binding"
        className="nodrag nopan nowheel"
        title={isEn ? 'Canvas workspace binding' : '画布工作区绑定'}
        description={isEn
          ? 'Applies only to this canvas’s @path reference sources, work-item source of truth, and new session working directory.'
          : '仅作用于当前画布的 @path 引用资料、工作项真源与新建会话目录。'}
        listAriaLabel={isEn ? 'Canvas workspace options' : '绑定工作区列表'}
        emptyOptionLabel={isEn ? 'Unbound workspace' : '未绑定工作区'}
        activeValue={workspaceId}
        workspaces={workspaces}
        fallbackActiveLabel={activeTitle}
        createLabel={isEn ? '+ Create or select local workspace' : '+ 建立或选择本地工作区'}
        createDataAttr="binding"
        error={error}
        onSelect={handleSelectWorkspace}
        onCreate={() => {
          useWorkbench.getState().openWorkspaceInitPrompt({
            mode: 'onboarding',
            command: 'workspace-onboarding',
            reason: isEn
              ? 'Create a local workspace directory or select an existing one, and optionally set it as your default workspace.'
              : '新建一个本地工作区目录或选择已有本地目录，并可将其设为默认工作区。',
          });
        }}
        onClose={handleClose}
        footer={(
          <button
            type="button"
            role="menuitem"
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
        )}
      />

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
