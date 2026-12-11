import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useWorkbench } from '../../store.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import {
  buildSourceHighlightFromExcerpt,
  excerptSourceText,
  formatSourceExcerptAnchorLabel,
  readSourceExcerptProvenance,
} from '../research-excerpt.ts';
import { prepareResearchSubmission } from '../structured-research/index.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';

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
    projectId: 'p-reader-base',
    projectName: '阅读器底座测试',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-reader',
    nodes: [],
    edges: [],
    history: emptyHistory(),
    revision: 0,
    sourceReader: null,
    sourceReaderMemory: {},
  });
});

test('encodeGraph enforces zero-body and bounded sample-row persistence invariant on file nodes', () => {
  const hugeBody = 'SECRET_FULL_BODY_LINE_'.repeat(3000);
  const manyRows = Array.from({ length: 80 }, (_v, idx) => [`gene_${idx}`, String(idx)]);

  const graph = decodeGraph({
    nodes: [
      {
        id: 'md-heavy',
        data: {
          kind: 'file',
          question: 'paper.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/paper.md',
          workspacePathStatus: 'matched',
          lineCount: 3000,
          outline: [{ id: 'h-intro-1', title: '引言', level: 1, line: 1 }],
          materialPreview: {
            kind: 'markdown',
            title: 'paper.md',
            text: hugeBody,
            lineCount: 3000,
          },
        },
      },
      {
        id: 'csv-heavy',
        data: {
          kind: 'file',
          question: 'big.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/big.csv',
          workspacePathStatus: 'matched',
          materialPreview: {
            kind: 'table',
            title: 'big.csv',
            table: { headers: ['gene', 'val'], rows: manyRows, totalRows: 80, truncated: false },
            profile: { headerVersion: 1, header: ['gene', 'val'], columns: 2, rows: manyRows, rowCount: 80, warnings: 0 },
            sheets: [{ headerVersion: 1, sheetName: 'S1', header: ['gene', 'val'], columns: 2, rows: manyRows, rowCount: 80, warnings: 0 }],
          },
        },
      },
      {
        id: 'folder-heavy',
        data: {
          kind: 'file',
          question: 'exp',
          materialPreview: { kind: 'folder', title: 'exp' },
          entries: [{
            id: 'e1',
            name: 'nested.csv',
            path: 'exp/nested.csv',
            kind: 'table',
            size: 10000,
            profile: { headerVersion: 1, header: ['a', 'b'], columns: 2, rows: manyRows, rowCount: 80, warnings: 0 },
          }],
        },
      },
    ],
    edges: [],
  })!;

  const encoded = encodeGraph(graph, graph);
  const json = JSON.stringify(encoded);
  assert.equal(json.includes('SECRET_FULL_BODY_LINE_'), false, 'persisted graph JSON must never include full file body');
  assert.equal(json.includes('gene_50'), false, 'persisted graph JSON must never include rows beyond sample cap');

  const restored = decodeGraph(encoded)!;
  const mdNode = restored.nodes.find((n) => n.id === 'md-heavy')!;
  assert.equal((mdNode.data.materialPreview as { text?: unknown })?.text, undefined);
  assert.equal(mdNode.data.lineCount, 3000);
  assert.equal(mdNode.data.outline?.[0].title, '引言');

  const csvNode = restored.nodes.find((n) => n.id === 'csv-heavy')!;
  const csvPreview = csvNode.data.materialPreview as {
    table?: { rows: string[][]; truncated: boolean };
    profile?: { rows: string[][] };
    sheets?: Array<{ rows: string[][] }>;
  };
  assert.equal(csvPreview.table?.rows.length, 5);
  assert.equal(csvPreview.table?.truncated, true);
  assert.equal(csvPreview.profile?.rows.length, 5);
  assert.equal(csvPreview.sheets?.[0].rows.length, 5);

  const folderNode = restored.nodes.find((n) => n.id === 'folder-heavy')!;
  const nestedProfile = folderNode.data.entries?.[0].profile as { rows: string[][] };
  assert.equal(nestedProfile.rows.length, 5);
});

