import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useWorkbench } from '../store.ts';
import {
  addBranchReference,
  hasAncestorContext,
  openBranchDraft,
  openFanInDraft,
  openThoughtDraft,
  removeBranchReference,
  setDraftContextPassMode,
  wireReferenceToFollowUp,
} from './canvas-draft-store.ts';
import { inspectCanvasDraft } from './canvas-drafts.ts';
import {
  executeDraftSubmitWithGates,
  getSessionCarryBlock,
  resolveTurnSessionStrategy,
  sendDshTurn,
  SessionCarryBlockedError,
  stopCanvasTurnForDeletion,
} from './canvas-turn/index.ts';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { emptyHistory } from './history.ts';
import {
  collectWiredReferenceNodeIds,
  inspectReferenceSourcesForSubmission,
} from './materials/reference-submission-gate.ts';
import {
  decodeGraph,
  encodeGraph,
  resolveEdgeContextPassMode,
  type WorkbenchEdge,
} from './model.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

function seedDualTrackGraph() {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'parent',
        position: { x: 100, y: 100 },
        data: {
          kind: 'thought',
          question: '父节点主线问题\n这是第二行补充细节',
          response: '父节点最终结论：支持假说 H1。',
          dshSessionId: 'sess-parent-1',
          dshPreset: 'standard',
          dshTurnSeq: 12,
        },
      },
      {
        id: 'other',
        position: { x: 100, y: 340 },
        data: {
          kind: 'thought',
          question: '另一分支对照问题',
          response: '另一分支最终结论：支持假说 H2。',
          dshSessionId: 'sess-other-1',
          dshPreset: 'standard',
          dshTurnSeq: 8,
        },
      },
      {
        id: 'doc-1',
        position: { x: 100, y: 560 },
        data: {
          kind: 'file',
          question: 'protocol.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/protocol.md',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'markdown', title: 'protocol.md', size: 1024 },
        },
      },
    ],
    edges: [],
  })!;

  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-110',
    projectName: 'Ticket 110 双轨测试',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-110',
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
    dirty: false,
  });
}

beforeEach(() => {
  seedDualTrackGraph();
});

test('Slice 1A: edge & draft contextPassMode persists losslessly across decodeGraph/encodeGraph and infers legacy graphs cleanly', () => {
  const raw = {
    version: 1,
    state: {
      nodes: [
        { id: 't1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Q1', response: 'A1' } },
        { id: 't2', position: { x: 300, y: 0 }, data: { kind: 'thought', question: 'Q2', response: 'A2' } },
        { id: 't3', position: { x: 300, y: 200 }, data: { kind: 'thought', question: 'Q3', response: 'A3' } },
        { id: 't4', position: { x: 600, y: 100 }, data: { kind: 'thought', question: 'Q4', response: 'A4' } },
        { id: 'f1', position: { x: 0, y: 200 }, data: { kind: 'file', question: 'data.csv' } },
      ],
      edges: [
        // Explicit dual-track modes
        { id: 'e-explicit-carry', source: 't1', target: 't2', data: { contextPassMode: 'session-carry' } },
        { id: 'e-explicit-cite', source: 't1', target: 't3', data: { contextPassMode: 'output-citation' } },
        // Legacy edges without contextPassMode:
        // 1) legacy fan-in into t4 (two structural thought parents -> output-citation)
        { id: 'e-legacy-fanin-a', source: 't2', target: 't4', data: { contextOrder: 0 } },
        { id: 'e-legacy-fanin-b', source: 't3', target: 't4', data: { contextOrder: 1 } },
        // 2) legacy material reference edge -> output-citation
        { id: 'e-legacy-file', source: 'f1', target: 't2', data: {} },
        // 3) legacy cross-link edge -> output-citation
        { id: 'e-legacy-cross', source: 't2', target: 't3', data: { isCrossLink: true } },
        // 4) non-context watch edge -> null
        { id: 'e-watch', source: 't1', target: 't4', data: { isWatch: true } },
      ],
    },
  };

  const decoded = decodeGraph(raw)!;
  assert.equal(decoded.edges[0].data.contextPassMode, 'session-carry');
  assert.equal(decoded.edges[1].data.contextPassMode, 'output-citation');
  assert.equal(decoded.edges[2].data.contextPassMode, undefined);

  assert.equal(resolveEdgeContextPassMode(decoded.edges[0], decoded.nodes, decoded.edges), 'session-carry');
  assert.equal(resolveEdgeContextPassMode(decoded.edges[1], decoded.nodes, decoded.edges), 'output-citation');
  assert.equal(resolveEdgeContextPassMode(decoded.edges[2], decoded.nodes, decoded.edges), 'output-citation');
  assert.equal(resolveEdgeContextPassMode(decoded.edges[3], decoded.nodes, decoded.edges), 'output-citation');
  assert.equal(resolveEdgeContextPassMode(decoded.edges[4], decoded.nodes, decoded.edges), 'output-citation');
  assert.equal(resolveEdgeContextPassMode(decoded.edges[5], decoded.nodes, decoded.edges), 'output-citation');
  assert.equal(resolveEdgeContextPassMode(decoded.edges[6], decoded.nodes, decoded.edges), null);

  // Legacy single-parent structural thought edge (no contextPassMode) infers 'session-carry'
  const legacySingle = decodeGraph({
    nodes: [
      { id: 'a', data: { kind: 'thought', question: 'QA', response: 'AA' } },
      { id: 'b', data: { kind: 'thought', question: 'QB', response: 'AB' } },
    ],
    edges: [{ id: 'e-ab', source: 'a', target: 'b', data: {} }],
  })!;
  assert.equal(resolveEdgeContextPassMode(legacySingle.edges[0], legacySingle.nodes, legacySingle.edges), 'session-carry');

  // Round-trip encodeGraph -> decodeGraph preserves toggled contextPassMode (never sticks to stale raw)
  const toggledEdges: WorkbenchEdge[] = decoded.edges.map(edge =>
    edge.id === 'e-explicit-carry'
      ? { ...edge, data: { ...edge.data, contextPassMode: 'output-citation' } }
      : edge,
  );
  const redecoded = decodeGraph(encodeGraph({ nodes: decoded.nodes, edges: toggledEdges }, decoded))!;
  assert.equal(
    redecoded.edges.find(e => e.id === 'e-explicit-carry')?.data.contextPassMode,
    'output-citation',
  );
  assert.equal(
    redecoded.edges.find(e => e.id === 'e-explicit-cite')?.data.contextPassMode,
    'output-citation',
  );
});

