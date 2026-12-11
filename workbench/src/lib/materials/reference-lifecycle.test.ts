import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UseStore } from 'idb-keyval';
import { useWorkbench } from '../../store.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph, type WorkbenchNode } from '../model.ts';
import { sha256Hex } from './byte-source.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import {
  applyFolderEntryPatch,
  applyReferenceSourcePatch,
  buildReferenceSourceNode,
  diffReferenceSourceNodePatch,
  readReferenceSourceMetadata,
  reconcileWorkspaceReferences,
  resolveReferenceCardPosition,
  synthesizePdfFallbackNode,
} from './reference-lifecycle.ts';
import { importBatchToCanvas } from './import-batch.ts';
import { mountWorkspaceArtifactCard } from './mount-workspace-artifact.ts';
import { detachFolderEntryToCard, loadSourceBytes, replaceImportedCopySource } from './source-loader.ts';
import { mountWorkspaceReferences, relocateWorkspaceReferencePath } from './workspace-reference.ts';

function createMemoryIdbStore(backing = new Map<string, unknown>()): UseStore {
  return ((_txMode, callback) => {
    const tx: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null };
    const store = {
      transaction: tx,
      get(key: IDBValidKey) {
        const req = { result: backing.get(String(key)), onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      put(value: unknown, key: IDBValidKey) {
        backing.set(String(key), value);
        const req = { result: key, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      delete(key: IDBValidKey) {
        backing.delete(String(key));
        const req = { result: undefined, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    };
    tx.objectStore = () => store;
    const promise = Promise.resolve(callback(store as unknown as IDBObjectStore));
    queueMicrotask(() => (tx.oncomplete as (() => void) | null)?.());
    return promise;
  }) as UseStore;
}

test('Slice 1: readReferenceSourceMetadata, buildReferenceSourceNode, applyReferenceSourcePatch, and diffReferenceSourceNodePatch maintain mirrored consistency, ADR-0011 caps, and lossless unknown fields', () => {
  const manyRows = Array.from({ length: 12 }, (_v, idx) => [`row_${idx}`, String(idx)]);

  // 1. Build a table Reference Source node with >5 rows and body text in skeleton
  const built = buildReferenceSourceNode({
    id: 'ref-csv-1',
    position: { x: 100, y: 200 },
    name: 'metrics.csv',
    kind: 'table',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'data/metrics.csv',
    workspacePathStatus: 'matched',
    size: 2048,
    fileVersion: 'a'.repeat(64),
    skeleton: {
      kind: 'table',
      title: 'metrics.csv',
      size: 2048,
      encoding: 'gbk',
      text: 'SECRET_BODY_NEVER_PERSISTED',
      table: { headers: ['k', 'v'], rows: manyRows, totalRows: 12, truncated: false },
      profile: { headerVersion: 1, header: ['k', 'v'], columns: 2, rows: manyRows, rowCount: 12, warnings: 0 },
      sheets: [{ headerVersion: 1, sheetName: 'Sheet1', header: ['k', 'v'], columns: 2, rows: manyRows, rowCount: 12, warnings: 0 }],
    },
  });

  const builtPreview = built.data.materialPreview as {
    text?: unknown;
    table?: { rows: unknown[] };
    profile?: { rows: unknown[] };
    sheets?: Array<{ rows: unknown[] }>;
    fileVersion?: string;
    size?: number;
    encoding?: string;
  };
  assert.equal('text' in builtPreview, false, 'ADR-0011: materialPreview.text must never be written');
  assert.equal(builtPreview.table?.rows.length, 5, 'ADR-0011: table.rows capped at 5');
  assert.equal(builtPreview.profile?.rows.length, 5, 'ADR-0011: profile.rows capped at 5');
  assert.equal(builtPreview.sheets?.[0]?.rows.length, 5, 'ADR-0011: sheets[*].rows capped at 5');
  assert.equal(builtPreview.size, 2048);
  assert.equal(builtPreview.fileVersion, 'a'.repeat(64));
  assert.equal(builtPreview.encoding, 'gbk');
  assert.equal((built.data.researchFile as { size?: number } | undefined)?.size, 2048);

  // 2. Unknown fields on node.data & researchFile survive applyReferenceSourcePatch losslessly
  const withUnknown: WorkbenchNode = {
    ...built,
    data: {
      ...built.data,
      customTag: 'keep-me',
      researchFile: {
        ...(built.data.researchFile as Record<string, unknown>),
        customMeta: { origin: 'lab-A' },
      },
      materialPreview: {
        ...(built.data.materialPreview as Record<string, unknown>),
        text: 'INJECTED_BODY',
      } as WorkbenchNode['data']['materialPreview'],
    },
  };

  const patched = applyReferenceSourcePatch(withUnknown, {
    size: 4096,
    fileVersion: 'b'.repeat(64),
    outline: [{ id: 'h1', title: 'Summary', level: 1, line: 1 }],
    pageCount: 3,
    encoding: 'utf-8',
    companionCachePath: '.phytory/runtime/source-cache/' + 'b'.repeat(64) + '.md',
    table: { headers: ['k', 'v'], rows: manyRows, totalRows: 12, truncated: false },
  });

  assert.equal(patched.data.customTag, 'keep-me', 'unknown node.data field must be preserved losslessly');
  assert.deepEqual(
    (patched.data.researchFile as { customMeta?: unknown } | undefined)?.customMeta,
    { origin: 'lab-A' },
    'unknown researchFile field must be preserved losslessly',
  );
  assert.equal((patched.data.researchFile as { size?: number } | undefined)?.size, 4096);
  const patchedPreview = patched.data.materialPreview as {
    text?: unknown;
    size?: number;
    fileVersion?: string;
    outline?: Array<{ title: string }>;
    table?: { rows: unknown[] };
    companionCachePath?: string;
  };
  assert.equal('text' in patchedPreview, false, 'applyReferenceSourcePatch must strip materialPreview.text');
  assert.equal(patchedPreview.size, 4096);
  assert.equal(patchedPreview.fileVersion, 'b'.repeat(64));
  assert.equal(patchedPreview.outline?.[0]?.title, 'Summary');
  assert.equal(patchedPreview.table?.rows.length, 5);
  assert.equal(patched.data.pageCount, 3);
  assert.equal(patched.data.companionCachePath, '.phytory/runtime/source-cache/' + 'b'.repeat(64) + '.md');

  // Canonical metadata reader reads synchronized fields
  const meta = readReferenceSourceMetadata(patched);
  assert.equal(meta.title, 'metrics.csv');
  assert.equal(meta.kind, 'table');
  assert.equal(meta.size, 4096);
  assert.equal(meta.fileVersion, 'b'.repeat(64));
  assert.equal(meta.pageCount, 3);
  assert.equal(meta.encoding, 'utf-8');
  assert.equal(meta.resolvedPath, 'data/metrics.csv');

  // Minimal diff writer
  assert.deepEqual(diffReferenceSourceNodePatch(patched, patched), {}, 'unchanged node emits empty diff');
  const minimalDiff = diffReferenceSourceNodePatch(withUnknown, patched);
  assert.equal('customTag' in minimalDiff, false, 'unchanged fields omitted from diff');
  assert.equal(minimalDiff.fileVersion, 'b'.repeat(64));
  assert.equal(minimalDiff.pageCount, 3);
  assert.ok(minimalDiff.materialPreview);
  assert.ok(minimalDiff.researchFile);

  // 3. Folder entry patch & canonical entry metadata read
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-1',
      data: {
        kind: 'file',
        question: 'exp-dir',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'exp-dir',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'folder', title: 'exp-dir', entries: [] },
        entries: [
          { id: 'e-1', name: 'sub.csv', path: 'exp-dir/nested/sub.csv', kind: 'table', size: 100 },
        ],
        researchFile: {
          version: 1,
          kind: 'local-folder',
          name: 'exp-dir',
          mode: 'reference',
          entries: [{ id: 'e-1', name: 'sub.csv', path: 'exp-dir/nested/sub.csv', kind: 'table', size: 100 }],
        },
      },
    }],
  })!.nodes[0];

  const folderPatched = applyFolderEntryPatch(folderNode, 'e-1', {
    size: 512,
    fileVersion: 'c'.repeat(64),
    profile: { headerVersion: 1, header: ['a'], columns: 1, rows: manyRows, rowCount: 12, warnings: 0 },
  });
  const entryMeta = readReferenceSourceMetadata(
    folderPatched,
    folderPatched.data.entries![0] as import('./types.ts').MaterialEntry,
  );
  assert.equal(entryMeta.size, 512);
  assert.equal(entryMeta.fileVersion, 'c'.repeat(64));
  assert.equal(entryMeta.resolvedPath, 'exp-dir/nested/sub.csv');
  assert.equal(entryMeta.profile?.rows.length, 5);
  assert.equal(
    (folderPatched.data.materialPreview as { entries?: Array<{ size?: number }> } | undefined)?.entries?.[0]?.size,
    512,
  );
  assert.equal(
    (folderPatched.data.researchFile as { entries?: Array<{ size?: number }> } | undefined)?.entries?.[0]?.size,
    512,
  );

  // Persisted JSON never leaks body text or >5 rows
  const decodedForEncode = decodeGraph({ nodes: [patched, folderPatched], edges: [] })!;
  const encodedJson = JSON.stringify(encodeGraph({ nodes: [patched, folderPatched], edges: [] }, decodedForEncode));
  assert.equal(encodedJson.includes('SECRET_BODY_NEVER_PERSISTED'), false);
  assert.equal(encodedJson.includes('INJECTED_BODY'), false);
  assert.equal(encodedJson.includes('row_8'), false);
});

