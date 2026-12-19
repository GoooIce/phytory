import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// @ts-expect-error host ESM module without .d.mts declaration
import { initPhytoryWorkspace, isPhytoryInitialized, scanPhytoryTruth } from '../../dsh/phytory-store.mjs';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { createInMemoryMaterialsHost } from './materials/host.ts';
import {
  ensureWorkspacePhytoryInitialized,
  usePhytoryInitConfirmStore,
} from './phytory-init-gate.ts';
import { PhytoryInitConfirmDialog } from '../canvas/PhytoryInitConfirmDialog.tsx';
import { resetWorkbenchStore, useWorkbench } from '../store.ts';

async function realSnapshotFor(workspaceId: string, dir: string): Promise<PhytoryWorkspaceSnapshot> {
  const scanned = await scanPhytoryTruth(dir);
  return {
    schemaVersion: 1,
    workspaceId,
    workspacePath: dir,
    initialized: scanned.initialized,
    isGitRepo: false,
    gitHead: null,
    hasGlossary: false,
    hasAdrDir: false,
    scannedAt: new Date().toISOString(),
    workItems: scanned.workItems,
    artifacts: scanned.artifacts,
    parseErrors: scanned.parseErrors,
    leases: [],
    frontierIds: [],
    summary: {
      totalItems: scanned.workItems.length,
      byKind: { effort: 0, decision: 0, triage: 0, spec: 0, slice: 0, diagnostic: 0 },
      byState: {},
      openDecisions: 0,
      frontierCount: 0,
      activeLeases: 0,
      parseErrorCount: scanned.parseErrors.length,
    },
  } as unknown as PhytoryWorkspaceSnapshot;
}

async function realInitFor(workspaceId: string, dir: string): Promise<PhytoryWorkspaceSnapshot> {
  await initPhytoryWorkspace(dir);
  return realSnapshotFor(workspaceId, dir);
}

test('ensureWorkspacePhytoryInitialized proceeds immediately for already-initialized workspaces with zero prompts or init calls (#297)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-init-gate-ready-'));
  t.after(async () => {
    usePhytoryInitConfirmStore.getState().reset();
    resetWorkbenchStore();
    await rm(root, { recursive: true, force: true });
  });

  const wsDir = join(root, 'already-init-repo');
  await mkdir(wsDir, { recursive: true });
  const initialSnap = await realInitFor('ws-ready', wsDir);

  let initCalls = 0;
  let fetchCalls = 0;
  let adopted: Array<{ wsId: string; initialized: boolean }> = [];

  const host = createInMemoryMaterialsHost({
    workspaces: [{ workspaceId: 'ws-ready', title: 'already-init-repo', path: wsDir }],
  });

  // 1. Live probe detects `.phytory/` already initialized even when store cache is empty (e.g. Session Mode)
  useWorkbench.setState({ phytoryWorkspaceId: null, phytorySnapshot: null });
  const res1 = await ensureWorkspacePhytoryInitialized({
    workspaceId: 'ws-ready',
    action: 'save-view',
    host,
    fetchSnapshot: async (wsId) => {
      fetchCalls += 1;
      return realSnapshotFor(wsId, wsDir);
    },
    initWorkspace: async (wsId) => {
      initCalls += 1;
      return realInitFor(wsId, wsDir);
    },
    adoptSnapshot: (wsId, snap) => {
      adopted.push({ wsId, initialized: snap.initialized });
      useWorkbench.setState({ phytoryWorkspaceId: wsId, phytorySnapshot: snap });
    },
  });

  assert.equal(res1.ok, true);
  assert.equal(res1.status, 'already-initialized');
  assert.equal(fetchCalls, 1);
  assert.equal(initCalls, 0);
  assert.equal(usePhytoryInitConfirmStore.getState().pending, null);
  assert.deepEqual(adopted, [{ wsId: 'ws-ready', initialized: true }]);

  // 2. Cached initialized snapshot skips even the live fetch probe
  useWorkbench.setState({ phytoryWorkspaceId: 'ws-ready', phytorySnapshot: initialSnap });
  const res2 = await ensureWorkspacePhytoryInitialized({
    workspaceId: 'ws-ready',
    action: 'work-item',
    host,
    fetchSnapshot: async (wsId) => {
      fetchCalls += 1;
      return realSnapshotFor(wsId, wsDir);
    },
    initWorkspace: async (wsId) => {
      initCalls += 1;
      return realInitFor(wsId, wsDir);
    },
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.status, 'already-initialized');
  assert.equal(fetchCalls, 1);
  assert.equal(initCalls, 0);
});

