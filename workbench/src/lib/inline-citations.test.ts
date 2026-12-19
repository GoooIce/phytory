import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBranchDraft, addBranchReference, openFanInDraft } from './canvas-draft-store.ts';
import { sendDshTurn } from './canvas-turn/index.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph, encodeGraph, type WorkbenchNode } from './model.ts';
import type { TurnToolReadReceipt } from './provenance-types.ts';
import type { ResearchMaterialSnapshot } from './research-material-snapshot.ts';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { buildTurnProvenanceSnapshot, sanitizeTurnProvenanceSnapshot } from './turn-provenance.ts';
import {
  appendShortCodeLegendToPrompt,
  buildShortCodeIndex,
  collectCarriedSessionAncestors,
  extractInlineCitations,
  formatShortCodeLegendPrompt,
  resolveInlineCitation,
  tokenizeInlineCitations,
  type InlineCitationContext,
} from './inline-citations.ts';
import { useWorkbench } from '../store.ts';

function makeFixtureNodes(): WorkbenchNode[] {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'parent-node',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '父主线：初筛缓冲液 pH\n补充背景不应出现在短码标签中',
          response: '父节点完整回答：pH 7.4 表现最佳。',
          dshSessionId: 'sess-p1',
          dshPreset: 'standard',
          dshTurnSeq: 8,
        },
      },
      {
        id: 'peer-branch',
        position: { x: 0, y: 180 },
        data: {
          kind: 'thought',
          question: '对照分支：热稳定性评估',
          response: '热稳定性测试显示 40℃ 保持 92% 活性。',
        },
      },
      {
        id: 'file-pdf',
        position: { x: 0, y: 360 },
        data: {
          kind: 'file',
          question: 'assay-protocol.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/assay-protocol.pdf',
          workspacePathStatus: 'matched',
          fileVersion: 'sha256-pdf-111122223333',
          pageCount: 12,
          structuralRange: { pageRanges: [{ start: 2, end: 5 }] },
          materialPreview: { kind: 'pdf', title: 'assay-protocol.pdf', size: 12000, pageCount: 12 },
        },
      },
      {
        id: 'file-md',
        position: { x: 0, y: 520 },
        data: {
          kind: 'file',
          question: 'notes.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/notes.md',
          workspacePathStatus: 'matched',
          fileVersion: 'sha256-md-444455556666',
          lineCount: 80,
          materialPreview: { kind: 'markdown', title: 'notes.md', size: 2400, lineCount: 80 },
        },
      },
      {
        id: 'file-pptx',
        position: { x: 0, y: 680 },
        data: {
          kind: 'file',
          question: 'deck.pptx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'slides/deck.pptx',
          workspacePathStatus: 'matched',
          fileVersion: 'sha256-pptx-777788889999',
          slideCount: 15,
          companionCachePath: '.phytory/cache/deck.md',
          materialPreview: { kind: 'pptx', title: 'deck.pptx', size: 80000, slideCount: 15 },
        },
      },
      {
        id: 'exc-pdf-p3',
        position: { x: 0, y: 840 },
        data: {
          kind: 'note',
          question: '缓冲液浓度须控制在 50mM。',
          researchExcerpt: {
            version: 1,
            kind: 'pdf-text',
            sourceKind: 'pdf',
            sourceNodeId: 'file-pdf',
            filename: 'assay-protocol.pdf',
            fileVersion: 'sha256-pdf-111122223333',
            page: 3,
            anchor: { page: 3, quote: '缓冲液浓度须控制在 50mM。' },
            persistedPath: '.phytory/materials/exc-pdf-p3.md',
          },
        },
      },
      {
        id: 'mounted-script',
        position: { x: 0, y: 1000 },
        data: {
          kind: 'file',
          question: 'analyze.py',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'scripts/analyze.py',
          workspacePathStatus: 'matched',
          fileVersion: 'sha256-py-aaaa1111bbbb',
          lineCount: 140,
          materialPreview: { kind: 'text', title: 'analyze.py', size: 3200, lineCount: 140 },
        },
      },
    ],
    edges: [],
  })!;
  return graph.nodes;
}

