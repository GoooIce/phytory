import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph, encodeGraph, type WorkbenchNode } from './model.ts';
import type { ResearchMaterialSnapshot } from './research-material-snapshot.ts';
import {
  buildTurnProvenanceSnapshot,
  sanitizeTurnProvenanceSnapshot,
  type TurnProvenanceSnapshot,
} from './turn-provenance.ts';

function makeGraphNodes(): WorkbenchNode[] {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'parent-1',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '主线问题：比较不同温度下酶活变化\n补充第二行不应该进入单行标题',
          response: '父节点最终结论：37℃ 活性最高。',
          dshSessionId: 'sess-parent-abc',
          dshPreset: 'standard',
          academicArtifacts: [
            { kind: 'report', workspace_path: 'reports/parent-summary.md', label: '主线报告' },
          ],
        },
      },
      {
        id: 'other-branch',
        position: { x: 0, y: 200 },
        data: {
          kind: 'thought',
          question: '对照分支：低温稳定性验证',
          response: '对照分支结论：4℃ 保存 48h 无显著衰减。',
          analysisCharts: [
            {
              title: '低温衰减曲线',
              publication_asset: { svg_path: 'figures/decay.svg', pdf_path: 'figures/decay.pdf' },
              provenance: { script_ref: 'scripts/plot_decay.py' },
            },
          ],
        },
      },
      {
        id: 'src-pdf',
        position: { x: 0, y: 400 },
        data: {
          kind: 'file',
          question: 'assay-protocol.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/assay-protocol.pdf',
          workspacePathStatus: 'matched',
          fileVersion: 'sha256-pdf-v1-abcdef123456',
          pageCount: 12,
          structuralRange: { pageRanges: [{ start: 3, end: 5 }] },
          materialPreview: { kind: 'pdf', title: 'assay-protocol.pdf', size: 20480 },
        },
      },
      {
        id: 'src-csv',
        position: { x: 0, y: 560 },
        data: {
          kind: 'file',
          question: 'enzyme-runs.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/enzyme-runs.csv',
          workspacePathStatus: 'matched',
          fileVersion: 'sha256-csv-v2-9876543210ab',
          structuralRange: { activeSheet: 'Sheet1' },
          materialPreview: { kind: 'table', title: 'enzyme-runs.csv', size: 4096 },
        },
      },
      {
        id: 'exc-1',
        position: { x: 0, y: 720 },
        data: {
          kind: 'note',
          question: '第 4 页关键段落：缓冲液 pH 必须维持在 7.4 ± 0.1。',
          researchExcerpt: {
            version: 1,
            kind: 'pdf-text',
            sourceKind: 'pdf',
            sourceNodeId: 'src-pdf',
            filename: 'assay-protocol.pdf',
            fileVersion: 'sha256-pdf-v1-abcdef123456',
            page: 4,
            anchor: { page: 4, quote: '缓冲液 pH 必须维持在 7.4 ± 0.1' },
            persistedPath: '.phytory/materials/exc-1.md',
          },
        },
      },
      {
        id: 'note-1',
        position: { x: 0, y: 860 },
        data: {
          kind: 'note',
          question: '实验记录便签：批次 B 存在轻微气泡',
        },
      },
      {
        id: 'mounted-inline',
        position: { x: 0, y: 980 },
        data: {
          kind: 'file',
          question: 'config.yaml',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'configs/run-config.yaml',
          workspacePathStatus: 'matched',
          fileVersion: 'sha256-cfg-001122',
          materialPreview: { kind: 'text', title: 'run-config.yaml', size: 512 },
        },
      },
    ],
    edges: [],
  })!;
  return graph.nodes;
}