test('single-instance Source Reader store toggles drawer/fullscreen and remembers independent per-card page, sheet, and scrollTop', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'card-pdf', data: { kind: 'file', question: 'a.pdf', sourceOrigin: 'workspace-ref', workspacePath: 'a.pdf' } },
      { id: 'card-xlsx', data: { kind: 'file', question: 'b.xlsx', sourceOrigin: 'workspace-ref', workspacePath: 'b.xlsx' } },
    ],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: graph.nodes });

  const store = useWorkbench.getState();
  store.openSourceReader('card-pdf');
  assert.equal(useWorkbench.getState().sourceReader?.nodeId, 'card-pdf');
  assert.equal(useWorkbench.getState().sourceReader?.mode, 'drawer');

  useWorkbench.getState().rememberSourceReaderState('card-pdf', {
    page: 7,
    pages: { __root__: 7 },
    scrollTop: 420,
  }, true);

  // Toggle fullscreen & return to drawer
  useWorkbench.getState().setSourceReaderMode('fullscreen');
  assert.equal(useWorkbench.getState().sourceReader?.mode, 'fullscreen');
  useWorkbench.getState().setSourceReaderMode('drawer');
  assert.equal(useWorkbench.getState().sourceReader?.mode, 'drawer');

  // Switch to card-xlsx (single instance replaces active nodeId)
  useWorkbench.getState().openSourceReader('card-xlsx');
  assert.equal(useWorkbench.getState().sourceReader?.nodeId, 'card-xlsx');
  useWorkbench.getState().rememberSourceReaderState('card-xlsx', {
    activeSheet: 'Metabolites',
    scrollTop: 180,
  }, true);

  // Switch back to card-pdf -> card-pdf memory & node.data.reader remain intact
  useWorkbench.getState().openSourceReader('card-pdf');
  const state = useWorkbench.getState();
  assert.equal(state.sourceReader?.nodeId, 'card-pdf');
  assert.equal(state.sourceReaderMemory['card-pdf']?.pages?.__root__, 7);
  assert.equal(state.sourceReaderMemory['card-pdf']?.scrollTop, 420);
  assert.equal(state.sourceReaderMemory['card-xlsx']?.activeSheet, 'Metabolites');
  assert.equal(state.sourceReaderMemory['card-xlsx']?.scrollTop, 180);

  const pdfNode = state.nodes.find((n) => n.id === 'card-pdf')!;
  assert.equal(pdfNode.data.reader?.pages?.__root__, 7);
  const xlsxNode = state.nodes.find((n) => n.id === 'card-xlsx')!;
  assert.equal(xlsxNode.data.reader?.activeSheet, 'Metabolites');

  // Closing active node on archive
  useWorkbench.getState().setArchived(['card-pdf'], true);
  assert.equal(useWorkbench.getState().sourceReader, null);
});

