import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useWorkbench } from '../../store.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import {
  buildSourceHighlightFromExcerpt,
  excerptPdfImage,
  excerptPdfText,
} from '../research-excerpt.ts';
import { readLocalPdfReference } from '../research-pdf.ts';
import { snapshotResearchMaterials } from '../research-material-snapshot.ts';
import { prepareResearchSubmission } from '../research-submission.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import {
  countPagesInRanges,
  formatPageRangesSummary,
  formatPageRangesText,
  isPageInRanges,
  normalizePageRanges,
  parsePageRangesInput,
  togglePageInRanges,
  updateNodePageRanges,
} from './page-ranges.ts';
import { legacyPdfMaterialPlugin } from './plugins/pdf.ts';
import { folderMaterialPlugin } from './plugins/folder.ts';

const MATERIALS_DIR = dirname(fileURLToPath(import.meta.url));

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
              get: () => ({ result: undefined, onsuccess: null }),
              put: (_v: unknown, k: IDBValidKey) => {
                const r = { result: k, onsuccess: null as (() => void) | null };
                queueMicrotask(() => { r.onsuccess?.(); (tx.oncomplete as (() => void) | undefined)?.(); });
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
      queueMicrotask(() => { req.onupgradeneeded?.(); req.onsuccess?.(); });
      return req;
    },
  },
});

after(() => {
  if (origIndexedDB) Object.defineProperty(globalThis, 'indexedDB', origIndexedDB);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
});

beforeEach(() => {
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-pdf-102',
    projectName: 'PDF 测试',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-pdf',
    nodes: [],
    edges: [],
    history: emptyHistory(),
    revision: 0,
    sourceReader: null,
    sourceReaderMemory: {},
  });
});

test('page-ranges normalizes, parses, formats, and toggles single pages and intervals cleanly', () => {
  assert.deepEqual(
    normalizePageRanges([
      { start: 5, end: 3 },
      { start: 1, end: 2 },
      { start: 2, end: 4 },
      { start: 8, end: 8 },
    ], 10),
    [
      { start: 1, end: 5 },
      { start: 8, end: 8 },
    ],
  );

  const parsed = parsePageRangesInput('3-5, 8, 第1页，10..12', 15);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.ranges, [
      { start: 1, end: 1 },
      { start: 3, end: 5 },
      { start: 8, end: 8 },
      { start: 10, end: 12 },
    ]);
    assert.equal(formatPageRangesText(parsed.ranges), '1, 3-5, 8, 10-12');
    assert.equal(formatPageRangesSummary(parsed.ranges), '第 1、3–5、8、10–12 页');
    assert.equal(countPagesInRanges(parsed.ranges), 8);
    assert.equal(isPageInRanges(4, parsed.ranges), true);
    assert.equal(isPageInRanges(6, parsed.ranges), false);
  }

  const cleared = parsePageRangesInput('   ', 15);
  assert.deepEqual(cleared, { ok: true, ranges: [] });
  assert.equal(formatPageRangesSummary([]), null);

  const outOfBounds = parsePageRangesInput('3-20', 12);
  assert.equal(outOfBounds.ok, false);

  const inverted = parsePageRangesInput('8-3', 12);
  assert.equal(inverted.ok, false);

  // Toggling page 4 off inside 3-5 splits cleanly to 3 and 5
  const afterRemoveMid = togglePageInRanges(4, [{ start: 3, end: 5 }], 12);
  assert.deepEqual(afterRemoveMid, [
    { start: 3, end: 3 },
    { start: 5, end: 5 },
  ]);

  // Toggling page 4 back on merges back into 3-5
  const afterAddMid = togglePageInRanges(4, afterRemoveMid, 12);
  assert.deepEqual(afterAddMid, [{ start: 3, end: 5 }]);
});

