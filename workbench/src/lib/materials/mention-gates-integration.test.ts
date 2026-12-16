import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useWorkbench } from '../../store.ts';
import {
  applyMentionSelection,
  buildWorkspaceMentionItems,
  collectCanvasMentionItems,
  detectMentionQuery,
  extractMentionedWorkspacePaths,
  findMountedWorkspacePathNode,
  pinWorkspaceMentionToCanvas,
} from '../canvas-mention-autocomplete.ts';
import { openBranchDraft } from '../canvas-draft-store.ts';
import { detectSlashQuery } from '../canvas-slash-skills.ts';
import { compileExecutionContext } from '../execution-context.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import { reconcileAndGateReferenceSources, submitInlineCanvasDraft } from '../canvas-turn/index.ts';
import { prepareResearchSubmission } from '../structured-research/index.ts';
import { snapshotResearchMaterials } from '../research-material-snapshot.ts';
import { createTestCanvasTurnEnv } from '../test-adapters.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import {
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from './reference-submission-gate.ts';
import {
  probeWorkspaceReferencePaths,
  relocateWorkspaceReferencePath,
} from './workspace-reference.ts';

const MATERIALS_DIR = dirname(fileURLToPath(import.meta.url));

const idbData = new Map<string, unknown>();
const origIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
Object.defineProperty(globalThis, 'indexedDB', {
  configurable: true,
  value: {
    open: () => {
      const req = {
        result: {
          createObjectStore: () => {},
          transaction: () => {
            const tx: Record<string, unknown> = { oncomplete: null };
            const store = {
              transaction: tx,
              get: (key: IDBValidKey) => {
                const r = { result: idbData.get(String(key)), onsuccess: null as (() => void) | null };
                queueMicrotask(() => r.onsuccess?.());
                return r;
              },
              put: (value: unknown, key: IDBValidKey) => {
                idbData.set(String(key), value);
                const r = { result: key, onsuccess: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              },
              delete: (key: IDBValidKey) => {
                idbData.delete(String(key));
                const r = { result: undefined, onsuccess: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              },
              getAllKeys: () => {
                const r = { result: [...idbData.keys()], onsuccess: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              },
            };
            tx.objectStore = () => store;
            return tx;
          },
        },
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  },
});

after(() => {
  if (origIndexedDB) Object.defineProperty(globalThis, 'indexedDB', origIndexedDB);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
});

beforeEach(() => {
  idbData.clear();
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-107',
    projectName: 'Ticket 107 集成测试',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-107',
    nodes: [],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });
});

test('Slice 1: prepareResearchSubmission fails closed on unbound local-preview, missing path, and live-probed absent files; warns without blocking on staleColumns', async () => {
  idbData.set('h-local', new File(['hello'], 'unbound-report.pdf', { type: 'application/pdf' }));
  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-local-preview',
        data: {
          kind: 'file',
          question: 'unbound-report.pdf',
          sourceOrigin: 'local-preview',
          workspacePathStatus: 'unmatched',
          researchFile: { version: 1, kind: 'local-pdf', handleId: 'h-local', name: 'unbound-report.pdf', size: 5, mode: 'copy' },
        },
      },
      {
        id: 'n-missing-ref',
        data: {
          kind: 'file',
          question: 'deleted.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/deleted.md',
          workspacePathStatus: 'missing',
          materialPreview: { kind: 'markdown', title: 'deleted.md', size: 2048 },
        },
      },
      {
        id: 'n-live-gone',
        data: {
          kind: 'file',
          question: 'renamed-on-disk.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/renamed-on-disk.csv',
          workspacePathStatus: 'matched',
          materialPreview: {
            kind: 'table',
            title: 'renamed-on-disk.csv',
            profile: { headerVersion: 1, header: ['gene', 'val'], columns: 2, rows: [['Zm01', '1']], rowCount: 1, warnings: 0 },
          },
        },
      },
      {
        id: 'n-stale-table',
        data: {
          kind: 'file',
          question: 'drifted.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/drifted.csv',
          workspacePathStatus: 'matched',
          columnSelections: [{ sheet: '', indices: [0, 1], headers: ['gene', 'old_root_len'] }],
          staleColumns: [{ sheet: '', missingColumns: ['old_root_len'], detectedAt: '2026-12-02T00:00:00Z' }],
          materialPreview: {
            kind: 'table',
            title: 'drifted.csv',
            profile: { headerVersion: 1, header: ['gene', 'shifted_col'], columns: 2, rows: [['Zm01', '999']], rowCount: 1, warnings: 0 },
          },
        },
      },
    ],
    edges: [],
  })!;

  // 1. Static inspection identifies local-preview & missing as blocking, staleColumns as non-blocking warning
  const report = inspectReferenceSourcesForSubmission(
    graph.nodes,
    ['n-local-preview', 'n-missing-ref', 'n-stale-table'],
    { workspaceId: undefined },
  );
  assert.equal(report.hasBlocking, true);
  assert.deepEqual(report.blocking.map(i => ({ id: i.nodeId, reason: i.reason })), [
    { id: 'n-local-preview', reason: 'local-preview' },
    { id: 'n-missing-ref', reason: 'missing' },
  ]);
  assert.equal(report.hasWarnings, true);
  assert.equal(report.warnings.length, 1);
  assert.equal(report.warnings[0].nodeId, 'n-stale-table');
  assert.match(report.warnings[0].summary, /old_root_len/);

  // 2. Pre-submit seam fails closed on unbound local-preview (never emits bare @unbound-report.pdf)
  const unboundEnv = createTestCanvasTurnEnv({
    graph: { projectId: 'p-107', nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: null },
  });
  await assert.rejects(
    reconcileAndGateReferenceSources(
      {
        projectId: 'p-107',
        nodeId: 'req-unbound',
        sourceNodeIds: ['n-local-preview'],
        nodes: graph.nodes,
        edges: graph.edges,
        workspaceId: undefined,
      },
      unboundEnv.deps,
    ),
    (err: unknown) => {
      assert.ok(err instanceof ReferenceSourceGateError);
      assert.equal(err.issues[0]?.reason, 'local-preview');
      assert.match(err.message, /仅限本地预览|绑定工作区/);
      return true;
    },
  );
  unboundEnv.dispose();

  // 3. Pre-submit seam fails closed on missing path (never emits dead @docs/deleted.md)
  const missingEnv = createTestCanvasTurnEnv({
    materials: { workspaces: [{ workspaceId: 'ws-107' }] },
    graph: { projectId: 'p-107', nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: 'ws-107' },
  });
  await assert.rejects(
    reconcileAndGateReferenceSources(
      {
        projectId: 'p-107',
        nodeId: 'req-missing',
        sourceNodeIds: ['n-missing-ref'],
        nodes: graph.nodes,
        edges: graph.edges,
        workspaceId: 'ws-107',
      },
      missingEnv.deps,
    ),
    (err: unknown) => {
      assert.ok(err instanceof ReferenceSourceGateError);
      assert.equal(err.issues[0]?.reason, 'missing');
      assert.match(err.message, /路径.*失效|重新定位/);
      return true;
    },
  );

  // 4. Live stat probe detects file deleted on disk right before dispatch and blocks submission
  await assert.rejects(
    reconcileAndGateReferenceSources(
      {
        projectId: 'p-107',
        nodeId: 'req-live-gone',
        sourceNodeIds: ['n-live-gone'],
        nodes: graph.nodes,
        edges: graph.edges,
        workspaceId: 'ws-107',
      },
      missingEnv.deps,
    ),
    (err: unknown) => {
      assert.ok(err instanceof ReferenceSourceGateError);
      assert.equal(err.issues[0]?.nodeId, 'n-live-gone');
      assert.equal(err.issues[0]?.reason, 'missing');
      return true;
    },
  );
  missingEnv.dispose();

  // 5. Bound workspace auto-flushes pending local-preview imported copy to .phytory/runtime/imports/ via coordinator seam and succeeds
  const flushEnv = createTestCanvasTurnEnv({
    materials: {
      workspaces: [{
        workspaceId: 'ws-107',
        files: { 'data/drifted.csv': 'gene,shifted_col\nZm01,999\n' },
      }],
    },
    graph: { projectId: 'p-107', nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: 'ws-107' },
  });
  const reconciledFlush = await reconcileAndGateReferenceSources(
    {
      projectId: 'p-107',
      nodeId: 'req-flush',
      sourceNodeIds: ['n-local-preview'],
      nodes: flushEnv.store.store.getState().nodes,
      edges: flushEnv.store.store.getState().edges,
      workspaceId: 'ws-107',
    },
    flushEnv.deps,
  );
  const flushedRes = await prepareResearchSubmission(
    '请总结',
    reconciledFlush.effectiveNodes,
    ['n-local-preview'],
    'ws-107',
    undefined,
    {
      host: flushEnv.materials,
      driftedNodeIds: reconciledFlush.driftedNodeIds,
    },
  );
  assert.deepEqual(flushedRes.attachments, []);
  assert.match(flushedRes.text, /@\.phytory\/runtime\/imports\/unbound-report-[a-f0-9]{12}\.pdf/);
  assert.equal(
    flushedRes.updatedNodes.find(n => n.id === 'n-local-preview')?.data.sourceOrigin,
    'imported-copy',
  );
  assert.equal(
    flushEnv.store.store.getState().nodes.find(n => n.id === 'n-local-preview')?.data.sourceOrigin,
    'imported-copy',
  );

  // 6. Stale table warning does NOT block submission and NEVER emits shifted column 'shifted_col'
  const reconciledStale = await reconcileAndGateReferenceSources(
    {
      projectId: 'p-107',
      nodeId: 'req-stale',
      sourceNodeIds: ['n-stale-table'],
      nodes: flushEnv.store.store.getState().nodes,
      edges: flushEnv.store.store.getState().edges,
      workspaceId: 'ws-107',
    },
    flushEnv.deps,
  );
  const staleRes = await prepareResearchSubmission(
    '分析漂移表',
    reconciledStale.effectiveNodes,
    ['n-stale-table'],
    'ws-107',
    undefined,
    { host: flushEnv.materials },
  );
  flushEnv.dispose();
  assert.deepEqual(staleRes.attachments, []);
  assert.match(staleRes.text, /@data\/drifted\.csv/);
  assert.match(staleRes.text, /引用列名：gene（第 1 列）/);
  assert.match(staleRes.text, /表头漂移警示：.*old_root_len/);
  assert.doesNotMatch(staleRes.text, /引用列名：[^；]*shifted_col/);
  assert.doesNotMatch(staleRes.text, /选列：[^；]*shifted_col/);
});