test('Slice A: deterministic short-code index assigns N/S/E/M codes with frozen bounds, reuses S* for wired @path mentions, and emits zero overhead on standalone root turns', () => {
  const nodes = makeFixtureNodes();
  const materials: ResearchMaterialSnapshot[] = [
    {
      kind: 'file-ref',
      nodeId: 'file-pdf',
      name: 'assay-protocol.pdf',
      mention: '@docs/assay-protocol.pdf',
      summary: 'PDF（12 页）',
      resolvedPath: 'docs/assay-protocol.pdf',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: [],
      materialKind: 'pdf',
      pageCount: 12,
      version: 'sha256-pdf-111122223333',
    },
    {
      kind: 'file-ref',
      nodeId: 'file-pptx',
      name: 'deck.pptx',
      mention: '@slides/deck.pptx',
      summary: 'PPTX（15 页幻灯片）',
      resolvedPath: 'slides/deck.pptx',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: [],
      materialKind: 'pptx',
      version: 'sha256-pptx-777788889999',
    },
    {
      kind: 'excerpt',
      nodeId: 'exc-pdf-p3',
      text: '缓冲液浓度须控制在 50mM。',
      provenance: {
        kind: 'pdf-text',
        sourceKind: 'pdf',
        sourceNodeId: 'file-pdf',
        filename: 'assay-protocol.pdf',
        fileVersion: 'sha256-pdf-111122223333',
        page: 3,
        anchor: { page: 3, quote: '缓冲液浓度须控制在 50mM。' },
      },
      persistedPath: '.phytory/materials/exc-pdf-p3.md',
      mention: '@.phytory/materials/exc-pdf-p3.md',
    },
  ];

  // 1. Carry turn with extra output-cited node, Reference Sources, Excerpt, and both wired + unwired inline @path
  const snapshot = buildTurnProvenanceSnapshot({
    question: '结合 @docs/assay-protocol.pdf、@scripts/analyze.py 和 @data/unmounted.csv 核查结论',
    strategy: {
      kind: 'continue',
      sessionId: 'sess-p1',
      preset: 'standard',
      carryParentId: 'parent-node',
      compileContext: false,
      extraSourceIds: ['peer-branch', 'file-pdf', 'file-pptx', 'exc-pdf-p3'],
    },
    sourceNodeIds: ['parent-node', 'peer-branch', 'file-pdf', 'file-pptx', 'exc-pdf-p3'],
    nodes,
    materials,
    capturedAt: '2026-12-02T09:00:00.000Z',
  });

  assert.ok(snapshot.shortCodeIndex, 'shortCodeIndex must be populated when upstream sources exist');
  assert.deepEqual(
    snapshot.shortCodeIndex.map(e => [e.code, e.kind, e.nodeId ?? e.workspacePath]),
    [
      ['N1', 'node', 'parent-node'],
      ['N2', 'node', 'peer-branch'],
      ['S1', 'source', 'file-pdf'],
      ['S2', 'source', 'file-pptx'],
      ['E1', 'excerpt', 'exc-pdf-p3'],
      ['M1', 'mention', 'mounted-script'],
      ['M2', 'mention', 'data/unmounted.csv'],
    ],
  );

  // Structural bounds & companionCachePath frozen cleanly
  const s1 = snapshot.shortCodeIndex.find(e => e.code === 'S1')!;
  assert.deepEqual(s1.bounds, { pageCount: 12 });
  assert.equal(s1.fileVersion, 'sha256-pdf-111122223333');
  assert.equal(s1.sourceKind, 'pdf');

  const s2 = snapshot.shortCodeIndex.find(e => e.code === 'S2')!;
  assert.deepEqual(s2.bounds, { slideCount: 15 });
  assert.equal(s2.companionCachePath, '.phytory/cache/deck.md');
  assert.equal(s2.sourceKind, 'pptx');

  const e1 = snapshot.shortCodeIndex.find(e => e.code === 'E1')!;
  assert.equal(e1.sourceNodeId, 'file-pdf');
  assert.deepEqual(e1.excerptAnchor, { page: 3, quote: '缓冲液浓度须控制在 50mM。' });

  const m1 = snapshot.shortCodeIndex.find(e => e.code === 'M1')!;
  assert.equal(m1.nodeId, 'mounted-script');
  assert.equal(m1.workspacePath, 'scripts/analyze.py');
  assert.deepEqual(m1.bounds, { lineCount: 140 });

  // Short codes mirrored onto TurnInputNodeSnapshot & TurnInlineMentionSnapshot
  assert.equal(snapshot.nodes.find(n => n.nodeId === 'parent-node')?.shortCode, 'N1');
  assert.equal(snapshot.nodes.find(n => n.nodeId === 'peer-branch')?.shortCode, 'N2');
  assert.equal(snapshot.nodes.find(n => n.nodeId === 'file-pdf')?.shortCode, 'S1');
  assert.equal(snapshot.nodes.find(n => n.nodeId === 'exc-pdf-p3')?.shortCode, 'E1');
  assert.equal(snapshot.inlineWorkspaceMentions.find(m => m.path === 'docs/assay-protocol.pdf')?.shortCode, 'S1');
  assert.equal(snapshot.inlineWorkspaceMentions.find(m => m.path === 'scripts/analyze.py')?.shortCode, 'M1');
  assert.equal(snapshot.inlineWorkspaceMentions.find(m => m.path === 'data/unmounted.csv')?.shortCode, 'M2');

  // Prompt legend formatting is compact, deterministic, and does NOT leak parent's full answer text
  const legend = formatShortCodeLegendPrompt(snapshot.shortCodeIndex, snapshot.nodes);
  assert.match(legend, /\[N1\].*父主线：初筛缓冲液 pH/);
  assert.doesNotMatch(legend, /父节点完整回答/);
  assert.match(legend, /\[N2\].*对照分支：热稳定性评估/);
  assert.match(legend, /\[S1\].*docs\/assay-protocol\.pdf.*12/);
  assert.match(legend, /\[S2\].*slides\/deck\.pptx.*15/);
  assert.match(legend, /\[E1\].*assay-protocol\.pdf/);
  assert.match(legend, /\[M1\].*scripts\/analyze\.py.*140/);
  assert.match(legend, /\[M2\].*data\/unmounted\.csv/);

  // Deterministic across repeated calls
  const again = buildShortCodeIndex({
    inputNodes: snapshot.nodes,
    materials: snapshot.materials,
    inlineWorkspaceMentions: snapshot.inlineWorkspaceMentions,
    nodes,
  });
  assert.deepEqual(again.shortCodeIndex, snapshot.shortCodeIndex);

  // 2. Standalone root turn with ZERO sources & ZERO @path mentions -> ZERO short-code overhead!
  const rootSnapshot = buildTurnProvenanceSnapshot({
    question: '请解释 Michaelis-Menten 动力学假设',
    strategy: { kind: 'create', preset: 'standard', compileContext: false, passMode: 'output-citation' },
    sourceNodeIds: [],
    nodes,
    materials: [],
    capturedAt: '2026-12-02T09:05:00.000Z',
  });
  assert.equal(rootSnapshot.shortCodeIndex, undefined);
  assert.equal(formatShortCodeLegendPrompt(rootSnapshot.shortCodeIndex), '');
  assert.equal(
    appendShortCodeLegendToPrompt('请解释 Michaelis-Menten 动力学假设', rootSnapshot.shortCodeIndex),
    '请解释 Michaelis-Menten 动力学假设',
  );

  // 3. Standalone root turn WITH inline @path mention DOES get [M1]
  const rootMentionSnapshot = buildTurnProvenanceSnapshot({
    question: '请检查 @docs/notes.md 中的假设列表',
    strategy: { kind: 'create', preset: 'standard', compileContext: false, passMode: 'output-citation' },
    sourceNodeIds: [],
    nodes,
    materials: [],
    capturedAt: '2026-12-02T09:06:00.000Z',
  });
  assert.equal(rootMentionSnapshot.shortCodeIndex?.length, 1);
  assert.equal(rootMentionSnapshot.shortCodeIndex?.[0].code, 'M1');
  assert.deepEqual(rootMentionSnapshot.shortCodeIndex?.[0].bounds, { lineCount: 80 });

  // 4. Graph model encode/decode round-trip preserves full ShortCodeEntry bounds & excerptAnchor losslessly
  const decoded = decodeGraph({
    version: 1,
    state: {
      nodes: [
        {
          id: 'child-rt',
          position: { x: 200, y: 100 },
          data: {
            kind: 'thought',
            question: 'roundtrip',
            response: 'done',
            dshTurnState: 'completed',
            turnProvenance: snapshot,
          },
        },
      ],
      edges: [],
    },
  })!;
  const redecoded = decodeGraph(encodeGraph(decoded, decoded))!;
  assert.deepEqual(redecoded.nodes[0].data.turnProvenance, snapshot);

  // Malformed shortCodeIndex items fail closed cleanly
  const sanitizedBad = sanitizeTurnProvenanceSnapshot({
    ...snapshot,
    shortCodeIndex: [
      { code: 'INVALID', kind: 'node', label: 'bad' },
      { code: 'N1', kind: 'bogus', label: 'bad kind' },
      { code: 'S1', kind: 'source', label: 'ok.pdf', bounds: { pageCount: -5, lineCount: 40 } },
    ],
  });
  assert.deepEqual(sanitizedBad?.shortCodeIndex, [
    { code: 'S1', kind: 'source', label: 'ok.pdf', bounds: { lineCount: 40 } },
  ]);
});