test('Slice 1A: single-parent follow-up defaults to session-carry, toggles cleanly with parent edge, while fan-in & cross-branch default to output-citation', () => {
  // 1) Single-parent thought follow-up defaults to session-carry
  const branchId = openBranchDraft('parent', { initialGoal: '深入追问父会话细节' });
  let state = useWorkbench.getState();
  let draft = state.nodes.find(n => n.id === branchId)!.data.questionDraft!;
  assert.equal(draft.contextPassMode, 'session-carry');
  assert.equal(draft.branchParentNodeId, 'parent');
  const parentEdge = state.edges.find(e => e.source === 'parent' && e.target === branchId)!;
  assert.equal(parentEdge.data.contextPassMode, 'session-carry');

  // Attaching an extra Reference Source & cross-node Output Citation preserves session-carry on parent edge
  // while marking newly attached edges as output-citation
  addBranchReference(branchId, 'doc-1');
  addBranchReference(branchId, 'other');
  state = useWorkbench.getState();
  draft = state.nodes.find(n => n.id === branchId)!.data.questionDraft!;
  assert.equal(draft.contextPassMode, 'session-carry');
  assert.equal(draft.branchParentNodeId, 'parent');
  assert.equal(state.edges.find(e => e.source === 'parent' && e.target === branchId)?.data.contextPassMode, 'session-carry');
  assert.equal(state.edges.find(e => e.source === 'doc-1' && e.target === branchId)?.data.contextPassMode, 'output-citation');
  assert.equal(state.edges.find(e => e.source === 'other' && e.target === branchId)?.data.contextPassMode, 'output-citation');
  assert.deepEqual(
    inspectCanvasDraft(draft, { projectId: 'p-110', requestId: branchId, nodes: state.nodes, edges: state.edges }).reconciliation,
    [],
  );

  // Toggling single-parent draft to output-citation updates both draft & parent edge and round-trips losslessly
  setDraftContextPassMode(branchId, 'output-citation');
  state = useWorkbench.getState();
  draft = state.nodes.find(n => n.id === branchId)!.data.questionDraft!;
  assert.equal(draft.contextPassMode, 'output-citation');
  assert.equal(state.edges.find(e => e.source === 'parent' && e.target === branchId)?.data.contextPassMode, 'output-citation');
  assert.deepEqual(
    inspectCanvasDraft(draft, { projectId: 'p-110', requestId: branchId, nodes: state.nodes, edges: state.edges }).reconciliation,
    [],
  );

  const encoded = decodeGraph({ state: { nodes: state.nodes, edges: state.edges } })!;
  const roundTripped = decodeGraph(encodeGraph(encoded, encoded))!;
  assert.equal(roundTripped.nodes.find(n => n.id === branchId)?.data.questionDraft?.contextPassMode, 'output-citation');
  assert.equal(roundTripped.edges.find(e => e.source === 'parent' && e.target === branchId)?.data.contextPassMode, 'output-citation');

  // Toggle back to session-carry
  setDraftContextPassMode(branchId, 'session-carry');
  state = useWorkbench.getState();
  assert.equal(state.nodes.find(n => n.id === branchId)?.data.questionDraft?.contextPassMode, 'session-carry');
  assert.equal(state.edges.find(e => e.source === 'parent' && e.target === branchId)?.data.contextPassMode, 'session-carry');
  assert.equal(state.edges.find(e => e.source === 'other' && e.target === branchId)?.data.contextPassMode, 'output-citation');

  // 2) Material-parent follow-up defaults to output-citation
  const fromDocId = openBranchDraft('doc-1', { initialGoal: '总结文档' });
  state = useWorkbench.getState();
  assert.equal(state.nodes.find(n => n.id === fromDocId)?.data.questionDraft?.contextPassMode, 'output-citation');
  assert.equal(state.edges.find(e => e.source === 'doc-1' && e.target === fromDocId)?.data.contextPassMode, 'output-citation');

  // 3) Multi-select fan-in defaults to output-citation on draft and all edges
  const fanInId = openFanInDraft(['parent', 'other'], { initialGoal: '对照两分支假说' });
  state = useWorkbench.getState();
  assert.equal(state.nodes.find(n => n.id === fanInId)?.data.questionDraft?.contextPassMode, 'output-citation');
  assert.equal(state.edges.find(e => e.source === 'parent' && e.target === fanInId)?.data.contextPassMode, 'output-citation');
  assert.equal(state.edges.find(e => e.source === 'other' && e.target === fanInId)?.data.contextPassMode, 'output-citation');

  // 4) Independent thought draft receiving cross-branch wire defaults to output-citation
  const rootThoughtId = openThoughtDraft({ initialText: '独立冷眼复核' });
  addBranchReference(rootThoughtId, 'parent');
  state = useWorkbench.getState();
  assert.equal(state.nodes.find(n => n.id === rootThoughtId)?.data.questionDraft?.contextPassMode, 'output-citation');
  assert.equal(state.edges.find(e => e.source === 'parent' && e.target === rootThoughtId)?.data.contextPassMode, 'output-citation');
});

test('Slice 1B: pre-submit Reference Source gate stops walking upward at output-citation boundaries while still blocking directly wired missing/unbound sources', () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'missing-ancestor-file',
        data: {
          kind: 'file',
          question: 'gone.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'papers/gone.pdf',
          workspacePathStatus: 'missing',
        },
      },
      {
        id: 'unbound-ancestor-file',
        data: {
          kind: 'file',
          question: 'local-only.pdf',
          sourceOrigin: 'local-preview',
          workspacePathStatus: 'unmatched',
        },
      },
      { id: 'ancestor', data: { kind: 'thought', question: '远端祖先', response: '远端祖先结论' } },
      { id: 'mid', data: { kind: 'thought', question: '中间节点', response: '中间节点结论' } },
      { id: 'draft-cite', data: { kind: 'thought', question: '仅引输出草稿' } },
      { id: 'draft-carry-after-cut', data: { kind: 'thought', question: '截断后续聊草稿' } },
      { id: 'draft-direct-missing', data: { kind: 'thought', question: '直接挂载失效资料草稿' } },
    ],
    edges: [
      { id: 'e-f1', source: 'missing-ancestor-file', target: 'ancestor', data: { isCrossLink: true, contextPassMode: 'output-citation' } },
      { id: 'e-f2', source: 'unbound-ancestor-file', target: 'ancestor', data: { isCrossLink: true, contextPassMode: 'output-citation' } },
      { id: 'e-a-m', source: 'ancestor', target: 'mid', data: { contextPassMode: 'output-citation' } },
      { id: 'e-m-cite', source: 'mid', target: 'draft-cite', data: { contextPassMode: 'output-citation' } },
      { id: 'e-m-carry', source: 'mid', target: 'draft-carry-after-cut', data: { contextPassMode: 'session-carry' } },
      { id: 'e-direct-miss', source: 'missing-ancestor-file', target: 'draft-direct-missing', data: { contextPassMode: 'output-citation' } },
    ],
  })!;

  // 1) Draft connected to mid via output-citation must NOT traverse into ancestor or ancestor's missing/unbound files
  const wiredForCite = collectWiredReferenceNodeIds(graph.nodes, ['mid'], graph.edges, 'draft-cite');
  assert.deepEqual(wiredForCite, ['mid']);
  const citeReport = inspectReferenceSourcesForSubmission(graph.nodes, ['mid'], {
    edges: graph.edges,
    requestId: 'draft-cite',
    workspaceId: 'ws-110',
  });
  assert.equal(citeReport.hasBlocking, false);

  // 2) Draft connected to mid via session-carry stops at ancestor -> mid output-citation boundary (no false positive!)
  const wiredForCarryAfterCut = collectWiredReferenceNodeIds(graph.nodes, ['mid'], graph.edges, 'draft-carry-after-cut');
  assert.deepEqual(wiredForCarryAfterCut, ['mid']);
  const carryAfterCutReport = inspectReferenceSourcesForSubmission(graph.nodes, ['mid'], {
    edges: graph.edges,
    requestId: 'draft-carry-after-cut',
    workspaceId: 'ws-110',
  });
  assert.equal(carryAfterCutReport.hasBlocking, false);

  // 3) Directly wired missing file still triggers fail-closed gate
  const directReport = inspectReferenceSourcesForSubmission(graph.nodes, ['missing-ancestor-file'], {
    edges: graph.edges,
    requestId: 'draft-direct-missing',
    workspaceId: 'ws-110',
  });
  assert.equal(directReport.hasBlocking, true);
  assert.equal(directReport.blocking[0]?.nodeId, 'missing-ancestor-file');
  assert.equal(directReport.blocking[0]?.reason, 'missing');
});