test('buildTurnProvenanceSnapshot freezes session-carry parent, incremental extras, materials, excerpts, and inline @path mentions', () => {
  const nodes = makeGraphNodes();
  const materials: ResearchMaterialSnapshot[] = [
    {
      kind: 'file-ref',
      nodeId: 'src-pdf',
      name: 'assay-protocol.pdf',
      mention: '@docs/assay-protocol.pdf',
      summary: 'PDF 文档（12 页）· 已选页范围：第 3–5 页',
      resolvedPath: 'docs/assay-protocol.pdf',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: [],
      materialKind: 'pdf',
      structuralRange: { pageRanges: [{ start: 3, end: 5 }] },
      pageCount: 12,
      version: 'sha256-pdf-v1-abcdef123456',
    },
    {
      kind: 'file-ref',
      nodeId: 'src-csv',
      name: 'enzyme-runs.csv',
      mention: '@data/enzyme-runs.csv',
      summary: '表格（200 行）',
      resolvedPath: 'data/enzyme-runs.csv',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: ['temp_c', 'activity'],
      materialKind: 'table',
      frozenTable: {
        nodeId: 'src-csv',
        name: 'enzyme-runs.csv',
        sheetName: 'Sheet1',
        fieldPositions: [0, 2],
        header: ['temp_c', 'activity'],
        rowCount: 200,
      },
      structuralRange: { activeSheet: 'Sheet1' },
      version: 'sha256-csv-v2-9876543210ab',
    },
    {
      kind: 'excerpt',
      nodeId: 'exc-1',
      text: '第 4 页关键段落：缓冲液 pH 必须维持在 7.4 ± 0.1。',
      provenance: {
        kind: 'pdf-text',
        sourceNodeId: 'src-pdf',
        filename: 'assay-protocol.pdf',
        page: 4,
        fileVersion: 'sha256-pdf-v1-abcdef123456',
      },
      persistedPath: '.phytory/materials/exc-1.md',
      mention: '@.phytory/materials/exc-1.md',
    },
  ];

  const snapshot = buildTurnProvenanceSnapshot({
    question: '请对照 @configs/run-config.yaml 和 @scripts/analyze.py 以及 @datasets/raw/ 复核结果，忽略 email user@example.com',
    strategy: {
      kind: 'fork',
      parentSessionId: 'sess-parent-abc',
      preset: 'standard',
      carryParentId: 'parent-1',
      compileContext: false,
      extraSourceIds: ['other-branch', 'src-pdf', 'src-csv', 'exc-1'],
    },
    sourceNodeIds: ['parent-1', 'other-branch', 'src-pdf', 'src-csv', 'exc-1'],
    nodes,
    materials,
    capturedAt: '2026-12-02T08:00:00.000Z',
  });

  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.capturedAt, '2026-12-02T08:00:00.000Z');
  assert.equal(snapshot.strategyKind, 'fork');
  assert.equal(snapshot.carryParentNodeId, 'parent-1');
  assert.equal(snapshot.carryParentSessionId, 'sess-parent-abc');

  assert.deepEqual(
    snapshot.nodes.map(n => ({ id: n.nodeId, mode: n.passMode })),
    [
      { id: 'parent-1', mode: 'session-carry' },
      { id: 'other-branch', mode: 'output-citation' },
      { id: 'src-pdf', mode: 'output-citation' },
      { id: 'src-csv', mode: 'output-citation' },
      { id: 'exc-1', mode: 'output-citation' },
    ],
  );
  assert.equal(snapshot.nodes[0].title, '主线问题：比较不同温度下酶活变化');
  assert.deepEqual(snapshot.nodes[0].artifactPaths, ['reports/parent-summary.md']);
  assert.deepEqual(snapshot.nodes[1].artifactPaths, [
    'figures/decay.svg',
    'figures/decay.pdf',
    'scripts/plot_decay.py',
  ]);
  assert.equal(snapshot.nodes[2].fileVersion, 'sha256-pdf-v1-abcdef123456');
  assert.equal(snapshot.nodes[4].excerptSourceNodeId, 'src-pdf');

  assert.equal(snapshot.materials.length, 3);
  assert.equal(snapshot.materials[0].kind, 'file-ref');
  if (snapshot.materials[0].kind === 'file-ref') {
    assert.deepEqual(snapshot.materials[0].structuralRange, { pageRanges: [{ start: 3, end: 5 }] });
    assert.equal(snapshot.materials[0].version, 'sha256-pdf-v1-abcdef123456');
  }

  assert.deepEqual(snapshot.inlineWorkspaceMentions, [
    {
      path: 'configs/run-config.yaml',
      isDirectory: false,
      shortCode: 'M1',
      mountedNodeId: 'mounted-inline',
      fileVersion: 'sha256-cfg-001122',
    },
    {
      path: 'scripts/analyze.py',
      isDirectory: false,
      shortCode: 'M2',
    },
    {
      path: 'datasets/raw',
      isDirectory: true,
      shortCode: 'M3',
    },
  ]);
});

