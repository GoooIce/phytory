/**
 * Pure, zero-store-dependency Presentation Mode state machine and modal-aware Escape handler
 * (ADR-0022). Shared by `isolated-panel-coordinator.ts`, `store.ts`, `session-stage-store.ts`,
 * `session-canvas-handoff.ts`, and `sidebar-bridge.ts` without introducing store import cycles.
 */
import { useSyncExternalStore } from 'react';
import {
  containsUnsafeHtmlOrScript,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  hasOpenModalDialog,
  type ModalDialogQueryRoot,
} from './a11y.ts';
import {
  stageWorkspaceKey,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import {
  isIsolatedPanelCard,
  resolveVisibleStageCards,
} from './session-stage/stage-filtering.ts';

export interface StagePresentationKeyEventLike {
  key: string;
  defaultPrevented: boolean;
  isComposing?: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | { closest?: (selector: string) => unknown; getRootNode?: () => unknown } | null;
  composedPath?: () => unknown[];
  preventDefault: () => void;
}

export interface StagePresentationKeyOptions {
  root?: ModalDialogQueryRoot | null;
  checkOpenModalDialog?: (
    root: ModalDialogQueryRoot | null,
    event: Pick<StagePresentationKeyEventLike, 'target' | 'composedPath'>,
  ) => boolean;
}

export type PresentationContextKind = 'stage';

export interface PresentationModeState {
  readonly active: boolean;
  readonly kind: PresentationContextKind | null;
  readonly workspaceKey: string | null;
  readonly route: string | null;
  readonly reportId: string | null;
  readonly notice: string | null;
}

export const INACTIVE_PRESENTATION_MODE_STATE: PresentationModeState = Object.freeze({
  active: false,
  kind: null,
  workspaceKey: null,
  route: null,
  reportId: null,
  notice: null,
});

// eslint-disable-next-line no-control-regex
const PRESENTATION_NOTICE_CTRL_RE = /[\u0000-\u001F\u007F]/;

export function sanitizePresentationNotice(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200) return null;
  if (PRESENTATION_NOTICE_CTRL_RE.test(trimmed)) return null;
  if (containsUnsafeHtmlOrScript(trimmed)) return null;
  return trimmed;
}

export function selectPrimaryPresentationCardId(cards: readonly ReportStageCard[]): string | null {
  if (cards.length === 0) return null;
  const readyIsolated = cards.find((card) => isIsolatedPanelCard(card) && card.status === 'ready');
  if (readyIsolated) return readyIsolated.id;
  const anyIsolated = cards.find((card) => isIsolatedPanelCard(card));
  if (anyIsolated) return anyIsolated.id;
  const firstReady = cards.find((card) => card.status === 'ready');
  return (firstReady ?? cards[0])?.id ?? null;
}

export function isPresentationActiveForContext(
  state: PresentationModeState,
  context: { route: string; workspaceId?: string | null },
): boolean {
  if (!state.active) return false;
  if (state.kind === 'stage') {
    return (
      context.route === 'session'
      && state.workspaceKey === stageWorkspaceKey(context.workspaceId ?? null)
    );
  }
  return false;
}

export interface PresentationModeStore {
  getSnapshot: () => PresentationModeState;
  subscribe: (listener: () => void) => () => void;
  isActiveFor: (context: { route: string; workspaceId?: string | null }) => boolean;
  enterStage: (
    workspaceId: string | null,
    reportId: string,
    options?: { notice?: string | null },
  ) => boolean;
  exit: () => boolean;
  reconcileContext: (context: { route: string; workspaceId?: string | null }) => boolean;
  reset: () => void;
}

function presentationStateEquals(a: PresentationModeState, b: PresentationModeState): boolean {
  return (
    a.active === b.active
    && a.kind === b.kind
    && a.workspaceKey === b.workspaceKey
    && a.route === b.route
    && a.reportId === b.reportId
    && a.notice === b.notice
  );
}

/**
 * Create a single coherent Presentation Mode external store with referentially stable snapshots
 * suitable for React 19 `useSyncExternalStore` (CODING_STANDARDS.md).
 */
