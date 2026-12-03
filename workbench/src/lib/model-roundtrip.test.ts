import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, encodeGraph, type WorkbenchEdge, type WorkbenchNode, type WorkbenchNodeData } from './model.ts';
import type { TurnProvenanceSnapshot, TurnToolReadReceipt } from './provenance-types.ts';
import type { CanvasQuestionDraft } from './canvas-drafts.ts';

function buildFullThoughtPatch(): Partial<WorkbenchNodeData> {
  const provenance: TurnProvenanceSnapshot = {
    version: 1,
    capturedAt: '2026-12-02T10:00:00.000Z',
    carryParentNodeId: 'parent-1',
    carryParentSessionId: 'sess-parent-1',
    strategyKind: 'fork',
    nodes: [
      {
        nodeId: 'parent-1',
        passMode: 'session-carry',
        shortCode: 'N1',
        title: '上游主线节点',
        artifactPaths: ['results/summary.csv'],
      },
    ],
    materials: [
      {
        nodeId: 'file-1',
        kind: 'file-ref',
        name: 'paper.pdf',
        mention: '@papers/paper.pdf',
        summary: 'PDF 文档（12 页）',
        resolvedPath: 'papers/paper.pdf',
        pathStatus: 'matched',
        isDirectory: false,
        selectedColumns: [],
        version: 'sha256-abc123',
        pageCount: 12,
      },
    ],
    inlineWorkspaceMentions: [
      { path: 'scripts/run.py', isDirectory: false, shortCode: 'M1' },
    ],
    shortCodeIndex: [
      { code: 'N1', kind: 'node', nodeId: 'parent-1', label: '上游主线节点' },
      {
        code: 'S1',
        kind: 'source',
        nodeId: 'file-1',
        label: 'paper.pdf',
        workspacePath: 'papers/paper.pdf',
        fileVersion: 'sha256-abc123',
        bounds: { pageCount: 12 },
      },
      { code: 'M1', kind: 'mention', label: 'run.py', workspacePath: 'scripts/run.py' },
    ],
  };

  const receipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-child-1',
    turn: 2,
    extractedAt: '2026-12-02T10:01:00.000Z',
    entries: [
      {
        id: 'call-1',
        kind: 'file-read',
        tool: 'read_pdf',
        status: 'ok',
        path: 'papers/paper.pdf',
        pageRange: { start: 1, end: 4 },
      },
      {
        id: 'call-2',
        kind: 'artifact-write',
        tool: 'write_file',
        status: 'ok',
        path: 'results/output.csv',
      },
    ],
  };

  return {
    isCollapsed: true,
    archived: true,
    displayTitle: '分析：队列批次效应校正',
    titleSource: 'auto',
    titleLocked: true,
    draftSkill: '/grilling',
    dshPreset: 'standard',
    dshModel: 'deepseek/deepseek-reasoner',
    dshReasoningEffort: 'high',
    dshSessionId: 'sess-child-1',
    dshTurnSeq: 14,
    dshTurnState: 'completed',
    dshTurnError: 'previous transient error',
    forceFork: true,
    academicArtifacts: [
      { kind: 'csv', workspace_path: 'results/summary.csv', label: '汇总表' },
    ],
    replayOf: 'orig-node-1',
    rejectedExploration: {
      rejectedAt: '2026-12-02T10:05:00.000Z',
      reason: '样本批次混杂',
    },
    turnProvenance: provenance,
    toolReadReceipt: receipt,
    chartProjectionTurnSeq: 14,
    analysisCharts: [{ id: 'chart-1', title: '效应量森林图' }],
    literatureAudits: [{ id: 'audit-1', status: 'checked' }],
    literatureAuditState: { 'audit-1': { selectedIds: ['doi-1'], retractedConfirmedIds: [] } },
    paperReviews: [{ id: 'rev-1', title: '方法审阅' }],
    paperReviewState: { 'rev-1': { item1: { decision: 'accept', note: '已核对' } } },
    revisionInvarianceCheck: { status: 'pass', checkedAt: '2026-12-02T10:06:00.000Z' },
    revisionBaseline: { beforeText: '旧版摘要', draftPath: 'drafts/v1.md' },
  };
}