test('Slice 1: cross-format end-to-end zero-upload @path + structural skeleton across ALL formats & excerpts', async () => {
  const docxCache = `.phytory/runtime/source-cache/${'1'.repeat(64)}.md`;
  const pptxCache = `.phytory/runtime/source-cache/${'2'.repeat(64)}.md`;
  const folderPptxCache = `.phytory/runtime/source-cache/${'3'.repeat(64)}.md`;

  const csvProfile = {
    headerVersion: 1 as const,
    header: ['样本', '根长', '鲜重'],
    columns: 3,
    rows: [['S1', '12.5', '3.2']],
    rowCount: 120,
    warnings: 0,
    sampled: true,
    estimatedRowCount: 5400,
  };
  const xlsxSheet = {
    headerVersion: 1 as const,
    sheetName: '代谢组',
    header: ['metabolite', 'mz', 'rt'],
    columns: 3,
    rows: [['M1', '214.1', '4.2']],
    rowCount: 45,
    warnings: 0,
  };
  const folderCsvProfile = {
    headerVersion: 1 as const,
    header: ['gene_id', 'log2fc'],
    columns: 2,
    rows: [['Zm01', '2.1']],
    rowCount: 88,
    warnings: 0,
  };

  const graph = decodeGraph({
    nodes: [
      {
        id: 'fmt-pdf',
        data: {
          kind: 'file',
          question: 'study.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'papers/my study.pdf',
          workspacePathStatus: 'matched',
          fileVersion: 'sha-pdf-01',
          pageCount: 24,
          structuralRange: { pageRanges: [{ start: 2, end: 5 }, { start: 11, end: 11 }] },
          researchFile: { version: 1, kind: 'local-pdf', name: 'study.pdf', size: 102400, mode: 'reference' },
        },
      },
      {
        id: 'fmt-html',
        data: {
          kind: 'file',
          question: 'qc-report.html',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'reports/qc-report.html',
          workspacePathStatus: 'matched',
          encoding: 'gbk',
          lineCount: 420,
          outline: [
            { id: 'html-title', title: 'MultiQC 质控报告', level: 0 },
            { id: 'h-1', title: '测序质量', level: 1, line: 25 },
            { id: 'h-2', title: '比对统计', level: 2, line: 110 },
          ],
          materialPreview: { kind: 'html', title: 'qc-report.html', size: 32768 },
        },
      },
      {
        id: 'fmt-csv',
        data: {
          kind: 'file',
          question: 'traits.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/traits.csv',
          workspacePathStatus: 'matched',
          encoding: 'gb18030',
          columnSelections: [{ sheet: '', indices: [1, 2], headers: ['根长', '鲜重'] }],
          materialPreview: { kind: 'table', title: 'traits.csv', size: 81920, profile: csvProfile, sheets: [csvProfile] },
        },
      },
      {
        id: 'fmt-tsv',
        data: {
          kind: 'file',
          question: 'counts.tsv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/counts.tsv',
          workspacePathStatus: 'matched',
          encoding: 'utf-16le',
          columnSelections: [{ sheet: '', indices: [0], headers: ['样本'] }],
          materialPreview: { kind: 'table', title: 'counts.tsv', size: 4096, profile: csvProfile, sheets: [csvProfile] },
        },
      },
      {
        id: 'fmt-xlsx',
        data: {
          kind: 'file',
          question: 'metabolites.xlsx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/metabolites.xlsx',
          workspacePathStatus: 'matched',
          columnSelections: [{ sheet: '代谢组', indices: [0, 1], headers: ['metabolite', 'mz'] }],
          materialPreview: { kind: 'excel', title: 'metabolites.xlsx', size: 16384, profile: xlsxSheet, sheets: [xlsxSheet] },
        },
      },
      {
        id: 'fmt-md',
        data: {
          kind: 'file',
          question: 'protocol.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/protocol.md',
          workspacePathStatus: 'matched',
          lineCount: 185,
          outline: [
            { id: 'h-1', title: '实验设计', level: 1, line: 1 },
            { id: 'h-2', title: '统计口径', level: 2, line: 64 },
          ],
          materialPreview: { kind: 'markdown', title: 'protocol.md', size: 6144, text: 'SECRET_MD_BODY_NEVER_IN_PROMPT' },
        },
      },
      {
        id: 'fmt-txt',
        data: {
          kind: 'file',
          question: 'pipeline.log',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'logs/pipeline.log',
          workspacePathStatus: 'matched',
          lineCount: 920,
          encoding: 'gbk',
          materialPreview: { kind: 'text', title: 'pipeline.log', size: 48000, text: 'SECRET_TXT_BODY_NEVER_IN_PROMPT' },
        },
      },
      {
        id: 'fmt-docx',
        data: {
          kind: 'file',
          question: 'manuscript.docx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/manuscript.docx',
          workspacePathStatus: 'matched',
          outline: [{ id: 'h-1', title: '讨论与结论', level: 1 }],
          companionCachePath: docxCache,
          materialPreview: { kind: 'docx', title: 'manuscript.docx', size: 24576, wordCount: 3400, tableCount: 3, companionCachePath: docxCache },
        },
      },
      {
        id: 'fmt-pptx',
        data: {
          kind: 'file',
          question: 'defense.pptx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'slides/defense.pptx',
          workspacePathStatus: 'matched',
          slideCount: 15,
          outline: [
            { id: 'slide-1', title: '课题背景', level: 1, slide: 1 },
            { id: 'slide-2', title: '关键发现', level: 1, slide: 2 },
          ],
          structuralRange: { pageRanges: [{ start: 3, end: 6 }] },
          companionCachePath: pptxCache,
          materialPreview: { kind: 'pptx', title: 'defense.pptx', size: 65536, slideCount: 15, companionCachePath: pptxCache },
        },
      },
      {
        id: 'fmt-doc',
        data: {
          kind: 'file',
          question: 'old.doc',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'legacy/old.doc',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'docx', title: 'old.doc', size: 5120, legacyFormat: 'doc' },
        },
      },
      {
        id: 'fmt-ppt',
        data: {
          kind: 'file',
          question: 'old.ppt',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'legacy/old.ppt',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'pptx', title: 'old.ppt', size: 9216, legacyFormat: 'ppt' },
        },
      },
      {
        id: 'fmt-xls',
        data: {
          kind: 'file',
          question: 'old.xls',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'legacy/old.xls',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'excel', title: 'old.xls', size: 7168, legacyFormat: 'xls' },
        },
      },
      {
        id: 'fmt-folder',
        data: {
          kind: 'file',
          question: 'exp-bundle',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'experiments/exp-bundle',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'folder', title: 'exp-bundle' },
          entries: [
            {
              id: 'e-pdf',
              name: 'supp.pdf',
              path: 'exp-bundle/supp.pdf',
              kind: 'pdf',
              size: 12000,
              pageCount: 8,
              structuralRange: { pageRanges: [{ start: 1, end: 2 }] },
            },
            {
              id: 'e-csv',
              name: 'deg.csv',
              path: 'exp-bundle/deg.csv',
              kind: 'table',
              size: 4000,
              encoding: 'gbk',
              profile: folderCsvProfile,
              sheets: [folderCsvProfile],
              columnSelections: [{ sheet: '', indices: [1], headers: ['log2fc'] }],
            },
            {
              id: 'e-pptx',
              name: 'brief.pptx',
              path: 'exp-bundle/brief.pptx',
              kind: 'pptx',
              size: 18000,
              slideCount: 6,
              structuralRange: { pageRanges: [{ start: 2, end: 3 }] },
              companionCachePath: folderPptxCache,
            },
          ],
        },
      },
      {
        id: 'exc-md',
        data: {
          kind: 'note',
          question: '所有样本采用随机区组设计。',
          researchExcerpt: {
            version: 1,
            kind: 'md-text',
            sourceKind: 'md',
            sourceNodeId: 'fmt-md',
            filename: 'protocol.md',
            fileVersion: 'sha-md-1',
            persistedPath: '.phytory/materials/excerpt-md.md',
            persistenceStatus: 'persisted',
            anchor: { headingText: '实验设计', startLine: 12, endLine: 14 },
          },
        },
      },
      {
        id: 'exc-pptx',
        data: {
          kind: 'note',
          question: '核心模型 AUC 达到 0.94。',
          researchExcerpt: {
            version: 1,
            kind: 'pptx-text',
            sourceKind: 'pptx',
            sourceNodeId: 'fmt-pptx',
            filename: 'defense.pptx',
            fileVersion: 'sha-pptx-1',
            persistedPath: '.phytory/materials/excerpt-pptx.md',
            persistenceStatus: 'persisted',
            anchor: { slideNumber: 4, sectionTitle: '关键发现' },
          },
        },
      },
      {
        id: 'exc-pdf-img',
        data: {
          kind: 'note',
          question: '摘自 study.pdf 第 3 页',
          researchExcerpt: {
            version: 1,
            kind: 'pdf-image',
            sourceNodeId: 'fmt-pdf',
            filename: 'study.pdf',
            page: 3,
            fileVersion: 'sha-pdf-01',
            persistedPath: '.phytory/materials/excerpt-fig.png',
            persistenceStatus: 'persisted',
            image: 'data:image/png;base64,SECRET_IMAGE_BYTES_NEVER_LEAK',
          },
        },
      },
      {
        id: 'draft-all',
        data: { kind: 'thought', question: '请跨格式综合比对以上引用资料' },
      },
    ],
    edges: [
      'fmt-pdf', 'fmt-html', 'fmt-csv', 'fmt-tsv', 'fmt-xlsx',
      'fmt-md', 'fmt-txt', 'fmt-docx', 'fmt-pptx',
      'fmt-doc', 'fmt-ppt', 'fmt-xls', 'fmt-folder',
      'exc-md', 'exc-pptx', 'exc-pdf-img',
    ].map((src, idx) => ({ id: `e-${idx}`, source: src, target: 'draft-all', data: { isCrossLink: true } })),
  })!;

  // Round-trip graph persistence must drop full text body from materialPreview
  const persisted = decodeGraph(encodeGraph(graph, graph))!;
  const persistedJson = JSON.stringify(encodeGraph(graph, graph));
  assert.equal(persistedJson.includes('SECRET_MD_BODY_NEVER_IN_PROMPT'), false);
  assert.equal(persistedJson.includes('SECRET_TXT_BODY_NEVER_IN_PROMPT'), false);

  const allSourceIds = [
    'fmt-pdf', 'fmt-html', 'fmt-csv', 'fmt-tsv', 'fmt-xlsx',
    'fmt-md', 'fmt-txt', 'fmt-docx', 'fmt-pptx',
    'fmt-doc', 'fmt-ppt', 'fmt-xls', 'fmt-folder',
    'exc-md', 'exc-pptx', 'exc-pdf-img',
  ];

  // 1. snapshotResearchMaterials
  const snaps = await snapshotResearchMaterials(persisted.nodes, allSourceIds, { workspaceId: 'ws-107' });
  assert.equal(snaps.length, allSourceIds.length);
  assert.equal(snaps.some(s => s.kind === 'unavailable'), false);

  // 2. prepareResearchSubmission
  const prepared = await prepareResearchSubmission(
    '请跨格式综合比对以上引用资料',
    persisted.nodes,
    allSourceIds,
    'ws-107',
  );
  assert.deepEqual(prepared.attachments, []);
  assert.doesNotMatch(prepared.text, /SECRET_MD_BODY_NEVER_IN_PROMPT|SECRET_TXT_BODY_NEVER_IN_PROMPT|SECRET_IMAGE_BYTES_NEVER_LEAK|data:image\/png;base64/);

  // PDF with spaces & pageRanges
  assert.match(prepared.text, /@"papers\/my study\.pdf"/);
  assert.match(prepared.text, /共 24 页，已选页范围：第 2–5、11 页/);
  // HTML with encoding & outline
  assert.match(prepared.text, /@reports\/qc-report\.html/);
  assert.match(prepared.text, /编码：GBK/);
  assert.match(prepared.text, /标题：MultiQC 质控报告/);
  assert.match(prepared.text, /大纲：测序质量 \/ 比对统计/);
  // CSV / TSV / XLSX with frozen columns & non-UTF-8 encoding
  assert.match(prepared.text, /@data\/traits\.csv/);
  assert.match(prepared.text, /编码：GB18030/);
  assert.match(prepared.text, /引用列名：根长（第 2 列）、鲜重（第 3 列）/);
  assert.match(prepared.text, /@data\/counts\.tsv/);
  assert.match(prepared.text, /编码：UTF-16 LE/);
  assert.match(prepared.text, /@data\/metabolites\.xlsx/);
  assert.match(prepared.text, /metabolites\.xlsx · 代谢组/);
  assert.match(prepared.text, /引用列名：metabolite（第 1 列）、mz（第 2 列）/);
  // Markdown with outline & lineCount
  assert.match(prepared.text, /@docs\/protocol\.md/);
  assert.match(prepared.text, /约 185 行/);
  assert.match(prepared.text, /大纲：实验设计 \/ 统计口径/);
  // TXT with lineCount & encoding
  assert.match(prepared.text, /@logs\/pipeline\.log/);
  assert.match(prepared.text, /约 920 行，编码：GBK/);
  // DOCX with outline & companion cache
  assert.match(prepared.text, /@docs\/manuscript\.docx/);
  assert.match(prepared.text, /大纲：讨论与结论/);
  assert.match(prepared.text, new RegExp(docxCache.replaceAll('.', '\\.')));
  // PPTX with slide titles, range & companion cache
  assert.match(prepared.text, /@slides\/defense\.pptx/);
  assert.match(prepared.text, /已选幻灯片：第 3–6 页/);
  assert.match(prepared.text, /幻灯片标题：课题背景 \/ 关键发现/);
  assert.match(prepared.text, new RegExp(pptxCache.replaceAll('.', '\\.')));
  // Legacy .doc / .ppt / .xls honest notice
  assert.match(prepared.text, /@legacy\/old\.doc[\s\S]*旧版二进制格式，无内置可读文本缓存/);
  assert.match(prepared.text, /@legacy\/old\.ppt[\s\S]*旧版二进制格式，无内置可读文本缓存/);
  assert.match(prepared.text, /@legacy\/old\.xls[\s\S]*旧版二进制 \.xls，未在线解析，无内置可读文本缓存/);
  // Folder manifest + child structural ranges (PDF + CSV + PPTX)
  assert.match(prepared.text, /@experiments\/exp-bundle\//);
  assert.match(prepared.text, /已选子文件引用：@experiments\/exp-bundle\/supp\.pdf（PDF，[\s\S]*已选页范围：第 1–2 页）/);
  assert.match(prepared.text, /已选子文件引用：@experiments\/exp-bundle\/deg\.csv（[\s\S]*编码：GBK[\s\S]*引用列名：log2fc（第 2 列）/);
  assert.match(prepared.text, /已选子文件引用：@experiments\/exp-bundle\/brief\.pptx（[\s\S]*已选幻灯片：第 2–3 页[\s\S]*伴生文本缓存：@\.phytory\/runtime\/source-cache\/3{64}\.md/);
  // Cross-format excerpts with anchors
  assert.match(prepared.text, /@\.phytory\/materials\/excerpt-md\.md[\s\S]*第 12–14 行[\s\S]*章节「实验设计」/);
  assert.match(prepared.text, /@\.phytory\/materials\/excerpt-pptx\.md[\s\S]*第 4 页幻灯片[\s\S]*章节「关键发现」/);
  assert.match(prepared.text, /@\.phytory\/materials\/excerpt-fig\.png[\s\S]*第 3 页/);

  // 3. compileExecutionContext also preserves all formats + excerpt anchors cleanly
  const compiled = compileExecutionContext({
    projectId: 'p-107',
    requestId: 'draft-all',
    question: '请跨格式综合比对以上引用资料',
    intent: 'fan-in',
    sourceNodeIds: allSourceIds,
    nodes: persisted.nodes,
    edges: persisted.edges,
  });
  assert.deepEqual(compiled.issues, []);
  assert.doesNotMatch(compiled.text, /SECRET_MD_BODY_NEVER_IN_PROMPT|SECRET_TXT_BODY_NEVER_IN_PROMPT|SECRET_IMAGE_BYTES_NEVER_LEAK/);
  assert.match(compiled.text, /@"papers\/my study\.pdf"/);
  assert.match(compiled.text, /@reports\/qc-report\.html/);
  assert.match(compiled.text, /@docs\/manuscript\.docx/);
  assert.match(compiled.text, /@slides\/defense\.pptx/);
  assert.match(compiled.text, /已选子文件引用：@experiments\/exp-bundle\/brief\.pptx/);
  assert.match(compiled.text, /@\.phytory\/materials\/excerpt-md\.md[\s\S]*第 12–14 行[\s\S]*章节「实验设计」/);
  assert.match(compiled.text, /@\.phytory\/materials\/excerpt-pptx\.md[\s\S]*第 4 页幻灯片[\s\S]*章节「关键发现」/);
});