test('Slice 1B: hasAncestorContext & wireReferenceToFollowUp stop at output-citation boundaries so earlier ancestors can be explicitly re-wired', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'root', data: { kind: 'thought', question: '最早祖先', response: '最早祖先回答' } },
      { id: 'mid', data: { kind: 'thought', question: '中间节点', response: '中间节点回答' } },
      { id: 'leaf', data: { kind: 'thought', question: '截断后的下游节点', response: '下游回答', dshSessionId: 'sess-leaf' } },
    ],
    edges: [
      { id: 'e-r-m', source: 'root', target: 'mid', data: { contextPassMode: 'session-carry' } },
      { id: 'e-m-l', source: 'mid', target: 'leaf', data: { contextPassMode: 'output-citation' } },
    ],
  })!;
  useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges });

  // Along uninterrupted session-carry (root -> mid), root is already carried -> duplicate
  assert.equal(hasAncestorContext('root', 'mid', graph.nodes, graph.edges), true);
  assert.deepEqual(wireReferenceToFollowUp('mid', 'root'), { status: 'duplicate' });

  // Across an output-citation cut (mid -> leaf), root is NOT carried -> can be explicitly wired to leaf's follow-up!
  assert.equal(hasAncestorContext('root', 'leaf', graph.nodes, graph.edges), false);
  const rewired = wireReferenceToFollowUp('leaf', 'root');
  assert.equal(rewired.status, 'attached');
  assert.ok(rewired.draftId);
  const createdDraft = useWorkbench.getState().nodes.find(n => n.id === rewired.draftId)!.data.questionDraft!;
  assert.deepEqual(createdDraft.sourceNodeIds, ['leaf', 'root']);
  assert.equal(createdDraft.contextPassMode, 'session-carry');
  assert.equal(
    useWorkbench.getState().edges.find(e => e.source === 'root' && e.target === rewired.draftId)?.data.contextPassMode,
    'output-citation',
  );
});