function buildFullFilePatch(): Partial<WorkbenchNodeData> {
  return {
    sourceOrigin: 'workspace-ref',
    workspacePath: 'data/cohort.csv',
    workspacePathStatus: 'matched',
    workspacePathCandidates: ['data/cohort.csv', 'archive/cohort.csv'],
    fileVersion: 'sha256-deadbeef',
    encoding: 'gb18030',
    companionCachePath: '.phytory/runtime/source-cache/cohort.md',
    structuralRange: { pageRanges: [{ start: 1, end: 3 }], activeSheet: 'Sheet1' },
    outline: [{ id: 'sec-1', title: 'Methods', level: 2, page: 2 }],
    lineCount: 240,
    pageCount: 16,
    slideCount: 9,
    staleColumns: [{ sheet: 'Sheet1', missingColumns: ['old_col'], detectedAt: '2026-12-02T10:00:00.000Z' }],
    reader: { entryId: 'e-1', pages: { main: 3 }, activeSheet: 'Sheet1', scrollTop: 120 },
    columnSelections: [{ sheet: 'Sheet1', indices: [0, 2], headers: ['sample', 'trait'] }],
    dbSelections: [{ table: 'samples', columns: ['id', 'value'] }],
  };
}

const CLEARABLE_THOUGHT_KEYS: ReadonlyArray<keyof WorkbenchNodeData> = [
  'displayTitle',
  'titleSource',
  'titleLocked',
  'draftSkill',
  'dshPreset',
  'dshModel',
  'dshReasoningEffort',
  'dshSessionId',
  'dshTurnSeq',
  'dshTurnState',
  'dshTurnError',
  'forceFork',
  'academicArtifacts',
  'replayOf',
  'rejectedExploration',
  'turnProvenance',
  'toolReadReceipt',
  'chartProjectionTurnSeq',
  'analysisCharts',
  'literatureAudits',
  'literatureAuditState',
  'paperReviews',
  'paperReviewState',
  'revisionInvarianceCheck',
  'revisionBaseline',
];

const CLEARABLE_FILE_KEYS: ReadonlyArray<keyof WorkbenchNodeData> = [
  'sourceOrigin',
  'workspacePath',
  'workspacePathStatus',
  'workspacePathCandidates',
  'fileVersion',
  'encoding',
  'companionCachePath',
  'structuralRange',
  'outline',
  'lineCount',
  'pageCount',
  'slideCount',
  'staleColumns',
  'reader',
  'columnSelections',
  'dbSelections',
];