test('Slice B: two-tier citation classifier strictly separates verified vs self-annotated across nodes, excerpts, files, partial read ranges, bounds, failed reads, and @path', () => {
  const nodes = makeFixtureNodes();
  const materials: ResearchMaterialSnapshot[] = [
    {
      kind: 'file-ref',
      nodeId: 'file-pdf',
      name: 'assay-protocol.pdf',
      mention: '@docs/assay-protocol.pdf',
      summary: 'PDF（12 页）',
      resolvedPath: 'docs/assay-protocol.pdf',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: [],
      materialKind: 'pdf',
      pageCount: 12,
      version: 'sha256-pdf-111122223333',
    },
    {
      kind: 'file-ref',
      nodeId: 'file-md',
      name: 'notes.md',
      mention: '@docs/notes.md',
      summary: 'Markdown（80 行）',
      resolvedPath: 'docs/notes.md',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: [],
      materialKind: 'markdown',
      version: 'sha256-md-444455556666',
    },
    {
      kind: 'file-ref',
      nodeId: 'file-pptx',
      name: 'deck.pptx',
      mention: '@slides/deck.pptx',
      summary: 'PPTX（15 页幻灯片）',
      resolvedPath: 'slides/deck.pptx',
      pathStatus: 'matched',
      isDirectory: false,
      selectedColumns: [],
      materialKind: 'pptx',
      version: 'sha256-pptx-777788889999',
    },
    {
      kind: 'excerpt',
      nodeId: 'exc-pdf-p3',
      text: '缓冲液浓度须控制在 50mM。',
      provenance: {
        kind: 'pdf-text',
        sourceKind: 'pdf',
        sourceNodeId: 'file-pdf',
        filename: 'assay-protocol.pdf',
        fileVersion: 'sha256-pdf-111122223333',
        page: 3,
        anchor: { page: 3, quote: '缓冲液浓度须控制在 50mM。' },
      },
      persistedPath: '.phytory/materials/exc-pdf-p3.md',
    },
  ];

  const provenance = buildTurnProvenanceSnapshot({
    question: '参考 @scripts/analyze.py 和 @data/unread.csv 核验',
    strategy: {
      kind: 'continue',
      sessionId: 'sess-p1',
      preset: 'standard',
      carryParentId: 'parent-node',
      compileContext: false,
      extraSourceIds: ['peer-branch', 'file-pdf', 'file-md', 'file-pptx', 'exc-pdf-p3'],
    },
    sourceNodeIds: ['parent-node', 'peer-branch', 'file-pdf', 'file-md', 'file-pptx', 'exc-pdf-p3'],
    nodes,
    materials,
    capturedAt: '2026-12-02T09:10:00.000Z',
  });

  const receipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-p1',
    turn: 2,
    extractedAt: '2026-12-02T09:11:00.000Z',
    entries: [
      // S1 (PDF 12 pages): whole-file ok read
      { id: 'r1', kind: 'file-read', tool: 'read_pdf', status: 'ok', path: 'docs/assay-protocol.pdf' },
      // S2 (MD 80 lines): two contiguous partial ok reads covering L10-20 and L21-30 -> merged [10, 30]
      { id: 'r2', kind: 'file-read', tool: 'read', status: 'ok', path: 'docs/notes.md', lineRange: { start: 10, end: 20 } },
      { id: 'r3', kind: 'file-read', tool: 'read', status: 'ok', path: 'docs/notes.md', lineRange: { start: 21, end: 30 } },
      // S3 (PPTX 15 slides): read via companion cache path
      { id: 'r4', kind: 'file-read', tool: 'read', status: 'ok', path: '.phytory/cache/deck.md' },
      // M1 (scripts/analyze.py): ERRORED read — MUST NOT grant verified!
      { id: 'r5', kind: 'file-read', tool: 'read', status: 'error', path: 'scripts/analyze.py', errorDetail: 'EACCES' },
      // Unwired file discovered and read ok by tool
      { id: 'r6', kind: 'file-read', tool: 'read', status: 'ok', path: 'scripts/helper.py', lineRange: { start: 1, end: 50 } },
    ],
  };

  const ctx: InlineCitationContext = {
    provenance,
    toolReadReceipt: receipt,
    nodes,
  };

  // --- Upstream nodes [N*] ---
  const n1 = resolveInlineCitation('[N1]', ctx)!;
  assert.equal(n1.tier, 'verified');
  assert.equal(n1.targetKind, 'node');
  assert.equal(n1.targetNodeId, 'parent-node');
  assert.match(n1.reason, /已核验/);

  const n2 = resolveInlineCitation('[N2]', ctx)!;
  assert.equal(n2.tier, 'verified');
  assert.equal(n2.targetNodeId, 'peer-branch');

  const nBadAnchor = resolveInlineCitation('[N1:p3]', ctx)!;
  assert.equal(nBadAnchor.tier, 'self-annotated');
  assert.match(nBadAnchor.reason, /模型自注 · 未经工具实读核验/);

  const nUnknown = resolveInlineCitation('[N99]', ctx)!;
  assert.equal(nUnknown.tier, 'self-annotated');
  assert.match(nUnknown.reason, /模型自注 · 未经工具实读核验/);
  assert.match(nUnknown.reason, /未注册短码/);

  // --- Source Excerpt [E*] ---
  const e1 = resolveInlineCitation('[E1]', ctx)!;
  assert.equal(e1.tier, 'verified');
  assert.equal(e1.targetKind, 'excerpt');
  assert.equal(e1.targetNodeId, 'exc-pdf-p3');
  assert.equal(e1.sourceNodeId, 'file-pdf');
  assert.equal(e1.anchor?.page, 3);

  const eConflict = resolveInlineCitation('[E1:p9]', ctx)!;
  assert.equal(eConflict.tier, 'self-annotated');

  // --- Reference Source S1 (PDF 12 pages, whole-file ok read) ---
  const s1Bare = resolveInlineCitation('[S1]', ctx)!;
  assert.equal(s1Bare.tier, 'verified');
  assert.equal(s1Bare.targetNodeId, 'file-pdf');

  const s1p3 = resolveInlineCitation('[S1:p3]', ctx)!;
  assert.equal(s1p3.tier, 'verified');
  assert.equal(s1p3.anchor?.page, 3);
  assert.match(s1p3.reason, /已核验/);

  const s1p12 = resolveInlineCitation('[S1:p12]', ctx)!;
  assert.equal(s1p12.tier, 'verified');
  assert.equal(s1p12.anchor?.page, 12);

  const s1p999 = resolveInlineCitation('[S1:p999]', ctx)!;
  assert.equal(s1p999.tier, 'self-annotated');
  assert.match(s1p999.reason, /模型自注 · 未经工具实读核验/);
  assert.match(s1p999.reason, /12/);

  const s1p0 = resolveInlineCitation('[S1:p0]', ctx)!;
  assert.equal(s1p0.tier, 'self-annotated');

  const s1Rev = resolveInlineCitation('[S1:p5-3]', ctx)!;
  assert.equal(s1Rev.tier, 'self-annotated');

  // --- Reference Source S2 (MD 80 lines, merged partial ok reads L10-30) ---
  const s2Span = resolveInlineCitation('[S2:L15-25]', ctx)!;
  assert.equal(s2Span.tier, 'verified');
  assert.equal(s2Span.anchor?.startLine, 15);
  assert.equal(s2Span.anchor?.endLine, 25);

  const s2OutsideReadWindow = resolveInlineCitation('[S2:L45-55]', ctx)!;
  assert.equal(s2OutsideReadWindow.tier, 'self-annotated');
  assert.match(s2OutsideReadWindow.reason, /模型自注 · 未经工具实读核验/);
  assert.match(s2OutsideReadWindow.reason, /实读范围/);

  const s2OutOfBounds = resolveInlineCitation('[S2:L10-95]', ctx)!;
  assert.equal(s2OutOfBounds.tier, 'self-annotated');
  assert.match(s2OutOfBounds.reason, /80/);

  // --- Reference Source S3 (PPTX 15 slides, companion cache ok read) ---
  const s3Slide4 = resolveInlineCitation('[S3:s4]', ctx)!;
  assert.equal(s3Slide4.tier, 'verified');
  assert.equal(s3Slide4.anchor?.slideNumber, 4);

  const s3Slide15 = resolveInlineCitation('[S3:slide15]', ctx)!;
  assert.equal(s3Slide15.tier, 'verified');
  assert.equal(s3Slide15.anchor?.slideNumber, 15);

  const s3Slide16 = resolveInlineCitation('[S3:slide16]', ctx)!;
  assert.equal(s3Slide16.tier, 'self-annotated');
  assert.match(s3Slide16.reason, /15/);

  // --- Failed read (M1) vs unread file (M2) vs unknown code (S99) ---
  const m1Err = resolveInlineCitation('[M1]', ctx)!;
  assert.equal(m1Err.tier, 'self-annotated');
  assert.match(m1Err.reason, /模型自注 · 未经工具实读核验/);
  assert.match(m1Err.reason, /失败/);

  const m2Unread = resolveInlineCitation('[M2]', ctx)!;
  assert.equal(m2Unread.tier, 'self-annotated');
  assert.match(m2Unread.reason, /模型自注 · 未经工具实读核验/);
  assert.match(m2Unread.reason, /未实读/);

  const s99 = resolveInlineCitation('[S99]', ctx)!;
  assert.equal(s99.tier, 'self-annotated');
  assert.match(s99.reason, /未注册短码/);

  // --- Partial pageRange receipt check ---
  const partialPdfCtx: InlineCitationContext = {
    provenance,
    toolReadReceipt: {
      version: 1,
      sessionId: 'sess-p1',
      extractedAt: '2026-12-02T09:12:00.000Z',
      entries: [
        { id: 'rp1', kind: 'file-read', tool: 'read_pdf', status: 'ok', path: 'docs/assay-protocol.pdf', pageRange: { start: 2, end: 4 } },
      ],
    },
    nodes,
  };
  assert.equal(resolveInlineCitation('[S1:p3]', partialPdfCtx)?.tier, 'verified');
  assert.equal(resolveInlineCitation('[S1:p8]', partialPdfCtx)?.tier, 'self-annotated');

  // --- Inline @path citations ---
  const atPdf = resolveInlineCitation('@docs/assay-protocol.pdf', ctx)!;
  assert.equal(atPdf.tier, 'verified');
  assert.equal(atPdf.targetNodeId, 'file-pdf');
  assert.equal(atPdf.targetPath, 'docs/assay-protocol.pdf');

  const atMdInRange = resolveInlineCitation('@docs/notes.md:L12-22', ctx)!;
  assert.equal(atMdInRange.tier, 'verified');
  assert.equal(atMdInRange.anchor?.startLine, 12);
  assert.equal(atMdInRange.anchor?.endLine, 22);

  const atMdOutRange = resolveInlineCitation('@docs/notes.md:L60-70', ctx)!;
  assert.equal(atMdOutRange.tier, 'self-annotated');

  const atHelper = resolveInlineCitation('@scripts/helper.py', ctx)!;
  assert.equal(atHelper.tier, 'verified');
  assert.equal(atHelper.targetPath, 'scripts/helper.py');
  assert.equal(atHelper.targetNodeId, undefined);

  const atHallucinated = resolveInlineCitation('@data/hallucinated.csv', ctx)!;
  assert.equal(atHallucinated.tier, 'self-annotated');
  assert.match(atHallucinated.reason, /模型自注 · 未经工具实读核验/);

  const atErrored = resolveInlineCitation('@scripts/analyze.py', ctx)!;
  assert.equal(atErrored.tier, 'self-annotated');

  // --- Streaming stability: [N1]/[E1] verify immediately from frozen snapshot; file reads wait for receipt; incomplete tail stays text ---
  const streamingCtx: InlineCitationContext = {
    provenance,
    toolReadReceipt: undefined,
    nodes,
    isStreaming: true,
  };
  assert.equal(resolveInlineCitation('[N1]', streamingCtx)?.tier, 'verified');
  assert.equal(resolveInlineCitation('[E1]', streamingCtx)?.tier, 'verified');
  const streamingS1 = resolveInlineCitation('[S1:p3]', streamingCtx)!;
  assert.equal(streamingS1.tier, 'self-annotated');
  assert.match(streamingS1.reason, /模型自注 · 未经工具实读核验/);
  assert.match(streamingS1.reason, /生成中/);

  // --- Tokenization hygiene & streaming stability ---
  const tokens = tokenizeInlineCitations(
    '依据 [N1]、[S1:p3] 及 @docs/notes.md，忽略 user@example.com、@「父主线」和未闭合尾巴 [S1:',
    ctx,
  );
  const matchedRaws = tokens.filter(t => t.type === 'citation').map(t => t.citation.raw);
  assert.deepEqual(matchedRaws, ['[N1]', '[S1:p3]', '@docs/notes.md']);
  assert.equal(tokens.map(t => (t.type === 'text' ? t.text : t.citation.raw)).join(''),
    '依据 [N1]、[S1:p3] 及 @docs/notes.md，忽略 user@example.com、@「父主线」和未闭合尾巴 [S1:');

  // --- Markdown AST immunity: NEVER parse inside inline code, fenced code, math, links, footnotes ---
  const markdown = [
    '# 核验结论 [N1]',
    '',
    '正文结论见 **[S1:p3]** 与 [E1]，并参考 @scripts/helper.py。',
    '',
    '行内代码 `[S1:p3] @docs/notes.md` 与公式 $x_{[N1]} + y_{[S2]}$ 与链接 [查看 [S1] 和 @docs/notes.md](https://example.com) 及脚注 [^N1] 绝不能误解析。',
    '',
    '```python',
    '# [N1] [S1:p3] [S99] @docs/assay-protocol.pdf',
    'x = arr[N1]',
    '```',
    '',
    '$$',
    '\\sum_{[S1]} a_i = [N2]',
    '$$',
    '',
    '> 引用块内 [S3:slide4] 与未核验 [S99]',
    '',
    '| 项目 | 出处 |',
    '| --- | --- |',
    '| 表格单元格 | [S2:L12-18] |',
  ].join('\n');

  const extracted = extractInlineCitations(markdown, ctx);
  assert.deepEqual(
    extracted.map(c => [c.raw, c.tier]),
    [
      ['[N1]', 'verified'],
      ['[S1:p3]', 'verified'],
      ['[E1]', 'verified'],
      ['@scripts/helper.py', 'verified'],
      ['[S3:slide4]', 'verified'],
      ['[S99]', 'self-annotated'],
      ['[S2:L12-18]', 'verified'],
    ],
  );
});

