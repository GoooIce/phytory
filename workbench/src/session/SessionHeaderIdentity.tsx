import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  readHostWorkspacesState,
  type HostWorkspaceSummary,
} from '../lib/canvas-workspace-selection.ts';
import {
  useDomainExtensions,
  useDomainReportPresets,
} from '../lib/domain-extensions.ts';
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  stageWorkspaceKey,
  useSessionStageStore,
} from '../lib/session-stage-store.ts';
import { useWorkbench } from '../store.ts';

function readInitialWorkspaces(): HostWorkspaceSummary[] {
  if (typeof window === 'undefined') return [];
  const state = readHostWorkspacesState(defaultMaterialsHost);
  return state?.items ?? [];
}

function resolvePortalContainer(node: Node | null | undefined): ShadowRoot | HTMLElement | null {
  if (!node) return null;
  const root = node.getRootNode();
  if (root instanceof ShadowRoot) return root;
  if (root instanceof Document) return root.body;
  return null;
}

export function SessionHeaderIdentity() {
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const setSessionModeWorkspace = useWorkbench((state) => state.setSessionModeWorkspace);
  const readOnly = useWorkbench((state) => state.readOnly);
  const locale = useWorkbench((state) => state.locale);
  const domainExtensions = useDomainExtensions();
  const domainReportPresets = useDomainReportPresets();
  const wsKey = stageWorkspaceKey(sessionModeWorkspaceId);
  const stageSlice = useSessionStageStore((state) => state.byWorkspace[wsKey] ?? EMPTY_WORKSPACE_STAGE_SLICE);

  const [open, setOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<{ left: number; top: number } | null>(null);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const [workspaces, setWorkspaces] = useState<HostWorkspaceSummary[]>(readInitialWorkspaces);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const refreshWorkspaces = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const state = readHostWorkspacesState(defaultMaterialsHost);
      if (state) setWorkspaces(state.items);
    } catch {
      /* ignore transient host reads */
    }
  }, []);

  useLayoutEffect(() => {
    const resolved = resolvePortalContainer(triggerRef.current);
    if (resolved) setPortalTarget(resolved);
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

  const activeWorkspaceId = sessionModeWorkspaceId ?? '';
  const activeWorkspace = workspaces.find((item) => item.workspaceId === activeWorkspaceId) ?? null;
  const activeTitle = activeWorkspace?.title?.trim() || activeWorkspaceId;
  const isEn = locale === 'en';

  const packSummaryLabel = useMemo(() => {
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
        return isEn
          ? `${packNames[0]} · ${presetCount} preset reports`
          : `${packNames[0]} · ${presetCount} 预设报表`;
      }
      return isEn
        ? `${packNames[0]} +${packNames.length - 1} · ${presetCount} preset reports`
        : `${packNames[0]} 等 ${packNames.length} 个扩展包 · ${presetCount} 预设报表`;
    }
    if (domainExtensions.length > 0) {
      const first = domainExtensions[0];
      const name = first.name?.trim() || first.id;
      return isEn
        ? (domainExtensions.length === 1 ? `${name} · 0 preset reports` : `${domainExtensions.length} packs · 0 preset reports`)
        : (domainExtensions.length === 1 ? `${name} · 0 预设报表` : `${domainExtensions.length} 个扩展包 · 0 预设报表`);
    }
    return isEn ? 'MIT Base Workbench' : 'MIT 通用底座';
  }, [domainExtensions, domainReportPresets, isEn]);

  const workspaceLabel = activeWorkspaceId
    ? (isEn ? `Workspace: ${activeTitle}` : `工作区：${activeTitle}`)
    : (isEn ? 'Unbound workspace' : '未绑定工作区');

  const tooltipText = activeWorkspaceId
    ? (isEn
      ? `Session Mode workspace: ${activeTitle} (click to switch)`
      : `会话模式当前工作区「${activeTitle}」（点击切换）`)
    : (isEn
      ? 'No workspace selected for Session Mode (click to choose)'
      : '会话模式当前未绑定工作区（点击选择工作区）');

  const togglePopover = () => {
    if (readOnly) return;
    if (!open) {
      refreshWorkspaces();
      if (triggerRef.current) {
        const rect = triggerRef.current.getBoundingClientRect();
        setAnchorRect({
          left: Math.max(12, Math.min(rect.left, window.innerWidth - 340)),
          top: rect.bottom + 6,
        });
        const resolved = resolvePortalContainer(triggerRef.current);
        if (resolved) setPortalTarget(resolved);
      }
    }
    setOpen((prev) => !prev);
  };

  const hasCurrentInList = !activeWorkspaceId || workspaces.some((item) => item.workspaceId === activeWorkspaceId);

  return (
    <div className="wb-session-identity" data-session-header-identity="">
      <div className="wb-workspace-chip-wrap">
        <button
          ref={triggerRef}
          type="button"
          className={`wb-workspace-chip wb-session-workspace-chip${activeWorkspaceId ? '' : ' is-unbound'}`}
          data-session-header-workspace-chip=""
          data-session-workspace-state={activeWorkspaceId ? 'bound' : 'unbound'}
          data-tooltip={open ? undefined : tooltipText}
          aria-label={tooltipText}
          aria-expanded={open}
          aria-haspopup="dialog"
          disabled={readOnly}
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
          <span className="wb-workspace-chip-label">{workspaceLabel}</span>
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
            className="wb-portal-popover wb-portal-popover--workspace"
            role="dialog"
            aria-label={isEn ? 'Session Mode workspace' : '会话模式工作区'}
            data-session-workspace-popover=""
            style={{ left: anchorRect.left, top: anchorRect.top }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="wb-portal-popover-head">
              <span>{isEn ? 'Session Mode workspace' : '会话模式工作区'}</span>
              <button type="button" className="wb-toolbar-btn" onClick={() => setOpen(false)}>
                {isEn ? 'Close' : '关闭'}
              </button>
            </div>
            <p className="wb-workspace-popover-desc">
              {isEn
                ? 'Determines which preset reports, local datasets, and session working directory are active in Session Mode.'
                : '决定会话模式报表台加载的预设报表、本地只读数据集与新建会话目录；不会改写画布自身的工作区绑定。'}
            </p>
            <label className="wb-workspace-popover-field">
              <span>{isEn ? 'Active workspace' : '当前工作区'}</span>
              <select
                aria-label={isEn ? 'Active workspace' : '当前工作区'}
                data-session-header-workspace-select=""
                value={activeWorkspaceId}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  setSessionModeWorkspace(next || null);
                  setOpen(false);
                }}
              >
                <option value="">{isEn ? 'Unbound workspace' : '未绑定工作区'}</option>
                {workspaces.map((ws) => (
                  <option key={ws.workspaceId} value={ws.workspaceId}>
                    {ws.title || ws.workspaceId}
                  </option>
                ))}
                {!hasCurrentInList ? (
                  <option value={activeWorkspaceId}>{activeTitle}</option>
                ) : null}
              </select>
            </label>
            <button
              type="button"
              className="wb-toolbar-btn wb-workspace-popover-create"
              data-session-workspace-create=""
              onClick={() => {
                setOpen(false);
                useWorkbench.getState().openWorkspaceInitPrompt({
                  mode: 'onboarding',
                  command: 'workspace-onboarding',
                  reason: '新建一个本地工作区目录或选择已有本地目录，并在会话模式加载其预设报表。',
                });
              }}
            >
              {isEn ? '+ Create or select local workspace' : '+ 建立或选择本地工作区'}
            </button>
          </div>,
          portalTarget,
        ) : null}
      </div>

      <span
        className="wb-session-pack-pill"
        data-session-header-pack-pill=""
        data-session-preset-count={domainReportPresets.length}
      >
        {packSummaryLabel}
      </span>

      {stageSlice.analysisIndexes.length > 0 ? (() => {
        const staleCount = stageSlice.analysisIndexes.filter((idx) => idx.stale || !idx.available).length;
        return (
          <span
            className={`wb-session-index-pill${staleCount > 0 ? ' is-stale' : ''}`}
            data-session-header-index-pill=""
            data-session-index-stale={staleCount > 0 ? 'true' : 'false'}
          >
            {staleCount > 0
              ? (isEn ? 'Index stale' : '索引待更新')
              : (isEn ? `${stageSlice.analysisIndexes.length} index` : `分析索引 (${stageSlice.analysisIndexes.length})`)}
          </span>
        );
      })() : null}
    </div>
  );
}