test('encodeGraph/decodeGraph preserves every persisted node field on existing raw records and deletes cleanly when cleared', () => {
  // Start from an already-persisted raw graph so encodeNode executes the `raw !== undefined` path.
  const initialDecoded = decodeGraph({
    nodes: [
      {
        id: 'n-thought',
        position: { x: 10, y: 20 },
        data: {
          question: '初始问题',
          response: '初始回答',
          customUnknownNodeField: { preserved: true, tags: ['a', 'b'] },
        },
      },
      {
        id: 'n-file',
        position: { x: 200, y: 20 },
        data: {
          stepKind: 'file',
          question: 'cohort.csv',
          customUnknownFileField: 'keep-me',
        },
      },
      {
        id: 'n-draft',
        position: { x: 400, y: 20 },
        data: {
          question: '追问草稿',
          dshTurnState: 'draft',
        },
      },
    ],
    edges: [],
  });
  assert.ok(initialDecoded);

  const thoughtPatch = buildFullThoughtPatch();
  const filePatch = buildFullFilePatch();
  const draftPatch: CanvasQuestionDraft = {
    version: 1,
    requestId: 'n-draft',
    projectId: 'proj-rt',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    question: '追问草稿',
    branchDraftText: '追问草稿',
    intent: 'branch',
    sourceNodeIds: ['n-thought'],
    branchParentNodeId: 'n-thought',
    contextPassMode: 'output-citation',
    sourceSnapshots: [],
    contextText: '',
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
  };

  const mutatedNodes: WorkbenchNode[] = initialDecoded.nodes.map((node) => {
    if (node.id === 'n-thought') return { ...node, data: { ...node.data, ...thoughtPatch } };
    if (node.id === 'n-file') return { ...node, data: { ...node.data, ...filePatch } };
    if (node.id === 'n-draft') return { ...node, data: { ...node.data, questionDraft: draftPatch } };
    return node;
  });

  const encodedOnce = encodeGraph({ nodes: mutatedNodes, edges: [] }, initialDecoded);
  const decodedOnce = decodeGraph(encodedOnce);
  assert.ok(decodedOnce);

  const thoughtAfter = decodedOnce.nodes.find((n) => n.id === 'n-thought')!;
  for (const [key, expected] of Object.entries(thoughtPatch)) {
    assert.deepEqual(
      thoughtAfter.data[key as keyof WorkbenchNodeData],
      expected,
      `thought field "${key}" must survive mutate -> encodeGraph -> decodeGraph when raw !== undefined`,
    );
  }
  assert.deepEqual(
    (decodedOnce.rawNodes.get('n-thought')?.data as Record<string, unknown>)?.customUnknownNodeField,
    { preserved: true, tags: ['a', 'b'] },
    'unknown raw node fields must survive lossless encode/decode',
  );

  const fileAfter = decodedOnce.nodes.find((n) => n.id === 'n-file')!;
  for (const [key, expected] of Object.entries(filePatch)) {
    assert.deepEqual(
      fileAfter.data[key as keyof WorkbenchNodeData],
      expected,
      `file field "${key}" must survive mutate -> encodeGraph -> decodeGraph when raw !== undefined`,
    );
  }
  assert.equal(
    (decodedOnce.rawNodes.get('n-file')?.data as Record<string, unknown>)?.customUnknownFileField,
    'keep-me',
  );

  const draftAfter = decodedOnce.nodes.find((n) => n.id === 'n-draft')!;
  assert.equal(draftAfter.data.questionDraft?.contextPassMode, 'output-citation');

  // Clear every optional clearable field and verify none resurrect from rawData.
  const clearedNodes: WorkbenchNode[] = decodedOnce.nodes.map((node) => {
    if (node.id === 'n-thought') {
      const nextData: WorkbenchNodeData = { ...node.data, isCollapsed: false, archived: false };
      for (const key of CLEARABLE_THOUGHT_KEYS) delete nextData[key];
      return { ...node, data: nextData };
    }
    if (node.id === 'n-file') {
      const nextData: WorkbenchNodeData = { ...node.data };
      for (const key of CLEARABLE_FILE_KEYS) delete nextData[key];
      return { ...node, data: nextData };
    }
    return node;
  });

  const encodedCleared = encodeGraph({ nodes: clearedNodes, edges: [] }, decodedOnce);
  const decodedCleared = decodeGraph(encodedCleared);
  assert.ok(decodedCleared);

  const thoughtCleared = decodedCleared.nodes.find((n) => n.id === 'n-thought')!;
  for (const key of CLEARABLE_THOUGHT_KEYS) {
    assert.equal(
      thoughtCleared.data[key],
      undefined,
      `cleared thought field "${key}" must be deleted on encodeGraph and not resurrected from rawData`,
    );
  }
  assert.equal(thoughtCleared.data.isCollapsed, false);
  assert.equal(thoughtCleared.data.archived, false);
  assert.deepEqual(
    (decodedCleared.rawNodes.get('n-thought')?.data as Record<string, unknown>)?.customUnknownNodeField,
    { preserved: true, tags: ['a', 'b'] },
  );

  const fileCleared = decodedCleared.nodes.find((n) => n.id === 'n-file')!;
  for (const key of CLEARABLE_FILE_KEYS) {
    assert.equal(
      fileCleared.data[key],
      undefined,
      `cleared file field "${key}" must be deleted on encodeGraph and not resurrected from rawData`,
    );
  }
});