export function createPresentationModeStore(): PresentationModeStore {
  let snapshot: PresentationModeState = INACTIVE_PRESENTATION_MODE_STATE;
  const listeners = new Set<() => void>();

  const commit = (next: PresentationModeState): boolean => {
    if (presentationStateEquals(snapshot, next)) return false;
    snapshot = Object.freeze(next);
    for (const listener of [...listeners]) {
      listener();
    }
    return true;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isActiveFor: (context) => isPresentationActiveForContext(snapshot, context),
    enterStage: (workspaceId, reportId, options) => {
      const cleanReportId = typeof reportId === 'string' ? reportId.trim() : '';
      if (!cleanReportId) return false;
      const wsKey = stageWorkspaceKey(workspaceId);
      const hasNoticeOption = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'notice'));
      const sameScope = snapshot.active && snapshot.kind === 'stage' && snapshot.workspaceKey === wsKey;
      const nextNotice = hasNoticeOption
        ? sanitizePresentationNotice(options?.notice)
        : (sameScope ? snapshot.notice : null);
      commit({
        active: true,
        kind: 'stage',
        workspaceKey: wsKey,
        route: 'session',
        reportId: cleanReportId,
        notice: nextNotice,
      });
      return true;
    },
    exit: () => commit(INACTIVE_PRESENTATION_MODE_STATE),
    reconcileContext: (context) => {
      if (!snapshot.active) return false;
      if (isPresentationActiveForContext(snapshot, context)) return false;
      return commit(INACTIVE_PRESENTATION_MODE_STATE);
    },
    reset: () => {
      commit(INACTIVE_PRESENTATION_MODE_STATE);
    },
  };
}

/** Single workbench-wide Presentation Mode truth shared across Session Mode and sidebar-bridge. */
export const defaultPresentationModeStore: PresentationModeStore = createPresentationModeStore();

/**
 * Subscribe a React component to the unified Presentation Mode state machine.
 * Uses `getSnapshot` for both client and server snapshots so SSR renders live state deterministically.
 */
export function usePresentationMode(
  store: PresentationModeStore = defaultPresentationModeStore,
): PresentationModeState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * Resolve the target report card from a workspace slice, focus it, and enter stage Presentation Mode.
 * Enforces the empty-stage guard: refuses to enter if no card exists and no explicit `reportId` was given.
 */
export function enterStagePresentationForSlice(
  presentationStore: PresentationModeStore,
  workspaceId: string | null,
  slice: WorkspaceStageSlice,
  options?: {
    reportId?: string | null;
    notice?: string | null;
    focusReport?: (reportId: string) => void;
  },
): boolean {
  const explicitId = typeof options?.reportId === 'string' && options.reportId.trim()
    ? options.reportId.trim()
    : null;
  const validFocusedId = slice.focusedReportId && slice.cards.some((c) => c.id === slice.focusedReportId)
    ? slice.focusedReportId
    : null;
  let nextFocusedId = explicitId ?? validFocusedId;
  if (!nextFocusedId) {
    const visible = resolveVisibleStageCards(slice);
    nextFocusedId = selectPrimaryPresentationCardId(visible);
  }
  if (!nextFocusedId) {
    return false;
  }
  options?.focusReport?.(nextFocusedId);
  const hasNotice = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'notice'));
  return presentationStore.enterStage(
    workspaceId,
    nextFocusedId,
    hasNotice ? { notice: options?.notice } : undefined,
  );
}

/**
 * Pure Escape-key handler for unified Presentation Mode (ADR-0022).
 * Ignores IME composition, modified shortcuts, open modal `<dialog open>` overlays
 * (via unified `hasOpenModalDialog`), and already-handled events; if focus sits inside
 * an open `<details>` filter popover, closes that disclosure first before exiting.
 */
export function handleStagePresentationKeyDown(
  event: StagePresentationKeyEventLike,
  onExit: () => void,
  options?: StagePresentationKeyOptions,
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;

  const modalCheck = options?.checkOpenModalDialog ?? hasOpenModalDialog;
  if (modalCheck(options?.root ?? null, event)) return false;

  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  for (const node of path) {
    if (
      node
      && typeof node === 'object'
      && 'open' in node
      && (node as { tagName?: string }).tagName?.toUpperCase() === 'DETAILS'
      && (node as { open?: boolean }).open === true
    ) {
      (node as { open: boolean }).open = false;
      event.preventDefault();
      return false;
    }
  }

  const target = event.target as { closest?: (selector: string) => { open?: boolean } | null } | null;
  const openDetails = typeof target?.closest === 'function' ? target.closest('details[open]') : null;
  if (openDetails && openDetails.open === true) {
    openDetails.open = false;
    event.preventDefault();
    return false;
  }

  event.preventDefault();
  onExit();
  return true;
}
