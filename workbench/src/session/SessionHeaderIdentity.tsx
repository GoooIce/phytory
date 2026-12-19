import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../canvas/icons.tsx';
import {
  formatWorkspaceDisplayTitle,
  readHostWorkspacesState,
  type HostWorkspaceSummary,
} from '../lib/canvas-workspace-selection.ts';
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import { restorePopoverTriggerFocus } from '../lib/popover-menu.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { useWorkbench } from '../store.ts';
import { WorkspaceListPopover } from '../components/WorkspaceListPopover.tsx';

export function openSessionWorkspaceCreatePrompt(locale: WorkbenchLocale): void {
  const isEn = locale === 'en';
  useWorkbench.getState().openWorkspaceInitPrompt({
    mode: 'onboarding',
    command: 'workspace-onboarding',
    preserveActiveCanvasBinding: true,
    reason: isEn
      ? 'Create a local workspace directory or select an existing one to use the Exploration Stage and local datasets in Session Mode.'
      : '新建一个本地工作区目录或选择已有本地目录，并在会话模式使用探索舞台与本地数据概览。',
  });
}

function readInitialWorkspaces(): HostWorkspaceSummary[] {
  if (typeof window === 'undefined') return [];
  const state = readHostWorkspacesState(defaultMaterialsHost);
  return state?.items ?? [];
}

export function SessionHeaderIdentity({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const setSessionModeWorkspace = useWorkbench((state) => state.setSessionModeWorkspace);
  const sidebarCollapsed = useWorkbench((state) => state.sidebarCollapsed);
  const readOnly = useWorkbench((state) => state.readOnly);
  const locale = useWorkbench((state) => state.locale);

  const [open, setOpen] = useState(defaultOpen);
  const [workspaces, setWorkspaces] = useState<HostWorkspaceSummary[]>(readInitialWorkspaces);

  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const refreshWorkspaces = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const state = readHostWorkspacesState(defaultMaterialsHost);
      if (state) setWorkspaces(state.items);
    } catch {
      /* ignore transient host reads */
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    refreshWorkspaces();
    const unsubscribeHost = defaultMaterialsHost.subscribeWorkspaces(refreshWorkspaces);
    return () => {
      unsubscribeHost?.();
    };
  }, [refreshWorkspaces]);

  useEffect(() => {
    if (!sidebarCollapsed) {
      setOpen(false);
    }
  }, [sidebarCollapsed]);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, []);

  const activeWorkspaceId = sessionModeWorkspaceId ?? '';
  const activeWorkspace = workspaces.find((item) => item.workspaceId === activeWorkspaceId) ?? null;
  const activeTitle = activeWorkspace ? formatWorkspaceDisplayTitle(activeWorkspace, locale) : activeWorkspaceId;
  const isEn = locale === 'en';
  const localizedWorkspaces = workspaces.map((ws) => ({
    ...ws,
    title: formatWorkspaceDisplayTitle(ws, locale),
  }));

  // Expanded sidebar owns the Workspace Group Tree (ADR-0038).
  if (!sidebarCollapsed) {
    return null;
  }

  const workspaceLabel = activeWorkspaceId
    ? activeTitle
    : (isEn ? 'Ungrouped' : '未分组');

  const tooltipText = activeWorkspaceId
    ? (isEn ? `Workspace: ${activeTitle}` : `工作区：${activeTitle}`)
    : (isEn ? 'Ungrouped' : '未分组');
  const ariaLabel = activeWorkspaceId
    ? (isEn ? `Workspace: ${activeTitle} — switch workspace` : `工作区：${activeTitle}，切换工作区`)
    : (isEn ? 'Ungrouped — select workspace' : '未分组，选择工作区');

  const popoverOpen = open && sidebarCollapsed && !readOnly;

  const openPopoverFromTrigger = () => {
    if (readOnly) return;
    refreshWorkspaces();
    setOpen(true);
  };

  const togglePopover = () => {
    if (readOnly) return;
    if (!popoverOpen) {
      openPopoverFromTrigger();
    } else {
      restorePopoverTriggerFocus(triggerRef.current);
      setOpen(false);
    }
  };

  return (
    <div className="wb-session-identity" data-session-header-identity="">
      {sidebarCollapsed ? (
        <div className="wb-workspace-chip-wrap">
          <button
            ref={triggerRef}
            type="button"
            className={`wb-workspace-chip wb-session-workspace-chip${activeWorkspaceId ? '' : ' is-ungrouped'}`}
            data-session-header-workspace-chip=""
            data-session-workspace-state={activeWorkspaceId ? 'bound' : 'ungrouped'}
            data-tooltip={popoverOpen ? undefined : tooltipText}
            aria-label={ariaLabel}
            aria-expanded={popoverOpen}
            aria-haspopup="menu"
            aria-controls={popoverOpen ? popoverId : undefined}
            disabled={readOnly}
            onClick={togglePopover}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' && !popoverOpen) {
                event.preventDefault();
                openPopoverFromTrigger();
              }
            }}
          >
            <Icon name="folder" size={14} className="wb-workspace-chip-icon" />
            <span className="wb-workspace-chip-label">{workspaceLabel}</span>
            <Icon name="chevron-down" size={12} className="wb-workspace-chip-chevron" />
          </button>

          <WorkspaceListPopover
            open={popoverOpen}
            locale={locale}
            triggerRef={triggerRef}
            id={popoverId}
            popoverDataAttr="session"
            title={isEn ? 'Workspace' : '工作区'}
            description={isEn
              ? 'Switch the active workspace in Session Mode to scope the Exploration Stage, local datasets, and session working directory.'
              : '切换会话模式当前所在的工作区，以切换到对应的探索舞台、本地只读数据集与会话目录。'}
            listAriaLabel={isEn ? 'Workspaces' : '工作区列表'}
            activeValue={activeWorkspaceId}
            workspaces={localizedWorkspaces}
            fallbackActiveLabel={activeTitle}
            createLabel={isEn ? '+ Add local workspace' : '+ 添加本地工作区'}
            createDataAttr="session"
            onSelect={(next) => {
              if (next) setSessionModeWorkspace(next);
            }}
            onCreate={() => {
              openSessionWorkspaceCreatePrompt(locale);
            }}
            onClose={handleClose}
          />
        </div>
      ) : null}
    </div>
  );
}
