import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  formatWorkspaceDisplayTitle,
  readHostWorkspacesState,
  resolveCanvasWorkspaceBinding,
  type HostWorkspaceSummary,
} from '../lib/canvas-workspace-selection.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { readWorkspaceConvention } from '../lib/workspace-conventions.ts';
import { addLocalWorkspaceViaNativePicker } from '../lib/sidebar-bridge.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { WorkspaceListPopover } from '../components/WorkspaceListPopover.tsx';
import { restorePopoverTriggerFocus } from '../lib/popover-menu.ts';
import { Icon } from './icons.tsx';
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
  const ungroupedReadOnly = useWorkbench((state) => state.ungroupedReadOnly);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const locale = useWorkbench((state) => state.locale);

  const [open, setOpen] = useState(defaultOpen);
  const [conventionDialogOpen, setConventionDialogOpen] = useState(false);
  const [workspaces, setWorkspaces] = useState<HostWorkspaceSummary[]>(readInitialWorkspaces);
  const [bindingTick, setBindingTick] = useState(0);
  const [conventionVersion, setConventionVersion] = useState<number | null>(null);
  const [error, setError] = useState('');

  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const editableProjectId = canWriteGraph(
    { source, projectId, readOnly, ungroupedReadOnly, switchingProject, projectRecovery },
    'graph-edit',
    { requireProject: true, allowUngrouped: true },
  ).ok
    ? projectId
    : null;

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
    // `workspaces`, `phytoryWorkspaceId`, & `bindingTick` trigger re-resolution when host list or canvas ownership updates.
    void workspaces;
    void bindingTick;
    void phytoryWorkspaceId;
    return resolveCanvasWorkspaceBinding(editableProjectId, [], []);
  }, [editableProjectId, workspaces, bindingTick, phytoryWorkspaceId]);

  const workspaceId = binding.workspaceId ?? '';
  const activeWorkspace = workspaces.find((item) => item.workspaceId === workspaceId) ?? null;
  const activeTitle = activeWorkspace ? formatWorkspaceDisplayTitle(activeWorkspace, locale) : workspaceId;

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
    : (isEn ? 'Ungrouped' : '未分组');
  const tooltipText = workspaceId
    ? (isEn ? `Workspace: ${activeTitle}` : `工作区：${activeTitle}`)
    : (isEn ? 'Ungrouped — assign workspace' : '未分组 · 归属到工作区');
  const ariaLabel = workspaceId
    ? (isEn ? `${activeTitle} — workspace (move to another workspace)` : `${activeTitle}，所属工作区（可移动到其他工作区）`)
    : (isEn ? 'Ungrouped — assign canvas to a workspace' : '未分组，将画布归属到工作区');

  const openPopoverFromTrigger = () => {
    refreshWorkspaces();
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
    const trimmed = next.trim();
    if (!trimmed) return false;
    if (trimmed === workspaceId) return true;
    setError('');
    void defaultWorkspaceBindingCoordinator
      .moveCanvasToWorkspace(editableProjectId, trimmed)
      .then((res) => {
        if (!res.ok) {
          const msg = res.error ?? (isEn ? 'Failed to move canvas to workspace.' : '移动画布到目标工作区失败。');
          setError(msg);
          useWorkbench.getState().notify('error', msg);
          return;
        }
        setBindingTick((tick) => tick + 1);
      })
      .catch((caught: unknown) => {
        const msg = caught instanceof Error ? caught.message : String(caught);
        setError(msg);
        useWorkbench.getState().notify('error', msg);
      });
    return true;
  };

  return (
    <div className="wb-workspace-chip-wrap nodrag nopan">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-workspace-chip${workspaceId ? '' : ' is-unbound'}`}
        data-header-workspace-chip=""
        data-workspace-binding-state={workspaceId ? 'bound' : 'ungrouped'}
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
        <Icon name="folder" size={14} className="wb-workspace-chip-icon" />
        <span className="wb-workspace-chip-label">{chipLabel}</span>
        <Icon name="chevron-down" size={12} className="wb-workspace-chip-chevron" />
      </button>

      <WorkspaceListPopover
        open={open}
        locale={locale}
        triggerRef={triggerRef}
        id={popoverId}
        popoverDataAttr="binding"
        className="nodrag nopan nowheel"
        title={workspaceId
          ? (isEn ? 'Workspace' : '所属工作区')
          : (isEn ? 'Assign to workspace' : '归属到工作区')}
        description={workspaceId
          ? (isEn
              ? 'This canvas belongs to a single workspace. Choose another workspace below to move ownership without moving files on disk; relative paths are re-probed automatically.'
              : '当前画布归属于单一工作区。选择下方其他工作区可显式迁移归属，仅重新探活相对路径引用，不会搬运磁盘文件。')
          : (isEn
              ? 'This canvas is currently in Ungrouped read-only mode. Assign it to any registered workspace to restore editing and reference path probing.'
              : '此画布当前处于「未分组」只读模式。选择下方任意工作区即可恢复编辑与引用路径探活。')}
        sectionLabel={workspaceId
          ? (isEn ? 'Move to another workspace' : '移动到其他工作区')
          : (isEn ? 'Choose a workspace' : '选择归属工作区')}
        listAriaLabel={workspaceId
          ? (isEn ? 'Move to another workspace' : '移动到其他工作区')
          : (isEn ? 'Assign to workspace' : '选择归属工作区')}
        activeValue={workspaceId}
        workspaces={workspaces}
        fallbackActiveLabel={activeTitle}
        createLabel={isEn ? '+ Add local workspace' : '+ 添加本地工作区'}
        createDataAttr="binding"
        error={error}
        onSelect={handleSelectWorkspace}
        onCreate={() => {
          void addLocalWorkspaceViaNativePicker({
            onAdded: async (ws) => {
              const res = await defaultWorkspaceBindingCoordinator.moveCanvasToWorkspace(editableProjectId, ws.workspaceId);
              if (!res.ok) {
                const msg = res.error ?? (isEn ? 'Failed to move canvas to workspace.' : '移动画布到目标工作区失败。');
                setError(msg);
                useWorkbench.getState().notify('error', msg);
                return;
              }
              refreshWorkspaces();
              setBindingTick((tick) => tick + 1);
            },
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
                : (isEn ? 'Assign a workspace to edit shared convention' : '归属工作区后可编辑共享约定')}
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
        anchorRef={triggerRef}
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