test('Slice A/B integration: sendDshTurn injects deterministic short-code legend on carry, fan-in, and root+@path turns, and injects ZERO overhead on standalone root turns', async t => {
  const submittedPrompts: string[] = [];
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'localStorage', 'indexedDB', 'fetch']) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const storage = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => { storage.clear(); },
    get length() { return storage.size; },
    key: (i: number) => [...storage.keys()][i] ?? null,
  };
  let sessionSeq = 0;
  const rpcBySession = new Map<string, string>();
  const mockWin = {
    localStorage: mockLocalStorage,
    __dshThoughtDagHost: {
      canvasExecution: {
        create: async () => { sessionSeq += 1; return `sess-sc-${sessionSeq}`; },
        observe: async (sid: string) => ({
          release: () => {},
          submit: async (promptText: string, before: (rpcId: string) => Promise<void>) => {
            submittedPrompts.push(promptText);
            const rpcId = `rpc-${sid}-${submittedPrompts.length}`;
            rpcBySession.set(sid, rpcId);
            await before(rpcId);
            return { accepted: true };
          },
        }),
      },
    },
  };
  const database = new Map<string, unknown>();
  let idbQueue: Promise<void> = Promise.resolve();
  const mockIndexedDb = {
    open: () => {
      const request: {
        result: unknown;
        onsuccess?: () => void;
        onupgradeneeded?: () => void;
      } = {
        result: {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          transaction: () => {
            const writes = new Map<string, unknown>();
            const deleted = new Set<string>();
            const reqs: Array<() => void> = [];
            let active = false;
            const tx: Record<string, unknown> = {
              oncomplete: undefined,
              onerror: undefined,
              onabort: undefined,
              abort: () => {},
              objectStore: () => ({
                transaction: tx,
                get: (key: string) => {
                  const read: { result?: unknown; onsuccess?: () => void } = {};
                  const run = () => {
                    read.result = deleted.has(key)
                      ? undefined
                      : (writes.has(key) ? structuredClone(writes.get(key)) : structuredClone(database.get(key)));
                    read.onsuccess?.();
                  };
                  if (active) queueMicrotask(run);
                  else reqs.push(run);
                  return read;
                },
                put: (value: unknown, key: string) => {
                  deleted.delete(key);
                  writes.set(key, structuredClone(value));
                },
                delete: (key: string) => {
                  writes.delete(key);
                  deleted.add(key);
                },
              }),
            };
            idbQueue = idbQueue.then(() => new Promise<void>(done => {
              active = true;
              for (const fn of reqs) queueMicrotask(fn);
              setImmediate(() => {
                for (const [k, v] of writes) database.set(k, v);
                for (const k of deleted) database.delete(k);
                if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                active = false;
                done();
              });
            }));
            return tx;
          },
        },
      };
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
  Object.defineProperty(globalThis, 'window', { value: mockWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: mockLocalStorage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'indexedDB', { value: mockIndexedDb, configurable: true, writable: true });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url);
    if (url.includes('/events')) {
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }
    const matchedSid = [...rpcBySession.keys()].find(sid => url.includes(encodeURIComponent(sid)) || url.includes(sid));
    if (!matchedSid) return new Response('', { status: 200 });
    const rpcId = rpcBySession.get(matchedSid)!;
    const logBody = [
      { type: 'session', id: matchedSid, cwd: '/repo/lab' },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId }, content: 'q' } },
      { type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: '完成 [N1]' } } },
      { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(e => JSON.stringify(e)).join('\n');
    return new Response(logBody, { status: 200 });
  }) as typeof fetch;
  t.after(() => {
    for (const [key, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const projectId = await createWorkbenchProject('Slice3 短码注入集成');
  const graph = decodeGraph({
    nodes: [
      { id: 'root-plain', data: { kind: 'thought', question: '', response: '', dshTurnState: 'draft' } },
      { id: 'root-mention', data: { kind: 'thought', question: '', response: '', dshTurnState: 'draft' } },
      {
        id: 'parent-carry',
        data: {
          kind: 'thought',
          question: '父主线：测定反应速率',
          response: '父回答：k=0.42',
          dshSessionId: 'sess-existing-parent',
          dshPreset: 'standard',
          dshTurnSeq: 4,
        },
      },
      { id: 'branch-b', data: { kind: 'thought', question: '对照分支 B', response: '对照结论 B' } },
      {
        id: 'doc-1',
        data: {
          kind: 'file',
          question: 'protocol.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/protocol.pdf',
          workspacePathStatus: 'matched',
          pageCount: 10,
          materialPreview: { kind: 'pdf', title: 'protocol.pdf', size: 1024, pageCount: 10 },
        },
      },
    ],
    edges: [],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice3 短码注入集成', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Slice3 短码注入集成',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  const waitDone = async (id: string) => {
    for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(n => n.id === id)?.data.dshTurnState !== 'completed'; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };

  // 1) Standalone root turn without sources or @path -> ZERO prompt overhead!
  await sendDshTurn('root-plain', '什么是酶动力学？', { preset: 'standard' });
  await waitDone('root-plain');
  assert.equal(submittedPrompts[0], '什么是酶动力学？');
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === 'root-plain')?.data.turnProvenance?.shortCodeIndex, undefined);

  // 2) Standalone root turn WITH inline @path -> injects [M1] legend
  await sendDshTurn('root-mention', '请核对 @docs/protocol.pdf 的实验条件', { preset: 'standard' });
  await waitDone('root-mention');
  assert.match(submittedPrompts[1], /\[本轮引用短码索引/);
  assert.match(submittedPrompts[1], /\[M1\].*docs\/protocol\.pdf/);
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === 'root-mention')?.data.turnProvenance?.shortCodeIndex?.[0].code, 'M1');

  // 3) Pure single-parent carry turn (no extra sources) -> injects [N1] legend WITHOUT re-packing parent answer!
  const carryId = openBranchDraft('parent-carry', { initialGoal: '进一步检验温度依赖性' });
  const s1 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice3 短码注入集成', nodes: s1.nodes, edges: s1.edges }, graph);
  await sendDshTurn(carryId, '进一步检验温度依赖性', { preset: 'standard' });
  await waitDone(carryId);
  assert.match(submittedPrompts[2], /\[N1\] 上游节点（延续会话）：父主线：测定反应速率/);
  assert.doesNotMatch(submittedPrompts[2], /父回答：k=0\.42/);

  // 4) Fan-in output-citation turn -> injects [N1], [N2], [S1]
  const fanInId = openFanInDraft(['parent-carry', 'branch-b']);
  addBranchReference(fanInId, 'doc-1');
  const s2 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice3 短码注入集成', nodes: s2.nodes, edges: s2.edges }, graph);
  await sendDshTurn(fanInId, '汇总比较两条线索与 protocol.pdf', { preset: 'standard' });
  await waitDone(fanInId);
  assert.match(submittedPrompts[3], /\[N1\].*父主线：测定反应速率/);
  assert.match(submittedPrompts[3], /\[N2\].*对照分支 B/);
  assert.match(submittedPrompts[3], /\[S1\].*protocol\.pdf/);
});

test('Fix #9: carried-session ancestor reads (stopping at output-citation cuts), script/command reads, and wired bare [S*] input skeletons verify accurately', () => {
  const nodes = makeFixtureNodes();
  const pdfMat: ResearchMaterialSnapshot = {
    kind: 'file-ref',
    nodeId: 'file-pdf',
    name: 'assay-protocol.pdf',
    mention: '@docs/assay-protocol.pdf',
    summary: 'PDF（12 页）',
    resolvedPath: 'docs/assay-protocol.pdf',
    pathStatus: 'matched',
    isDirectory: false,
    selectedColumns: [],
    materialKind: 'pdf',
    pageCount: 12,
    version: 'sha256-pdf-111122223333',
  };
  const mdMat: ResearchMaterialSnapshot = {
    kind: 'file-ref',
    nodeId: 'file-md',
    name: 'notes.md',
    mention: '@docs/notes.md',
    summary: 'Markdown（80 行）',
    resolvedPath: 'docs/notes.md',
    pathStatus: 'matched',
    isDirectory: false,
    selectedColumns: [],
    materialKind: 'markdown',
    version: 'sha256-md-444455556666',
  };

  // --- 1) Wired bare [S*] input snapshot vs tool-read vs sub-anchor vs failed read ---
  const wiredProv = buildTurnProvenanceSnapshot({
    question: '对照 @data/unwired-mention.csv 审阅资料',
    strategy: { kind: 'create', preset: 'standard', compileContext: true, passMode: 'output-citation' },
    sourceNodeIds: ['file-pdf', 'file-md'],
    nodes,
    materials: [pdfMat, mdMat],
    capturedAt: '2026-12-02T10:00:00Z',
  });

  // Zero tool reads in this turn:
  const emptyReceipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-skel',
    turn: 1,
    extractedAt: '2026-12-02T10:01:00Z',
    entries: [],
  };
  const skelCtx: InlineCitationContext = {
    provenance: wiredProv,
    toolReadReceipt: emptyReceipt,
    nodes,
  };

  // Bare [S1] in frozen provenance.materials with no errors -> verified as wired skeleton
  const bareS1 = resolveInlineCitation('[S1]', skelCtx)!;
  assert.equal(bareS1.tier, 'verified');
  assert.equal(bareS1.targetNodeId, 'file-pdf');
  assert.match(bareS1.reason, /已核验：本轮输入快照已挂接（结构骨架）/);

  // Specific sub-anchor [S1:p3] or [S2:L10-20] STILL strictly requires ok tool/script read!
  assert.equal(resolveInlineCitation('[S1:p3]', skelCtx)?.tier, 'self-annotated');
  assert.equal(resolveInlineCitation('[S2:L10-20]', skelCtx)?.tier, 'self-annotated');

  // Unwired inline mention [M1] (not in provenance.materials) STILL requires tool read!
  assert.equal(resolveInlineCitation('[M1]', skelCtx)?.tier, 'self-annotated');

  // Tool read present -> distinguishes「已核验：宿主工具实读」vs「已核验：本轮输入快照已挂接（结构骨架）」
  const directReadReceipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-skel',
    turn: 1,
    extractedAt: '2026-12-02T10:01:00Z',
    entries: [
      { id: 'r-ok', kind: 'file-read', tool: 'read', status: 'ok', path: 'docs/assay-protocol.pdf' },
      { id: 'r-err', kind: 'file-read', tool: 'read', status: 'error', path: 'docs/notes.md', errorDetail: 'EACCES' },
    ],
  };
  const directReadCtx: InlineCitationContext = {
    provenance: wiredProv,
    toolReadReceipt: directReadReceipt,
    nodes,
  };
  const bareS1Read = resolveInlineCitation('[S1]', directReadCtx)!;
  assert.equal(bareS1Read.tier, 'verified');
  assert.match(bareS1Read.reason, /已核验：宿主工具实读/);
  // Failed tool read downgrades even bare wired [S2] to self-annotated!
  const bareS2Err = resolveInlineCitation('[S2]', directReadCtx)!;
  assert.equal(bareS2Err.tier, 'self-annotated');
  assert.match(bareS2Err.reason, /失败/);

  // --- 2) Script/command (`bash`/`python`) reads ---
  const scriptReceipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-script',
    turn: 1,
    extractedAt: '2026-12-02T10:02:00Z',
    entries: [
      { id: 'cmd-pdf', kind: 'command', tool: 'bash', status: 'ok', summary: 'python3 -c "import pypdf; r = pypdf.PdfReader(\'docs/assay-protocol.pdf\'); print(len(r.pages))"' },
      { id: 'cmd-ls-only', kind: 'command', tool: 'bash', status: 'ok', summary: 'ls -la docs/notes.md' },
      { id: 'cmd-fail', kind: 'command', tool: 'bash', status: 'error', summary: 'python3 analyze.py data/unwired-mention.csv', errorDetail: 'exit code 1' },
    ],
  };
  const scriptCtx: InlineCitationContext = {
    provenance: wiredProv,
    toolReadReceipt: scriptReceipt,
    nodes,
  };
  const s1ScriptBare = resolveInlineCitation('[S1]', scriptCtx)!;
  assert.equal(s1ScriptBare.tier, 'verified');
  assert.match(s1ScriptBare.reason, /已核验：宿主脚本实读/);

  const s1ScriptPage = resolveInlineCitation('[S1:p3]', scriptCtx)!;
  assert.equal(s1ScriptPage.tier, 'verified');
  assert.equal(s1ScriptPage.anchor?.page, 3);
  assert.match(s1ScriptPage.reason, /已核验：宿主脚本实读/);

  // Out-of-bounds sub-anchor STILL downgrades even with ok script read!
  assert.equal(resolveInlineCitation('[S1:p999]', scriptCtx)?.tier, 'self-annotated');
  // ls-only command does NOT verify sub-anchor on S2!
  assert.equal(resolveInlineCitation('[S2:L10-20]', scriptCtx)?.tier, 'self-annotated');
  // Failed command NEVER verifies M1!
  assert.equal(resolveInlineCitation('[M1]', scriptCtx)?.tier, 'self-annotated');

  // --- 3) Carried-session ancestor receipts (stopping strictly at output-citation cuts) ---
  const parentReceipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-chain',
    turn: 1,
    extractedAt: '2026-12-02T10:05:00Z',
    entries: [
      { id: 'p-read-pdf', kind: 'file-read', tool: 'read_pdf', status: 'ok', path: 'docs/assay-protocol.pdf' },
      { id: 'p-read-md', kind: 'file-read', tool: 'read', status: 'ok', path: 'docs/notes.md', lineRange: { start: 1, end: 30 } },
    ],
  };
  const chainGraph = decodeGraph({
    nodes: [
      ...nodes,
      {
        id: 'turn-0-cut',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '截断前祖先',
          response: '旧结论',
          dshTurnState: 'completed',
          toolReadReceipt: {
            version: 1,
            sessionId: 'sess-old',
            turn: 1,
            extractedAt: '2026-12-02T09:00:00Z',
            entries: [{ id: 'old-r', kind: 'file-read', tool: 'read', status: 'ok', path: 'data/unwired-mention.csv' }],
          },
        },
      },
      {
        id: 'turn-1',
        position: { x: 200, y: 0 },
        data: {
          kind: 'thought',
          question: '主线第 1 轮',
          response: '读完协议 [S1:p3]',
          dshTurnState: 'completed',
          turnProvenance: wiredProv,
          toolReadReceipt: parentReceipt,
        },
      },
      {
        id: 'turn-2-carry',
        position: { x: 400, y: 0 },
        data: {
          kind: 'thought',
          question: '主线第 2 轮（会话延续）',
          response: '续接结论见 [S1:p3] 和 [S2:L5-15]',
          dshTurnState: 'completed',
          turnProvenance: buildTurnProvenanceSnapshot({
            requestNodeId: 'turn-2-carry',
            question: '续接追问',
            strategy: { kind: 'continue', sessionId: 'sess-chain', preset: 'standard', carryParentId: 'turn-1', compileContext: false, extraSourceIds: [] },
            sourceNodeIds: ['turn-1'],
            nodes,
            materials: [],
            capturedAt: '2026-12-02T10:06:00Z',
          }),
          toolReadReceipt: { version: 1, sessionId: 'sess-chain', turn: 2, extractedAt: '2026-12-02T10:07:00Z', entries: [] },
        },
      },
      {
        id: 'turn-2-cut',
        position: { x: 400, y: 200 },
        data: {
          kind: 'thought',
          question: '输出引用分支（截断会话）',
          response: '引用 [S1:p3]',
          dshTurnState: 'completed',
          turnProvenance: wiredProv,
          toolReadReceipt: { version: 1, sessionId: 'sess-fresh', turn: 1, extractedAt: '2026-12-02T10:07:00Z', entries: [] },
        },
      },
    ],
    edges: [
      { id: 'e-0-1', source: 'turn-0-cut', target: 'turn-1', data: { contextPassMode: 'output-citation' } },
      { id: 'e-1-2c', source: 'turn-1', target: 'turn-2-carry', data: { contextPassMode: 'session-carry' } },
      { id: 'e-1-2x', source: 'turn-1', target: 'turn-2-cut', data: { contextPassMode: 'output-citation' } },
    ],
  })!;

  const carryAncestors = collectCarriedSessionAncestors('turn-2-carry', chainGraph.nodes, chainGraph.edges);
  assert.deepEqual(carryAncestors.receipts.map(r => r.sessionId), ['sess-chain']);
  // Output-citation cut between turn-0-cut -> turn-1 MUST block sess-old!
  assert.equal(carryAncestors.receipts.some(r => r.sessionId === 'sess-old'), false);

  const cutAncestors = collectCarriedSessionAncestors('turn-2-cut', chainGraph.nodes, chainGraph.edges);
  assert.deepEqual(cutAncestors.receipts, []);

  const turn2CarryNode = chainGraph.nodes.find(n => n.id === 'turn-2-carry')!;
  const carryFollowUpCtx: InlineCitationContext = {
    provenance: turn2CarryNode.data.turnProvenance,
    toolReadReceipt: turn2CarryNode.data.toolReadReceipt,
    carriedAncestorReceipts: carryAncestors.receipts,
    carriedAncestorProvenances: carryAncestors.provenances,
    nodes: chainGraph.nodes,
  };
  // Carried follow-up verifies parent's [S1], [S1:p3], [S2:L5-15], and @docs/assay-protocol.pdf:p3!
  const carriedS1p3 = resolveInlineCitation('[S1:p3]', carryFollowUpCtx)!;
  assert.equal(carriedS1p3.tier, 'verified');
  assert.equal(carriedS1p3.targetNodeId, 'file-pdf');
  assert.equal(carriedS1p3.anchor?.page, 3);
  assert.match(carriedS1p3.reason, /延续会话上游实读/);

  const carriedS2Range = resolveInlineCitation('[S2:L5-15]', carryFollowUpCtx)!;
  assert.equal(carriedS2Range.tier, 'verified');
  // Out of parent's read window (1-30) STILL fails!
  assert.equal(resolveInlineCitation('[S2:L50-60]', carryFollowUpCtx)?.tier, 'self-annotated');
  // Cut-off turn-0-cut's read MUST NOT leak!
  assert.equal(resolveInlineCitation('@data/unwired-mention.csv', carryFollowUpCtx)?.tier, 'self-annotated');

  // Output-citation sibling (cutAncestors = []) MUST NOT verify [S1:p3] from parent!
  const turn2CutNode = chainGraph.nodes.find(n => n.id === 'turn-2-cut')!;
  const cutFollowUpCtx: InlineCitationContext = {
    provenance: turn2CutNode.data.turnProvenance,
    toolReadReceipt: turn2CutNode.data.toolReadReceipt,
    carriedAncestorReceipts: cutAncestors.receipts,
    carriedAncestorProvenances: cutAncestors.provenances,
    nodes: chainGraph.nodes,
  };
  assert.equal(resolveInlineCitation('[S1:p3]', cutFollowUpCtx)?.tier, 'self-annotated');
});

