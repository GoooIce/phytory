/**
 * Pure, zero-store-dependency Stage Fullscreen state machine and modal-aware Escape handler
 * (ADR-0039). Shared by `isolated-panel-coordinator.ts`, `store.ts`, `session-stage-store.ts`,
 * `App.tsx`, `SessionModeRoute.tsx`, `FeedbackLayer.tsx`, and `sidebar-bridge.ts` without
 * introducing store import cycles.
 */
import { useSyncExternalStore } from 'react';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  hasOpenModalDialog,
  type ModalDialogQueryRoot,
} from './a11y.ts';
import {
  stageWorkspaceKey,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import { resolveVisibleStageCards } from './session-stage/stage-filtering.ts';

export interface StageFullscreenKeyEventLike {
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

export interface StageFullscreenKeyOptions {
  root?: ModalDialogQueryRoot | null;
  checkOpenModalDialog?: (
    root: ModalDialogQueryRoot | null,
    event: Pick<StageFullscreenKeyEventLike, 'target' | 'composedPath'>,
  ) => boolean;
}

export interface StageFullscreenFocusTarget {
  readonly isConnected?: boolean;
  focus: (options?: { preventScroll?: boolean }) => void;
}

export interface StageFullscreenState {
  readonly active: boolean;
  readonly workspaceKey: string | null;
  readonly route: string | null;
  readonly reportId: string | null;
  /** Exact `focusedReportId` before entering fullscreen (`null` = overview grid). */
  readonly previousFocusedReportId: string | null;
  readonly returnFocusTarget: StageFullscreenFocusTarget | null;
}

export interface StageFullscreenExitResult {
  readonly exited: boolean;
  readonly workspaceKey: string | null;
  readonly reportId: string | null;
  readonly previousFocusedReportId: string | null;
  readonly returnFocusTarget: StageFullscreenFocusTarget | null;
}

export const INACTIVE_STAGE_FULLSCREEN_STATE: StageFullscreenState = Object.freeze({
  active: false,
  workspaceKey: null,
  route: null,
  reportId: null,
  previousFocusedReportId: null,
  returnFocusTarget: null,
});

const NO_EXIT_RESULT: StageFullscreenExitResult = Object.freeze({
  exited: false,
  workspaceKey: null,
  reportId: null,
  previousFocusedReportId: null,
  returnFocusTarget: null,
});

export function selectPrimaryFullscreenCardId(cards: readonly ReportStageCard[]): string | null {
  if (cards.length === 0) return null;
  const readyIsolated = cards.find((card) => Boolean(card.isolatedPanelUrl) && card.status === 'ready');
  if (readyIsolated) return readyIsolated.id;
  const anyIsolated = cards.find((card) => Boolean(card.isolatedPanelUrl));
  if (anyIsolated) return anyIsolated.id;
  const firstReady = cards.find((card) => card.status === 'ready');
  return (firstReady ?? cards[0])?.id ?? null;
}

export function isStageFullscreenActiveForContext(
  state: StageFullscreenState,
  context: { route: string; workspaceId?: string | null },
): boolean {
  if (!state.active) return false;
  return (
    context.route === 'session'
    && state.workspaceKey === stageWorkspaceKey(context.workspaceId ?? null)
  );
}

export interface StageFullscreenStore {
  getSnapshot: () => StageFullscreenState;
  subscribe: (listener: () => void) => () => void;
  onExit: (listener: (result: StageFullscreenExitResult) => void) => () => void;
  isActiveFor: (context: { route: string; workspaceId?: string | null }) => boolean;
  enterStage: (
    workspaceId: string | null,
    reportId: string,
    options?: {
      previousFocusedReportId?: string | null;
      returnFocusTarget?: StageFullscreenFocusTarget | null;
    },
  ) => boolean;
  exit: () => StageFullscreenExitResult;
  reconcileContext: (context: { route: string; workspaceId?: string | null }) => StageFullscreenExitResult;
  reset: () => void;
}

function stageFullscreenStateEquals(a: StageFullscreenState, b: StageFullscreenState): boolean {
  return (
    a.active === b.active
    && a.workspaceKey === b.workspaceKey
    && a.route === b.route
    && a.reportId === b.reportId
    && a.previousFocusedReportId === b.previousFocusedReportId
    && a.returnFocusTarget === b.returnFocusTarget
  );
}

/**
 * Create a single coherent Stage Fullscreen external store with referentially stable snapshots
 * suitable for React 19 `useSyncExternalStore`.
 */
export function createStageFullscreenStore(): StageFullscreenStore {
  let snapshot: StageFullscreenState = INACTIVE_STAGE_FULLSCREEN_STATE;
  const listeners = new Set<() => void>();
  const exitListeners = new Set<(result: StageFullscreenExitResult) => void>();

  const commit = (next: StageFullscreenState): boolean => {
    if (stageFullscreenStateEquals(snapshot, next)) return false;
    snapshot = Object.freeze(next);
    for (const listener of [...listeners]) {
      listener();
    }
    return true;
  };

  const exitWithSnapshot = (): StageFullscreenExitResult => {
    if (!snapshot.active) return NO_EXIT_RESULT;
    const prev = snapshot;
    commit(INACTIVE_STAGE_FULLSCREEN_STATE);
    const result: StageFullscreenExitResult = {
      exited: true,
      workspaceKey: prev.workspaceKey,
      reportId: prev.reportId,
      previousFocusedReportId: prev.previousFocusedReportId,
      returnFocusTarget: prev.returnFocusTarget,
    };
    for (const listener of [...exitListeners]) {
      listener(result);
    }
    return result;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onExit: (listener) => {
      exitListeners.add(listener);
      return () => {
        exitListeners.delete(listener);
      };
    },
    isActiveFor: (context) => isStageFullscreenActiveForContext(snapshot, context),
    enterStage: (workspaceId, reportId, options) => {
      const cleanReportId = typeof reportId === 'string' ? reportId.trim() : '';
      if (!cleanReportId) return false;
      const wsKey = stageWorkspaceKey(workspaceId);
      const alreadyActiveSameWs = snapshot.active && snapshot.workspaceKey === wsKey;
      const previousFocusedReportId = options && Object.prototype.hasOwnProperty.call(options, 'previousFocusedReportId')
        ? (options.previousFocusedReportId ?? null)
        : (alreadyActiveSameWs ? snapshot.previousFocusedReportId : null);
      const returnFocusTarget = options && Object.prototype.hasOwnProperty.call(options, 'returnFocusTarget')
        ? (options.returnFocusTarget ?? null)
        : (alreadyActiveSameWs ? snapshot.returnFocusTarget : null);

      commit({
        active: true,
        workspaceKey: wsKey,
        route: 'session',
        reportId: cleanReportId,
        previousFocusedReportId,
        returnFocusTarget,
      });
      return true;
    },
    exit: exitWithSnapshot,
    reconcileContext: (context) => {
      if (!snapshot.active) return NO_EXIT_RESULT;
      if (isStageFullscreenActiveForContext(snapshot, context)) return NO_EXIT_RESULT;
      return exitWithSnapshot();
    },
    reset: () => {
      commit(INACTIVE_STAGE_FULLSCREEN_STATE);
    },
  };
}

/** Single workbench-wide Stage Fullscreen truth shared across Session Mode and sidebar-bridge. */
export const defaultStageFullscreenStore: StageFullscreenStore = createStageFullscreenStore();

/**
 * Subscribe a React component to the Stage Fullscreen state machine.
 * Uses `getSnapshot` for both client and server snapshots so SSR renders live state deterministically.
 */
export function useStageFullscreen(
  store: StageFullscreenStore = defaultStageFullscreenStore,
): StageFullscreenState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * Resolve the target report card from a workspace slice, remember pre-entry `focusedReportId`,
 * focus the target card, and enter Stage Fullscreen.
 * Enforces the empty-stage guard: refuses to enter if no card exists and no explicit `reportId` was given.
 */
export function enterStageFullscreenForSlice(
  fullscreenStore: StageFullscreenStore,
  workspaceId: string | null,
  slice: WorkspaceStageSlice,
  options?: {
    reportId?: string | null;
    previousFocusedReportId?: string | null;
    returnFocusTarget?: StageFullscreenFocusTarget | null;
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
    nextFocusedId = selectPrimaryFullscreenCardId(visible);
  }
  if (!nextFocusedId) {
    return false;
  }
  const existing = fullscreenStore.getSnapshot();
  const wsKey = stageWorkspaceKey(workspaceId);
  const previousFocusedReportId = options && Object.prototype.hasOwnProperty.call(options, 'previousFocusedReportId')
    ? (options.previousFocusedReportId ?? null)
    : (existing.active && existing.workspaceKey === wsKey ? existing.previousFocusedReportId : validFocusedId);
  options?.focusReport?.(nextFocusedId);
  return fullscreenStore.enterStage(workspaceId, nextFocusedId, {
    previousFocusedReportId,
    ...(options && Object.prototype.hasOwnProperty.call(options, 'returnFocusTarget')
      ? { returnFocusTarget: options.returnFocusTarget ?? null }
      : {}),
  });
}

/**
 * Pure Escape-key handler for Stage Fullscreen (ADR-0039).
 * Ignores IME composition, modified shortcuts, open modal `<dialog open>` overlays
 * (via unified `hasOpenModalDialog`), and already-handled events; if focus sits inside
 * an open `<details>` filter popover, closes that disclosure first before exiting.
 */
export function handleStageFullscreenKeyDown(
  event: StageFullscreenKeyEventLike,
  onExit: () => void,
  options?: StageFullscreenKeyOptions,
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