test('cross-format excerptSourceText creates frozen anchored excerpts, persists through graph codec, and drives jump-back highlights', async () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'src-md', data: { kind: 'file', question: 'notes.md', sourceOrigin: 'workspace-ref', workspacePath: 'docs/notes.md', fileVersion: 'sha-md-v1' } },
      { id: 'src-txt', data: { kind: 'file', question: 'run.log', sourceOrigin: 'workspace-ref', workspacePath: 'logs/run.log', fileVersion: 'sha-txt-v1' } },
      { id: 'src-pptx', data: { kind: 'file', question: 'talk.pptx', sourceOrigin: 'workspace-ref', workspacePath: 'slides/talk.pptx', fileVersion: 'sha-ppt-v1' } },
    ],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: graph.nodes });

  const mdExcId = excerptSourceText('p-reader-base', 'src-md', {
    sourceKind: 'md',
    filename: 'notes.md',
    fileVersion: 'sha-md-v1',
    text: '低氮处理使侧根密度提升 32%。',
    anchor: { headingId: 'h-results-2', headingText: '实验结果' },
  });
  const txtExcId = excerptSourceText('p-reader-base', 'src-txt', {
    sourceKind: 'txt',
    filename: 'run.log',
    fileVersion: 'sha-txt-v1',
    text: 'Epoch 12 loss=0.0412',
    anchor: { startLine: 14, endLine: 16 },
  });
  const pptExcId = excerptSourceText('p-reader-base', 'src-pptx', {
    sourceKind: 'pptx',
    filename: 'talk.pptx',
    fileVersion: 'sha-ppt-v1',
    text: '关键结论：单基因敲除无表型差异。',
    anchor: { slideNumber: 5, sectionTitle: '核心结论' },
  });

  const current = useWorkbench.getState();
  const encoded = encodeGraph({ nodes: current.nodes, edges: current.edges }, decodeGraph({ nodes: [], edges: [] })!);
  const restored = decodeGraph(encoded)!;

  const mdExc = restored.nodes.find((n) => n.id === mdExcId)!;
  const txtExc = restored.nodes.find((n) => n.id === txtExcId)!;
  const pptExc = restored.nodes.find((n) => n.id === pptExcId)!;

  const mdProv = readSourceExcerptProvenance(mdExc.data.researchExcerpt)!;
  assert.equal(mdProv.kind, 'md-text');
  assert.equal(mdProv.fileVersion, 'sha-md-v1');
  assert.equal(formatSourceExcerptAnchorLabel(mdProv), '章节「实验结果」');

  const txtProv = readSourceExcerptProvenance(txtExc.data.researchExcerpt)!;
  assert.equal(txtProv.kind, 'txt-text');
  assert.equal(formatSourceExcerptAnchorLabel(txtProv), '第 14–16 行');

  const pptProv = readSourceExcerptProvenance(pptExc.data.researchExcerpt)!;
  assert.equal(pptProv.kind, 'pptx-text');
  assert.equal(formatSourceExcerptAnchorLabel(pptProv), '第 5 页幻灯片 · 章节「核心结论」');

  // Verify jump-back highlight builder + store activation
  const highlight = buildSourceHighlightFromExcerpt(txtExcId, txtExc.data.question, txtExc.data.researchExcerpt)!;
  assert.equal(highlight.fileVersion, 'sha-txt-v1');
  assert.equal(highlight.anchor.startLine, 14);
  assert.equal(highlight.anchor.endLine, 16);
  useWorkbench.getState().openSourceReader('src-txt', { highlight });
  assert.equal(useWorkbench.getState().sourceReader?.highlight?.anchor.startLine, 14);

  // Verify submission pipeline includes cross-format excerpts with structured anchors
  const prepared = await prepareResearchSubmission('汇总三处摘录', restored.nodes, [mdExcId, txtExcId, pptExcId]);
  assert.deepEqual(prepared.attachments, []);
  assert.match(prepared.text, /章节「实验结果」/);
  assert.match(prepared.text, /第 14–16 行/);
  assert.match(prepared.text, /第 5 页幻灯片/);
});