test('Slice 2: reconcileWorkspaceReferences updates materialPreview.size/fileVersion even when companionCachePath is unset, prevents SHA-256 downgrade, invalidates stale cache, and handles missing/restored', async () => {
  const mdV1 = new TextEncoder().encode('# V1\nhello');
  const mdV2 = new TextEncoder().encode('# V2\nhello updated content');
  const shaMdV1 = sha256Hex(mdV1);
  const shaMdV2 = sha256Hex(mdV2);

  const docxShaV1 = '1'.repeat(64);
  const docxV2Bytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4]);
  const docxShaV2 = sha256Hex(docxV2Bytes);
  const cacheV1 = `.phytory/runtime/source-cache/${docxShaV1}.md`;

  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-reconcile',
      files: {
        'docs/notes.md': mdV2,
        'docs/slides.docx': docxV2Bytes,
        'docs/kept.docx': new Uint8Array(100),
      },
    }],
  });

  // Override statWorkspacePaths ONLY to return mtime:... for kept.docx while delegating others to real host
  const origStat = host.statWorkspacePaths.bind(host);
  const testHost = {
    ...host,
    statWorkspacePaths: async (wsId: string, paths: string[], opts?: { includeHash?: boolean }) => {
      const res = await origStat(wsId, paths, opts);
      return {
        ...res,
        items: res.items.map((item) => (
          item.path === 'docs/kept.docx'
            ? { path: item.path, exists: true, kind: 'file' as const, size: 100, fingerprint: 'mtime:1700000000:100' }
            : item
        )),
      };
    },
  };

  const mdNode = buildReferenceSourceNode({
    id: 'n-md-nocache',
    position: { x: 0, y: 0 },
    name: 'notes.md',
    kind: 'markdown',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'docs/notes.md',
    workspacePathStatus: 'matched',
    size: mdV1.byteLength,
    fileVersion: shaMdV1,
    skeleton: { kind: 'markdown', title: 'notes.md', size: mdV1.byteLength, lineCount: 2 },
  });

  const docxDriftedNode = buildReferenceSourceNode({
    id: 'n-docx-drifted',
    position: { x: 400, y: 0 },
    name: 'slides.docx',
    kind: 'docx',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'docs/slides.docx',
    workspacePathStatus: 'matched',
    size: 512,
    fileVersion: docxShaV1,
    skeleton: {
      kind: 'docx',
      title: 'slides.docx',
      size: 512,
      companionCachePath: cacheV1,
      fileVersion: docxShaV1,
    },
  });

  const keptShaNode = buildReferenceSourceNode({
    id: 'n-kept-sha',
    position: { x: 800, y: 0 },
    name: 'kept.docx',
    kind: 'docx',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'docs/kept.docx',
    workspacePathStatus: 'missing',
    size: 100,
    fileVersion: docxShaV1,
    skeleton: {
      kind: 'docx',
      title: 'kept.docx',
      size: 100,
      companionCachePath: cacheV1,
      fileVersion: docxShaV1,
    },
  });

  const missingNode = buildReferenceSourceNode({
    id: 'n-missing',
    position: { x: 1200, y: 0 },
    name: 'gone.txt',
    kind: 'text',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'docs/gone.txt',
    workspacePathStatus: 'matched',
    size: 20,
  });

  const report = await reconcileWorkspaceReferences({
    nodes: [mdNode, docxDriftedNode, keptShaNode, missingNode],
    workspaceId: 'ws-reconcile',
    refreshFolders: false,
    host: testHost,
  });

  assert.equal(report.ok, true);
  assert.equal(report.checkedCount, 4);
  assert.deepEqual(report.missingNodeIds, ['n-missing']);
  assert.deepEqual(report.restoredNodeIds, ['n-kept-sha']);
  assert.equal(report.driftedNodeIds.includes('n-md-nocache'), true);
  assert.equal(report.driftedNodeIds.includes('n-docx-drifted'), true);
  assert.equal(report.driftedNodeIds.includes('n-kept-sha'), false);

  const afterMd = report.updatedNodes.find((n) => n.id === 'n-md-nocache')!;
  const afterMdPreview = afterMd.data.materialPreview as { size?: number; fileVersion?: string };
  assert.equal(afterMd.data.fileVersion, shaMdV2);
  assert.equal(afterMdPreview.size, mdV2.byteLength, 'materialPreview.size MUST update even when companionCachePath is unset');
  assert.equal(afterMdPreview.fileVersion, shaMdV2, 'materialPreview.fileVersion MUST update even when companionCachePath is unset');
  assert.equal((afterMd.data.researchFile as { size?: number } | undefined)?.size, mdV2.byteLength);

  const afterDocx = report.updatedNodes.find((n) => n.id === 'n-docx-drifted')!;
  assert.equal(afterDocx.data.fileVersion, docxShaV2);
  assert.equal(afterDocx.data.companionCachePath, undefined, 'stale companionCachePath cleared');
  assert.equal(
    (afterDocx.data.materialPreview as { companionCachePath?: string } | undefined)?.companionCachePath,
    undefined,
    'stale materialPreview.companionCachePath cleared',
  );

  const afterKept = report.updatedNodes.find((n) => n.id === 'n-kept-sha')!;
  assert.equal(afterKept.data.workspacePathStatus, 'matched');
  assert.equal(afterKept.data.fileVersion, docxShaV1, '64-hex SHA-256 never downgraded to mtime:...');
  assert.equal(afterKept.data.companionCachePath, cacheV1);

  const afterMissing = report.updatedNodes.find((n) => n.id === 'n-missing')!;
  assert.equal(afterMissing.data.workspacePathStatus, 'missing');
});