test('Slice 2: probeWorkspaceReferencePaths marks missing paths, restores matched paths, refreshes fingerprints, and relocateWorkspaceReferencePath validates & recovers', async () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'ws-ok',
        data: {
          kind: 'file',
          question: 'paper.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'papers/paper.pdf',
          workspacePathStatus: 'matched',
          fileVersion: 'sha-old',
          researchFile: { version: 1, kind: 'local-pdf', name: 'paper.pdf', size: 100, mode: 'reference' },
        },
      },
      {
        id: 'ws-gone',
        data: {
          kind: 'file',
          question: 'notes.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/notes.md',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'markdown', title: 'notes.md', size: 200 },
        },
      },
      {
        id: 'ws-recovered',
        data: {
          kind: 'file',
          question: 'data.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/data.csv',
          workspacePathStatus: 'missing',
          materialPreview: { kind: 'table', title: 'data.csv', size: 300 },
        },
      },
      {
        id: 'imp-unbound',
        data: {
          kind: 'file',
          question: 'local.txt',
          sourceOrigin: 'local-preview',
          workspacePathStatus: 'unmatched',
          materialPreview: { kind: 'text', title: 'local.txt', size: 50 },
        },
      },
    ],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges, projectId: 'p-107', phytoryWorkspaceId: 'ws-107' });

  const probedPaths: string[] = [];
  const baseHost = createInMemoryMaterialsHost({ workspaces: [{ workspaceId: 'ws-107' }] });
  const probeRes = await probeWorkspaceReferencePaths('p-107', 'ws-107', {
    includeHash: true,
    host: {
      ...baseHost,
      statWorkspacePaths: async (_ws, paths) => {
        probedPaths.push(...paths);
        return {
          ok: true,
          workspaceId: 'ws-107',
          items: [
            { path: 'papers/paper.pdf', exists: true, kind: 'file', size: 512, sha256: 'sha-new-pdf' },
            { path: 'docs/notes.md', exists: false },
            { path: 'data/data.csv', exists: true, kind: 'file', size: 640, sha256: 'sha-csv-live' },
          ],
        };
      },
    },
  });

  assert.equal(probeRes.ok, true);
  assert.equal(probeRes.checkedCount, 3);
  assert.deepEqual(probedPaths.sort(), ['data/data.csv', 'docs/notes.md', 'papers/paper.pdf']);
  assert.deepEqual(probeRes.missingNodeIds, ['ws-gone']);
  assert.deepEqual(probeRes.restoredNodeIds, ['ws-recovered']);

  const afterProbe = useWorkbench.getState().nodes;
  assert.equal(afterProbe.find(n => n.id === 'ws-gone')?.data.workspacePathStatus, 'missing');
  assert.equal(afterProbe.find(n => n.id === 'ws-recovered')?.data.workspacePathStatus, 'matched');
  assert.equal(afterProbe.find(n => n.id === 'ws-recovered')?.data.fileVersion, 'sha-csv-live');
  assert.equal(afterProbe.find(n => n.id === 'ws-ok')?.data.fileVersion, 'sha-new-pdf');
  assert.equal(afterProbe.find(n => n.id === 'imp-unbound')?.data.workspacePathStatus, 'unmatched');

  // Relocate rejects traversal / empty / nonexistent target paths
  const badTraversal = await relocateWorkspaceReferencePath('ws-gone', '../outside.md', 'ws-107', { host: baseHost });
  assert.equal(badTraversal.ok, false);

  const notFound = await relocateWorkspaceReferencePath('ws-gone', 'docs/missing-still.md', 'ws-107', {
    host: baseHost,
  });
  assert.equal(notFound.ok, false);
  if (!notFound.ok) assert.match(notFound.error, /未找到/);

  // Relocate succeeds on valid existing path: restores matched, updates workspacePath, title & fileVersion
  const recovered = await relocateWorkspaceReferencePath('ws-gone', 'docs/notes-v2.md', 'ws-107', {
    host: {
      ...baseHost,
      statWorkspacePaths: async () => ({
        ok: true,
        workspaceId: 'ws-107',
        items: [{ path: 'docs/notes-v2.md', exists: true, kind: 'file', size: 1024, sha256: 'sha-notes-v2' }],
      }),
    },
  });
  assert.equal(recovered.ok, true);
  if (recovered.ok) {
    assert.equal(recovered.workspacePath, 'docs/notes-v2.md');
    assert.equal(recovered.fileVersion, 'sha-notes-v2');
    assert.equal(recovered.size, 1024);
  }
  const relocatedNode = useWorkbench.getState().nodes.find(n => n.id === 'ws-gone')!;
  assert.equal(relocatedNode.data.workspacePath, 'docs/notes-v2.md');
  assert.equal(relocatedNode.data.workspacePathStatus, 'matched');
  assert.equal(relocatedNode.data.fileVersion, 'sha-notes-v2');
  assert.equal(relocatedNode.data.question, 'notes-v2.md');

  // Relocate dialog store actions
  useWorkbench.getState().openSourceRelocateDialog('ws-gone');
  assert.equal(useWorkbench.getState().relocateSourceNodeId, 'ws-gone');
  useWorkbench.getState().closeSourceRelocateDialog();
  assert.equal(useWorkbench.getState().relocateSourceNodeId, null);
});