test('Slice 1C: resolveTurnSessionStrategy supports incremental extra sources, ignores output-citation siblings, and blocks explicitly without silent degradation', () => {
  // 1) First single-parent follow-up with extra Reference Source + cross-node Output Citation -> continue with extraSourceIds!
  const branchId = openBranchDraft('parent', { initialGoal: '结合资料与另一分支继续深入' });
  addBranchReference(branchId, 'doc-1');
  addBranchReference(branchId, 'other');

  // Add a sibling that ONLY used output-citation (already completed with its own session)
  const cur = useWorkbench.getState();
  const citedSibling = decodeGraph({
    nodes: [{
      id: 'sibling-cited',
      data: {
        kind: 'thought',
        question: '冷眼复核',
        response: '复核完成',
        dshSessionId: 'sess-sibling-cited',
        dshPreset: 'standard',
        dshTurnState: 'completed',
      },
    }],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState({
    nodes: [...cur.nodes, citedSibling],
    edges: [...cur.edges, {
      id: 'e-parent-cited-sib',
      source: 'parent',
      target: 'sibling-cited',
      data: { isCrossLink: true, isUsedReference: true, usedRefKind: 'usedTurn', contextPassMode: 'output-citation' },
    }],
  });

  const state1 = useWorkbench.getState();
  const strat1 = resolveTurnSessionStrategy({
    nodeId: branchId,
    targetPreset: 'standard',
    sourceNodeIds: ['parent', 'doc-1', 'other'],
    nodes: state1.nodes,
    edges: state1.edges,
  });
  assert.equal(strat1.kind, 'continue');
  if (strat1.kind === 'continue') {
    assert.equal(strat1.sessionId, 'sess-parent-1');
    assert.equal(strat1.carryParentId, 'parent');
    assert.deepEqual(strat1.extraSourceIds, ['doc-1', 'other']);
  }

  // 2) Once another sibling actually carried parent's session -> native fork with incremental extraSourceIds
  const carriedSibling = decodeGraph({
    nodes: [{
      id: 'sibling-carried',
      data: {
        kind: 'thought',
        question: '首子延续',
        response: '延续完成',
        dshSessionId: 'sess-parent-1',
        dshPreset: 'standard',
        dshTurnState: 'completed',
      },
    }],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState(s => ({
    nodes: [...s.nodes, carriedSibling],
    edges: [...s.edges, {
      id: 'e-parent-carried-sib',
      source: 'parent',
      target: 'sibling-carried',
      data: { contextPassMode: 'session-carry' },
    }],
  }));
  const state2 = useWorkbench.getState();
  const stratFork = resolveTurnSessionStrategy({
    nodeId: branchId,
    targetPreset: 'standard',
    sourceNodeIds: ['parent', 'doc-1', 'other'],
    nodes: state2.nodes,
    edges: state2.edges,
  });
  assert.equal(stratFork.kind, 'fork');
  if (stratFork.kind === 'fork') {
    assert.equal(stratFork.parentSessionId, 'sess-parent-1');
    assert.equal(stratFork.atSeq, 12);
    assert.equal(stratFork.carryParentId, 'parent');
    assert.deepEqual(stratFork.extraSourceIds, ['doc-1', 'other']);
  }

  // 3) Switching to incompatible preset while in session-carry -> explicit blocked (NEVER silent create!)
  const stratPresetBlocked = resolveTurnSessionStrategy({
    nodeId: branchId,
    targetPreset: 'science-review',
    sourceNodeIds: ['parent', 'doc-1', 'other'],
    nodes: state2.nodes,
    edges: state2.edges,
  });
  assert.equal(stratPresetBlocked.kind, 'blocked');
  if (stratPresetBlocked.kind === 'blocked') {
    assert.equal(stratPresetBlocked.reasonCode, 'preset-mismatch');
    assert.equal(stratPresetBlocked.carryParentId, 'parent');
    assert.equal(stratPresetBlocked.canFallbackToOutputCitation, true);
  }

  // 4) Switching draft to output-citation resolves cleanly to create + compileContext
  setDraftContextPassMode(branchId, 'output-citation');
  const state3 = useWorkbench.getState();
  const stratCited = resolveTurnSessionStrategy({
    nodeId: branchId,
    targetPreset: 'science-review',
    sourceNodeIds: ['parent', 'doc-1', 'other'],
    nodes: state3.nodes,
    edges: state3.edges,
  });
  assert.equal(stratCited.kind, 'create');
  if (stratCited.kind === 'create') {
    assert.equal(stratCited.compileContext, true);
    assert.equal(stratCited.passMode, 'output-citation');
  }

  // 5) Parent without host session while in session-carry -> explicit parent-session-missing block
  const noSessGraph = decodeGraph({
    nodes: [
      { id: 'orphan-parent', data: { kind: 'thought', question: '手工节点', response: '手工回答' } },
      { id: 'child-draft', data: { kind: 'thought', question: '追问' } },
    ],
    edges: [{ id: 'e-orphan', source: 'orphan-parent', target: 'child-draft', data: { contextPassMode: 'session-carry' } }],
  })!;
  const stratMissing = resolveTurnSessionStrategy({
    nodeId: 'child-draft',
    targetPreset: 'standard',
    sourceNodeIds: ['orphan-parent'],
    nodes: noSessGraph.nodes,
    edges: noSessGraph.edges,
  });
  assert.equal(stratMissing.kind, 'blocked');
  if (stratMissing.kind === 'blocked') {
    assert.equal(stratMissing.reasonCode, 'parent-session-missing');
    assert.equal(stratMissing.carryParentId, 'orphan-parent');
  }
});

function installOfflineHostEnv(
  t: test.TestContext,
  handlers: {
    onCreate?: () => Promise<string>;
    onFork?: (args: { sessionId: string; atSeq?: number }) => Promise<string>;
    onObserve?: (sessionId: string) => Promise<{
      release: () => void;
      submit: (promptText: string, before: (requestId: string) => Promise<void>) => Promise<{ accepted: boolean; error?: string }>;
    }>;
  },
) {
  const database = new Map<IDBValidKey, unknown>();
  const local = new Map<string, string>();
  let queue: Promise<void> = Promise.resolve();
  const savedGlobals = ['indexedDB', 'localStorage', 'window', 'fetch'].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: () => {
        const request = {
          result: {
            createObjectStore: () => {},
            transaction: () => {
              const writes = new Map<IDBValidKey, unknown>();
              const deleted = new Set<IDBValidKey>();
              const reqs: Array<() => void> = [];
              let active = false;
              const tx = {
                oncomplete: undefined as (() => void) | undefined,
                onabort: undefined as (() => void) | undefined,
                onerror: undefined as (() => void) | undefined,
                abort: () => {},
                objectStore: () => ({
                  transaction: tx,
                  get: (key: IDBValidKey) => {
                    const read = {
                      result: undefined as unknown,
                      onsuccess: undefined as (() => void) | undefined,
                      onerror: undefined as (() => void) | undefined,
                    };
                    const run = () => {
                      read.result = structuredClone(database.get(key));
                      read.onsuccess?.();
                    };
                    if (active) queueMicrotask(run);
                    else reqs.push(run);
                    return read;
                  },
                  put: (value: unknown, key: IDBValidKey) => { writes.set(key, structuredClone(value)); },
                  delete: (key: IDBValidKey) => { deleted.add(key); },
                }),
              };
              queue = queue.then(() => new Promise<void>(done => {
                active = true;
                for (const fn of reqs) queueMicrotask(fn);
                setImmediate(() => {
                  for (const [k, v] of writes) database.set(k, v);
                  for (const k of deleted) database.delete(k);
                  tx.oncomplete?.();
                  active = false;
                  done();
                });
              }));
              return tx;
            },
          },
          onsuccess: undefined as (() => void) | undefined,
          onupgradeneeded: undefined as (() => void) | undefined,
        };
        queueMicrotask(() => {
          request.onupgradeneeded?.();
          request.onsuccess?.();
        });
        return request;
      },
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => { local.set(key, value); },
      removeItem: (key: string) => { local.delete(key); },
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: handlers.onCreate ?? (async () => 'sess-created-1'),
          ...(handlers.onFork ? { fork: handlers.onFork } : {}),
          observe: handlers.onObserve ?? (async () => ({
            release: () => {},
            submit: async (_prompt: string, before: (id: string) => Promise<void>) => {
              await before('rpc-1');
              return { accepted: true };
            },
          })),
        },
      },
    },
  });
  globalThis.fetch = (async () => new Response(
    [
      { type: 'session', id: 'sess-mock' },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'msg-1', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: 'ok' }] } },
      { type: 'assistant/message', seq: 3, data: { message: { content: '完成回答' } } },
      { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(item => JSON.stringify(item)).join('\n'),
  )) as typeof fetch;
  t.after(() => {
    for (const [key, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
}

test('Slice 1C: sendDshTurn incrementally injects attached Reference Sources & Output Citations into continued session without creating a fresh session', async t => {
  const calls: { creates: number; observed: string[]; prompts: string[] } = { creates: 0, observed: [], prompts: [] };
  installOfflineHostEnv(t, {
    onCreate: async () => { calls.creates += 1; return `sess-new-${calls.creates}`; },
    onObserve: async (sid) => {
      calls.observed.push(sid);
      return {
        release: () => {},
        submit: async (promptText, before) => {
          calls.prompts.push(promptText);
          await before('rpc-1');
          return { accepted: true };
        },
      };
    },
  });

  const projectId = await createWorkbenchProject('增量注入测试');
  const graph = decodeGraph({
    nodes: [
      { id: 'other-ancestor', data: { kind: 'thought', question: '另一分支远端祖先', response: '远端祖先偏见文本' } },
      {
        id: 'parent',
        data: {
          kind: 'thought',
          question: '父节点主线',
          response: '父节点完整回答',
          dshSessionId: 'sess-parent-inc',
          dshPreset: 'standard',
          dshTurnSeq: 10,
        },
      },
      {
        id: 'other',
        data: {
          kind: 'thought',
          question: '对照分支标题\n不该带入的第二行细节',
          response: '对照分支结论：R2=0.91',
          academicArtifacts: [{ kind: 'report', workspace_path: 'reports/compare.md' }],
        },
      },
      {
        id: 'doc-1',
        data: {
          kind: 'file',
          question: 'protocol.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/protocol.md',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'markdown', title: 'protocol.md', size: 512 },
        },
      },
    ],
    edges: [
      { id: 'e-other-anc', source: 'other-ancestor', target: 'other', data: { contextPassMode: 'session-carry' } },
    ],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '增量注入测试', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: '增量注入测试',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-inc',
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  const branchId = openBranchDraft('parent', { initialGoal: '请对比对照分支与 protocol.md' });
  addBranchReference(branchId, 'doc-1');
  addBranchReference(branchId, 'other');
  const current = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '增量注入测试', nodes: current.nodes, edges: current.edges }, graph);

  await sendDshTurn(branchId, '请对比对照分支与 protocol.md', { preset: 'standard' });

  assert.equal(calls.creates, 0, 'Session Carry with extra references must NEVER create a fresh empty session');
  assert.deepEqual(calls.observed, ['sess-parent-inc']);
  assert.equal(calls.prompts.length, 1);
  // Prompt contains incremental extra sources (doc-1 @path + other single-node output + artifact @path) and question
  assert.match(calls.prompts[0], /@docs\/protocol\.md/);
  assert.match(calls.prompts[0], /对照分支标题/);
  assert.match(calls.prompts[0], /对照分支结论：R2=0\.91/);
  assert.match(calls.prompts[0], /@reports\/compare\.md/);
  assert.match(calls.prompts[0], /请对比对照分支与 protocol\.md/);
  // Must NOT redundantly re-pack parent's history or pull other's ancestor or multi-line prompt tail
  assert.doesNotMatch(calls.prompts[0], /父节点完整回答/);
  assert.doesNotMatch(calls.prompts[0], /远端祖先偏见文本/);
  assert.doesNotMatch(calls.prompts[0], /不该带入的第二行细节/);

  // Edge semantics persisted cleanly: parent edge stays session-carry; extra edges marked output-citation & used
  const after = useWorkbench.getState();
  const parentEdge = after.edges.find(e => e.source === 'parent' && e.target === branchId)!;
  const docEdge = after.edges.find(e => e.source === 'doc-1' && e.target === branchId)!;
  const otherEdge = after.edges.find(e => e.source === 'other' && e.target === branchId)!;
  assert.equal(parentEdge.data.contextPassMode, 'session-carry');
  assert.notEqual(parentEdge.data.isUsedReference, true);
  assert.equal(docEdge.data.contextPassMode, 'output-citation');
  assert.equal(docEdge.data.isUsedReference, true);
  assert.equal(otherEdge.data.contextPassMode, 'output-citation');
  assert.equal(otherEdge.data.isUsedReference, true);

  // Wait cleanly for background pollCompletion to settle so no open timers outlive the test.
  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(n => n.id === branchId)?.data.dshTurnState !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === branchId)?.data.dshTurnState, 'completed');
});

