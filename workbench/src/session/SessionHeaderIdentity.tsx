import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon } from '../canvas/icons.tsx';
import {
  readHostWorkspacesState,
  type HostWorkspaceSummary,
} from '../lib/canvas-workspace-selection.ts';
import {
  useDomainExtensions,
  useDomainReportPresets,
} from '../lib/domain-extensions.ts';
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
      ? 'Create a local workspace directory or select an existing one to load its preset reports in Session Mode.'
      : '新建一个本地工作区目录或选择已有本地目录，并在会话模式加载其预设报表。',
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
  const domainExtensions = useDomainExtensions();
  const domainReportPresets = useDomainReportPresets();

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
  const activeTitle = activeWorkspace?.title?.trim() || activeWorkspaceId;
  const isEn = locale === 'en';

  const packSummaryLabel = useMemo<string | null>(() => {
    const presetCount = domainReportPresets.length;
    if (presetCount > 0) {
      const packNames: string[] = [];
      const seen = new Set<string>();
      for (const preset of domainReportPresets) {
        const packId = preset.packId;
        if (seen.has(packId)) continue;
        seen.add(packId);
        const ext = domainExtensions.find((entry) => entry.id === packId);
        packNames.push(ext?.name?.trim() || packId);
      }
      if (packNames.length === 1) {
        return packNames[0];
      }
      return isEn
        ? `${packNames[0]} +${packNames.length - 1}`
        : `${packNames[0]} 等 ${packNames.length} 个领域包`;
    }
    if (domainExtensions.length > 0) {
      const first = domainExtensions[0];
      const name = first.name?.trim() || first.id;
      return isEn
        ? (domainExtensions.length === 1 ? name : `${domainExtensions.length} domain packs`)
        : (domainExtensions.length === 1 ? name : `${domainExtensions.length} 个领域包`);
    }
    return null;
  }, [domainExtensions, domainReportPresets, isEn]);

  // Expanded sidebar owns Workspace Scope (ADR-0025 / ADR-0029); emit nothing when 0 domain packs are active.
  if (!sidebarCollapsed && !packSummaryLabel) {
    return null;
  }

  const workspaceLabel = activeWorkspaceId
    ? activeTitle
    : (isEn ? 'All workspaces' : '全部工作区');

  const tooltipText = activeWorkspaceId
    ? (isEn ? `Scope: ${activeTitle}` : `工作区视角：${activeTitle}`)
    : (isEn ? 'Scope: All workspaces' : '工作区视角：全部工作区');
  const ariaLabel = activeWorkspaceId
    ? (isEn ? `Workspace: ${activeTitle} — switch scope` : `工作区：${activeTitle}，切换工作区视角`)
    : (isEn ? 'All workspaces — switch scope' : '全部工作区，切换工作区视角');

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
            className={`wb-workspace-chip wb-session-workspace-chip${activeWorkspaceId ? '' : ' is-all-scope'}`}
            data-session-header-workspace-chip=""
            data-session-workspace-state={activeWorkspaceId ? 'bound' : 'all'}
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
            title={isEn ? 'Workspace scope' : '工作区视角'}
            description={isEn
              ? 'Determines which preset reports, local datasets, and session working directory are active in Session Mode; does not alter individual canvas bindings.'
              : '决定会话模式报表台加载的预设报表、本地只读数据集与新建会话目录；不会改写画布自身的工作区绑定。'}
            listAriaLabel={isEn ? 'Workspace scope options' : '工作区视角列表'}
            emptyOptionLabel={isEn ? 'All workspaces' : '全部工作区'}
            activeValue={activeWorkspaceId}
            workspaces={workspaces}
            fallbackActiveLabel={activeTitle}
            createLabel={isEn ? '+ Create or select local workspace' : '+ 建立或选择本地工作区'}
            createDataAttr="session"
            onSelect={(next) => {
              setSessionModeWorkspace(next || null);
            }}
            onCreate={() => {
              openSessionWorkspaceCreatePrompt(locale);
            }}
            onClose={handleClose}
          />
        </div>
      ) : null}

      {packSummaryLabel ? (
        <span
          className="wb-session-pack-pill"
          data-session-header-pack-pill=""
          data-session-preset-count={domainReportPresets.length}
        >
          {packSummaryLabel}
        </span>
      ) : null}
    </div>
  );
}