test('Slice 3: dual-source @ autocomplete engine detects triggers without colliding with / or emails, inserts pure @path without auto-spawning cards, and pins zero-copy with deduplication', async () => {
  // Trigger detection edge cases
  assert.deepEqual(detectMentionQuery('@', 1), { start: 0, end: 1, query: '' });
  assert.deepEqual(detectMentionQuery('请对比 @docs/pa', 12), { start: 4, end: 12, query: 'docs/pa' });
  assert.deepEqual(detectMentionQuery('对比@报告', 5), { start: 2, end: 5, query: '报告' });
  assert.equal(detectMentionQuery('联系 researcher@lab.edu', 21), null);
  assert.equal(detectMentionQuery('@「paper.pdf」 继续', 15), null);
  assert.equal(detectMentionQuery('@"data/my file.csv"', 19), null);
  // Mutual exclusion with / slash menu
  assert.equal(detectSlashQuery('@docs/paper', 11), null);
  assert.deepEqual(detectMentionQuery('@docs/paper', 11), { start: 0, end: 11, query: 'docs/paper' });
  assert.deepEqual(detectSlashQuery('/lit-review', 11), { start: 0, end: 11, query: 'lit-review' });
  assert.equal(detectMentionQuery('/lit-review', 11), null);
  assert.deepEqual(detectMentionQuery('/lit-review @papers/a', 21), { start: 12, end: 21, query: 'papers/a' });

  const graph = decodeGraph({
    nodes: [
      {
        id: 'src-pdf',
        data: {
          kind: 'file',
          question: 'study.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'papers/study.pdf',
          workspacePathStatus: 'matched',
        },
      },
      {
        id: 'exc-1',
        data: {
          kind: 'note',
          question: '根长增幅 18%（关键结论）',
          researchExcerpt: { version: 1, kind: 'pdf-text', sourceNodeId: 'src-pdf', filename: 'study.pdf', page: 4 },
        },
      },
      {
        id: 'note-1',
        data: { kind: 'note', question: '实验记录便签' },
      },
      {
        id: 'turn-1',
        data: { kind: 'thought', question: '第一轮对照分析', response: '分析完成' },
      },
      {
        id: 'draft-cur',
        data: { kind: 'thought', question: '当前草稿' },
      },
    ],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges, projectId: 'p-107', phytoryWorkspaceId: 'ws-107' });

  // Canvas node candidates: reference sources, excerpts, notes, turns (excluding current draft)
  const canvasItems = collectCanvasMentionItems(graph.nodes, '', { excludeNodeId: 'draft-cur' });
  assert.deepEqual(canvasItems.map(i => i.nodeId), ['src-pdf', 'exc-1', 'note-1', 'turn-1']);
  assert.equal(canvasItems[0].insertText, '@「study.pdf」');
  assert.equal(canvasItems[0].categoryLabel, '引用资料');
  assert.equal(canvasItems[1].categoryLabel, '资料摘录');

  // Workspace candidates: plain @path & @"path with spaces", marking mounted status
  const wsItems = buildWorkspaceMentionItems(
    [
      { name: 'study.pdf', path: 'papers/study.pdf', kind: 'file', size: 100, mtimeMs: 1 },
      { name: 'my counts.csv', path: 'data/my counts.csv', kind: 'file', size: 200, mtimeMs: 2 },
      { name: 'exp-1', path: 'raw/exp-1', kind: 'directory', size: 0, mtimeMs: 3 },
    ],
    graph.nodes,
  );
  assert.equal(wsItems[0].mountedNodeId, 'src-pdf');
  assert.equal(wsItems[0].insertText, '@papers/study.pdf');
  assert.equal(wsItems[1].mountedNodeId, null);
  assert.equal(wsItems[1].insertText, '@"data/my counts.csv"');
  assert.equal(wsItems[2].insertText, '@raw/exp-1/');

  // Selecting workspace file only inserts pure @path text (ZERO auto-spawned card)
  const nodeCountBefore = useWorkbench.getState().nodes.length;
  const applied = applyMentionSelection('请分析 @data/my', { start: 4, end: 12 }, wsItems[1].insertText);
  assert.equal(applied.nextText, '请分析 @"data/my counts.csv" ');
  assert.equal(useWorkbench.getState().nodes.length, nodeCountBefore);

  // Extract unmounted workspace mentions (ignores @「title」 and emails)
  const mentioned = extractMentionedWorkspacePaths(
    '结合 @「study.pdf」 与 @"data/my counts.csv" 和 @raw/exp-1/ 以及 @papers/study.pdf（联系 a@b.com）',
  );
  assert.deepEqual(mentioned.map(m => ({ path: m.path, isDirectory: m.isDirectory })), [
    { path: 'data/my counts.csv', isDirectory: false },
    { path: 'raw/exp-1', isDirectory: true },
    { path: 'papers/study.pdf', isDirectory: false },
  ]);
  const unmounted = mentioned.filter(m => !findMountedWorkspacePathNode(useWorkbench.getState().nodes, m.path));
  assert.deepEqual(unmounted.map(m => m.path), ['data/my counts.csv', 'raw/exp-1']);

  // Pin to canvas zero-copy via mountWorkspaceReferences + deduplicate on second pin
  const pinHost = {
    ...createInMemoryMaterialsHost({ workspaces: [{ workspaceId: 'ws-107' }] }),
    statWorkspacePaths: async (_ws: string, paths: string[]) => ({
      ok: true,
      workspaceId: 'ws-107',
      items: paths.map(p => ({ path: p, exists: true, kind: 'file' as const, size: 200, sha256: 'sha-csv-pin' })),
    }),
  };
  const firstPin = await pinWorkspaceMentionToCanvas(
    'p-107',
    'ws-107',
    { path: 'data/my counts.csv', kind: 'file' },
    undefined,
    { host: pinHost },
  );
  assert.equal(firstPin.status, 'mounted');
  assert.ok(firstPin.nodeId);
  const pinnedNode = useWorkbench.getState().nodes.find(n => n.id === firstPin.nodeId)!;
  assert.equal(pinnedNode.data.sourceOrigin, 'workspace-ref');
  assert.equal(pinnedNode.data.workspacePath, 'data/my counts.csv');
  assert.equal(idbData.size, 0, 'zero-copy pin must never write to IndexedDB');

  const countAfterPin = useWorkbench.getState().nodes.length;
  const secondPin = await pinWorkspaceMentionToCanvas(
    'p-107',
    'ws-107',
    { path: 'data/my counts.csv', kind: 'file' },
    undefined,
    { host: pinHost },
  );
  assert.equal(secondPin.status, 'already-mounted');
  assert.equal(secondPin.nodeId, firstPin.nodeId);
  assert.equal(useWorkbench.getState().nodes.length, countAfterPin, 'pinning an already mounted path must deduplicate');
});