test('Slice 1C: sendDshTurn blocks explicitly on fork failure, unreadable parent session, and preset mismatch without creating empty sessions, and allows confirmed switch to output-citation', async t => {
  let creates = 0;
  let shouldFailObserve = false;
  let shouldFailFork = true;
  const submittedPrompts: string[] = [];

  installOfflineHostEnv(t, {
    onCreate: async () => { creates += 1; return `sess-fresh-${creates}`; },
    onFork: async () => {
      if (shouldFailFork) throw new Error('host fork RPC timeout');
      return 'sess-forked-ok';
    },
    onObserve: async (sid) => {
      if (shouldFailObserve && sid === 'sess-parent-fail') {
        throw new Error('session file unreadable (ENOENT)');
      }
      return {
        release: () => {},
        submit: async (promptText, before) => {
          submittedPrompts.push(promptText);
          await before('rpc-1');
          return { accepted: true };
        },
      };
    },
  });

  const projectId = await createWorkbenchProject('阻断确认测试');
  const graph = decodeGraph({
    nodes: [
      { id: 'grandparent', data: { kind: 'thought', question: '更早祖先', response: '不该泄露的祖先历史' } },
      {
        id: 'parent',
        data: {
          kind: 'thought',
          question: '父卡标题\n多行说明',
          response: '父卡核心输出结论',
          dshSessionId: 'sess-parent-fail',
          dshPreset: 'standard',
          dshTurnSeq: 5,
          academicArtifacts: [{ kind: 'table', workspace_path: 'outputs/summary.csv' }],
        },
      },
      {
        id: 'sib',
        data: {
          kind: 'thought',
          question: '已占用的首子',
          response: '已完成',
          dshSessionId: 'sess-parent-fail',
          dshPreset: 'standard',
          dshTurnState: 'completed',
        },
      },
    ],
    edges: [
      { id: 'e-g-p', source: 'grandparent', target: 'parent', data: { contextPassMode: 'session-carry' } },
      { id: 'e-p-sib', source: 'parent', target: 'sib', data: { contextPassMode: 'session-carry' } },
    ],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '阻断确认测试', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: '阻断确认测试',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  // 1) Sibling branch triggers fork -> host fork throws -> MUST throw SessionCarryBlockedError('fork-failed'), NEVER create empty session!
  const forkDraftId = openBranchDraft('parent', { initialGoal: '保留草稿原文：检验另一分支' });
  const cur1 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '阻断确认测试', nodes: cur1.nodes, edges: cur1.edges }, graph);

  await assert.rejects(
    sendDshTurn(forkDraftId, '保留草稿原文：检验另一分支', { preset: 'standard' }),
    (err: unknown) => {
      assert.ok(err instanceof SessionCarryBlockedError);
      assert.equal(err.info.reasonCode, 'fork-failed');
      assert.equal(err.info.carryParentId, 'parent');
      assert.equal(err.info.canFallbackToOutputCitation, true);
      return true;
    },
  );
  assert.equal(creates, 0, 'fork failure must NEVER silently create an empty session');
  assert.equal(submittedPrompts.length, 0);
  const failedForkNode = useWorkbench.getState().nodes.find(n => n.id === forkDraftId)!;
  assert.equal(failedForkNode.data.dshTurnState, 'draft');
  assert.equal(failedForkNode.data.dshSessionId, undefined);
  assert.equal(failedForkNode.data.questionDraft?.branchDraftText, '保留草稿原文：检验另一分支');
  assert.equal(getSessionCarryBlock(forkDraftId)?.reasonCode, 'fork-failed');

  // 2) Preset mismatch blocks explicitly before touching host
  await assert.rejects(
    sendDshTurn(forkDraftId, '保留草稿原文：检验另一分支', { preset: 'science-review' }),
    (err: unknown) => {
      assert.ok(err instanceof SessionCarryBlockedError);
      assert.equal(err.info.reasonCode, 'preset-mismatch');
      return true;
    },
  );
  assert.equal(creates, 0);

  // 3) User explicitly confirms switching to Output Citation -> clears block & sends cleanly with strict single-node output
  setDraftContextPassMode(forkDraftId, 'output-citation');
  assert.equal(getSessionCarryBlock(forkDraftId), null);
  const cur2 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '阻断确认测试', nodes: cur2.nodes, edges: cur2.edges }, graph);
  await sendDshTurn(forkDraftId, '保留草稿原文：检验另一分支', { preset: 'standard' });
  assert.equal(creates, 1);
  assert.equal(submittedPrompts.length, 1);
  assert.match(submittedPrompts[0], /父卡标题/);
  assert.match(submittedPrompts[0], /父卡核心输出结论/);
  assert.match(submittedPrompts[0], /@outputs\/summary\.csv/);
  assert.doesNotMatch(submittedPrompts[0], /不该泄露的祖先历史/);
  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(n => n.id === forkDraftId)?.data.dshTurnState !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === forkDraftId)?.data.dshTurnState, 'completed');

  // 4) Unreadable parent session during native continue -> explicit parent-session-unreadable block, zero creates
  shouldFailObserve = true;
  shouldFailFork = false;
  // Remove sibling occupation so next child tries native continue
  useWorkbench.setState(s => ({
    nodes: s.nodes.filter(n => n.id !== 'sib'),
    edges: s.edges.filter(e => e.target !== 'sib'),
  }));
  const contDraftId = openBranchDraft('parent', { initialGoal: '延续不可读父会话测试' });
  const cur3 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '阻断确认测试', nodes: cur3.nodes, edges: cur3.edges }, graph);

  await assert.rejects(
    sendDshTurn(contDraftId, '延续不可读父会话测试', { preset: 'standard' }),
    (err: unknown) => {
      assert.ok(err instanceof SessionCarryBlockedError);
      assert.equal(err.info.reasonCode, 'parent-session-unreadable');
      return true;
    },
  );
  assert.equal(creates, 1, 'unreadable parent session must NEVER silently create an empty session');
  const failedContNode = useWorkbench.getState().nodes.find(n => n.id === contDraftId)!;
  assert.equal(failedContNode.data.dshTurnState, 'draft');
  assert.equal(failedContNode.data.questionDraft?.branchDraftText, '延续不可读父会话测试');
  assert.equal(getSessionCarryBlock(contDraftId)?.reasonCode, 'parent-session-unreadable');
});