test('workspace-ref PDF decodes without IDB handleId, persists structuralRange, and emits @path + pageCount + pageRanges in submission', async () => {
  const ref = readLocalPdfReference({
    version: 1,
    kind: 'local-pdf',
    name: 'study.pdf',
    size: 204800,
    mode: 'reference',
  });
  assert.ok(ref, 'workspace-ref PDF without handleId must decode');
  assert.equal(ref!.mode, 'reference');
  assert.equal(ref!.name, 'study.pdf');

  assert.equal(
    readLocalPdfReference({ version: 1, kind: 'local-pdf', name: 'broken.pdf', mode: 'copy' }),
    null,
    'copy mode without handleId must still be rejected',
  );

  const graph = decodeGraph({
    nodes: [
      {
        id: 'ws-pdf-1',
        data: {
          kind: 'file',
          question: 'study.pdf',
          attachmentNames: ['study.pdf'],
          sourceOrigin: 'workspace-ref',
          workspacePath: 'papers/study.pdf',
          workspacePathStatus: 'matched',
          fileVersion: 'sha-pdf-ws-1',
          pageCount: 18,
          structuralRange: { pageRanges: [{ start: 3, end: 5 }, { start: 9, end: 9 }] },
          researchFile: { version: 1, kind: 'local-pdf', name: 'study.pdf', size: 204800, mode: 'reference' },
        },
      },
      {
        id: 'ws-folder-pdf',
        data: {
          kind: 'file',
          question: 'refs',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'refs',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'folder', title: 'refs' },
          entries: [
            {
              id: 'e-pdf',
              name: 'suppl.pdf',
              path: 'refs/suppl.pdf',
              kind: 'pdf',
              size: 102400,
              pageCount: 10,
              structuralRange: { pageRanges: [{ start: 2, end: 4 }] },
            },
          ],
        },
      },
    ],
    edges: [],
  })!;

  const restored = decodeGraph(encodeGraph(graph, graph))!;
  const pdfNode = restored.nodes.find(n => n.id === 'ws-pdf-1')!;
  const folderNode = restored.nodes.find(n => n.id === 'ws-folder-pdf')!;

  const formattedPdf = legacyPdfMaterialPlugin.formatReference(pdfNode, { workspaceBound: true });
  assert.equal(formattedPdf.mention, '@papers/study.pdf');
  assert.match(formattedPdf.summary, /共 18 页/);
  assert.match(formattedPdf.summary, /已选页范围：第 3–5、9 页/);

  const formattedFolder = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true });
  assert.match(formattedFolder.summary, /@refs\/suppl\.pdf/);
  assert.match(formattedFolder.summary, /共 10 页/);
  assert.match(formattedFolder.summary, /已选页范围：第 2–4 页/);

  const snaps = await snapshotResearchMaterials(restored.nodes, ['ws-pdf-1'], { workspaceId: 'ws-1' });
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].kind, 'file-ref');
  if (snaps[0].kind === 'file-ref') {
    assert.equal(snaps[0].mention, '@papers/study.pdf');
    assert.equal(snaps[0].pageCount, 18);
    assert.deepEqual(snaps[0].structuralRange, { pageRanges: [{ start: 3, end: 5 }, { start: 9, end: 9 }] });
    assert.equal(snaps[0].version, 'sha-pdf-ws-1');
  }

  const prepared = await prepareResearchSubmission('总结选定页码的核心结论', restored.nodes, ['ws-pdf-1']);
  assert.deepEqual(prepared.attachments, []);
  assert.match(prepared.text, /@papers\/study\.pdf/);
  assert.match(prepared.text, /共 18 页/);
  assert.match(prepared.text, /已选页范围：第 3–5、9 页/);
});