test('run_forma command summary write paths (--out/--render/--draw) do not grant false okCommandReads credit in inline citations', () => {
  const nodes = makeFixtureNodes();
  const formaReceipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-forma-cite',
    turn: 1,
    extractedAt: '2026-12-06T15:00:00.000Z',
    entries: [
      {
        id: 'c-forma-eval',
        kind: 'command',
        tool: 'run_forma',
        status: 'ok',
        summary: 'forma eval --out models/bracket.glb --render models/bracket_iso.png --draw models/bracket.svg --json models/bracket.forma',
      },
      {
        id: 'c-forma-eval:read:1',
        kind: 'file-read',
        tool: 'run_forma',
        status: 'ok',
        path: 'models/bracket.forma',
      },
      {
        id: 'c-forma-eval:artifact:1',
        kind: 'artifact-write',
        tool: 'run_forma',
        status: 'ok',
        path: 'models/bracket.glb',
      },
      {
        id: 'c-forma-eval:artifact:2',
        kind: 'artifact-write',
        tool: 'run_forma',
        status: 'ok',
        path: 'models/bracket_iso.png',
      },
      {
        id: 'c-forma-eval:artifact:3',
        kind: 'artifact-write',
        tool: 'run_forma',
        status: 'ok',
        path: 'models/bracket.svg',
      },
    ],
  };

  const provenance = buildTurnProvenanceSnapshot({
    question: '检查 @models/bracket.forma 并引用 @models/bracket.glb @models/bracket_iso.png @models/bracket.svg',
    strategy: { kind: 'create', preset: 'standard', compileContext: false, passMode: 'output-citation' },
    sourceNodeIds: [],
    nodes,
    materials: [],
    capturedAt: '2026-12-06T15:00:00.000Z',
  });

  const ctx: InlineCitationContext = {
    provenance,
    toolReadReceipt: formaReceipt,
    nodes,
  };

  // Explicit `file-read` entry verifies the input script
  assert.equal(resolveInlineCitation('@models/bracket.forma', ctx)?.tier, 'verified');

  // Output write paths appearing in `run_forma` command summary MUST NOT verify as read
  assert.equal(resolveInlineCitation('@models/bracket.glb', ctx)?.tier, 'self-annotated');
  assert.equal(resolveInlineCitation('@models/bracket_iso.png', ctx)?.tier, 'self-annotated');
  assert.equal(resolveInlineCitation('@models/bracket.svg', ctx)?.tier, 'self-annotated');
});