test('Slice 1D: SSR UI contracts render dual-track toggle, explicit blocked confirmation banner, Smart Zone >=150k advisory, Phase Boundary Output Citation option, and distinct edge styles', async () => {
  const harness = await loadTsxHarness<{
    renderDualTrackSurfaces: () => {
      carryDraftHtml: string;
      toggledCiteDraftHtml: string;
      fanInDraftHtml: string;
      blockedPresetHtml: string;
      smartZoneOverHtml: string;
      phaseBoundaryOverHtml: string;
      carryEdgeHtml: string;
      citeEdgeHtml: string;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'ticket-110-ui-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { openBranchDraft, openFanInDraft, setDraftContextPassMode } from './canvas-draft-store.ts';
      import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
      import { PhaseBoundaryBar } from '../canvas/PhaseBoundaryBar.tsx';
      import { ThoughtEdgeView } from '../canvas/ThoughtEdgeView.tsx';
      import { emptyHistory } from './history.ts';

      export function renderDualTrackSurfaces() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'p-normal',
              position: { x: 80, y: 100 },
              data: {
                kind: 'thought',
                question: '常规父节点',
                response: '常规父节点结论',
                dshSessionId: 'sess-normal',
                dshPreset: 'standard',
                tokenCount: 42_000,
              },
            },
            {
              id: 'p-other',
              position: { x: 80, y: 340 },
              data: {
                kind: 'thought',
                question: '对照父节点',
                response: '对照父节点结论',
                dshSessionId: 'sess-other',
                dshPreset: 'standard',
              },
            },
            {
              id: 'p-over',
              position: { x: 80, y: 560 },
              data: {
                kind: 'thought',
                question: '长会话父节点',
                response: '长会话结论',
                dshSessionId: 'sess-over',
                dshPreset: 'standard',
                tokenCount: 158_000,
              },
            },
          ],
          edges: [],
        })!;

        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-ssr-110',
          projectName: 'SSR 110',
          readOnly: false,
          switchingProject: false,
          projectRecovery: null,
          phytoryWorkspaceId: 'ws-110',
          agentPreset: 'standard',
          nodes: graph.nodes,
          edges: [],
          history: emptyHistory(),
          revision: 0,
        });

        const renderWithSyncState = (element: React.ReactElement) => {
          const current = useWorkbench.getState();
          const init = useWorkbench.getInitialState();
          const prevInit = { ...init };
          try {
            Object.assign(init, current);
            return renderToStaticMarkup(element);
          } finally {
            Object.assign(init, prevInit);
          }
        };

        // 1. Single-parent follow-up default (session-carry)
        const carryId = openBranchDraft('p-normal', { initialGoal: '深入追问' });
        const carryDraftHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: carryId }));

        // 2. Toggle to output-citation
        setDraftContextPassMode(carryId, 'output-citation');
        const toggledCiteDraftHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: carryId }));

        // 3. Multi-select fan-in draft (defaults to output-citation, no session-carry toggle)
        const fanInId = openFanInDraft(['p-normal', 'p-other'], { initialGoal: '综合对比两分支' });
        const fanInDraftHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: fanInId }));

        // 4. Legacy non-standard parent session while draft defaults to standard -> explicit blocked banner
        const mismatchId = openBranchDraft('p-normal', { initialGoal: '历史不兼容父会话测试' });
        useWorkbench.getState().updateNodeData('p-normal', { dshPreset: 'science-review' }, false);
        const blockedPresetHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: mismatchId }));
        useWorkbench.getState().updateNodeData('p-normal', { dshPreset: 'standard' }, false);

        // 5. Smart Zone >= 150k parent in session-carry -> non-blocking advisory, Send stays enabled
        const overDraftId = openBranchDraft('p-over', { initialGoal: '继续长会话提问' });
        const smartZoneOverHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: overDraftId }));

        // 6. Phase Boundary Bar at >= 150k
        const phaseBoundaryOverHtml = renderWithSyncState(
          React.createElement(PhaseBoundaryBar, { nodeId: 'p-over', tokens: 158_000, visible: true }),
        );

        // 7. Edge visual differentiation (session-carry solid vs output-citation botanical dashed)
        const carryEdgeHtml = renderWithSyncState(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(
              'svg',
              null,
              React.createElement(ThoughtEdgeView, {
                id: 'e-carry',
                source: 'p-normal',
                target: mismatchId,
                sourceX: 200,
                sourceY: 120,
                targetX: 520,
                targetY: 120,
                sourcePosition: 'right',
                targetPosition: 'left',
                selected: false,
                data: { contextPassMode: 'session-carry' },
              } as any),
            ),
          ),
        );
        const citeEdgeHtml = renderWithSyncState(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(
              'svg',
              null,
              React.createElement(ThoughtEdgeView, {
                id: 'e-cite',
                source: 'p-normal',
                target: carryId,
                sourceX: 200,
                sourceY: 120,
                targetX: 520,
                targetY: 220,
                sourcePosition: 'right',
                targetPosition: 'left',
                selected: false,
                data: { contextPassMode: 'output-citation' },
              } as any),
            ),
          ),
        );

        return {
          carryDraftHtml,
          toggledCiteDraftHtml,
          fanInDraftHtml,
          blockedPresetHtml,
          smartZoneOverHtml,
          phaseBoundaryOverHtml,
          carryEdgeHtml,
          citeEdgeHtml,
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderDualTrackSurfaces();

    // 1. Single-parent follow-up toggle defaults to session-carry
    assert.match(out.carryDraftHtml, /data-context-pass-toggle="session-carry"[^>]*aria-pressed="true"/);
    assert.match(out.carryDraftHtml, /data-context-pass-toggle="output-citation"[^>]*aria-pressed="false"/);
    assert.match(out.carryDraftHtml, /会话延续/);
    assert.match(out.carryDraftHtml, /仅引输出/);
    assert.match(out.carryDraftHtml, /data-dsh-strategy-hint="continue"/);

    // 2. Toggled to output-citation
    assert.match(out.toggledCiteDraftHtml, /data-context-pass-toggle="session-carry"[^>]*aria-pressed="false"/);
    assert.match(out.toggledCiteDraftHtml, /data-context-pass-toggle="output-citation"[^>]*aria-pressed="true"/);
    assert.match(out.toggledCiteDraftHtml, /data-dsh-strategy-hint="create"/);
    assert.match(out.toggledCiteDraftHtml, /输出引用/);

    // 3. Peer fan-in has no session-carry toggle and runs in output-citation
    assert.doesNotMatch(out.fanInDraftHtml, /data-context-pass-toggle="session-carry"/);
    assert.match(out.fanInDraftHtml, /data-dsh-strategy-hint="create"/);

    // 4. Incompatible preset renders explicit blocked banner with one-click fallback to Output Citation
    assert.match(out.blockedPresetHtml, /data-session-carry-blocked="preset-mismatch"/);
    assert.match(out.blockedPresetHtml, /role="alert"/);
    assert.match(out.blockedPresetHtml, /data-session-carry-fallback-send=/);
    assert.match(out.blockedPresetHtml, /改用「仅引输出」发送/);

    // 5. Smart Zone >= 150k renders non-blocking advisory without disabling Send
    assert.match(out.smartZoneOverHtml, /data-smart-zone-carry-advisory="over"/);
    assert.match(out.smartZoneOverHtml, /data-smart-zone-switch-citation=/);
    assert.match(out.smartZoneOverHtml, /\/handoff/);
    assert.doesNotMatch(out.smartZoneOverHtml, /data-branch-send="[^"]*"[^>]*disabled/);
    assert.doesNotMatch(out.smartZoneOverHtml, /disabled=""[^>]*data-branch-send=/);

    // 6. Phase Boundary Bar at >= 150k surfaces Output Citation alongside fixed 5 options
    assert.match(out.phaseBoundaryOverHtml, /data-phase-output-citation="p-over"/);
    assert.match(out.phaseBoundaryOverHtml, /输出引用/);

    // 7. Distinct edge visuals: solid graphite for session-carry vs botanical forest green dashed for output-citation
    assert.match(out.carryEdgeHtml, /data-context-pass-mode="session-carry"/);
    assert.doesNotMatch(out.carryEdgeHtml, /stroke-dasharray:6 4/);
    assert.match(out.citeEdgeHtml, /data-context-pass-mode="output-citation"/);
    assert.match(out.citeEdgeHtml, /#1f5e4b/i);
    assert.match(out.citeEdgeHtml, /stroke-dasharray:6 4/);
  } finally {
    await harness.dispose();
  }
});

