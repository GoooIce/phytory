/**
 * Thin production host/browser adapter wiring `createIsolatedPanelCoordinator`
 * to Phytory's live Zustand stores (`useWorkbench`, `useSessionStageStore`)
 * and `sendReportCardToCanvas` (ADR-0020 / ADR-0022 / ADR-0023).
 */
import { useWorkbench } from '../store.ts';
import {
  createIsolatedPanelCoordinator,
  defaultPresentationModeStore,
  type IsolatedPanelCoordinator,
  type IsolatedPanelHostAdapter,
  type PresentationModeStore,
} from './isolated-panel-coordinator.ts';
import { sendReportCardToCanvas } from './session-canvas-handoff.ts';
import {
  useSessionStageStore,
  type SessionStageStoreApi,
} from './session-stage-store.ts';

export interface CreateWorkbenchPanelCoordinatorOptions {
  workbenchStore?: typeof useWorkbench;
  stageStore?: SessionStageStoreApi;
  presentationStore?: PresentationModeStore;
}

export function createBrowserIsolatedPanelHostAdapter(
  options: CreateWorkbenchPanelCoordinatorOptions = {},
): IsolatedPanelHostAdapter {
  const workbenchStore = options.workbenchStore ?? useWorkbench;
  const stageStore = options.stageStore ?? useSessionStageStore;

  return {
    getWorkbenchContext: () => {
      const wb = workbenchStore.getState();
      return {
        route: wb.route,
        locale: wb.locale,
        theme: wb.theme,
        projectId: wb.projectId,
        sessionModeWorkspaceId: wb.sessionModeWorkspaceId,
        sessionModeSessionId: wb.sessionModeSessionId,
        phytoryWorkspaceId: wb.phytoryWorkspaceId,
      };
    },
    setRoute: (route) => {
      workbenchStore.getState().setRoute(route);
    },
    enterSessionMode: () => {
      workbenchStore.getState().enterSessionMode();
    },
    enterCanvasMode: () => {
      workbenchStore.getState().enterCanvasMode();
    },
    focusNode: (nodeId) => {
      workbenchStore.getState().focusNode(nodeId);
    },
    notify: (kind, text, notifyOptions) => {
      workbenchStore.getState().notify(kind, text, notifyOptions);
    },
    sendReportCardToCanvas: (card, handoffOptions) =>
      sendReportCardToCanvas(card, {
        ...handoffOptions,
        workbenchStore,
        stageStore,
      }),
    getStageSlice: (workspaceId) => stageStore.getState().getWorkspaceSlice(workspaceId),
    setSharedFilters: (workspaceId, patch, filterOptions) =>
      stageStore.getState().setSharedFilters(workspaceId, patch, filterOptions),
    setFocusedEntity: (workspaceId, entity, entityOptions) =>
      stageStore.getState().setFocusedEntity(workspaceId, entity, entityOptions),
    refreshSubscribedVisibleCards: (workspaceId, change, refreshOptions) =>
      stageStore.getState().refreshSubscribedVisibleCards(workspaceId, change, refreshOptions),
    citeReport: (workspaceId, chip) => {
      stageStore.getState().citeReport(workspaceId, chip);
    },
    setComposerPrefillDraft: (workspaceId, draft) => {
      stageStore.getState().setComposerPrefillDraft(workspaceId, draft);
    },
    recordFallbackNotice: (workspaceId, notice) =>
      stageStore.getState().recordFallbackNotice(workspaceId, notice),
    recordCanvasHandoff: (handoff) => {
      stageStore.getState().recordCanvasHandoff(handoff);
    },
    focusStageReport: (workspaceId, reportId) => {
      stageStore.getState().focusReport(workspaceId, reportId);
    },
    applyStageAction: (workspaceId, action) =>
      stageStore.getState().applyStageAction(workspaceId, action),
  };
}

/**
 * Create an `IsolatedPanelCoordinator` backed by the real workbench/stage stores
 * (or isolated per-test store instances).
 */
export function createWorkbenchPanelCoordinator(
  options: CreateWorkbenchPanelCoordinatorOptions = {},
): IsolatedPanelCoordinator {
  const presentationStore = options.presentationStore ?? defaultPresentationModeStore;
  return createIsolatedPanelCoordinator(
    createBrowserIsolatedPanelHostAdapter(options),
    presentationStore,
  );
}

/** Default production coordinator sharing `defaultPresentationModeStore`. */
export const workbenchPanelCoordinator: IsolatedPanelCoordinator = createWorkbenchPanelCoordinator({
  workbenchStore: useWorkbench,
  stageStore: useSessionStageStore,
  presentationStore: defaultPresentationModeStore,
});