test('buildTurnProvenanceSnapshot handles output-citation fan-in and strips heavy file bodies / table rows / base64 images', () => {
  const nodes = makeGraphNodes();
  const bloatedMaterials = [
    {
      kind: 'file-ref',
      nodeId: 'src-csv',
      name: 'enzyme-runs.csv',
      mention: '@data/enzyme-runs.csv',
      summary: '表格摘要',
      resolvedPath: 'data/enzyme-runs.csv',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: ['temp_c'],
      version: 'sha256-csv-v2-9876543210ab',
      // Simulate accidental heavy payload leaking into material object
      rows: [['37', '0.98'], ['4', '0.41']],
      text: 'HUGE RAW FILE CONTENT THAT MUST NOT BE PERSISTED',
    },
    {
      kind: 'excerpt',
      nodeId: 'exc-1',
      text: '摘录正文',
      provenance: {
        kind: 'pdf-image',
        sourceNodeId: 'src-pdf',
        filename: 'assay-protocol.pdf',
        page: 4,
        image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
      },
      persistedPath: '.phytory/materials/exc-1.png',
    },
  ] as unknown as ResearchMaterialSnapshot[];

  const snapshot = buildTurnProvenanceSnapshot({
    question: '汇总比较两条分支与便签',
    strategy: {
      kind: 'create',
      preset: 'standard',
      compileContext: true,
      passMode: 'output-citation',
    },
    sourceNodeIds: ['parent-1', 'other-branch', 'src-csv', 'note-1'],
    nodes,
    materials: bloatedMaterials,
    capturedAt: '2026-12-02T08:05:00.000Z',
  });

  assert.equal(snapshot.strategyKind, 'create');
  assert.equal(snapshot.carryParentNodeId, undefined);
  assert.equal(snapshot.carryParentSessionId, undefined);
  assert.deepEqual(
    snapshot.nodes.map(n => [n.nodeId, n.passMode]),
    [
      ['parent-1', 'output-citation'],
      ['other-branch', 'output-citation'],
      ['src-csv', 'output-citation'],
      ['note-1', 'output-citation'],
    ],
  );

  // Graph lightweight constraint: no raw rows, no raw file text, no embedded base64 images
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes('HUGE RAW FILE CONTENT'), false);
  assert.equal(serialized.includes('"rows"'), false);
  assert.equal(serialized.includes('data:image/png;base64'), false);
});

test('decodeGraph / encodeGraph preserves turnProvenance losslessly (including Slice 3 shortCode fields) and deletes when cleared', () => {
  const provenance: TurnProvenanceSnapshot = {
    version: 1,
    capturedAt: '2026-12-02T08:10:00.000Z',
    strategyKind: 'continue',
    carryParentNodeId: 'parent-1',
    carryParentSessionId: 'sess-parent-abc',
    nodes: [
      {
        nodeId: 'parent-1',
        passMode: 'session-carry',
        shortCode: 'N1',
        title: '主线问题',
        kind: 'thought',
        artifactPaths: ['reports/parent-summary.md'],
      },
      {
        nodeId: 'src-pdf',
        passMode: 'output-citation',
        shortCode: 'S1',
        title: 'assay-protocol.pdf',
        kind: 'file',
        fileVersion: 'sha256-pdf-v1',
      },
    ],
    materials: [
      {
        kind: 'file-ref',
        nodeId: 'src-pdf',
        name: 'assay-protocol.pdf',
        mention: '@docs/assay-protocol.pdf',
        summary: 'PDF（12 页）',
        resolvedPath: 'docs/assay-protocol.pdf',
        pathStatus: 'matched',
        isDirectory: false,
        selectedColumns: [],
        structuralRange: { pageRanges: [{ start: 3, end: 5 }] },
        pageCount: 12,
        version: 'sha256-pdf-v1',
      },
    ],
    inlineWorkspaceMentions: [
      { path: 'scripts/check.py', isDirectory: false, shortCode: 'M1' },
    ],
    shortCodeIndex: [
      { code: 'N1', kind: 'node', nodeId: 'parent-1', label: '主线问题' },
    ],
  };

  const decoded = decodeGraph({
    version: 1,
    state: {
      nodes: [
        {
          id: 'child-1',
          position: { x: 240, y: 120 },
          data: {
            kind: 'thought',
            question: '请检查 @scripts/check.py',
            response: '已核对。',
            dshTurnState: 'completed',
            turnProvenance: provenance,
          },
        },
      ],
      edges: [],
    },
  })!;

  assert.deepEqual(decoded.nodes[0].data.turnProvenance, provenance);

  const encoded = encodeGraph(decoded, decoded);
  const redecoded = decodeGraph(encoded)!;
  assert.deepEqual(redecoded.nodes[0].data.turnProvenance, provenance);

  // Clearing turnProvenance removes it cleanly on subsequent encodeGraph
  const cleared = {
    ...redecoded,
    nodes: redecoded.nodes.map(n => ({
      ...n,
      data: { ...n.data, turnProvenance: undefined },
    })),
  };
  const encodedCleared = encodeGraph(cleared, redecoded);
  const redecodedCleared = decodeGraph(encodedCleared)!;
  assert.equal(redecodedCleared.nodes[0].data.turnProvenance, undefined);

  // Invalid payloads fail closed to undefined
  assert.equal(sanitizeTurnProvenanceSnapshot({ version: 2, nodes: [] }), undefined);
  assert.equal(sanitizeTurnProvenanceSnapshot('not-an-object'), undefined);
});
