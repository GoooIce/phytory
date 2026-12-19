import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createStageFullscreenStore,
  enterStageFullscreenForSlice,
  handleStageFullscreenKeyDown,
  isStageFullscreenActiveForContext,
} from './stage-fullscreen-store.ts';
import { EMPTY_WORKSPACE_STAGE_SLICE, type WorkspaceStageSlice } from './session-stage/types.ts';

function makeSlice(cards: WorkspaceStageSlice['cards'], focusedReportId: string | null = null): WorkspaceStageSlice {
  return {
    ...EMPTY_WORKSPACE_STAGE_SLICE,
    cards,
    focusedReportId,
  };
}

function makeCard(id: string) {
  return {
    id,
    kind: 'artifact' as const,
    source: 'session_artifact' as const,
    title: `Card ${id}`,
    badge: '探索视图',
    status: 'ready' as const,
    pinned: false,
    stale: false,
  };
}

test('entering fullscreen from grid mode records null previousFocusedReportId and restores grid on exit', () => {
  const store = createStageFullscreenStore();
  let focusedHistory: Array<string | null> = [];
  const slice = makeSlice([makeCard('c1'), makeCard('c2')], null);

  const entered = enterStageFullscreenForSlice(store, 'ws-1', slice, {
    reportId: 'c2',
    focusReport: (reportId) => focusedHistory.push(reportId),
  });
  assert.equal(entered, true);
  assert.equal(isStageFullscreenActiveForContext(store.getSnapshot(), { route: 'session', workspaceId: 'ws-1' }), true);
  assert.equal(store.getSnapshot().reportId, 'c2');
  assert.equal(store.getSnapshot().previousFocusedReportId, null);
  assert.deepEqual(focusedHistory, ['c2']);

  const exited = store.exit();
  assert.equal(exited.exited, true);
  assert.equal(exited.workspaceKey, 'ws-1');
  assert.equal(exited.previousFocusedReportId, null);
  assert.equal(exited.reportId, 'c2');
  assert.equal(store.getSnapshot().active, false);
});

test('entering fullscreen from focused mode preserves previousFocusedReportId and restores focused view on exit', () => {
  const store = createStageFullscreenStore();
  const slice = makeSlice([makeCard('c1'), makeCard('c2')], 'c1');

  const entered = enterStageFullscreenForSlice(store, 'ws-1', slice, {
    reportId: 'c1',
  });
  assert.equal(entered, true);
  assert.equal(store.getSnapshot().previousFocusedReportId, 'c1');

  const exited = store.exit();
  assert.equal(exited.exited, true);
  assert.equal(exited.previousFocusedReportId, 'c1');
  assert.equal(exited.reportId, 'c1');
});

test('entering fullscreen refuses empty stage with no explicit reportId and reconciles on route/workspace change', () => {
  const store = createStageFullscreenStore();
  const empty = makeSlice([], null);
  assert.equal(enterStageFullscreenForSlice(store, 'ws-1', empty), false);

  const slice = makeSlice([makeCard('c1')], null);
  assert.equal(enterStageFullscreenForSlice(store, 'ws-1', slice, { reportId: 'c1' }), true);

  // Same context stays active
  assert.equal(store.reconcileContext({ route: 'session', workspaceId: 'ws-1' }).exited, false);
  // Switching workspace exits and reports exited state
  const wsChange = store.reconcileContext({ route: 'session', workspaceId: 'ws-2' });
  assert.equal(wsChange.exited, true);
  assert.equal(wsChange.workspaceKey, 'ws-1');
  assert.equal(wsChange.previousFocusedReportId, null);
  assert.equal(store.getSnapshot().active, false);

  // Re-enter and switch route to canvas
  assert.equal(enterStageFullscreenForSlice(store, 'ws-2', slice, { reportId: 'c1' }), true);
  const routeChange = store.reconcileContext({ route: 'canvas', workspaceId: 'ws-2' });
  assert.equal(routeChange.exited, true);
  assert.equal(routeChange.workspaceKey, 'ws-2');
  assert.equal(store.getSnapshot().active, false);
});

test('handleStageFullscreenKeyDown respects IME, modifiers, modal dialogs, and open <details>', () => {
  let exitCalls = 0;
  let prevented = false;
  const baseEvent = () => ({
    key: 'Escape',
    defaultPrevented: false,
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: null,
    preventDefault: () => { prevented = true; },
  });

  // Composing ignored
  assert.equal(handleStageFullscreenKeyDown({ ...baseEvent(), isComposing: true }, () => { exitCalls += 1; }), false);
  // Modified ignored
  assert.equal(handleStageFullscreenKeyDown({ ...baseEvent(), ctrlKey: true }, () => { exitCalls += 1; }), false);
  // Open modal blocks exit
  assert.equal(
    handleStageFullscreenKeyDown(baseEvent(), () => { exitCalls += 1; }, { checkOpenModalDialog: () => true }),
    false,
  );
  // Open <details> closes disclosure first
  const detailsNode = { tagName: 'DETAILS', open: true };
  assert.equal(
    handleStageFullscreenKeyDown(
      { ...baseEvent(), composedPath: () => [detailsNode] },
      () => { exitCalls += 1; },
      { checkOpenModalDialog: () => false },
    ),
    false,
  );
  assert.equal(detailsNode.open, false);
  assert.equal(exitCalls, 0);

  // Plain Escape exits fullscreen
  prevented = false;
  assert.equal(
    handleStageFullscreenKeyDown(baseEvent(), () => { exitCalls += 1; }, { checkOpenModalDialog: () => false }),
    true,
  );
  assert.equal(prevented, true);
  assert.equal(exitCalls, 1);
});
