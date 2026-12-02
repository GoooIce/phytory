import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { UseStore } from 'idb-keyval';
import { useWorkbench } from '../../store.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph } from '../model.ts';
import { prepareResearchSubmission } from '../research-submission.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import {
  formatPageRangesCompact,
  parsePageRangesInput,
  updateNodePageRanges,
} from './page-ranges.ts';
import { folderMaterialPlugin } from './plugins/folder.ts';
import { extractLightweightPdfPageCount } from './skeleton-hydration.ts';
import {
  flushPendingImportedCopiesForProject,
  mountWorkspaceReferences,
  probeWorkspaceReferencePaths,
  sha256Hex,
} from './workspace-reference.ts';

const MATERIALS_DIR = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_SRC = resolve(MATERIALS_DIR, '../..');

const globalIdbData = new Map<string, unknown>();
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
                const r = { result: globalIdbData.get(String(key)), onsuccess: null as (() => void) | null };
                queueMicrotask(() => r.onsuccess?.());
                return r;
              },
              put: (value: unknown, key: IDBValidKey) => {
                globalIdbData.set(String(key), value);
                const r = { result: key, onsuccess: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              },
              delete: (key: IDBValidKey) => {
                globalIdbData.delete(String(key));
                const r = { result: undefined, onsuccess: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              },
            };
            return { objectStore: () => store, oncomplete: null };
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
  else delete (globalThis as Record<string, unknown>).indexedDB;
});