test('encodeGraph/decodeGraph preserves edge fields, clears contextPassMode cleanly, and excludes derived dependency edges', () => {
  const initialDecoded = decodeGraph({
    nodes: [
      { id: 'a', position: { x: 0, y: 0 }, data: { question: 'A' } },
      { id: 'b', position: { x: 200, y: 0 }, data: { question: 'B' } },
      { id: 'c', position: { x: 400, y: 0 }, data: { question: 'C' } },
    ],
    edges: [
      {
        id: 'e-ab',
        source: 'a',
        target: 'b',
        data: {
          isCrossLink: true,
          contextOrder: 1,
          contextDepth: 'full',
          createdAt: '2026-12-02T10:00:00.000Z',
          isEvidenceLineage: true,
          supersedesNodeId: 'a',
          usedRefKind: 'usedTurn',
          isUsedReference: true,
          edgeRole: 'provenance',
          contextPassMode: 'session-carry',
          customUnknownEdgeField: 'edge-meta',
        },
      },
    ],
  });
  assert.ok(initialDecoded);

  // Switch contextPassMode from session-carry -> output-citation and add a derived dependency edge.
  const updatedEdges: WorkbenchEdge[] = [
    {
      ...initialDecoded.edges[0],
      data: { ...initialDecoded.edges[0].data, contextPassMode: 'output-citation' },
    },
    {
      id: 'e-dep-bc',
      source: 'b',
      target: 'c',
      data: { isCrossLink: false, isWatch: false, edgeRole: 'dependency' },
    },
  ];

  const decodedAfterFlip = decodeGraph(encodeGraph({ nodes: initialDecoded.nodes, edges: updatedEdges }, initialDecoded));
  assert.ok(decodedAfterFlip);
  assert.equal(decodedAfterFlip.edges.length, 1, 'derived dependency edge must not be persisted');
  const flippedEdge = decodedAfterFlip.edges[0];
  assert.equal(flippedEdge.data.contextPassMode, 'output-citation');
  assert.equal(flippedEdge.data.isCrossLink, true);
  assert.equal(flippedEdge.data.contextOrder, 1);
  assert.equal(flippedEdge.data.contextDepth, 'full');
  assert.equal(flippedEdge.data.isEvidenceLineage, true);
  assert.equal(flippedEdge.data.supersedesNodeId, 'a');
  assert.equal(flippedEdge.data.usedRefKind, 'usedTurn');
  assert.equal(flippedEdge.data.isUsedReference, true);
  assert.equal(flippedEdge.data.edgeRole, 'provenance');
  assert.equal(
    (decodedAfterFlip.rawEdges.get('e-ab')?.data as Record<string, unknown>)?.customUnknownEdgeField,
    'edge-meta',
  );

  // Clear contextPassMode -> must delete cleanly from persisted raw edge data.
  const clearedEdge: WorkbenchEdge = {
    ...flippedEdge,
    data: { ...flippedEdge.data, contextPassMode: undefined },
  };
  const decodedCleared = decodeGraph(encodeGraph({ nodes: decodedAfterFlip.nodes, edges: [clearedEdge] }, decodedAfterFlip));
  assert.ok(decodedCleared);
  assert.equal(decodedCleared.edges[0].data.contextPassMode, undefined);
  assert.equal(
    Object.hasOwn((decodedCleared.rawEdges.get('e-ab')?.data as Record<string, unknown>) ?? {}, 'contextPassMode'),
    false,
  );
});

test('encodeGraph strips heavy file body text and bounds sample rows on file materialPreview persistence', () => {
  const initialDecoded = decodeGraph({
    nodes: [{ id: 'f-heavy', position: { x: 0, y: 0 }, data: { stepKind: 'file', question: 'big.csv' } }],
    edges: [],
  });
  assert.ok(initialDecoded);

  const manyRows = Array.from({ length: 20 }, (_, i) => [`row-${i}`, String(i)]);
  const heavyNodes: WorkbenchNode[] = [
    {
      ...initialDecoded.nodes[0],
      data: {
        ...initialDecoded.nodes[0].data,
        materialPreview: {
          kind: 'table',
          title: 'big.csv',
          text: 'HUGE RAW FILE BODY THAT MUST NEVER PERSIST',
          profile: { header: ['id', 'val'], rows: manyRows },
        },
      },
    },
  ];

  const decoded = decodeGraph(encodeGraph({ nodes: heavyNodes, edges: [] }, initialDecoded));
  assert.ok(decoded);
  const preview = decoded.nodes[0].data.materialPreview as { text?: unknown; profile?: { rows?: unknown[] } };
  assert.equal('text' in preview, false, 'file materialPreview.text must be stripped on encodeGraph');
  assert.equal(preview.profile?.rows?.length, 5, 'persisted sample rows must be capped at 5');
});