test('SSR UI contracts: light summary cards, single-instance Source Reader drawer/fullscreen, folder detach, degradation, and drift banner', async () => {
  const harness = await loadTsxHarness({
    resolveDir: MATERIALS_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../../store.ts';
      import { ContentNodeCard } from '../../canvas/nodes/ContentNodeCard.tsx';
      import { SourceReaderPanel, computeSourceVersionDrift } from '../../canvas/SourceReaderPanel.tsx';
      import { SourceDegradationCard } from '../../canvas/materials/SourceDegradationCard.tsx';
      import { SafeMarkdownView } from '../../canvas/materials/SafeMarkdownView.tsx';

      export function runUiChecks() {
        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-ssr',
          readOnly: false,
          recordPresentation: false,
        });
        const wrap = (el: React.ReactElement) => renderToString(React.createElement(ReactFlowProvider, null, el));

        const htmlLightPdfCard = wrap(React.createElement(ContentNodeCard, {
          id: 'pdf-1',
          data: {
            kind: 'file',
            question: 'paper.pdf',
            attachmentNames: ['paper.pdf'],
            sourceOrigin: 'workspace-ref',
            workspacePath: 'papers/paper.pdf',
            workspacePathStatus: 'matched',
            pageCount: 18,
            structuralRange: { pageRanges: [{ start: 3, end: 5 }] },
            researchFile: { version: 1, kind: 'local-pdf', name: 'paper.pdf', size: 204800, mode: 'reference' },
          },
          selected: false,
        }));

        const htmlLightMissingCard = wrap(React.createElement(ContentNodeCard, {
          id: 'csv-missing',
          data: {
            kind: 'file',
            question: 'traits.csv',
            attachmentNames: ['traits.csv'],
            sourceOrigin: 'workspace-ref',
            workspacePath: 'data/traits.csv',
            workspacePathStatus: 'missing',
            staleColumns: [{ sheet: '', missingColumns: ['根长'], detectedAt: '2026-12-02T00:00:00Z' }],
            materialPreview: {
              kind: 'table',
              title: 'traits.csv',
              size: 4096,
              profile: { headerVersion: 1, header: ['样本', '新根长'], columns: 2, rows: [['S1', '12']], rowCount: 40, warnings: 0 },
            },
          },
          selected: false,
        }));

        const htmlExcerptCard = wrap(React.createElement(ContentNodeCard, {
          id: 'exc-md',
          data: {
            kind: 'note',
            question: '低氮处理促进侧根发育',
            attachmentNames: [],
            researchExcerpt: {
              version: 1,
              kind: 'md-text',
              sourceKind: 'md',
              sourceNodeId: 'src-md',
              filename: 'notes.md',
              fileVersion: 'sha-v1',
              snapshotText: '低氮处理促进侧根发育',
              anchor: { headingId: 'h-methods-1', headingText: '实验方法' },
            },
          },
          selected: false,
        }));

        const folderNode = {
          id: 'folder-1',
          position: { x: 0, y: 0 },
          data: {
            kind: 'file' as const,
            question: 'protocols',
            attachmentNames: ['protocols/a.md'],
            sourceOrigin: 'workspace-ref' as const,
            workspacePath: 'lab/protocols',
            workspacePathStatus: 'matched' as const,
            materialPreview: { kind: 'folder', title: 'protocols' },
            entries: [
              { id: 'e-1', name: 'a.md', path: 'protocols/a.md', kind: 'markdown', size: 1024 },
            ],
          },
        };

        const htmlReaderDrawerFolder = renderToString(React.createElement(SourceReaderPanel, {
          node: folderNode as never,
          mode: 'drawer',
          highlight: null,
          projectId: 'p-ssr',
          readOnly: false,
          workspaceId: 'ws-1',
          onSetMode: () => {},
          onClose: () => {},
          onClearHighlight: () => {},
        }));

        const importedNode = {
          id: 'imp-md',
          position: { x: 0, y: 0 },
          data: {
            kind: 'file' as const,
            question: 'report.md',
            attachmentNames: ['report.md'],
            sourceOrigin: 'imported-copy' as const,
            workspacePath: '.phytory/runtime/imports/report-v2.md',
            workspacePathStatus: 'matched' as const,
            fileVersion: 'sha-v2-new',
            materialPreview: { kind: 'markdown', title: 'report.md', size: 2048 },
          },
        };

        const htmlReaderFullscreenDrift = renderToString(React.createElement(SourceReaderPanel, {
          node: importedNode as never,
          mode: 'fullscreen',
          projectId: 'p-ssr',
          readOnly: false,
          highlight: {
            excerptNodeId: 'exc-1',
            sourceKind: 'md',
            filename: 'report.md',
            fileVersion: 'sha-v1-old',
            snapshotText: '旧版摘录快照文本',
            anchor: { headingId: 'h-methods-1', headingText: '实验方法' },
          },
          workspaceId: 'ws-1',
          onSetMode: () => {},
          onClose: () => {},
          onClearHighlight: () => {},
        }));

        const htmlDegradationEncrypted = renderToString(React.createElement(SourceDegradationCard, {
          title: 'locked.pdf',
          formatLabel: 'PDF',
          size: 51200,
          code: 'encrypted',
          canOpenSystemApp: true,
          onOpenSystemApp: () => {},
        }));

        const htmlMdHighlight = renderToString(React.createElement(SafeMarkdownView, {
          text: '# 背景\\n\\n## 实验方法\\n\\n低氮处理促进侧根发育。',
          highlightAnchor: { headingText: '实验方法' },
        }));

        const driftSame = computeSourceVersionDrift({
          highlight: { fileVersion: 'abc', anchor: {} },
          liveFileVersion: 'abc',
        });
        const driftChanged = computeSourceVersionDrift({
          highlight: { fileVersion: 'abc', anchor: {} },
          liveFileVersion: 'def',
        });

        return {
          htmlLightPdfCard,
          htmlLightMissingCard,
          htmlExcerptCard,
          htmlReaderDrawerFolder,
          htmlReaderFullscreenDrift,
          htmlDegradationEncrypted,
          htmlMdHighlight,
          driftSame: driftSame.drifted,
          driftChanged: driftChanged.drifted,
        };
      }
    `,
  });

  try {
    const res = (harness.exports.runUiChecks as () => Record<string, unknown>)();

    const pdfHtml = String(res.htmlLightPdfCard);
    assert.equal(pdfHtml.includes('data-card-expand'), false, 'light card must NOT have inline expand button');
    assert.equal(pdfHtml.includes('data-card-fullscreen'), false, 'file card must NOT have in-card fullscreen modal button');
    assert.equal(pdfHtml.includes('wb-inline-pdf-reader'), false, 'file card must NOT render heavy inline PDF reader');
    assert.equal(pdfHtml.includes('data-card-read=""'), true);
    assert.equal(pdfHtml.includes('阅读'), true);
    assert.equal(pdfHtml.includes('基于此引用资料提问'), true);
    assert.equal(pdfHtml.includes('共 18 页'), true);
    assert.equal(pdfHtml.includes('页范围：第 3–5 页'), true);
    assert.equal(pdfHtml.includes('工作区引用'), true);

    const missingHtml = String(res.htmlLightMissingCard);
    assert.equal(missingHtml.includes('路径失效（点击重新定位）'), true);
    assert.equal(missingHtml.includes('表头已变更，请重选列'), true);
    assert.equal(missingHtml.includes('data-widget="csv"'), false, 'table card must NOT embed heavy interactive table in node');

    const excHtml = String(res.htmlExcerptCard);
    assert.equal(excHtml.includes('data-excerpt-view-origin=""'), true);
    assert.equal(excHtml.includes('查看原文'), true);
    assert.equal(excHtml.includes('章节「实验方法」'), true);

    const folderReaderHtml = String(res.htmlReaderDrawerFolder);
    assert.equal(folderReaderHtml.includes('data-source-reader-mode="drawer"'), true);
    assert.equal(folderReaderHtml.includes('data-reader-toggle-fullscreen=""'), true);
    assert.equal(folderReaderHtml.includes('data-folder-detach-entry="e-1"'), true);
    assert.equal(folderReaderHtml.includes('拆出为独立引用资料卡'), true);
    assert.equal(folderReaderHtml.includes('data-reader-replace-file'), false, 'workspace-ref folder should not show replace copy');

    const fullDriftHtml = String(res.htmlReaderFullscreenDrift);
    assert.equal(fullDriftHtml.includes('data-source-reader-mode="fullscreen"'), true);
    assert.equal(fullDriftHtml.includes('退出全屏'), true);
    assert.equal(fullDriftHtml.includes('data-reader-replace-file=""'), true);
    assert.equal(fullDriftHtml.includes('替换为新版文件'), true);
    assert.equal(fullDriftHtml.includes('data-reader-version-drift=""'), true);
    assert.equal(fullDriftHtml.includes('原文件已更新，定位可能偏移'), true);
    assert.equal(fullDriftHtml.includes('data-reader-view-snapshot=""'), true);
    assert.equal(fullDriftHtml.includes('回看原摘录快照'), true);

    const degHtml = String(res.htmlDegradationEncrypted);
    assert.equal(degHtml.includes('data-source-degradation="encrypted"'), true);
    assert.equal(degHtml.includes('data-open-system-app=""'), true);
    assert.equal(degHtml.includes('用系统默认应用打开'), true);

    const mdHlHtml = String(res.htmlMdHighlight);
    assert.equal(mdHlHtml.includes('data-source-highlight-match="true"'), true);

    assert.equal(res.driftSame, false);
    assert.equal(res.driftChanged, true);
  } finally {
    await harness.dispose();
  }
});