test('Slice 3: reconcileWorkspaceReferences refreshes folder entries preserving matching IDs/selections/ranges, classifying via defaultMaterialRegistry, and syncing entries/materialPreview/researchFile/attachmentNames', async () => {
  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-folder-refresh',
      files: {
        'exp/table.csv': 'a,b\n1,2\n',
        'exp/report.docx': 'updated-docx-longer-content',
        'exp/deck.pptx': 'pptx-bytes',
      },
    }],
  });

  const folderNode = buildReferenceSourceNode({
    id: 'folder-ws-1',
    position: { x: 0, y: 0 },
    name: 'exp',
    kind: 'folder',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'exp',
    workspacePathStatus: 'missing',
    entries: [
      {
        id: 'e-1',
        name: 'table.csv',
        path: 'exp/table.csv',
        kind: 'table',
        size: 8, // matches 'a,b\n1,2\n'.length
        fileVersion: 'd'.repeat(64),
        structuralRange: { activeSheet: 'Sheet1' },
        columnSelections: [{ sheet: 'Sheet1', indices: [0] }],
      },
      {
        id: 'e-2',
        name: 'report.docx',
        path: 'exp/report.docx',
        kind: 'docx',
        size: 5, // changed on disk!
        fileVersion: 'e'.repeat(64),
        companionCachePath: '.phytory/runtime/source-cache/' + 'e'.repeat(64) + '.md',
        structuralRange: { pageRanges: [{ start: 1, end: 2 }] },
      },
      {
        id: 'e-3',
        name: 'removed.txt',
        path: 'exp/removed.txt',
        kind: 'text',
        size: 12,
      },
    ],
  });

  const report = await reconcileWorkspaceReferences({
    nodes: [folderNode],
    workspaceId: 'ws-folder-refresh',
    refreshFolders: true,
    host,
  });

  assert.equal(report.ok, true);
  assert.deepEqual(report.restoredNodeIds, ['folder-ws-1']);
  const after = report.updatedNodes[0];
  assert.equal(after.data.workspacePathStatus, 'matched');

  const entries = after.data.entries!;
  assert.equal(entries.length, 3);
  assert.equal(entries.some((e) => e.name === 'removed.txt'), false);

  const csvEntry = entries.find((e) => e.name === 'table.csv')!;
  assert.equal(csvEntry.id, 'e-1');
  assert.deepEqual(csvEntry.structuralRange, { activeSheet: 'Sheet1' });
  assert.deepEqual(csvEntry.columnSelections, [{ sheet: 'Sheet1', indices: [0] }]);
  assert.equal(csvEntry.fileVersion, 'd'.repeat(64));

  const docxEntry = entries.find((e) => e.name === 'report.docx')!;
  assert.equal(docxEntry.id, 'e-2');
  assert.equal(docxEntry.size, 'updated-docx-longer-content'.length);
  assert.equal(docxEntry.fileVersion, undefined, 'stale entry fileVersion cleared on size change');
  assert.equal(docxEntry.companionCachePath, undefined, 'stale entry companionCachePath cleared on size change');
  assert.deepEqual(docxEntry.structuralRange, { pageRanges: [{ start: 1, end: 2 }] });

  const pptxEntry = entries.find((e) => e.name === 'deck.pptx')!;
  assert.equal(pptxEntry.kind, 'pptx');
  assert.equal(pptxEntry.path, 'exp/deck.pptx');

  const previewEntries = (after.data.materialPreview as { entries?: Array<{ id: string }> } | undefined)?.entries;
  const rfEntries = (after.data.researchFile as { entries?: Array<{ id: string }> } | undefined)?.entries;
  assert.deepEqual(previewEntries?.map((e) => e.id), entries.map((e) => e.id));
  assert.deepEqual(rfEntries?.map((e) => e.id), entries.map((e) => e.id));
  assert.deepEqual(after.data.attachmentNames, entries.map((e) => e.path));
});