test('resolveDraftPassModeState derives canonical carryable-parent and effectivePassMode across all draft shapes', async () => {
  const draftWireMod = await import('./canvas-drafts.ts') as Record<string, unknown>;
  assert.equal(typeof draftWireMod.resolveDraftPassModeState, 'function', 'resolveDraftPassModeState must be exported from canvas-drafts.ts');
  const resolveDraftPassModeState = draftWireMod.resolveDraftPassModeState as (
    draft: { intent: 'root' | 'continue' | 'branch' | 'fan-in'; sourceNodeIds: string[]; branchParentNodeId?: string; contextPassMode?: 'session-carry' | 'output-citation' },
    nodes: ReturnType<typeof decodeGraph> extends infer G ? G extends { nodes: infer N } ? N : never : never,
  ) => {
    isPeerFanIn: boolean;
    primaryParentId: string | undefined;
    canSessionCarry: boolean;
    parentStaticallyMissingSession: boolean;
    canSelectSessionCarry: boolean;
    effectivePassMode: 'session-carry' | 'output-citation' | null;
  };

  const graph = decodeGraph({
    nodes: [
      { id: 't-live', data: { kind: 'thought', question: '活节点', response: '回答', dshSessionId: 'sess-live' } },
      { id: 't-no-session', data: { kind: 'thought', question: '静态无会话节点', response: '回放回答' } },
      { id: 't-running', data: { kind: 'thought', question: '运行中节点', response: '', dshTurnState: 'running' } },
      { id: 't-archived', data: { kind: 'thought', question: '归档节点', response: '回答', archived: true } },
      { id: 'file-1', data: { kind: 'file', question: 'doc.pdf', workspacePath: 'docs/doc.pdf' } },
      { id: 'exc-1', data: { kind: 'note', question: '摘录', researchExcerpt: { kind: 'pdf-text', sourceNodeId: 'file-1' } } },
    ],
    edges: [],
  })!;

  // Root draft -> null
  assert.deepEqual(
    resolveDraftPassModeState({ intent: 'root', sourceNodeIds: [] }, graph.nodes),
    {
      isPeerFanIn: false,
      primaryParentId: undefined,
      primaryParent: undefined,
      canSessionCarry: false,
      parentStaticallyMissingSession: false,
      canSelectSessionCarry: false,
      effectivePassMode: null,
    },
  );

  // Single carryable thought parent with host session -> session-carry by default, respects explicit output-citation
  const carryState = resolveDraftPassModeState(
    { intent: 'branch', sourceNodeIds: ['t-live', 'file-1'], branchParentNodeId: 't-live' },
    graph.nodes,
  );
  assert.equal(carryState.isPeerFanIn, false);
  assert.equal(carryState.primaryParentId, 't-live');
  assert.equal(carryState.canSessionCarry, true);
  assert.equal(carryState.parentStaticallyMissingSession, false);
  assert.equal(carryState.canSelectSessionCarry, true);
  assert.equal(carryState.effectivePassMode, 'session-carry');

  // Static missing-session thought parent -> shows toggle group (canSessionCarry=true) but disables session-carry & defaults to output-citation
  const noSessionState = resolveDraftPassModeState(
    { intent: 'branch', sourceNodeIds: ['t-no-session'], branchParentNodeId: 't-no-session' },
    graph.nodes,
  );
  assert.equal(noSessionState.canSessionCarry, true);
  assert.equal(noSessionState.parentStaticallyMissingSession, true);
  assert.equal(noSessionState.canSelectSessionCarry, false);
  assert.equal(noSessionState.effectivePassMode, 'output-citation');

  // Running thought parent without session yet -> stays session-carry eligible
  const runningState = resolveDraftPassModeState(
    { intent: 'branch', sourceNodeIds: ['t-running'], branchParentNodeId: 't-running' },
    graph.nodes,
  );
  assert.equal(runningState.canSessionCarry, true);
  assert.equal(runningState.parentStaticallyMissingSession, false);
  assert.equal(runningState.canSelectSessionCarry, true);
  assert.equal(runningState.effectivePassMode, 'session-carry');

  const explicitCite = resolveDraftPassModeState(
    { intent: 'branch', sourceNodeIds: ['t-live'], branchParentNodeId: 't-live', contextPassMode: 'output-citation' },
    graph.nodes,
  );
  assert.equal(explicitCite.canSessionCarry, true);
  assert.equal(explicitCite.effectivePassMode, 'output-citation');

  // Archived thought parent -> cannot session-carry -> output-citation
  const archivedParent = resolveDraftPassModeState(
    { intent: 'branch', sourceNodeIds: ['t-archived'], branchParentNodeId: 't-archived', contextPassMode: 'session-carry' },
    graph.nodes,
  );
  assert.equal(archivedParent.canSessionCarry, false);
  assert.equal(archivedParent.effectivePassMode, 'output-citation');

  // File or excerpt parent -> cannot session-carry -> output-citation
  assert.equal(
    resolveDraftPassModeState({ intent: 'branch', sourceNodeIds: ['file-1'], branchParentNodeId: 'file-1' }, graph.nodes).effectivePassMode,
    'output-citation',
  );
  assert.equal(
    resolveDraftPassModeState({ intent: 'branch', sourceNodeIds: ['exc-1'], branchParentNodeId: 'exc-1' }, graph.nodes).effectivePassMode,
    'output-citation',
  );

  // Peer fan-in (no branchParentNodeId) -> isPeerFanIn true, output-citation
  const fanIn = resolveDraftPassModeState(
    { intent: 'fan-in', sourceNodeIds: ['t-live', 'file-1'] },
    graph.nodes,
  );
  assert.equal(fanIn.isPeerFanIn, true);
  assert.equal(fanIn.primaryParentId, undefined);
  assert.equal(fanIn.canSessionCarry, false);
  assert.equal(fanIn.effectivePassMode, 'output-citation');
});

test('blocked-carry fallback send routes through standard slash, workspace, /handoff, and reference gates before switching to output-citation', async t => {
  let createCalls = 0;
  installOfflineHostEnv(t, {
    onCreate: async () => { createCalls += 1; return `sess-fallback-${createCalls}`; },
  });

  const projectId = await createWorkbenchProject('Fallback Gate Parity');
  const graph = decodeGraph({
    nodes: [
      { id: 'p-blocked', data: { kind: 'thought', question: '父节点', response: '父结论', dshSessionId: 'sess-p', dshPreset: 'standard', dshTurnSeq: 4 } },
      {
        id: 'missing-ref-file',
        data: {
          kind: 'file',
          question: 'missing-data.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/missing-data.csv',
          workspacePathStatus: 'missing',
          attachmentNames: ['missing-data.csv'],
          materialPreview: { kind: 'table', title: 'missing-data.csv', size: 1024 },
        },
      },
    ],
    edges: [],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Fallback Gate Parity', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Fallback Gate Parity',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: null,
    workspaceInitPrompt: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  const draftId = openBranchDraft('p-blocked', { initialGoal: '初稿' });
  useWorkbench.getState().updateNodeData(draftId, { dshPreset: 'science-review' }, false);

  // 1) Retired slash skill MUST block fallback send without switching mode or creating a session
  const slashRes = await executeDraftSubmitWithGates({
    nodeId: draftId,
    text: '/chief-of-staff 请继续分析',
    preset: 'science-review',
    forceOutputCitation: true,
  });
  assert.equal(slashRes.status, 'blocked-slash');
  assert.match(slashRes.error ?? '', /已移除/);
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === draftId)?.data.questionDraft?.contextPassMode, 'session-carry');
  assert.equal(createCalls, 0);

  // 2) `/handoff` on unbound workspace MUST trigger workspace init gate without switching mode or dispatching
  const handoffRes = await executeDraftSubmitWithGates({
    nodeId: draftId,
    text: '/handoff 整理阶段交接',
    preset: 'science-review',
    forceOutputCitation: true,
  });
  assert.equal(handoffRes.status, 'blocked-workspace');
  assert.ok(useWorkbench.getState().workspaceInitPrompt, 'workspace init prompt must open for /handoff on unbound workspace');
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === draftId)?.data.questionDraft?.contextPassMode, 'session-carry');
  assert.equal(createCalls, 0);
  useWorkbench.setState({ workspaceInitPrompt: null });

  // 3) Bound workspace + missing workspace-ref Reference Source MUST block at referenceGate without dispatching
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: 'ws-bound' });
  addBranchReference(draftId, 'missing-ref-file');
  const refRes = await executeDraftSubmitWithGates({
    nodeId: draftId,
    text: '结合缺失引用资料重新分析',
    preset: 'science-review',
    effectiveWorkspaceId: 'ws-bound',
    forceOutputCitation: true,
  });
  assert.equal(refRes.status, 'blocked-reference');
  assert.match(refRes.error ?? '', /不存在|缺失|定位/);
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === draftId)?.data.questionDraft?.contextPassMode, 'session-carry');
  assert.equal(createCalls, 0);

  // 4) Once blocking source is removed and gates pass, forceOutputCitation switches to output-citation and dispatches cleanly!
  useWorkbench.setState({ workspaceInitPrompt: null });
  removeBranchReference(draftId, 'missing-ref-file');
  const latest = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Fallback Gate Parity', nodes: latest.nodes, edges: latest.edges }, graph);

  const okRes = await executeDraftSubmitWithGates({
    nodeId: draftId,
    text: '仅引输出重新验证',
    preset: 'science-review',
    effectiveWorkspaceId: 'ws-bound',
    forceOutputCitation: true,
  });
  t.after(async () => {
    await stopCanvasTurnForDeletion({ track: 'dsh', nodeId: draftId, projectId }).catch(() => {});
  });
  assert.equal(okRes.status, 'dispatched');
  assert.equal(createCalls, 1);
  const edge = useWorkbench.getState().edges.find(e => e.source === 'p-blocked' && e.target === draftId)!;
  assert.equal(edge.data.contextPassMode, 'output-citation');

  // Wait cleanly for background pollCompletion to settle before t.after() restores globalThis.fetch.
  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(n => n.id === draftId)?.data.dshTurnState !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === draftId)?.data.dshTurnState, 'completed');
});