test('Slice 3: submitInlineCanvasDraft blocks unbound local-preview and live-probed missing paths before creating any dsh session', async () => {
  let hostCreateCalls = 0;
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => {
            hostCreateCalls += 1;
            return 'sess-should-not-exist';
          },
          observe: async () => {
            throw new Error('should never observe');
          },
        },
      },
    },
  });

  try {
    const graph = decodeGraph({
      nodes: [
        {
          id: 'src-unbound',
          data: {
            kind: 'file',
            question: 'draft.pdf',
            sourceOrigin: 'local-preview',
            workspacePathStatus: 'unmatched',
            researchFile: { version: 1, kind: 'local-pdf', handleId: 'h-missing-idb', name: 'draft.pdf', size: 120, mode: 'copy' },
          },
        },
        {
          id: 'src-live-gone',
          data: {
            kind: 'file',
            question: 'moved.md',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'docs/moved.md',
            workspacePathStatus: 'matched',
            materialPreview: { kind: 'markdown', title: 'moved.md', size: 100 },
          },
        },
      ],
      edges: [],
    })!;
    useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges, projectId: 'p-107', phytoryWorkspaceId: null });

    const unboundDraftId = openBranchDraft('src-unbound', { initialGoal: '请解读这份 PDF' });
    await assert.rejects(
      submitInlineCanvasDraft(unboundDraftId, { text: '请解读这份 PDF' }),
      (err: unknown) => {
        assert.ok(err instanceof ReferenceSourceGateError);
        assert.equal(err.issues[0]?.reason, 'local-preview');
        return true;
      },
    );
    assert.equal(hostCreateCalls, 0);

    // Live stat probe catches deleted workspace file right before dispatch and marks card 'missing'
    useWorkbench.setState({ phytoryWorkspaceId: 'ws-107' });
    const missingDraftId = openBranchDraft('src-live-gone', { initialGoal: '请总结 moved.md' });
    const missingHost = createInMemoryMaterialsHost({ workspaces: [{ workspaceId: 'ws-107' }] });
    await assert.rejects(
      submitInlineCanvasDraft(missingDraftId, {
        text: '请总结 moved.md',
        materials: missingHost,
      }),
      (err: unknown) => {
        assert.ok(err instanceof ReferenceSourceGateError);
        assert.equal(err.issues[0]?.nodeId, 'src-live-gone');
        assert.equal(err.issues[0]?.reason, 'missing');
        return true;
      },
    );
    assert.equal(hostCreateCalls, 0);
    assert.equal(
      useWorkbench.getState().nodes.find(n => n.id === 'src-live-gone')?.data.workspacePathStatus,
      'missing',
      'submitInlineCanvasDraft must mark deleted workspace reference card as missing',
    );
  } finally {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('Slice 3: SSR UI contracts render @ dual-source menu, inline pin chip, pre-submit blocking banners, staleColumns warning, missing card pill, and relocate dialog', async () => {
  const harness = await loadTsxHarness<{
    renderDraftWithMentionAndGates: () => {
      mentionHtml: string;
      slashExclusiveHtml: string;
      blockedHtml: string;
      unboundBlockedHtml: string;
      staleWarnHtml: string;
      missingCardHtml: string;
      relocateDialogHtml: string;
    };
  }>({
    resolveDir: MATERIALS_DIR,
    sourcefile: 'ticket-107-ui-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../../store.ts';
      import { decodeGraph } from '../model.ts';
      import { openBranchDraft, openThoughtDraft, addBranchReference } from '../canvas-draft-store.ts';
      import { ResearchCanvasDraftInput } from '../../canvas/ResearchCanvasDraftInput.tsx';
      import { ContentNodeCard } from '../../canvas/nodes/ContentNodeCard.tsx';
      import { WorkspacePathRelocateDialog } from '../../canvas/WorkspacePathRelocateDialog.tsx';
      import { emptyHistory } from '../history.ts';

      export function renderDraftWithMentionAndGates() {
        const baseNodes = decodeGraph({
          nodes: [
            {
              id: 'src-matched',
              data: {
                kind: 'file',
                question: 'study.pdf',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'papers/study.pdf',
                workspacePathStatus: 'matched',
                researchFile: { version: 1, kind: 'local-pdf', name: 'study.pdf', size: 1024, mode: 'reference' },
              },
            },
            {
              id: 'src-local',
              data: {
                kind: 'file',
                question: 'local-only.pdf',
                sourceOrigin: 'local-preview',
                workspacePathStatus: 'unmatched',
                researchFile: { version: 1, kind: 'local-pdf', handleId: 'h-loc', name: 'local-only.pdf', size: 512, mode: 'copy' },
              },
            },
            {
              id: 'src-missing',
              data: {
                kind: 'file',
                question: 'gone.md',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'docs/gone.md',
                workspacePathStatus: 'missing',
                materialPreview: { kind: 'markdown', title: 'gone.md', size: 256 },
              },
            },
            {
              id: 'src-stale',
              data: {
                kind: 'file',
                question: 'traits.csv',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'data/traits.csv',
                workspacePathStatus: 'matched',
                staleColumns: [{ sheet: '', missingColumns: ['old_col'], detectedAt: '2026-12-02T00:00:00Z' }],
                materialPreview: {
                  kind: 'table',
                  title: 'traits.csv',
                  profile: { headerVersion: 1, header: ['gene', 'new_col'], columns: 2, rows: [['Zm01', '1']], rowCount: 1, warnings: 0 },
                },
              },
            },
          ],
          edges: [],
        })!.nodes;

        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-ssr-107',
          projectName: 'SSR 107',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          projectRecovery: null,
          phytoryWorkspaceId: 'ws-107',
          nodes: baseNodes,
          edges: [],
          history: emptyHistory(),
          revision: 0,
          relocateSourceNodeId: null,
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

        // 1. Draft with active @ mention trigger + unmounted @path mention
        const mentionDraftId = openThoughtDraft({ initialText: '参考 @docs/unmounted.md 再看 @' });
        const mentionHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: mentionDraftId }));

        // 2. Draft with active / slash trigger (mutually exclusive: @ menu must NOT open)
        const slashDraftId = openThoughtDraft({ initialText: '/lit' });
        const slashExclusiveHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: slashDraftId }));

        // 3. Draft wired to both local-preview and missing path (bound workspace offers sync; unbound offers bind)
        const blockedDraftId = openBranchDraft('src-local', { initialGoal: '总结资料' });
        addBranchReference(blockedDraftId, 'src-missing');
        const blockedHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: blockedDraftId }));

        useWorkbench.setState({ phytoryWorkspaceId: null });
        const unboundBlockedHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: blockedDraftId }));
        useWorkbench.setState({ phytoryWorkspaceId: 'ws-107' });

        // 4. Draft wired to stale table (non-blocking yellow warning)
        const staleDraftId = openBranchDraft('src-stale', { initialGoal: '分析表格' });
        const staleWarnHtml = renderWithSyncState(React.createElement(ResearchCanvasDraftInput, { nodeId: staleDraftId }));

        // 5. Missing file card summary pill
        const missingNode = useWorkbench.getState().nodes.find(n => n.id === 'src-missing')!;
        const missingCardHtml = renderWithSyncState(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(ContentNodeCard, { id: 'src-missing', data: missingNode.data, selected: false } as any),
          ),
        );

        // 6. Relocate dialog open for src-missing
        useWorkbench.getState().openSourceRelocateDialog('src-missing');
        const relocateDialogHtml = renderWithSyncState(
          React.createElement(WorkspacePathRelocateDialog, { workspaceId: 'ws-107' }),
        );

        return { mentionHtml, slashExclusiveHtml, blockedHtml, unboundBlockedHtml, staleWarnHtml, missingCardHtml, relocateDialogHtml };
      }
    `,
  });

  try {
    const out = harness.exports.renderDraftWithMentionAndGates();
    // 1. @ dual-source menu + unmounted @path inline pin chip
    assert.match(out.mentionHtml, /data-mention-menu=/);
    assert.match(out.mentionHtml, /data-mention-group="canvas"/);
    assert.match(out.mentionHtml, /study\.pdf/);
    assert.match(out.mentionHtml, /data-draft-unmounted-mentions=/);
    assert.match(out.mentionHtml, /data-inline-pin-mention="docs\/unmounted\.md"/);
    assert.match(out.mentionHtml, /固定为画布资料卡/);
    assert.doesNotMatch(out.mentionHtml, /data-slash-skill-menu=/);

    // 2. / slash menu excludes @ menu
    assert.match(out.slashExclusiveHtml, /data-slash-skill-menu=/);
    assert.doesNotMatch(out.slashExclusiveHtml, /data-mention-menu=/);

    // 3a. Bound canvas blocking banner offers one-click sync for lingering local-preview + relocate/recheck/remove
    assert.match(out.blockedHtml, /data-draft-reference-gate=/);
    assert.match(out.blockedHtml, /data-draft-gate-sync="src-local"/);
    assert.match(out.blockedHtml, /同步导入副本到工作区/);
    assert.match(out.blockedHtml, /data-draft-gate-relocate="src-missing"/);
    assert.match(out.blockedHtml, /data-draft-gate-recheck="src-missing"/);
    assert.match(out.blockedHtml, /data-draft-gate-remove="src-local"/);
    assert.match(out.blockedHtml, /data-draft-gate-remove="src-missing"/);
    assert.match(out.blockedHtml, /重新定位路径/);
    assert.match(out.blockedHtml, /移除此引用/);

    // 3b. Unbound canvas blocking banner offers workspace binding
    assert.match(out.unboundBlockedHtml, /data-draft-gate-bind="src-local"/);
    assert.match(out.unboundBlockedHtml, /绑定工作区/);

    // 4. Non-blocking yellow warning for staleColumns
    assert.match(out.staleWarnHtml, /data-draft-stale-columns-warning=/);
    assert.match(out.staleWarnHtml, /old_col/);
    assert.match(out.staleWarnHtml, /data-draft-stale-open-reader="src-stale"/);
    assert.doesNotMatch(out.staleWarnHtml, /data-draft-reference-gate=/);

    // 5. Missing card pill & relocate trigger
    assert.match(out.missingCardHtml, /路径失效（点击重新定位）/);
    assert.match(out.missingCardHtml, /data-relocate-source-trigger="src-missing"/);

    // 6. Relocate dialog
    assert.match(out.relocateDialogHtml, /data-workspace-relocate-dialog="src-missing"/);
    assert.match(out.relocateDialogHtml, /重新定位引用资料路径/);
    assert.match(out.relocateDialogHtml, /data-relocate-input=""/);
    assert.match(out.relocateDialogHtml, /data-relocate-recheck=""/);
  } finally {
    await harness.dispose();
  }
});