test('Slice 4: relocateWorkspaceReferencePath clears stale skeleton fields before re-hydrating and enforces #118 fail-closed gates', async () => {
  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-reloc',
      files: {
        'notes/plain.txt': 'line 1\nline 2\nline 3\nline 4\n',
        'docs/new.md': '# Fresh Heading\n## Sub Heading\nBody\n',
      },
    }],
  });

  const oldDocx = buildReferenceSourceNode({
    id: 'n-reloc-docx',
    position: { x: 0, y: 0 },
    name: 'old.docx',
    kind: 'docx',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'docs/old.docx',
    workspacePathStatus: 'missing',
    size: 4096,
    fileVersion: 'f'.repeat(64),
    skeleton: {
      kind: 'docx',
      title: 'old.docx',
      size: 4096,
      companionCachePath: '.phytory/runtime/source-cache/' + 'f'.repeat(64) + '.md',
      outline: [{ id: 'old-h', title: 'Stale Heading', level: 1 }],
      wordCount: 500,
      tableCount: 3,
      pageCount: 12,
      slideCount: 9,
      lineCount: 99,
      parseError: 'stale error',
    },
  });
  const oldDocxWithStale = applyReferenceSourcePatch(oldDocx, {
    staleColumns: [{ sheet: 'S1', missingColumns: ['colA'], detectedAt: '2026-01-01T00:00:00Z' }],
    columnSelections: [{ sheet: 'S1', indices: [0] }],
    profile: { headerVersion: 1, header: ['colA'], columns: 1, rows: [['x']], rowCount: 1, warnings: 0 },
    sheets: [{ headerVersion: 1, sheetName: 'S1', header: ['colA'], columns: 1, rows: [['x']], rowCount: 1, warnings: 0 }],
  });

  const oldMd = buildReferenceSourceNode({
    id: 'n-reloc-md',
    position: { x: 400, y: 0 },
    name: 'old.md',
    kind: 'markdown',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'docs/old.md',
    workspacePathStatus: 'missing',
    size: 200,
    fileVersion: '9'.repeat(64),
    skeleton: {
      kind: 'markdown',
      title: 'old.md',
      size: 200,
      lineCount: 50,
      outline: [{ id: 'stale-md', title: 'Old Heading', level: 1, line: 1 }],
    },
  });

  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-reloc',
    phytoryWorkspaceId: 'ws-reloc',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: [oldDocxWithStale, oldMd],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });

  // 1. Relocate .docx -> .txt: clears ALL stale docx/table/pdf/slide fields and hydrates .txt lineCount
  const resTxt = await relocateWorkspaceReferencePath('n-reloc-docx', 'notes/plain.txt', 'ws-reloc', { host });
  assert.equal(resTxt.ok, true);
  const afterTxt = useWorkbench.getState().nodes.find((n) => n.id === 'n-reloc-docx')!;
  const txtPreview = afterTxt.data.materialPreview as Record<string, unknown>;
  assert.equal(afterTxt.data.workspacePath, 'notes/plain.txt');
  assert.equal(afterTxt.data.workspacePathStatus, 'matched');
  assert.equal(afterTxt.data.outline, undefined, 'stale outline cleared');
  assert.equal(afterTxt.data.companionCachePath, undefined, 'stale companionCachePath cleared');
  assert.equal(afterTxt.data.staleColumns, undefined, 'stale staleColumns cleared');
  assert.equal(afterTxt.data.columnSelections, undefined, 'stale columnSelections cleared');
  assert.equal(afterTxt.data.pageCount, undefined, 'stale pageCount cleared');
  assert.equal(afterTxt.data.slideCount, undefined, 'stale slideCount cleared');
  assert.equal(txtPreview.wordCount, undefined, 'stale wordCount cleared');
  assert.equal(txtPreview.tableCount, undefined, 'stale tableCount cleared');
  assert.equal(txtPreview.profile, undefined, 'stale profile cleared');
  assert.equal(txtPreview.sheets, undefined, 'stale sheets cleared');
  assert.equal(txtPreview.parseError, undefined, 'stale parseError cleared');
  assert.equal(afterTxt.data.lineCount, 4, 'target .txt lineCount hydrated');
  assert.equal(txtPreview.lineCount, 4, 'target .txt preview lineCount hydrated');

  // 2. Relocate same-kind .md -> .md: clears old outline/lineCount and hydrates new headings
  const resMd = await relocateWorkspaceReferencePath('n-reloc-md', 'docs/new.md', 'ws-reloc', { host });
  assert.equal(resMd.ok, true);
  const afterMd = useWorkbench.getState().nodes.find((n) => n.id === 'n-reloc-md')!;
  assert.deepEqual(afterMd.data.outline?.map((o) => o.title), ['Fresh Heading', 'Sub Heading']);
  assert.equal(afterMd.data.lineCount, 3);

  // 3. Fail-closed under readOnly/presentation without calling host
  const callsBefore = host.calls.statWorkspacePaths + host.calls.listWorkspaceTree;
  useWorkbench.setState({ recordPresentation: true });
  const blockedRes = await relocateWorkspaceReferencePath('n-reloc-md', 'notes/plain.txt', 'ws-reloc', { host });
  assert.equal(blockedRes.ok, false);
  assert.equal(host.calls.statWorkspacePaths + host.calls.listWorkspaceTree, callsBefore);
});