test('updateNodePageRanges persists page ranges on standalone PDF nodes and folder PDF entries without spawning excerpt cards', () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'pdf-ws',
        data: {
          kind: 'file',
          question: 'paper.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'papers/paper.pdf',
          workspacePathStatus: 'matched',
          pageCount: 14,
          structuralRange: { activeSheet: 'unused' },
          researchFile: { version: 1, kind: 'local-pdf', name: 'paper.pdf', size: 1000, mode: 'reference' },
        },
      },
      {
        id: 'folder-ws',
        data: {
          kind: 'file',
          question: 'docs',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'folder', title: 'docs' },
          entries: [
            { id: 'e-pdf-1', name: 'appendix.pdf', path: 'docs/appendix.pdf', kind: 'pdf', size: 500, pageCount: 8 },
          ],
        },
      },
    ],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: graph.nodes });

  updateNodePageRanges('pdf-ws', [{ start: 3, end: 5 }, { start: 8, end: 8 }], { maxPage: 14 });
  let updated = useWorkbench.getState().nodes.find(n => n.id === 'pdf-ws')!;
  assert.deepEqual(updated.data.structuralRange, {
    activeSheet: 'unused',
    pageRanges: [{ start: 3, end: 5 }, { start: 8, end: 8 }],
  });

  // Clearing page ranges drops pageRanges cleanly while preserving sibling fields
  updateNodePageRanges('pdf-ws', [], { maxPage: 14 });
  updated = useWorkbench.getState().nodes.find(n => n.id === 'pdf-ws')!;
  assert.deepEqual(updated.data.structuralRange, { activeSheet: 'unused' });

  // Folder child PDF entry page ranges
  updateNodePageRanges('folder-ws', [{ start: 2, end: 4 }], { entryId: 'e-pdf-1', maxPage: 8 });
  const updatedFolder = useWorkbench.getState().nodes.find(n => n.id === 'folder-ws')!;
  assert.deepEqual(updatedFolder.data.entries?.[0].structuralRange, { pageRanges: [{ start: 2, end: 4 }] });

  // No extra excerpt cards or edges created
  assert.equal(useWorkbench.getState().nodes.length, 2);
  assert.equal(useWorkbench.getState().edges.length, 0);
});