test('executeDraftSubmitWithGates never blocks ordinary sends with workspaceInitPrompt while preserving referenceGate, activeCarryBlock, and explicit /handoff (#295)', async t => {
  let createCalls = 0;
  installOfflineHostEnv(t, {
    onCreate: async () => { createCalls += 1; return `sess-noblock-${createCalls}`; },
  });

  const projectId = await createWorkbenchProject('Zero-Block Ordinary Draft Send');
  const graph = decodeGraph({
    nodes: [
      { id: 'p-node', data: { kind: 'thought', question: '父节点', response: '父结论', dshSessionId: 'sess-p', dshPreset: 'standard', dshTurnSeq: 4 } },
    ],
    edges: [],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Zero-Block Ordinary Draft Send', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Zero-Block Ordinary Draft Send',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: null,
    phytorySnapshot: null,
    workspaceInitPrompt: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  // 1) Ordinary send on an unbound canvas (e.g. legacy ungrouped) must NOT open workspaceInitPrompt
  const ordinaryDraftId = openThoughtDraft();
  const latest1 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Zero-Block Ordinary Draft Send', nodes: latest1.nodes, edges: latest1.edges }, graph);

  const ordinaryRes = await executeDraftSubmitWithGates({
    nodeId: ordinaryDraftId,
    text: '请帮我头脑风暴这个实验设计',
    preset: 'standard',
  });
  t.after(async () => {
    await stopCanvasTurnForDeletion({ track: 'dsh', nodeId: ordinaryDraftId, projectId }).catch(() => {});
  });
  assert.equal(ordinaryRes.status, 'dispatched');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null, 'ordinary send must never open workspaceInitPrompt');
  assert.equal(createCalls, 1);

  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(n => n.id === ordinaryDraftId)?.data.dshTurnState !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  // 2) Ordinary send on an uninitialized external workspace must NOT open workspaceInitPrompt
  useWorkbench.setState({
    phytoryWorkspaceId: 'ws-external-uninit',
    phytorySnapshot: null,
    workspaceInitPrompt: null,
  });
  const uninitDraftId = openThoughtDraft();
  const latest2 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Zero-Block Ordinary Draft Send', nodes: latest2.nodes, edges: latest2.edges }, graph);

  const uninitRes = await executeDraftSubmitWithGates({
    nodeId: uninitDraftId,
    text: '/ask-phytory 下一步应该怎么做？',
    preset: 'standard',
    effectiveWorkspaceId: 'ws-external-uninit',
  });
  t.after(async () => {
    await stopCanvasTurnForDeletion({ track: 'dsh', nodeId: uninitDraftId, projectId }).catch(() => {});
  });
  assert.equal(uninitRes.status, 'dispatched');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(createCalls, 2);

  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(n => n.id === uninitDraftId)?.data.dshTurnState !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  // 3) Explicit /handoff and /to-spec on uninitialized external workspace route through unified on-demand `.phytory/` confirmation (cancel aborts with zero disk writes) (#297)
  const { usePhytoryInitConfirmStore } = await import('./phytory-init-gate.ts');
  t.after(() => {
    usePhytoryInitConfirmStore.getState().reset();
  });

  const handoffDraftId = openThoughtDraft();
  const handoffPromise = executeDraftSubmitWithGates({
    nodeId: handoffDraftId,
    text: '/handoff 整理阶段交接',
    preset: 'standard',
    effectiveWorkspaceId: 'ws-external-uninit',
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null, 'concrete uninitialized workspace uses lightweight confirm, not heavy workspaceInitPrompt');
  assert.equal(usePhytoryInitConfirmStore.getState().pending?.workspaceId, 'ws-external-uninit');
  assert.equal(usePhytoryInitConfirmStore.getState().pending?.action, 'handoff');
  usePhytoryInitConfirmStore.getState().cancelPending();
  const handoffRes = await handoffPromise;
  assert.equal(handoffRes.status, 'blocked-workspace');
  assert.equal(createCalls, 2);

  const toSpecDraftId = openThoughtDraft();
  const toSpecPromise = executeDraftSubmitWithGates({
    nodeId: toSpecDraftId,
    text: '/to-spec 冻结最终规格',
    preset: 'standard',
    effectiveWorkspaceId: 'ws-external-uninit',
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(usePhytoryInitConfirmStore.getState().pending?.workspaceId, 'ws-external-uninit');
  assert.equal(usePhytoryInitConfirmStore.getState().pending?.action, 'to-spec');
  usePhytoryInitConfirmStore.getState().cancelPending();
  const toSpecRes = await toSpecPromise;
  assert.equal(toSpecRes.status, 'blocked-workspace');
  assert.equal(createCalls, 2);
});

test('executeDraftSubmitWithGates /handoff toast reports generated Handoff Packet path without claiming automatic redaction (#321)', async t => {
  installOfflineHostEnv(t, {});
  const handoffPath = '.phytory/runtime/handoffs/h-321.md';
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/thoughtdag/api/phytory-handoff/create')) {
      return new Response(
        JSON.stringify({
          packet: {
            schema_version: 'phytory-handoff/1',
            id: 'h-321',
            title: '交接：准备切换会话',
            summary: '准备切换会话',
            currentState: ['已完成当前阶段讨论'],
            nextSteps: ['在干净 Fresh 窗口依据上下文指针继续推进'],
            pointers: [],
            suggestedSkills: [],
            relativePath: handoffPath,
            exportPath: null,
            redactionSummary: { totalRedacted: 0, categories: [] },
          },
          markdown: '# Handoff',
          storageTier: 'runtime',
          relativePath: handoffPath,
          absolutePath: null,
          exportPath: null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return prevFetch(input, init);
  }) as typeof fetch;

  const projectId = await createWorkbenchProject('Handoff Toast Copy');
  const graph = decodeGraph({ nodes: [], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Handoff Toast Copy', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Handoff Toast Copy',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-321',
    phytorySnapshot: { initialized: true, workspaceId: 'ws-321' } as never,
    workspaceInitPrompt: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
    toasts: [],
  });
  t.after(() => {
    for (const toast of useWorkbench.getState().toasts) {
      useWorkbench.getState().dismissToast(toast.id);
    }
  });

  const draftId = openThoughtDraft();
  const res = await executeDraftSubmitWithGates({
    nodeId: draftId,
    text: '/handoff 准备切换会话',
    preset: 'standard',
    effectiveWorkspaceId: 'ws-321',
  });
  assert.equal(res.status, 'direct-handoff');
  const toast = useWorkbench.getState().toasts.at(-1);
  assert.ok(toast, 'expected success toast after /handoff');
  assert.equal(toast.kind, 'success');
  assert.doesNotMatch(toast.text, /脱敏/);
  assert.match(toast.text, /便携交接包/);
  assert.ok(toast.text.includes(handoffPath), `expected toast text to include ${handoffPath}: ${toast.text}`);
});