test('Slice 5: replaceImportedCopySource handles PDF and cross-format replacement via .phytory/runtime/imports/, updates pageCount/SHA-256, clears stale skeleton, and enforces gates', async () => {
  const idbBacking = new Map<string, unknown>();
  const idbStore = createMemoryIdbStore(idbBacking);
  const host = createInMemoryMaterialsHost({
    workspaces: [{ workspaceId: 'ws-rep' }],
  });

  const oldPdfSha = 'a'.repeat(64);
  const newPdfBytes = new TextEncoder().encode('%PDF-1.5\n1 0 obj\n<< /Type /Pages /Count 7 >>\nendobj\n%%EOF\n');
  const newPdfSha = sha256Hex(newPdfBytes);
  const newPdfFile = new File([newPdfBytes], 'paper-v2.pdf', { type: 'application/pdf' });

  const pdfNode = applyReferenceSourcePatch(
    buildReferenceSourceNode({
      id: 'imp-pdf-1',
      position: { x: 0, y: 0 },
      name: 'paper-v1.pdf',
      kind: 'pdf',
      sourceOrigin: 'imported-copy',
      workspacePath: '.phytory/runtime/imports/paper-v1.pdf',
      workspacePathStatus: 'matched',
      handleId: 'h-pdf-old',
      size: 120,
      fileVersion: oldPdfSha,
    }),
    {
      pageCount: 2,
      outline: [{ id: 'stale-outline', title: 'Stale', level: 1 }],
      lineCount: 44,
    },
  );

  const excerptNode = decodeGraph({
    nodes: [{
      id: 'exc-pdf-1',
      data: {
        kind: 'note',
        question: 'Frozen quote',
        researchExcerpt: {
          version: 1,
          kind: 'pdf-text',
          sourceNodeId: 'imp-pdf-1',
          filename: 'paper-v1.pdf',
          fileVersion: oldPdfSha,
          page: 1,
        },
      },
    }],
  })!.nodes[0];

  const docxNode = buildReferenceSourceNode({
    id: 'imp-docx-1',
    position: { x: 400, y: 0 },
    name: 'draft.docx',
    kind: 'docx',
    sourceOrigin: 'imported-copy',
    workspacePath: '.phytory/runtime/imports/draft.docx',
    workspacePathStatus: 'matched',
    handleId: 'h-docx-old',
    size: 500,
    fileVersion: 'b'.repeat(64),
    skeleton: {
      kind: 'docx',
      title: 'draft.docx',
      size: 500,
      wordCount: 300,
      tableCount: 2,
      companionCachePath: '.phytory/runtime/source-cache/' + 'b'.repeat(64) + '.md',
      outline: [{ id: 'doc-h1', title: 'Old Docx Section', level: 1 }],
    },
  });

  const wsRefNode = buildReferenceSourceNode({
    id: 'ws-ref-1',
    position: { x: 800, y: 0 },
    name: 'ref.pdf',
    kind: 'pdf',
    sourceOrigin: 'workspace-ref',
    workspacePath: 'papers/ref.pdf',
    workspacePathStatus: 'matched',
  });

  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-rep',
    phytoryWorkspaceId: 'ws-rep',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: [pdfNode, excerptNode, docxNode, wsRefNode],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });

  // 1. Replace imported PDF -> writes to .phytory/runtime/imports/, updates SHA-256 & pageCount, clears stale outline/lineCount, freezes excerpt
  const pdfRes = await replaceImportedCopySource('p-rep', 'imp-pdf-1', newPdfFile, {
    workspaceId: 'ws-rep',
    idbStore,
    host,
  });
  assert.equal(pdfRes.fileVersion, newPdfSha);
  assert.match(pdfRes.workspacePath ?? '', /^\.phytory\/runtime\/imports\//);
  assert.deepEqual(host.getFileBytes('ws-rep', pdfRes.workspacePath!), newPdfBytes);

  const afterPdf = useWorkbench.getState().nodes.find((n) => n.id === 'imp-pdf-1')!;
  assert.equal(afterPdf.data.fileVersion, newPdfSha);
  assert.equal(afterPdf.data.pageCount, 7, 'PDF replacement must extract pageCount via defaultMaterialRegistry');
  assert.equal(afterPdf.data.outline, undefined, 'stale outline cleared on PDF replacement');
  assert.equal(afterPdf.data.lineCount, undefined, 'stale lineCount cleared on PDF replacement');
  assert.equal((afterPdf.data.researchFile as { size?: number; kind?: string } | undefined)?.size, newPdfBytes.byteLength);
  assert.equal((afterPdf.data.researchFile as { kind?: string } | undefined)?.kind, 'local-pdf');
  assert.equal(
    (useWorkbench.getState().nodes.find((n) => n.id === 'exc-pdf-1')!.data.researchExcerpt as { fileVersion?: string } | undefined)?.fileVersion,
    oldPdfSha,
    'existing Source Excerpt snapshot fileVersion remains frozen',
  );

  // 2. Replace .docx with .txt -> clears docx wordCount/tableCount/companionCachePath/outline
  const txtFile = new File(['alpha\nbeta\ngamma\n'], 'plain.txt', { type: 'text/plain' });
  await replaceImportedCopySource('p-rep', 'imp-docx-1', txtFile, {
    workspaceId: 'ws-rep',
    idbStore,
    host,
  });
  const afterTxt = useWorkbench.getState().nodes.find((n) => n.id === 'imp-docx-1')!;
  const afterTxtPreview = afterTxt.data.materialPreview as Record<string, unknown>;
  assert.equal(afterTxt.data.outline, undefined);
  assert.equal(afterTxt.data.companionCachePath, undefined);
  assert.equal(afterTxtPreview.wordCount, undefined);
  assert.equal(afterTxtPreview.tableCount, undefined);
  assert.equal(afterTxt.data.lineCount, 3);

  // 3. Rejects workspace-ref and presentation/archived without IDB or host writes
  await assert.rejects(
    replaceImportedCopySource('p-rep', 'ws-ref-1', newPdfFile, { workspaceId: 'ws-rep', idbStore, host }),
    /工作区引用/,
  );

  const idbSizeBefore = idbBacking.size;
  const hostImportsBefore = host.calls.importExternalFile;
  useWorkbench.setState({ recordPresentation: true });
  await assert.rejects(
    replaceImportedCopySource('p-rep', 'imp-pdf-1', newPdfFile, { workspaceId: 'ws-rep', idbStore, host }),
    /不可编辑/,
  );
  assert.equal(idbBacking.size, idbSizeBefore);
  assert.equal(host.calls.importExternalFile, hostImportsBefore);
});