test('ensureWorkspacePhytoryInitialized silently initializes dsh default-workspace on disk without prompting (#297)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-init-gate-default-'));
  t.after(async () => {
    usePhytoryInitConfirmStore.getState().reset();
    resetWorkbenchStore();
    await rm(root, { recursive: true, force: true });
  });

  const defaultDir = join(root, 'default-workspace');
  await mkdir(defaultDir, { recursive: true });
  assert.equal(isPhytoryInitialized(defaultDir), false);

  const host = createInMemoryMaterialsHost({
    workspaces: [{ workspaceId: 'ws-dsh-default', title: 'default-workspace', path: defaultDir }],
    defaultWorkspaceId: 'ws-dsh-default',
  });

  let initCalls = 0;
  let adoptedInitialized = false;
  useWorkbench.setState({ phytoryWorkspaceId: 'ws-dsh-default', phytorySnapshot: null });

  const res = await ensureWorkspacePhytoryInitialized({
    workspaceId: 'ws-dsh-default',
    action: 'save-view',
    host,
    fetchSnapshot: (wsId) => realSnapshotFor(wsId, defaultDir),
    initWorkspace: async (wsId) => {
      initCalls += 1;
      return realInitFor(wsId, defaultDir);
    },
    adoptSnapshot: (_wsId, snap) => {
      adoptedInitialized = snap.initialized;
      useWorkbench.setState({ phytorySnapshot: snap });
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'initialized-silently');
  assert.equal(initCalls, 1);
  assert.equal(usePhytoryInitConfirmStore.getState().pending, null, 'default-workspace must never prompt');
  assert.equal(isPhytoryInitialized(defaultDir), true);
  assert.equal(adoptedInitialized, true);
});