test('workspace-ref PDF supports text/image excerpting, jump-back highlight & drift detection, chunked read, and honest degradation SSR', async () => {
  const graph = decodeGraph({
    nodes: [{
      id: 'ws-pdf-live',
      data: {
        kind: 'file',
        question: 'paper.pdf',
        attachmentNames: ['paper.pdf'],
        sourceOrigin: 'workspace-ref',
        workspacePath: 'papers/paper.pdf',
        workspacePathStatus: 'matched',
        fileVersion: 'sha-pdf-v1',
        pageCount: 24,
        structuralRange: { pageRanges: [{ start: 3, end: 5 }, { start: 9, end: 9 }] },
        researchFile: { version: 1, kind: 'local-pdf', name: 'paper.pdf', size: 204800, mode: 'reference' },
      },
    }],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: graph.nodes });

  const textExcId = excerptPdfText('p-pdf-102', 'ws-pdf-live', {
    filename: 'paper.pdf',
    page: 4,
    fileVersion: 'sha-pdf-v1',
    text: '单基因突变株在高盐胁迫下保持较高发芽率。',
    rect: { x: 0.12, y: 0.28, width: 0.62, height: 0.04 },
    rects: [{ x: 0.12, y: 0.28, w: 0.62, h: 0.04 }],
  });
  const imgExcId = excerptPdfImage('p-pdf-102', 'ws-pdf-live', {
    filename: 'paper.pdf',
    page: 7,
    fileVersion: 'sha-pdf-v1',
    rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.3 },
    rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.3 }],
    image: 'data:image/png;base64,iVBORw0KGgo=',
  });

  const nodes = useWorkbench.getState().nodes;
  const textExc = nodes.find(n => n.id === textExcId)!;
  const imgExc = nodes.find(n => n.id === imgExcId)!;
  const textHighlight = buildSourceHighlightFromExcerpt(textExcId, textExc.data.question, textExc.data.researchExcerpt)!;
  const imgHighlight = buildSourceHighlightFromExcerpt(imgExcId, imgExc.data.question, imgExc.data.researchExcerpt)!;
  assert.equal(textHighlight.anchor.page, 4);
  assert.equal(imgHighlight.anchor.page, 7);
  assert.equal(imgHighlight.image, 'data:image/png;base64,iVBORw0KGgo=');

  const harness = await loadTsxHarness({
    resolveDir: MATERIALS_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../../store.ts';
      import { ContentNodeCard } from '../../canvas/nodes/ContentNodeCard.tsx';
      import { SourceReaderPanel, computeSourceVersionDrift } from '../../canvas/SourceReaderPanel.tsx';
      import {
        InlinePdfReader,
        PdfPageRangeBar,
        loadFullPdfBytes,
        mapPdfLoadError,
      } from '../../canvas/InlinePdfReader.tsx';

      export async function runPdfUiAndLoaderChecks() {
        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-ssr',
          readOnly: false,
          presentation: false,
          phytoryWorkspaceId: 'ws-1',
        });
        const wsPdfNode = {
          id: 'ws-pdf-1',
          position: { x: 0, y: 0 },
          data: {
            kind: 'file' as const,
            question: 'paper.pdf',
            attachmentNames: ['paper.pdf'],
            sourceOrigin: 'workspace-ref' as const,
            workspacePath: 'papers/paper.pdf',
            workspacePathStatus: 'matched' as const,
            fileVersion: 'sha-pdf-v2',
            pageCount: 24,
            structuralRange: { pageRanges: [{ start: 3, end: 5 }, { start: 9, end: 9 }] },
            researchFile: { version: 1 as const, kind: 'local-pdf' as const, name: 'paper.pdf', size: 204800, mode: 'reference' as const },
          },
        };

        const htmlLightCard = renderToString(React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(ContentNodeCard, { id: 'ws-pdf-1', data: wsPdfNode.data as never, selected: false }),
        ));

        const htmlReader = renderToString(React.createElement(SourceReaderPanel, {
          node: wsPdfNode as never,
          mode: 'drawer',
          highlight: null,
          projectId: 'p-ssr',
          readOnly: false,
          workspaceId: 'ws-1',
          onSetMode: () => {},
          onClose: () => {},
          onClearHighlight: () => {},
        }));

        const htmlRangeBar = renderToString(React.createElement(PdfPageRangeBar, {
          currentPage: 4,
          numPages: 24,
          pageRanges: [{ start: 3, end: 5 }, { start: 9, end: 9 }],
          readOnly: false,
          onChange: () => {},
        }));

        const htmlFallback = renderToString(React.createElement(InlinePdfReader, {
          sourceId: 'ws-pdf-1',
          node: wsPdfNode as never,
          workspaceId: 'ws-1',
          reference: { version: 1, kind: 'local-pdf', handleId: '', name: 'paper.pdf', size: 204800, mode: 'reference' },
          page: 7,
          onPageChange: () => {},
          highlight: {
            page: 7,
            fileVersion: 'sha-pdf-v1',
            filename: 'paper.pdf',
            image: 'data:image/png;base64,iVBORw0KGgo=',
            rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.3 }],
          },
          readOnly: false,
          projectId: 'p-ssr',
          onOpenSystemApp: async () => {},
          initialVersionForTest: 'sha-pdf-v2',
        } as never));

        // Chunked full PDF read (>16 MB single HTTP slice)
        const partA = new Uint8Array([1, 2, 3]);
        const partB = new Uint8Array([4, 5, 6]);
        let calls = 0;
        const chunkedRes = await loadFullPdfBytes(
          { node: wsPdfNode as never, workspaceId: 'ws-1' },
          {
            loadSliceFn: async (_target, opts) => {
              calls += 1;
              if (!opts?.offset) {
                return {
                  ok: true,
                  bytes: partA,
                  size: 6,
                  offset: 0,
                  bytesRead: 3,
                  truncated: true,
                  fileVersion: 'sha-big',
                  channel: 'workspace',
                  resolvedPath: 'papers/paper.pdf',
                  name: 'paper.pdf',
                };
              }
              return {
                ok: true,
                bytes: partB,
                size: 6,
                offset: 3,
                bytesRead: 3,
                truncated: false,
                fileVersion: 'sha-big',
                channel: 'workspace',
                resolvedPath: 'papers/paper.pdf',
                name: 'paper.pdf',
              };
            },
          },
        );

        const oversizedRes = await loadFullPdfBytes(
          { node: wsPdfNode as never, workspaceId: 'ws-1' },
          {
            loadSliceFn: async () => ({
              ok: true,
              bytes: new Uint8Array([1]),
              size: 80 * 1024 * 1024,
              offset: 0,
              bytesRead: 1,
              truncated: true,
              fileVersion: 'sha-huge',
              channel: 'workspace',
              resolvedPath: 'papers/paper.pdf',
              name: 'paper.pdf',
            }),
          },
        );

        const encErr = mapPdfLoadError(Object.assign(new Error('No password given'), { name: 'PasswordException' }));
        const corErr = mapPdfLoadError(new Error('Invalid PDF structure'));
        const drift = computeSourceVersionDrift({
          highlight: { fileVersion: 'sha-pdf-v1', anchor: { page: 7 } },
          liveFileVersion: 'sha-pdf-v2',
        });

        return {
          htmlLightCard,
          htmlReader,
          htmlRangeBar,
          htmlFallback,
          chunkedRes,
          calls,
          oversizedRes,
          encErr,
          corErr,
          drift: drift.drifted,
        };
      }
    `,
  });

  try {
    const res = await (harness.exports.runPdfUiAndLoaderChecks as () => Promise<Record<string, unknown>>)();
    const cardHtml = String(res.htmlLightCard);
    assert.equal(cardHtml.includes('共 24 页'), true);
    assert.equal(cardHtml.includes('页范围：第 3–5、9 页'), true);
    assert.equal(cardHtml.includes('工作区引用'), true);
    assert.equal(cardHtml.includes('wb-inline-pdf-reader'), false);

    const readerHtml = String(res.htmlReader);
    assert.equal(readerHtml.includes('data-inline-pdf-reader="ws-pdf-1"'), true);
    assert.equal(readerHtml.includes('工作区原件实时读取'), true);
    assert.equal(readerHtml.includes('原文件副本不可用'), false, 'workspace-ref PDF must NOT claim local copy unavailable');
    assert.equal(readerHtml.includes('data-reader-open-system=""'), true);

    const rangeBarHtml = String(res.htmlRangeBar);
    assert.equal(rangeBarHtml.includes('data-pdf-toggle-current-page=""'), true);
    assert.equal(rangeBarHtml.includes('勾选第 4 页'), true);
    assert.equal(rangeBarHtml.includes('data-pdf-page-range-input=""'), true);
    assert.equal(rangeBarHtml.includes('data-pdf-page-range-apply=""'), true);
    assert.equal(rangeBarHtml.includes('data-pdf-page-range-clear=""'), true);
    assert.equal(rangeBarHtml.includes('已选范围：第 3–5、9 页'), true);

    const fallbackHtml = String(res.htmlFallback);
    assert.equal(fallbackHtml.includes('原版页面不可用，显示当时保存的截图'), true);
    assert.equal(fallbackHtml.includes('原文件副本不可用'), false, 'workspace-ref fallback must NOT claim local copy unavailable');
    assert.equal(fallbackHtml.includes('用系统默认应用打开'), true);

    const chunked = res.chunkedRes as { ok: boolean; bytes?: Uint8Array; fileVersion?: string };
    assert.equal(chunked.ok, true);
    assert.equal(res.calls, 2);
    assert.deepEqual([...(chunked.bytes ?? [])], [1, 2, 3, 4, 5, 6]);
    assert.equal(chunked.fileVersion, 'sha-big');

    const oversized = res.oversizedRes as { ok: boolean; code?: string };
    assert.equal(oversized.ok, false);
    assert.equal(oversized.code, 'oversized');

    assert.deepEqual(res.encErr, { code: 'encrypted', message: '这份 PDF 受密码保护，请用系统默认应用打开。' });
    assert.equal((res.corErr as { code: string }).code, 'corrupted');
    assert.equal(res.drift, true);

    const css = readFileSync(resolve(MATERIALS_DIR, '../../styles/workbench.css'), 'utf8');
    for (const selector of ['.clipTextLayer', '.clipSurface', '.clipHighlight', '.cropOverlay', '.pdfPaper', '.wb-pdf-range-bar']) {
      assert.equal(css.includes(selector), true, `workbench.css must define ${selector}`);
    }
  } finally {
    await harness.dispose();
  }
});