function createMockIdbStore(initial: Map<string, unknown> = new Map()): UseStore {
  return (<T>(mode: IDBTransactionMode, callback: (store: IDBObjectStore) => T | PromiseLike<T>): Promise<T> => {
    const fakeStore = {
      get: (key: string) => {
        const req = {
          result: initial.get(key),
          onsuccess: null as null | (() => void),
          onerror: null as null | (() => void),
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      put: (value: unknown, key: string) => {
        if (mode === 'readwrite') initial.set(key, value);
        const req = {
          result: key,
          onsuccess: null as null | (() => void),
          onerror: null as null | (() => void),
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      delete: (key: string) => {
        if (mode === 'readwrite') initial.delete(key);
        const req = {
          result: undefined,
          onsuccess: null as null | (() => void),
          onerror: null as null | (() => void),
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    } as unknown as IDBObjectStore;
    return Promise.resolve(callback(fakeStore));
  }) as UseStore;
}

async function buildSampleDocxBytes(heading: string, paragraph: string): Promise<Uint8Array> {
  const buf = await buildTestZip({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${heading}</w:t></w:r></w:p>
          <w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
  });
  return new Uint8Array(buf);
}

async function buildSamplePptxBytes(slide1Title: string, notesText: string): Promise<Uint8Array> {
  const buf = await buildTestZip({
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rId1"/>
          <p:sldId id="257" r:id="rId2"/>
        </p:sldIdLst>
      </p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
      </Relationships>`,
    'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree><p:sp>
          <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>${slide1Title}</a:t></a:r></a:p></p:txBody>
        </p:sp></p:spTree></p:cSld>
      </p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rIdN1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`,
    'ppt/notesSlides/notesSlide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree><p:sp>
          <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>${notesText}</a:t></a:r></a:p></p:txBody>
        </p:sp></p:spTree></p:cSld>
      </p:notes>`,
    'ppt/slides/slide2.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree><p:sp>
          <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>实验结果总览</a:t></a:r></a:p></p:txBody>
        </p:sp></p:spTree></p:cSld>
      </p:sld>`,
  });
  return new Uint8Array(buf);
}

test('Finding 5 & 8 & 11: updateNodePageRanges preserves unknown fields on structuralRange and supports folder-child .pptx + spaced-hyphen "1 - 3"', () => {
  // Spaced hyphen parses cleanly on unified page-ranges.ts
  const spaced = parsePageRangesInput('1 - 3, 5 - 6', 10);
  assert.equal(spaced.ok, true);
  if (spaced.ok) {
    assert.deepEqual(spaced.ranges, [{ start: 1, end: 3 }, { start: 5, end: 6 }]);
    assert.equal(formatPageRangesCompact(spaced.ranges), '1–3、5–6');
  }

  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-pptx',
        data: {
          kind: 'file',
          question: 'deck.pptx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'slides/deck.pptx',
          workspacePathStatus: 'matched',
          slideCount: 6,
          structuralRange: {
            pageRanges: [{ start: 1, end: 2 }],
            activeSheet: 'KeepSheet',
            futureCustomMeta: { anchorMode: 'semantic', version: 2 },
          } as unknown as Record<string, unknown>,
          materialPreview: { kind: 'pptx', title: 'deck.pptx', slideCount: 6 },
        },
      },
      {
        id: 'n-folder',
        data: {
          kind: 'file',
          question: 'talks',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'talks',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'folder', title: 'talks' },
          entries: [
            {
              id: 'e-pptx',
              name: 'group.pptx',
              path: 'talks/group.pptx',
              kind: 'pptx',
              size: 4096,
              slideCount: 8,
              structuralRange: {
                pageRanges: [{ start: 2, end: 3 }],
                customTag: 'preserve-me',
              } as unknown as Record<string, unknown>,
            },
          ],
        },
      },
    ],
    edges: [],
  })!;

  useWorkbench.setState({
    nodes: graph.nodes,
    edges: [],
    projectId: 'p-rf-5',
    readOnly: false,
    presentation: false,
  });

  // Clearing pageRanges on standalone node omits ONLY pageRanges and preserves unknown fields
  updateNodePageRanges('n-pptx', []);
  const afterStandaloneClear = useWorkbench.getState().nodes.find((n) => n.id === 'n-pptx')!;
  assert.deepEqual(afterStandaloneClear.data.structuralRange, {
    activeSheet: 'KeepSheet',
    futureCustomMeta: { anchorMode: 'semantic', version: 2 },
  });

  // Setting & clearing pageRanges on folder-child .pptx entry preserves unknown fields and emits formatted summary
  updateNodePageRanges('n-folder', [{ start: 1, end: 3 }, { start: 6, end: 6 }], { entryId: 'e-pptx', maxPage: 8 });
  const afterFolderSet = useWorkbench.getState().nodes.find((n) => n.id === 'n-folder')!;
  const updatedEntry = afterFolderSet.data.entries?.[0];
  assert.deepEqual(updatedEntry?.structuralRange, {
    pageRanges: [{ start: 1, end: 3 }, { start: 6, end: 6 }],
    customTag: 'preserve-me',
  });
  const folderRef = folderMaterialPlugin.formatReference(afterFolderSet, { workspaceBound: true });
  assert.match(folderRef.summary, /已选幻灯片：第 1–3、6 页/);

  updateNodePageRanges('n-folder', [], { entryId: 'e-pptx', maxPage: 8 });
  const afterFolderClear = useWorkbench.getState().nodes.find((n) => n.id === 'n-folder')!;
  assert.deepEqual(afterFolderClear.data.entries?.[0]?.structuralRange, {
    customTag: 'preserve-me',
  });
});

test('Finding 9: probeWorkspaceReferencePaths defaults to includeHash=true, never downgrades 64-hex sha256 to mtime:..., and clears stale companionCachePath on disk change', async () => {
  const shaV1 = '1'.repeat(64);
  const shaV2 = '2'.repeat(64);
  const cacheV1 = `.phytory/runtime/source-cache/${shaV1}.md`;

  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-keep-sha',
        data: {
          kind: 'file',
          question: 'manuscript.docx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/manuscript.docx',
          workspacePathStatus: 'matched',
          fileVersion: shaV1,
          companionCachePath: cacheV1,
          materialPreview: { kind: 'docx', title: 'manuscript.docx', size: 1024, fileVersion: shaV1, companionCachePath: cacheV1 },
        },
      },
      {
        id: 'n-changed',
        data: {
          kind: 'file',
          question: 'slides.pptx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'slides/slides.pptx',
          workspacePathStatus: 'matched',
          fileVersion: shaV1,
          companionCachePath: cacheV1,
          materialPreview: { kind: 'pptx', title: 'slides.pptx', size: 2048, fileVersion: shaV1, companionCachePath: cacheV1 },
        },
      },
    ],
    edges: [],
  })!;

  useWorkbench.setState({ nodes: graph.nodes, edges: [], projectId: 'p-rf-9', phytoryWorkspaceId: 'ws-9' });

  let observedIncludeHash: boolean | undefined;
  const res = await probeWorkspaceReferencePaths('p-rf-9', 'ws-9', {
    statFn: async (_ws, _paths, opts) => {
      observedIncludeHash = opts?.includeHash;
      return {
        ok: true,
        workspaceId: 'ws-9',
        items: [
          // Simulate oversized / no-hash stat returning only mtime:... fallback with same size
          { path: 'docs/manuscript.docx', exists: true, kind: 'file', size: 1024, fingerprint: 'mtime:1700000000:1024' },
          // Simulate changed file on disk returning new sha256
          { path: 'slides/slides.pptx', exists: true, kind: 'file', size: 3000, sha256: shaV2, fingerprint: shaV2 },
        ],
      };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(observedIncludeHash, true, 'probeWorkspaceReferencePaths must default includeHash to true');

  const after = useWorkbench.getState().nodes;
  const kept = after.find((n) => n.id === 'n-keep-sha')!;
  assert.equal(kept.data.fileVersion, shaV1, 'must never downgrade 64-hex sha256 to mtime:... fallback');
  assert.equal(kept.data.companionCachePath, cacheV1, 'unchanged node retains companionCachePath');

  const changed = after.find((n) => n.id === 'n-changed')!;
  assert.equal(changed.data.fileVersion, shaV2, 'changed node updates to real new sha256');
  assert.equal(changed.data.companionCachePath, undefined, 'changed node invalidates stale companionCachePath');
  assert.equal(
    (changed.data.materialPreview as { companionCachePath?: string } | undefined)?.companionCachePath,
    undefined,
    'changed node invalidates stale materialPreview.companionCachePath',
  );
});

test('Finding 6: mountWorkspaceReferences, flushPendingImportedCopiesForProject, and prepareResearchSubmission hydrate lightweight skeletons & OOXML companion .md caches', async () => {
  const docxV1 = await buildSampleDocxBytes('引言章节', '这是第一版 Word 正文内容。');
  const docxV2 = await buildSampleDocxBytes('修订后方法', '这是磁盘更新后的第二版 Word 内容。');
  const pptxBytes = await buildSamplePptxBytes('课题中期答辩', '备注：强调对照组样本量。');
  const shaDocxV1 = sha256Hex(docxV1);
  const shaDocxV2 = sha256Hex(docxV2);
  const shaPptx = sha256Hex(pptxBytes);

  const mdBytes = new TextEncoder().encode('# 标题一\n\n## 子节二\n正文第一行\n正文第二行\n');
  const csvBytes = new TextEncoder().encode('gene,length,weight\nZm01,12.4,3.1\nZm02,15.8,4.0\n');
  const htmlBytes = new TextEncoder().encode('<!doctype html><html><head><title>QC Report</title></head><body><h1>Summary</h1><p>OK</p></body></html>');
  const txtBytes = new TextEncoder().encode('line 1\nline 2\nline 3\n');
  const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 7 >>\nendobj\n%%EOF\n');

  assert.equal(extractLightweightPdfPageCount(pdfBytes), 7);

  const disk = new Map<string, Uint8Array>([
    ['docs/report.docx', docxV1],
    ['slides/talk.pptx', pptxBytes],
    ['docs/notes.md', mdBytes],
    ['data/traits.csv', csvBytes],
    ['reports/qc.html', htmlBytes],
    ['logs/run.txt', txtBytes],
    ['papers/study.pdf', pdfBytes],
  ]);

  const cacheWrites: Array<{ sha: string; format?: string; content: string }> = [];
  const cacheStore = new Map<string, { relativePath: string; content: string }>();

  const readCacheFn = async ({ sha256 }: { workspaceId: string; sha256?: string; sourcePath?: string }) => {
    const hit = sha256 ? cacheStore.get(sha256) : undefined;
    if (!hit) return { ok: true, hit: false, stale: false };
    return { ok: true, hit: true, stale: false, sha256, relativePath: hit.relativePath, content: hit.content };
  };
  const writeCacheFn = async ({ sourceSha256, content, format }: { workspaceId: string; sourceSha256: string; sourcePath?: string; content: string; format?: string }) => {
    const relativePath = `.phytory/runtime/source-cache/${sourceSha256}.md`;
    cacheWrites.push({ sha: sourceSha256, format, content });
    cacheStore.set(sourceSha256, { relativePath, content });
    return { ok: true, workspaceId: 'ws-6', sha256: sourceSha256, relativePath, size: content.length };
  };
  const readWorkspaceBytesFn = async ({ path, length }: { workspaceId: string; path: string; offset?: number; length?: number }) => {
    const bytes = disk.get(path);
    if (!bytes) return { ok: false, status: 404, error: 'not found' };
    const slice = typeof length === 'number' && length < bytes.byteLength ? bytes.subarray(0, length) : bytes;
    const sha = sha256Hex(bytes);
    return {
      ok: true,
      path,
      size: bytes.byteLength,
      offset: 0,
      bytesRead: slice.byteLength,
      truncated: slice.byteLength < bytes.byteLength,
      mtimeMs: 1700000000,
      fingerprint: sha,
      sha256: sha,
      bytes: slice,
    };
  };

  useWorkbench.setState({
    ready: true,
    source: 'project',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: [],
    edges: [],
    projectId: 'p-rf-6',
    phytoryWorkspaceId: 'ws-6',
    history: emptyHistory(),
    revision: 0,
  });

  // 1. mountWorkspaceReferences hydrates lightweight skeletons + OOXML companion .md caches (zero body text)
  const mounted = await mountWorkspaceReferences(
    'p-rf-6',
    'ws-6',
    [
      { path: 'docs/report.docx', kind: 'file' },
      { path: 'slides/talk.pptx', kind: 'file' },
      { path: 'docs/notes.md', kind: 'file' },
      { path: 'data/traits.csv', kind: 'file' },
      { path: 'reports/qc.html', kind: 'file' },
      { path: 'logs/run.txt', kind: 'file' },
      { path: 'papers/study.pdf', kind: 'file' },
    ],
    { x: 0, y: 0 },
    {
      statFn: async (_ws, paths) => ({
        ok: true,
        workspaceId: 'ws-6',
        items: paths.map((p) => {
          const b = disk.get(p)!;
          const sha = sha256Hex(b);
          return { path: p, exists: true, kind: 'file' as const, size: b.byteLength, sha256: sha, fingerprint: sha };
        }),
      }),
      readWorkspaceBytesFn,
      readCacheFn,
      writeCacheFn,
    },
  );
  assert.equal(mounted.count, 7);

  const mountedNodes = useWorkbench.getState().nodes;
  const docxNode = mountedNodes.find((n) => n.data.workspacePath === 'docs/report.docx')!;
  assert.equal(docxNode.data.companionCachePath, `.phytory/runtime/source-cache/${shaDocxV1}.md`);
  assert.equal(docxNode.data.outline?.[0]?.title, '引言章节');
  assert.equal((docxNode.data.materialPreview as { text?: string })?.text, undefined, 'must never store body text');

  const pptxNode = mountedNodes.find((n) => n.data.workspacePath === 'slides/talk.pptx')!;
  assert.equal(pptxNode.data.slideCount, 2);
  assert.equal(pptxNode.data.companionCachePath, `.phytory/runtime/source-cache/${shaPptx}.md`);
  assert.equal(pptxNode.data.outline?.[0]?.title, '课题中期答辩');

  const mdNode = mountedNodes.find((n) => n.data.workspacePath === 'docs/notes.md')!;
  assert.equal(mdNode.data.outline?.length, 2);
  assert.ok((mdNode.data.lineCount ?? 0) >= 5);
  assert.equal((mdNode.data.materialPreview as { text?: string })?.text, undefined);

  const csvNode = mountedNodes.find((n) => n.data.workspacePath === 'data/traits.csv')!;
  assert.deepEqual((csvNode.data.materialPreview as { profile?: { header: string[] } })?.profile?.header, ['gene', 'length', 'weight']);

  const htmlNode = mountedNodes.find((n) => n.data.workspacePath === 'reports/qc.html')!;
  assert.ok((htmlNode.data.outline?.length ?? 0) >= 1);
  assert.ok((htmlNode.data.lineCount ?? 0) >= 1);

  const txtNode = mountedNodes.find((n) => n.data.workspacePath === 'logs/run.txt')!;
  assert.ok((txtNode.data.lineCount ?? 0) >= 3);

  const pdfNode = mountedNodes.find((n) => n.data.workspacePath === 'papers/study.pdf')!;
  assert.equal(pdfNode.data.pageCount, 7);

  // 1b. mountWorkspaceReferences never fails if optional skeleton read errors
  const resilient = await mountWorkspaceReferences(
    'p-rf-6',
    'ws-6',
    [{ path: 'docs/broken.docx', kind: 'file' }],
    { x: 400, y: 0 },
    {
      statFn: async () => ({ ok: true, workspaceId: 'ws-6', items: [{ path: 'docs/broken.docx', exists: true, kind: 'file', size: 120 }] }),
      readWorkspaceBytesFn: async () => { throw new Error('transient read error'); },
    },
  );
  assert.equal(resilient.count, 1);

  // 2. flushPendingImportedCopiesForProject syncs companion .md cache for flushed .docx/.pptx copies
  const idbData = new Map<string, unknown>([
    ['h-docx-local', new File([docxV1 as BlobPart], 'external-draft.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })],
  ]);
  const mockStore = createMockIdbStore(idbData);
  const localDocxGraph = decodeGraph({
    nodes: [{
      id: 'n-local-docx',
      data: {
        kind: 'file',
        question: 'external-draft.docx',
        sourceOrigin: 'local-preview',
        workspacePathStatus: 'unmatched',
        materialPreview: { kind: 'docx', title: 'external-draft.docx', size: docxV1.byteLength },
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-docx-local', name: 'external-draft.docx', size: docxV1.byteLength, mode: 'copy', selectedColumns: [] },
      },
    }],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: localDocxGraph.nodes, projectId: 'p-rf-6' });
  cacheStore.clear();

  const flushed = await flushPendingImportedCopiesForProject('p-rf-6', 'ws-6', {
    store: mockStore,
    importFile: async ({ filename, bytes }) => {
      const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const digest = sha256Hex(raw);
      return {
        ok: true,
        workspaceId: 'ws-6',
        filename,
        relativePath: `.phytory/runtime/imports/external-draft-${digest.slice(0, 12)}.docx`,
        sha256: digest,
      };
    },
    readCacheFn,
    writeCacheFn,
  });
  assert.equal(flushed.size, 1);
  const flushedDocx = useWorkbench.getState().nodes.find((n) => n.id === 'n-local-docx')!;
  assert.equal(flushedDocx.data.sourceOrigin, 'imported-copy');
  assert.equal(flushedDocx.data.fileVersion, shaDocxV1);
  assert.equal(flushedDocx.data.companionCachePath, `.phytory/runtime/source-cache/${shaDocxV1}.md`);
  assert.equal(flushedDocx.data.outline?.[0]?.title, '引言章节');

  // 3. prepareResearchSubmission lazily hydrates missing skeletons & rebuilds drifted OOXML companion .md cache
  const bareNodes = decodeGraph({
    nodes: [
      {
        id: 'n-bare-docx',
        data: {
          kind: 'file',
          question: 'report.docx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/report.docx',
          workspacePathStatus: 'matched',
          fileVersion: shaDocxV1,
          companionCachePath: `.phytory/runtime/source-cache/${shaDocxV1}.md`,
          materialPreview: { kind: 'docx', title: 'report.docx', size: docxV1.byteLength, fileVersion: shaDocxV1, companionCachePath: `.phytory/runtime/source-cache/${shaDocxV1}.md` },
        },
      },
      {
        id: 'n-bare-csv',
        data: {
          kind: 'file',
          question: 'traits.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/traits.csv',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'table', title: 'traits.csv', size: csvBytes.byteLength },
        },
      },
    ],
    edges: [],
  })!;

  // Mutate docs/report.docx on disk to V2 so fileVersion drifts right before submission!
  disk.set('docs/report.docx', docxV2);

  const prepared = await prepareResearchSubmission(
    '请对比报告与表格',
    bareNodes.nodes,
    ['n-bare-docx', 'n-bare-csv'],
    'ws-6',
    undefined,
    {
      projectId: 'p-rf-6',
      statWorkspacePaths: async (_ws, paths) => ({
        ok: true,
        workspaceId: 'ws-6',
        items: paths.map((p) => {
          const b = disk.get(p)!;
          const sha = sha256Hex(b);
          return { path: p, exists: true, kind: 'file' as const, size: b.byteLength, sha256: sha, fingerprint: sha };
        }),
      }),
      readWorkspaceBytes: readWorkspaceBytesFn,
      readSourceCache: readCacheFn,
      writeSourceCache: writeCacheFn,
    },
  );

  // Prompt contains freshly rebuilt V2 companion cache + freshly hydrated CSV headers
  assert.match(prepared.text, new RegExp(`\\.phytory/runtime/source-cache/${shaDocxV2}\\.md`));
  assert.doesNotMatch(prepared.text, new RegExp(`\\.phytory/runtime/source-cache/${shaDocxV1}\\.md`));
  assert.match(prepared.text, /修订后方法/);
  assert.match(prepared.text, /表头：gene、length、weight/);

  // updatedNodes carries hydrated metadata back for store persistence
  const updDocx = prepared.updatedNodes.find((n) => n.id === 'n-bare-docx')!;
  assert.equal(updDocx.data.fileVersion, shaDocxV2);
  assert.equal(updDocx.data.companionCachePath, `.phytory/runtime/source-cache/${shaDocxV2}.md`);
  const updCsv = prepared.updatedNodes.find((n) => n.id === 'n-bare-csv')!;
  assert.deepEqual(
    (updCsv.data.materialPreview as { profile?: { header: string[] } })?.profile?.header,
    ['gene', 'length', 'weight'],
  );
});

test('Findings 1, 2, 3, 7, 8, 10, 11: SSR UI contracts for read-only/archived gating, table active sheet + cross-sheet columns, folder .pptx range bar, and ShadowRoot portal styling', async () => {
  const harness = await loadTsxHarness<{
    renderReviewFixChecks: () => {
      readerArchivedHtml: string;
      readerReadOnlyHtml: string;
      htmlPreviewReadOnly: string;
      docxLegacyArchived: string;
      pptxFolderRangeHtml: string;
      draftGateReadOnlyHtml: string;
      excelBothSheetsCardHtml: string;
      excelOffSheetOnlyCardHtml: string;
      boundaryDialogNoRootHtml: string;
    };
  }>({
    resolveDir: MATERIALS_DIR,
    sourcefile: 'review-fixes-ui-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../../store.ts';
      import { emptyHistory } from '../history.ts';
      import { decodeGraph } from '../model.ts';
      import { openBranchDraft, addBranchReference } from '../canvas-branch-references.ts';
      import { SourceReaderPanel } from '../../canvas/SourceReaderPanel.tsx';
      import { HtmlPreviewView } from '../../canvas/materials/HtmlPreviewView.tsx';
      import { DocxPreviewView } from '../../canvas/materials/DocxPreviewView.tsx';
      import { PptxDeckBody } from '../../canvas/materials/PptxPreviewView.tsx';
      import { ResearchCanvasDraftInput } from '../../canvas/ResearchCanvasDraftInput.tsx';
      import { ContentNodeCard } from '../../canvas/nodes/ContentNodeCard.tsx';
      import { ImportBoundaryConfirmDialog } from '../../canvas/CanvasImportDialog.tsx';

      export function renderReviewFixChecks() {
        const nodes = decodeGraph({
          nodes: [
            {
              id: 'arch-doc',
              data: {
                kind: 'file',
                archived: true,
                question: 'old.doc',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'archive/old.doc',
                workspacePathStatus: 'matched',
                materialPreview: { kind: 'docx', title: 'old.doc', size: 2048, legacyFormat: 'doc' },
              },
            },
            {
              id: 'ro-html',
              data: {
                kind: 'file',
                question: 'qc.html',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'reports/qc.html',
                workspacePathStatus: 'matched',
                materialPreview: { kind: 'html', title: 'qc.html', size: 1024 },
              },
            },
            {
              id: 'gate-local',
              data: {
                kind: 'file',
                question: 'pending.pdf',
                sourceOrigin: 'local-preview',
                workspacePathStatus: 'unmatched',
                researchFile: { version: 1, kind: 'local-pdf', handleId: 'h-p', name: 'pending.pdf', size: 512, mode: 'copy' },
              },
            },
            {
              id: 'gate-missing',
              data: {
                kind: 'file',
                question: 'lost.md',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'docs/lost.md',
                workspacePathStatus: 'missing',
                materialPreview: { kind: 'markdown', title: 'lost.md', size: 128 },
              },
            },
          ],
          edges: [],
        })!.nodes;

        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-rf-ui',
          readOnly: false,
          presentation: false,
          switchingProject: false,
          phytoryWorkspaceId: 'ws-rf-ui',
          nodes,
          edges: [],
          history: emptyHistory(),
          revision: 0,
        });

        const renderSync = (el: React.ReactElement) => {
          const cur = useWorkbench.getState();
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, cur);
            return renderToStaticMarkup(el);
          } finally {
            Object.assign(init, prev);
          }
        };

        const archNode = nodes.find((n) => n.id === 'arch-doc')!;
        const htmlNode = nodes.find((n) => n.id === 'ro-html')!;

        // 1a. Archived node opened in SourceReaderPanel must hide open-system-app trigger
        const readerArchivedHtml = renderSync(React.createElement(SourceReaderPanel, {
          node: archNode,
          mode: 'drawer',
          highlight: null,
          projectId: 'p-rf-ui',
          readOnly: false,
          workspaceId: 'ws-rf-ui',
          onSetMode: () => {},
          onClose: () => {},
          onClearHighlight: () => {},
        }));

        // 1b. Read-only mode in SourceReaderPanel must hide open-system-app trigger
        const readerReadOnlyHtml = renderSync(React.createElement(SourceReaderPanel, {
          node: htmlNode,
          mode: 'drawer',
          highlight: null,
          projectId: 'p-rf-ui',
          readOnly: true,
          workspaceId: 'ws-rf-ui',
          onSetMode: () => {},
          onClose: () => {},
          onClearHighlight: () => {},
        }));

        // 1c. HtmlPreviewView in readOnly mode hides data-html-open-browser even if readerContext.onOpenSystemApp is supplied
        const htmlPreviewReadOnly = renderSync(React.createElement(HtmlPreviewView, {
          nodeId: 'ro-html',
          node: htmlNode,
          viewMode: 'expanded',
          readOnly: true,
          projectId: 'p-rf-ui',
          workspaceId: 'ws-rf-ui',
          readerContext: {
            readerMode: 'drawer',
            workspaceId: 'ws-rf-ui',
            onUpdateReaderMemory: () => {},
            onRefreshMetadata: () => {},
            onOpenSystemApp: async () => {},
          },
        }));

        // 1d. DocxPreviewView on archived node hides open-system-app button
        const docxLegacyArchived = renderSync(React.createElement(DocxPreviewView, {
          nodeId: 'arch-doc',
          node: archNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-rf-ui',
          workspaceId: 'ws-rf-ui',
          readerContext: {
            readerMode: 'drawer',
            workspaceId: 'ws-rf-ui',
            onUpdateReaderMemory: () => {},
            onRefreshMetadata: () => {},
            onOpenSystemApp: async () => {},
          },
        }));

        // 1e. ResearchCanvasDraftInput in readOnly disables ALL pre-submit gate buttons
        const draftId = openBranchDraft('gate-local', { initialGoal: '检查只读门禁' });
        addBranchReference(draftId, 'gate-missing');
        useWorkbench.setState({ readOnly: true });
        const draftGateReadOnlyHtml = renderSync(React.createElement(ResearchCanvasDraftInput, { nodeId: draftId }));
        useWorkbench.setState({ readOnly: false });

        // 8. PptxDeckBody renders slide range selector cleanly for folder-child .pptx
        const pptxFolderRangeHtml = renderSync(React.createElement(PptxDeckBody, {
          deck: {
            slides: [{ slideNumber: 1, path: 'ppt/slides/slide1.xml', title: 'S1', body: [], tables: [], images: [], notes: '' }],
            slideCount: 1,
            outline: [{ id: 'slide-1', title: 'S1', level: 1, slide: 1 }],
            notesCount: 0,
            tableCount: 0,
            imageCount: 0,
            warnings: [],
          },
          imageUrlMap: new Map(),
          pageRanges: [{ start: 1, end: 1 }],
          rangeDraft: '1',
          rangeError: null,
          readOnly: false,
          canSelectRange: true,
          selectionCapture: null,
          onChangeRangeDraft: () => {},
          onApplyRangeDraft: () => {},
          onClearRanges: () => {},
          onToggleSlideRange: () => {},
          onJumpSlide: () => {},
        }));

        // 7. Table light card displays active sheet name AND cross-sheet column counts
        const sheet1 = { headerVersion: 1 as const, sheetName: 'Sheet1', header: ['Gene', 'Expr'], columns: 2, rows: [['Zm1', '1.2']], rowCount: 20, warnings: 0 };
        const sheet2 = { headerVersion: 1 as const, sheetName: 'Sheet2', header: ['Score', 'Pval', 'FDR'], columns: 3, rows: [['9.1', '0.01', '0.02']], rowCount: 15, warnings: 0 };

        const excelBothSheetsCardHtml = renderSync(React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(ContentNodeCard, {
            id: 'excel-both',
            data: {
              kind: 'file',
              question: 'results.xlsx',
              attachmentNames: ['results.xlsx'],
              sourceOrigin: 'workspace-ref',
              workspacePath: 'data/results.xlsx',
              workspacePathStatus: 'matched',
              structuralRange: { activeSheet: 'Sheet1' },
              columnSelections: [
                { sheet: 'Sheet1', indices: [0], headers: ['Gene'] },
                { sheet: 'Sheet2', indices: [0, 1], headers: ['Score', 'Pval'] },
              ],
              materialPreview: { kind: 'excel', title: 'results.xlsx', size: 8192, profile: sheet1, sheets: [sheet1, sheet2] },
            } as any,
            selected: false,
          }),
        ));

        const excelOffSheetOnlyCardHtml = renderSync(React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(ContentNodeCard, {
            id: 'excel-offsheet',
            data: {
              kind: 'file',
              question: 'results.xlsx',
              attachmentNames: ['results.xlsx'],
              sourceOrigin: 'workspace-ref',
              workspacePath: 'data/results.xlsx',
              workspacePathStatus: 'matched',
              structuralRange: { activeSheet: 'Sheet1' },
              columnSelections: [
                { sheet: 'Sheet2', indices: [0, 2], headers: ['Score', 'FDR'] },
              ],
              materialPreview: { kind: 'excel', title: 'results.xlsx', size: 8192, profile: sheet1, sheets: [sheet1, sheet2] },
            } as any,
            selected: false,
          }),
        ));

        // 3. ImportBoundaryConfirmDialog renders inline fallback even when root is null (no deadlock!)
        const boundaryDialogNoRootHtml = renderSync(React.createElement(ImportBoundaryConfirmDialog, {
          need: {
            required: true,
            reason: 'size',
            totalBytes: 60 * 1024 * 1024,
            fileCount: 1,
            largestFileBytes: 60 * 1024 * 1024,
            largestFileName: 'big.bin',
            byteThreshold: 50 * 1024 * 1024,
            countThreshold: 100,
          },
          workspaceBound: true,
          root: null,
          onDecision: () => {},
        }));

        return {
          readerArchivedHtml,
          readerReadOnlyHtml,
          htmlPreviewReadOnly,
          docxLegacyArchived,
          pptxFolderRangeHtml,
          draftGateReadOnlyHtml,
          excelBothSheetsCardHtml,
          excelOffSheetOnlyCardHtml,
          boundaryDialogNoRootHtml,
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderReviewFixChecks();

    // Finding 1 assertions
    assert.doesNotMatch(out.readerArchivedHtml, /data-reader-open-system/);
    assert.doesNotMatch(out.readerArchivedHtml, /data-open-system-app/);
    assert.doesNotMatch(out.readerReadOnlyHtml, /data-reader-open-system/);
    assert.doesNotMatch(out.htmlPreviewReadOnly, /data-html-open-browser/);
    assert.doesNotMatch(out.docxLegacyArchived, /data-open-system-app/);

    // Every gate button inside read-only ResearchCanvasDraftInput must be disabled
    const gateButtons = [...out.draftGateReadOnlyHtml.matchAll(/<button\b[^>]*data-draft-gate-(?:sync|bind|relocate|recheck|remove)=[^>]*>/g)];
    assert.ok(gateButtons.length >= 4, `expected >= 4 gate buttons, got ${gateButtons.length}`);
    for (const match of gateButtons) {
      assert.match(match[0], /\bdisabled(?:=""|(?=\s|>))/, `gate button must be disabled in readOnly mode: ${match[0]}`);
    }

    // Finding 7 assertions: active sheet name + cross-sheet total column counts
    assert.match(out.excelBothSheetsCardHtml, /工作表：Sheet1/);
    assert.match(out.excelBothSheetsCardHtml, /已选列：Gene（共 3 列，含其他工作表 2 列）/);
    assert.match(out.excelOffSheetOnlyCardHtml, /工作表：Sheet1/);
    assert.match(out.excelOffSheetOnlyCardHtml, /已选 2 列（Sheet2）/);

    // Finding 8 assertion: slide range bar present
    assert.match(out.pptxFolderRangeHtml, /data-pptx-range-bar/);

    // Finding 3 assertion: boundary confirm dialog renders even before portal root resolves
    assert.match(out.boundaryDialogNoRootHtml, /边界确认：外部导入确认/);
  } finally {
    await harness.dispose();
  }

  // Static invariant checks for Findings 1, 2, 3, 10, 11
  const [docxSrc, pptxSrc, htmlSrc, cardSrc, cssSrc, routeSrc] = await Promise.all([
    readFile(resolve(WORKBENCH_SRC, 'canvas/materials/DocxPreviewView.tsx'), 'utf8'),
    readFile(resolve(WORKBENCH_SRC, 'canvas/materials/PptxPreviewView.tsx'), 'utf8'),
    readFile(resolve(WORKBENCH_SRC, 'canvas/materials/HtmlPreviewView.tsx'), 'utf8'),
    readFile(resolve(WORKBENCH_SRC, 'canvas/nodes/ContentNodeCard.tsx'), 'utf8'),
    readFile(resolve(WORKBENCH_SRC, 'styles/workbench.css'), 'utf8'),
    readFile(resolve(WORKBENCH_SRC, 'canvas/CanvasRoute.tsx'), 'utf8'),
  ]);

  // Finding 1: OOXML companion cache sync strictly gated on !readOnly
  assert.match(docxSrc, /if\s*\(\s*!readOnly\s*&&\s*workspaceId\s*\)\s*\{[\s\S]{0,220}syncCompanionMarkdownCache/);
  assert.match(pptxSrc, /if\s*\(\s*!readOnly\s*&&\s*workspaceId\s*\)\s*\{[\s\S]{0,220}syncCompanionMarkdownCache/);

  // Finding 2: ShadowRoot portal styling on fallbackSnapshotModal + workbench.css classes
  assert.match(cardSrc, /className="wb-root wb-research-pdf-modal nodrag nopan"/);
  assert.match(cssSrc, /\.wb-research-pdf-modal\s*\{/);
  assert.match(cssSrc, /\.wb-root\.wb-research-pdf-modal\s*\{/);

  // Finding 3: CanvasRoute useLayoutEffect tracks stageBoundaryConfirm, relocateSourceNodeId, and ready
  assert.match(routeSrc, /useLayoutEffect\(\(\)\s*=>\s*\{[\s\S]{0,200}resolvePortalRoot\(canvasRef\.current\)[\s\S]{0,200}\[ready,\s*importPrompt,\s*quickSearchOpen,\s*sourceReader,\s*stageBoundaryConfirm,\s*relocateSourceNodeId/);

  // Finding 10: CanvasRoute auto-flushes lingering local-preview cards on bound canvas load
  assert.match(routeSrc, /lingeringLocalPreviewKey[\s\S]{0,800}flushPendingImportedCopiesForProject/);

  // Finding 11: HtmlPreviewView calls sanitizeHtmlToDocument exactly once (no duplicate useMemo parse)
  const sanitizeCalls = htmlSrc.match(/\bsanitizeHtmlToDocument\(/g) ?? [];
  assert.equal(sanitizeCalls.length, 1, `expected 1 sanitizeHtmlToDocument call in HtmlPreviewView.tsx, found ${sanitizeCalls.length}`);

  // Finding 8: PptxPreviewView no longer restricts canSelectRange to !entry
  assert.doesNotMatch(pptxSrc, /const canSelectRange\s*=\s*!entry/);
});