test('Slice 6: resolveReferenceCardPosition and mount/detach/import transitions place cards without overlap and preserve sourceOrigin and zero-body invariant', async () => {
  const occupied = decodeGraph({
    nodes: [
      { id: 'occ-1', position: { x: 100, y: 100 }, width: 408, height: 280, data: { kind: 'thought', question: 'Anchor' } },
      { id: 'occ-archived', position: { x: 544, y: 100 }, width: 360, height: 220, data: { kind: 'thought', question: 'Archived', archived: true } },
    ],
  })!.nodes;

  const nonOverlapping = resolveReferenceCardPosition({
    mode: 'non-overlapping',
    desired: { x: 100, y: 100 },
    occupied,
    width: 360,
  });
  assert.ok(nonOverlapping.x >= 552, 'non-overlapping shifts past collider');

  const adjRight = resolveReferenceCardPosition({
    mode: 'adjacent-right',
    anchor: occupied[0],
    occupied,
  });
  assert.deepEqual(adjRight, { x: 544, y: 100 }, 'adjacent-right ignores archived collider');

  const adjBelow = resolveReferenceCardPosition({
    mode: 'adjacent-below',
    anchor: occupied[0],
    occupied,
  });
  assert.deepEqual(adjBelow, { x: 100, y: 428 });

  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-place',
      files: {
        'docs/a.md': '# A\nBody A',
        'docs/b.md': '# B\nBody B',
        'artifacts/out.csv': 'x,y\n1,2\n',
        'dir/child.txt': 'hello child',
      },
    }],
  });

  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-place',
    phytoryWorkspaceId: 'ws-place',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: [occupied[0]],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });

  const mounted = await mountWorkspaceReferences(
    'p-place',
    'ws-place',
    [
      { path: 'docs/a.md', kind: 'file' },
      { path: 'docs/b.md', kind: 'file' },
      { path: 'dir', kind: 'directory' },
    ],
    { x: 100, y: 100 },
    { layout: 'spread', host },
  );
  assert.equal(mounted.count, 3);

  const folderCard = useWorkbench.getState().nodes.find((n) => n.data.workspacePath === 'dir')!;
  const detached = detachFolderEntryToCard('p-place', folderCard.id, folderCard.data.entries![0].id);
  assert.equal(detached.resolvedPath, 'dir/child.txt');

  const artifactRes = await mountWorkspaceArtifactCard('occ-1', { kind: 'file', workspace_path: 'artifacts/out.csv' }, { host });
  assert.equal(artifactRes.alreadyMounted, false);

  const allNodes = useWorkbench.getState().nodes;
  for (const n of allNodes) {
    if (n.data.kind === 'file') {
      assert.equal((n.data.materialPreview as { text?: unknown } | undefined)?.text, undefined, 'zero body text on mounted/detached cards');
    }
  }
  const artifactNode = allNodes.find((n) => n.id === artifactRes.nodeId)!;
  assert.equal(artifactNode.data.sourceOrigin, 'workspace-ref');
  const detachedNode = allNodes.find((n) => n.id === detached.nodeId)!;
  assert.equal(detachedNode.data.sourceOrigin, 'workspace-ref');
  assert.equal(detachedNode.data.workspacePath, 'dir/child.txt');

  // Also ensure importBatchToCanvas is callable with host
  const extFile = new File(['hello'], 'ext.txt', { type: 'text/plain' });
  const idbBacking = new Map<string, unknown>();
  const origIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: () => {
        const req = {
          result: {
            createObjectStore: () => {},
            transaction: () => {
              const tx: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null };
              const store = {
                transaction: tx,
                get: (k: IDBValidKey) => {
                  const r = { result: idbBacking.get(String(k)), onsuccess: null as (() => void) | null };
                  queueMicrotask(() => r.onsuccess?.());
                  return r;
                },
                put: (v: unknown, k: IDBValidKey) => {
                  idbBacking.set(String(k), v);
                  const r = { result: k, onsuccess: null as (() => void) | null };
                  queueMicrotask(() => { r.onsuccess?.(); (tx.oncomplete as (() => void) | null)?.(); });
                  return r;
                },
                delete: (k: IDBValidKey) => {
                  idbBacking.delete(String(k));
                  const r = { result: undefined, onsuccess: null as (() => void) | null };
                  queueMicrotask(() => { r.onsuccess?.(); (tx.oncomplete as (() => void) | null)?.(); });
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
  try {
    const imp = await importBatchToCanvas([extFile], 'p-place', { x: 100, y: 100 }, { workspaceId: 'ws-place', host });
    assert.equal(imp.count, 1);
    assert.equal(imp.importedCopyCount, 1);
  } finally {
    if (origIdb) Object.defineProperty(globalThis, 'indexedDB', origIdb);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('Slice 7: synthesizePdfFallbackNode loads IDB PDF bytes via unified loadSourceBytes when InlinePdfReader omits node prop', async () => {
  const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 3 >>\nendobj\n%%EOF\n');
  const expectedSha = sha256Hex(pdfBytes);
  const backing = new Map<string, unknown>([
    ['h-standalone-pdf', new File([pdfBytes], 'standalone.pdf', { type: 'application/pdf' })],
  ]);
  const idbStore = createMemoryIdbStore(backing);

  const synthNode = synthesizePdfFallbackNode('pdf-standalone', {
    version: 1,
    kind: 'local-pdf',
    handleId: 'h-standalone-pdf',
    name: 'standalone.pdf',
    size: pdfBytes.byteLength,
    mode: 'copy',
  });

  const loaded = await loadSourceBytes({ node: synthNode }, { idbStore });
  assert.equal(loaded.ok, true);
  if (loaded.ok) {
    assert.equal(loaded.fileVersion, expectedSha);
    assert.equal(loaded.bytes.byteLength, pdfBytes.byteLength);
    assert.equal(loaded.channel, 'indexeddb');
  }
});