test('ensureWorkspacePhytoryInitialized prompts lightweight native <dialog> for uninitialized external directory: cancel writes zero files, confirm initializes .phytory/ once (#297)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-init-gate-external-'));
  t.after(async () => {
    usePhytoryInitConfirmStore.getState().reset();
    resetWorkbenchStore();
    await rm(root, { recursive: true, force: true });
  });

  const extDir = join(root, 'my-git-project');
  await mkdir(extDir, { recursive: true });
  await writeFile(join(extDir, 'README.md'), '# External Project\n', 'utf8');

  const host = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-default', title: 'default-workspace', path: join(root, 'default-workspace') },
      { workspaceId: 'ws-ext', title: 'my-git-project', path: extDir },
    ],
    defaultWorkspaceId: 'ws-default',
  });

  let initCalls = 0;
  let adoptedCount = 0;
  useWorkbench.setState({ locale: 'zh', phytoryWorkspaceId: 'ws-ext', phytorySnapshot: null });

  // 1. Cancel path: opens lightweight confirmation naming target directory; cancel aborts cleanly with ZERO disk writes
  const cancelPromise = ensureWorkspacePhytoryInitialized({
    workspaceId: 'ws-ext',
    action: 'save-view',
    host,
    fetchSnapshot: (wsId) => realSnapshotFor(wsId, extDir),
    initWorkspace: async (wsId) => {
      initCalls += 1;
      return realInitFor(wsId, extDir);
    },
    adoptSnapshot: (_wsId, snap) => {
      adoptedCount += 1;
      useWorkbench.setState({ phytorySnapshot: snap });
    },
  });

  // Wait one microtask for fetchSnapshot to resolve and open the confirmation dialog
  await new Promise((resolve) => setTimeout(resolve, 10));
  const pendingCancel = usePhytoryInitConfirmStore.getState().pending;
  assert.ok(pendingCancel, 'Uninitialized external directory must open lightweight confirmation');
  assert.equal(pendingCancel.workspaceId, 'ws-ext');
  assert.equal(pendingCancel.workspacePath, extDir);
  assert.equal(pendingCancel.action, 'save-view');

  // Verify bilingual native <dialog> rendering includes target directory path and actions
  const zhHtml = renderToStaticMarkup(React.createElement(PhytoryInitConfirmDialog, { locale: 'zh' }));
  assert.match(zhHtml, /<dialog[^>]*data-phytory-init-confirm-dialog=""/);
  assert.ok(zhHtml.includes(extDir), 'Confirmation dialog must display target directory path');
  assert.match(zhHtml, /\.phytory\//);
  assert.match(zhHtml, /data-phytory-init-cancel=""/);
  assert.match(zhHtml, /data-phytory-init-confirm=""/);

  const enHtml = renderToStaticMarkup(React.createElement(PhytoryInitConfirmDialog, { locale: 'en' }));
  assert.ok(enHtml.includes(extDir));
  assert.match(enHtml, /Initialize &amp; Continue|Initialize/);

  usePhytoryInitConfirmStore.getState().cancelPending();
  const cancelRes = await cancelPromise;
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.status, 'cancelled');
  assert.equal(initCalls, 0);
  assert.equal(adoptedCount, 0);
  assert.equal(usePhytoryInitConfirmStore.getState().pending, null);
  assert.deepEqual(
    await readdir(extDir),
    ['README.md'],
    'Canceling external directory confirmation must write zero files and create no .phytory/',
  );

  // 2. Confirm path: initializes .phytory/, adopts snapshot, and returns initialized-confirmed
  const confirmPromise = ensureWorkspacePhytoryInitialized({
    workspaceId: 'ws-ext',
    action: 'import-copy',
    host,
    fetchSnapshot: (wsId) => realSnapshotFor(wsId, extDir),
    initWorkspace: async (wsId) => {
      initCalls += 1;
      return realInitFor(wsId, extDir);
    },
    adoptSnapshot: (_wsId, snap) => {
      adoptedCount += 1;
      useWorkbench.setState({ phytorySnapshot: snap });
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(usePhytoryInitConfirmStore.getState().pending);
  await usePhytoryInitConfirmStore.getState().confirmPending();
  const confirmRes = await confirmPromise;

  assert.equal(confirmRes.ok, true);
  assert.equal(confirmRes.status, 'initialized-confirmed');
  assert.equal(initCalls, 1);
  assert.equal(adoptedCount, 1);
  assert.equal(isPhytoryInitialized(extDir), true);
  assert.equal(usePhytoryInitConfirmStore.getState().pending, null);

  // 3. Subsequent persistence action on same directory proceeds immediately with zero prompts
  const repeatRes = await ensureWorkspacePhytoryInitialized({
    workspaceId: 'ws-ext',
    action: 'to-spec',
    host,
    fetchSnapshot: (wsId) => realSnapshotFor(wsId, extDir),
    initWorkspace: async (wsId) => {
      initCalls += 1;
      return realInitFor(wsId, extDir);
    },
  });
  assert.equal(repeatRes.ok, true);
  assert.equal(repeatRes.status, 'already-initialized');
  assert.equal(initCalls, 1);
  assert.equal(usePhytoryInitConfirmStore.getState().pending, null);
});

test('explicit persistence actions (import copy, source excerpt, work-item writeback, and sandbox micro-app Save View button) honor the unified on-demand .phytory/ gate (#297)', async (t) => {
  const { importBatchToCanvas } = await import('./materials/import-batch.ts');
  const { persistSourceExcerptWithPhytoryGate } = await import('./research-excerpt.ts');
  const { createWorkItemCanvasWritebackController } = await import('./phytory-writeback.ts');
  const { createProjectionRefreshAuthority, executeGraphTransaction } = await import('./canvas-graph-transaction.ts');
  const { emptyHistory } = await import('./history.ts');
  const { GenerativeArtifactSurface } = await import('../components/generative/GenerativeArtifactSurface.tsx');
  const { ReportFocusedView } = await import('../session/ReportFocusedView.tsx');
  const { buildReportStageCardFromArtifact } = await import('../../../packages/workbench-protocols/src/generative-artifact-contract.mjs');

  const root = await mkdtemp(join(tmpdir(), 'phytory-init-actions-'));
  t.after(async () => {
    usePhytoryInitConfirmStore.getState().reset();
    resetWorkbenchStore();
    await rm(root, { recursive: true, force: true });
  });

  const extDir = join(root, 'external-lab-repo');
  await mkdir(extDir, { recursive: true });
  await writeFile(join(extDir, 'notes.md'), '# Lab notes\n', 'utf8');

  const host = createInMemoryMaterialsHost({
    workspaces: [{ workspaceId: 'ws-ext-act', title: 'external-lab-repo', path: extDir }],
  });

  // Setup writable canvas project in store for import-batch & excerpt tests
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-act-297',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-ext-act',
    phytorySnapshot: null,
    nodes: [],
    edges: [],
    history: emptyHistory(),
  });

  // 1. External copy import: cancel aborts with zero host import calls & zero .phytory/ writes
  const extFile = new File(['sample,value\nA,1\n'], 'external-cohort.csv', { type: 'text/csv' });
  const cancelledImport = await importBatchToCanvas([extFile], 'proj-act-297', { x: 80, y: 80 }, {
    workspaceId: 'ws-ext-act',
    host,
    ensurePhytoryInitialized: (wsId) => ensureWorkspacePhytoryInitialized({
      workspaceId: wsId,
      action: 'import-copy',
      host,
      fetchSnapshot: (id) => realSnapshotFor(id, extDir),
      initWorkspace: (id) => realInitFor(id, extDir),
      requestConfirmation: async () => false,
    }),
  });
  assert.equal(cancelledImport.cancelled, true);
  assert.equal(cancelledImport.count, 0);
  assert.equal(host.calls.importExternalFile, 0);
  assert.deepEqual(await readdir(extDir), ['notes.md']);

  // 2. Source Excerpt persistence: cancel aborts with zero persistExcerpt calls & zero .phytory/ writes
  let excerptPersistCalls = 0;
  const cancelledExcerpt = await persistSourceExcerptWithPhytoryGate(
    'proj-act-297',
    'ws-ext-act',
    {
      excerptId: 'exc-1',
      projectId: 'proj-act-297',
      sourceNodeId: 'src-1',
      kind: 'text',
      content: 'Important finding',
      provenance: { kind: 'md-text', sourceNodeId: 'src-1' },
      createdAt: new Date().toISOString(),
    },
    {
      ensurePhytoryInitialized: (wsId) => ensureWorkspacePhytoryInitialized({
        workspaceId: wsId,
        action: 'source-excerpt',
        host,
        fetchSnapshot: (id) => realSnapshotFor(id, extDir),
        initWorkspace: (id) => realInitFor(id, extDir),
        requestConfirmation: async () => false,
      }),
      persistExcerpt: async () => {
        excerptPersistCalls += 1;
        return { ok: true, relativePath: '.phytory/runtime/excerpts/exc-1.md' };
      },
    },
  );
  assert.equal(cancelledExcerpt.status, 'cancelled');
  assert.equal(excerptPersistCalls, 0);
  assert.deepEqual(await readdir(extDir), ['notes.md']);

  // Confirm Source Excerpt initializes .phytory/ on disk and persists excerpt
  const confirmedExcerpt = await persistSourceExcerptWithPhytoryGate(
    'proj-act-297',
    'ws-ext-act',
    {
      excerptId: 'exc-2',
      projectId: 'proj-act-297',
      sourceNodeId: 'src-1',
      kind: 'text',
      content: 'Confirmed finding',
      provenance: { kind: 'md-text', sourceNodeId: 'src-1' },
      createdAt: new Date().toISOString(),
    },
    {
      ensurePhytoryInitialized: (wsId) => ensureWorkspacePhytoryInitialized({
        workspaceId: wsId,
        action: 'source-excerpt',
        host,
        fetchSnapshot: (id) => realSnapshotFor(id, extDir),
        initWorkspace: (id) => realInitFor(id, extDir),
        adoptSnapshot: (_id, snap) => useWorkbench.setState({ phytorySnapshot: snap }),
        requestConfirmation: async () => true,
      }),
      persistExcerpt: async () => {
        excerptPersistCalls += 1;
        return { ok: true, relativePath: '.phytory/runtime/excerpts/exc-2.md' };
      },
    },
  );
  assert.equal(confirmedExcerpt.status, 'persisted');
  assert.equal(excerptPersistCalls, 1);
  assert.equal(isPhytoryInitialized(extDir), true);

  // 3. Work-item writeback controller gates uninitialized concrete workspace through ensurePhytoryInitialized
  const uninitDir2 = join(root, 'external-work-repo');
  await mkdir(uninitDir2, { recursive: true });
  const projectionAuthority = createProjectionRefreshAuthority();
  let wbState!: import('./phytory-writeback.ts').WorkItemWritebackStoreSlice;
  wbState = {
    ready: true,
    source: 'project',
    projectId: 'proj-wb-297',
    readOnly: false,
    projectRecovery: null,
    switchingProject: false,
    recordPresentation: false,
    phytoryWorkspaceId: 'ws-ext-work',
    bindingEpoch: 1,
    phytorySnapshot: null,
    hiddenWorkItemIds: [],
    workItemConflicts: {},
    nodes: [],
    edges: [],
    selectedIds: [],
    selectedId: null,
    selectedEdgeId: null,
    history: emptyHistory(),
    dirty: false,
    revision: 0,
    fitRequest: 0,
    menu: null,
    sourceReader: null,
    sourceReaderMemory: {},
    relocateSourceNodeId: null,
    deleteBoundaryConfirm: null,
    focusRequest: null,
    focusHandledNonce: 0,
    workItemDeleteConfirm: null,
    promotionPrompt: null,
    triageCreatePromptOpen: false,
    notify: () => {},
    focusNode: () => {},
    openWorkspaceInitPrompt: () => {
      throw new Error('concrete workspace must not open heavy workspaceInitPrompt');
    },
    transactGraph: (intent, expect, recipe) =>
      executeGraphTransaction({
        intent,
        expect,
        recipe,
        getState: () => wbState,
        applyPatch: (patch) => { wbState = { ...wbState, ...patch }; },
        projectionAuthority,
        computeLineageEdges: () => [],
      }),
  };

  let allowInit = false;
  const wbController = createWorkItemCanvasWritebackController({
    getState: () => wbState,
    setState: (patch) => { wbState = { ...wbState, ...patch }; },
    getCoordinator: () => ({
      runWorkItemWrite: async () => ({ ok: false, conflict: false, error: 'unused' }),
      clearContentConflict: () => {},
      adoptWorkItemSnapshot: (_wsId, snap) => {
        wbState = { ...wbState, phytorySnapshot: snap };
        return { ok: true, changed: true, value: undefined };
      },
      getContentConflictRetryHandler: () => undefined,
      isBindingCurrent: () => true,
    }),
    removeNodes: () => ({}),
    nextFocusNonce: () => 1,
    ensurePhytoryInitialized: async ({ workspaceId, action }) => ensureWorkspacePhytoryInitialized({
      workspaceId,
      action,
      host: createInMemoryMaterialsHost({
        workspaces: [{ workspaceId: 'ws-ext-work', title: 'external-work-repo', path: uninitDir2 }],
      }),
      getCachedSnapshot: () => wbState.phytorySnapshot,
      fetchSnapshot: (id) => realSnapshotFor(id, uninitDir2),
      initWorkspace: (id) => realInitFor(id, uninitDir2),
      adoptSnapshot: (_id, snap) => { wbState = { ...wbState, phytorySnapshot: snap }; },
      requestConfirmation: async () => allowInit,
    }),
  });

  // Cancel -> triage prompt stays closed, zero .phytory/ created
  wbController.openTriageCreatePrompt();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(wbState.triageCreatePromptOpen, false);
  assert.equal(isPhytoryInitialized(uninitDir2), false);

  // Confirm -> .phytory/ initialized on disk and triage prompt opens
  allowInit = true;
  wbController.openTriageCreatePrompt();
  for (let i = 0; i < 50 && !wbState.triageCreatePromptOpen; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(wbState.triageCreatePromptOpen, true);
  assert.equal(isPhytoryInitialized(uninitDir2), true);

  // 4. Route B micro-app in __session__ sandbox enables "Save to Workspace Views" on concrete workspaces
  // and disables it only on truly ungrouped legacy sessions (workspaceId: null)
  const concreteSandboxSurfaceHtml = renderToStaticMarkup(
    React.createElement(GenerativeArtifactSurface, {
      scopeId: '__session__:sess-ext-297',
      workspaceId: 'ws-ext-act',
      sessionId: 'sess-ext-297',
      artifactId: 'phase-lab',
      title: '相空间微应用',
      locale: 'zh',
    }),
  );
  assert.match(concreteSandboxSurfaceHtml, /data-artifact-save-view="phase-lab"/);
  assert.doesNotMatch(concreteSandboxSurfaceHtml, /data-artifact-save-view="phase-lab"[^>]*disabled/);

  const ungroupedSandboxSurfaceHtml = renderToStaticMarkup(
    React.createElement(GenerativeArtifactSurface, {
      scopeId: '__session__:sess-ungrouped-297',
      workspaceId: null,
      sessionId: 'sess-ungrouped-297',
      artifactId: 'phase-lab',
      title: '相空间微应用',
      locale: 'zh',
    }),
  );
  assert.match(ungroupedSandboxSurfaceHtml, /data-artifact-save-view="phase-lab"[^>]*disabled/);

  const sandboxCard = buildReportStageCardFromArtifact({
    scopeId: '__session__:sess-ext-297',
    workspaceId: 'ws-ext-act',
    sessionId: 'sess-ext-297',
    artifactId: 'phase-lab',
    viewId: 'artifact-phase-lab',
    title: '相空间微应用',
    entry: 'index.html',
    revision: 1,
  })!;
  const focusedConcreteHtml = renderToStaticMarkup(
    React.createElement(ReportFocusedView, {
      card: sandboxCard,
      pinned: false,
      cited: false,
      activeFilters: {},
      selectedRows: [],
      workspaceId: 'ws-ext-act',
      locale: 'zh',
      onBack: () => {},
      onTogglePin: () => {},
      onCite: () => {},
      onOpenAudienceExport: () => {},
      onSendToCanvas: () => {},
      onRefresh: () => {},
      onToggleRow: () => {},
      onClearRows: () => {},
    }),
  );
  assert.match(focusedConcreteHtml, /data-artifact-save-view="phase-lab"/);
  assert.doesNotMatch(focusedConcreteHtml, /data-artifact-save-view="phase-lab"[^>]*disabled/);
});