test('inline citation badges verify [TM:<entryId>] and [KF:<keyframeId>] strictly against ok memory-read Tool-Read Receipts', async () => {
  const { extractToolReadReceiptFromLog } = await import('./tool-read-receipt.ts');
  const log = [
    { type: 'session', id: 'sess-tm-cite', cwd: '/work/proj' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'req-tm-1' }, content: [{ type: 'text', text: 'What did I see in Zotero?' }] } },
    {
      type: 'tool/call',
      seq: 3,
      data: {
        callId: 'c-search',
        name: 'timeline_memory_search',
        arguments: JSON.stringify({ query: 'IC50', apps: ['Zotero'] }),
      },
    },
    {
      type: 'tool/result',
      seq: 4,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-search' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              apps: ['Zotero'],
              timeRange: { start: '2026-12-19T10:00:00.000Z', end: '2026-12-19T10:15:00.000Z' },
              entryIds: ['tm_101'],
              keyframeIds: ['kf_201'],
              entries: [{ id: 'tm_101', appName: 'Zotero', keyframeId: 'kf_201' }],
            }),
          }],
        },
      },
    },
    {
      type: 'tool/call',
      seq: 5,
      data: {
        callId: 'c-frame',
        name: 'timeline_memory_get_frame',
        arguments: JSON.stringify({ keyframeId: 'kf_201' }),
      },
    },
    {
      type: 'tool/result',
      seq: 6,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-frame' },
          isError: false,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                appName: 'Zotero',
                entryId: 'tm_101',
                keyframeId: 'kf_201',
                capturedAt: '2026-12-19T10:08:00.000Z',
              }),
            },
            { type: 'image', attachment: { attachmentId: 'att_1', mediaType: 'image/png', bytes: 320, width: 640, height: 360 } },
          ],
        },
      },
    },
    {
      type: 'tool/call',
      seq: 7,
      data: {
        callId: 'c-denied',
        name: 'timeline_memory_get_frame',
        arguments: JSON.stringify({ keyframeId: 'kf_denied' }),
      },
    },
    {
      type: 'tool/result',
      seq: 8,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-denied' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({ ok: false, denied: true, policyDecision: 'deny', keyframeId: 'kf_denied', error: 'blocked by ReadPolicyHook' }),
          }],
        },
      },
    },
    { type: 'turn/end', seq: 9, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(e => JSON.stringify(e)).join('\n');

  const receipt = extractToolReadReceiptFromLog(log, {
    requestId: 'req-tm-1',
    extractedAt: '2026-12-19T10:20:00.000Z',
  });

  const ctx: InlineCitationContext = { toolReadReceipt: receipt };
  const tmVerified = resolveInlineCitation('[TM:tm_101]', ctx);
  assert.ok(tmVerified);
  assert.equal(tmVerified.targetKind, 'memory');
  assert.equal(tmVerified.tier, 'verified');
  assert.match(tmVerified.reason, /Zotero/);

  const kfVerified = resolveInlineCitation('[KF:kf_201]', ctx);
  assert.ok(kfVerified);
  assert.equal(kfVerified.targetKind, 'memory');
  assert.equal(kfVerified.tier, 'verified');

  // Unread or policy-denied memory/keyframe citations MUST stay self-annotated
  assert.equal(resolveInlineCitation('[TM:tm_999]', ctx)?.tier, 'self-annotated');
  assert.equal(resolveInlineCitation('[KF:kf_denied]', ctx)?.tier, 'self-annotated');

  // Code spans stay immune while prose citations extract cleanly
  const extracted = extractInlineCitations(
    'Observed curve [TM:tm_101] and frame [KF:kf_201], ignoring `[TM:tm_101]` in code, rejecting [TM:tm_fake].',
    ctx,
  );
  assert.equal(extracted.length, 3);
  assert.deepEqual(
    extracted.map(item => [item.raw, item.tier]),
    [
      ['[TM:tm_101]', 'verified'],
      ['[KF:kf_201]', 'verified'],
      ['[TM:tm_fake]', 'self-annotated'],
    ],
  );

  // Carried ancestor memory receipt verifies in uninterrupted session-carry follow-up
  const carriedCtx: InlineCitationContext = { carriedAncestorReceipts: [receipt] };
  assert.equal(resolveInlineCitation('[TM:tm_101]', carriedCtx)?.tier, 'verified');
});
