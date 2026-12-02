import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { UseStore } from 'idb-keyval';
import { useWorkbench } from '../../store.ts';
import { emptyHistory } from '../history.ts';
import type { WorkspaceBytesReadResult } from '../host-bridge.ts';
import { decodeGraph } from '../model.ts';
import {
  detachFolderEntryToCard,
  loadSourceBytes,
  loadSourceTextSlice,
  replaceImportedCopySource,
} from './source-loader.ts';
import { sha256Hex } from './workspace-reference.ts';

function createMemoryUseStore(map = new Map<string, unknown>()): UseStore {
  return ((_mode, cb) => {
    const tx = { oncomplete: null as (() => void) | null, objectStore: () => store };
    const store = {
      transaction: tx,
      get(key: IDBValidKey) {
        const req = { result: map.get(String(key)), onsuccess: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      put(value: unknown, key: IDBValidKey) {
        map.set(String(key), value);
        const req = { result: key, onsuccess: null as (() => void) | null };
        queueMicrotask(() => {
          req.onsuccess?.();
          tx.oncomplete?.();
        });
        return req;
      },
      delete(key: IDBValidKey) {
        map.delete(String(key));
        const req = { result: undefined, onsuccess: null as (() => void) | null };
        queueMicrotask(() => {
          req.onsuccess?.();
          tx.oncomplete?.();
        });
        return req;
      },
    };
    return Promise.resolve(cb(store as unknown as IDBObjectStore));
  }) as UseStore;
}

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
    projectId: 'p-loader',
    projectName: '加载器测试',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-live',
    nodes: [],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });
});

test('loadSourceBytes reads live disk bytes & sha256 for workspace-ref without IndexedDB handle', async () => {
  const payload = new TextEncoder().encode('# 最新工作区文档\n\n第 2 行');
  const expectedSha = sha256Hex(payload);
  const wsNode = decodeGraph({
    nodes: [{
      id: 'ws-doc-1',
      data: {
        kind: 'file',
        question: 'notes.md',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'docs/notes.md',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'markdown', title: 'notes.md' },
      },
    }],
    edges: [],
  })!.nodes[0];

  const calls: Array<{ workspaceId: string; path: string; offset?: number; length?: number }> = [];
  const mockRead = async (input: { workspaceId: string; path: string; offset?: number; length?: number }): Promise<WorkspaceBytesReadResult> => {
    calls.push(input);
    return {
      ok: true,
      path: input.path,
      size: payload.byteLength,
      offset: 0,
      bytesRead: payload.byteLength,
      truncated: false,
      mtimeMs: 1700000000000,
      sha256: expectedSha,
      fingerprint: expectedSha,
      bytes: payload,
    };
  };

  const res = await loadSourceBytes(
    { node: wsNode, workspaceId: 'ws-live' },
    { readWorkspaceBytesFn: mockRead },
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.channel, 'workspace');
    assert.equal(res.fileVersion, expectedSha);
    assert.equal(res.resolvedPath, 'docs/notes.md');
    assert.deepEqual(res.bytes, payload);
  }
  assert.deepEqual(calls, [{ workspaceId: 'ws-live', path: 'docs/notes.md' }]);
});

test('loadSourceBytes reports missing/unreadable/oversized/unbound error codes cleanly and never falls back to IDB on workspace-ref 404', async () => {
  const idbStore = createMemoryUseStore(new Map([['h-stale', new File(['stale'], 'notes.md')]]));
  const wsNode = decodeGraph({
    nodes: [{
      id: 'ws-missing',
      data: {
        kind: 'file',
        question: 'notes.md',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'docs/deleted.md',
        workspacePathStatus: 'matched',
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-stale', name: 'notes.md', mode: 'copy', selectedColumns: [] },
      },
    }],
    edges: [],
  })!.nodes[0];

  const notFound = await loadSourceBytes(
    { node: wsNode, workspaceId: 'ws-live' },
    {
      idbStore,
      readWorkspaceBytesFn: async () => ({ ok: false, status: 404, error: 'not found' }),
    },
  );
  assert.equal(notFound.ok, false);
  if (!notFound.ok) assert.equal(notFound.code, 'missing');

  const forbidden = await loadSourceBytes(
    { node: wsNode, workspaceId: 'ws-live' },
    { readWorkspaceBytesFn: async () => ({ ok: false, status: 403, error: 'forbidden' }) },
  );
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.code, 'unreadable');

  const tooLarge = await loadSourceBytes(
    { node: wsNode, workspaceId: 'ws-live' },
    { readWorkspaceBytesFn: async () => ({ ok: false, status: 413, error: 'too large' }) },
  );
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) assert.equal(tooLarge.code, 'oversized');

  const unbound = await loadSourceBytes({ node: wsNode, workspaceId: null });
  assert.equal(unbound.ok, false);
  if (!unbound.ok) assert.equal(unbound.code, 'unbound');
});

test('loadSourceTextSlice resolves folder child workspace path and decodes GBK bounded slices', async () => {
  // GBK bytes for "样本,根长\n玉米,12.5"
  const gbkBytes = new Uint8Array([
    0xd1, 0xf9, 0xb1, 0xbe, 0x2c, 0xb8, 0xf9, 0xb3, 0xa4, 0x0a,
    0xd3, 0xf1, 0xc3, 0xd7, 0x2c, 0x31, 0x32, 0x2e, 0x35,
  ]);
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-1',
      data: {
        kind: 'file',
        question: 'data',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'exp/data',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'folder', title: 'data' },
        entries: [{ id: 'e-1', name: 'traits.csv', path: 'data/sub/traits.csv', kind: 'table', size: gbkBytes.byteLength }],
      },
    }],
    edges: [],
  })!.nodes[0];

  const entry = folderNode.data.entries![0];
  let requestedPath = '';
  const res = await loadSourceTextSlice(
    { node: folderNode, entry: entry as never, workspaceId: 'ws-live' },
    {
      length: 1024,
      readWorkspaceBytesFn: async (input) => {
        requestedPath = input.path;
        return {
          ok: true,
          path: input.path,
          size: gbkBytes.byteLength,
          offset: 0,
          bytesRead: gbkBytes.byteLength,
          truncated: false,
          sha256: sha256Hex(gbkBytes),
          bytes: gbkBytes,
        };
      },
    },
  );
  assert.equal(requestedPath, 'exp/data/sub/traits.csv');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.decoded.encoding, 'gbk');
    assert.equal(res.decoded.isUtf8, false);
    assert.equal(res.decoded.text, '样本,根长\n玉米,12.5');
  }
});

test('loadSourceBytes falls back to IndexedDB for local-preview copies and computes sha256', async () => {
  const bytes = new TextEncoder().encode('local preview body');
  const idbStore = createMemoryUseStore(new Map([['h-local-1', new File([bytes], 'draft.txt', { type: 'text/plain' })]]));
  const localNode = decodeGraph({
    nodes: [{
      id: 'local-1',
      data: {
        kind: 'file',
        question: 'draft.txt',
        sourceOrigin: 'local-preview',
        workspacePathStatus: 'unmatched',
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-local-1', name: 'draft.txt', size: bytes.byteLength, mode: 'copy', selectedColumns: [] },
      },
    }],
    edges: [],
  })!.nodes[0];

  const res = await loadSourceBytes({ node: localNode, workspaceId: null }, { idbStore });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.channel, 'indexeddb');
    assert.equal(res.fileVersion, sha256Hex(bytes));
  }
});

test('detachFolderEntryToCard creates an independent Reference Source card preserving sourceOrigin and zero body text', () => {
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-ws',
      position: { x: 100, y: 120 },
      data: {
        kind: 'file',
        question: 'protocols',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'lab/protocols',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'folder', title: 'protocols' },
        entries: [
          {
            id: 'entry-md',
            name: 'protocol.md',
            path: 'protocols/nested/protocol.md',
            kind: 'markdown',
            size: 2048,
            fileVersion: 'sha-proto-1',
          },
          {
            id: 'entry-pdf',
            name: 'paper.pdf',
            path: 'protocols/paper.pdf',
            kind: 'pdf',
            size: 4096,
            fileVersion: 'sha-pdf-1',
          },
        ],
      },
    }],
    edges: [],
  })!.nodes[0];

  useWorkbench.setState({ nodes: [folderNode] });

  const detachedMd = detachFolderEntryToCard('p-loader', 'folder-ws', 'entry-md');
  assert.ok(detachedMd.nodeId);
  const mdCard = useWorkbench.getState().nodes.find(n => n.id === detachedMd.nodeId)!;
  assert.equal(mdCard.data.kind, 'file');
  assert.equal(mdCard.data.sourceOrigin, 'workspace-ref');
  assert.equal(mdCard.data.workspacePath, 'lab/protocols/nested/protocol.md');
  assert.equal(mdCard.data.workspacePathStatus, 'matched');
  assert.equal(mdCard.data.fileVersion, 'sha-proto-1');
  assert.equal('text' in ((mdCard.data.materialPreview as Record<string, unknown>) ?? {}), false);

  const detachedPdf = detachFolderEntryToCard('p-loader', 'folder-ws', 'entry-pdf');
  const pdfCard = useWorkbench.getState().nodes.find(n => n.id === detachedPdf.nodeId)!;
  assert.equal(pdfCard.data.workspacePath, 'lab/protocols/paper.pdf');
  assert.equal((pdfCard.data.researchFile as { kind?: string; mode?: string })?.kind, 'local-pdf');
  assert.equal((pdfCard.data.researchFile as { mode?: string })?.mode, 'reference');
});

test('replaceImportedCopySource updates imported copy disk file, fingerprint, and skeleton while keeping existing excerpts frozen', async () => {
  const oldBytes = new TextEncoder().encode('# 第一版\n\n旧内容');
  const oldSha = sha256Hex(oldBytes);
  idbData.set('h-old', new File([oldBytes], 'report-v1.md', { type: 'text/markdown' }));

  const importedNode = decodeGraph({
    nodes: [
      {
        id: 'imp-1',
        data: {
          kind: 'file',
          question: 'report-v1.md',
          sourceOrigin: 'imported-copy',
          workspacePath: '.phytory/runtime/imports/report-v1-old.md',
          workspacePathStatus: 'matched',
          fileVersion: oldSha,
          materialPreview: { kind: 'markdown', title: 'report-v1.md', size: oldBytes.byteLength },
          researchFile: { version: 1, kind: 'local-file', handleId: 'h-old', name: 'report-v1.md', size: oldBytes.byteLength, mode: 'copy', selectedColumns: [] },
        },
      },
      {
        id: 'exc-1',
        data: {
          kind: 'note',
          question: '旧内容',
          researchExcerpt: {
            version: 1,
            kind: 'md-text',
            sourceKind: 'md',
            sourceNodeId: 'imp-1',
            filename: 'report-v1.md',
            fileVersion: oldSha,
            snapshotText: '旧内容',
            anchor: { headingText: '第一版', quote: '旧内容' },
          },
        },
      },
    ],
    edges: [{ id: 'e-1', source: 'imp-1', target: 'exc-1', data: { isCrossLink: true, isEvidenceLineage: true } }],
  })!;
  useWorkbench.setState({ nodes: importedNode.nodes, edges: importedNode.edges });

  const newContent = '# 第二版\n\n## 新方法\n\n更新后的实验结论。';
  const newFile = new File([newContent], 'report-v2.md', { type: 'text/markdown' });
  const expectedNewSha = sha256Hex(new TextEncoder().encode(newContent));

  const res = await replaceImportedCopySource('p-loader', 'imp-1', newFile, {
    workspaceId: 'ws-live',
    importFile: async ({ filename, bytes }) => {
      const digest = sha256Hex(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      return {
        ok: true,
        workspaceId: 'ws-live',
        relativePath: `.phytory/runtime/imports/${filename.replace('.md', '')}-${digest.slice(0, 12)}.md`,
        filename,
        size: bytes.byteLength,
        sha256: digest,
      };
    },
  });

  assert.equal(res.fileVersion, expectedNewSha);
  const updatedSource = useWorkbench.getState().nodes.find(n => n.id === 'imp-1')!;
  assert.equal(updatedSource.data.fileVersion, expectedNewSha);
  assert.equal(updatedSource.data.question, 'report-v2.md');
  assert.match(updatedSource.data.workspacePath ?? '', /^\.phytory\/runtime\/imports\/report-v2-/);
  assert.equal(updatedSource.data.lineCount, 5);
  assert.equal((updatedSource.data.outline?.length ?? 0) >= 2, true);
  assert.equal('text' in ((updatedSource.data.materialPreview as Record<string, unknown>) ?? {}), false);

  // Existing excerpt snapshot MUST remain permanently frozen with old fileVersion!
  const unchangedExcerpt = useWorkbench.getState().nodes.find(n => n.id === 'exc-1')!;
  assert.equal(unchangedExcerpt.data.question, '旧内容');
  assert.equal((unchangedExcerpt.data.researchExcerpt as { fileVersion?: string })?.fileVersion, oldSha);

  // Workspace references cannot be replaced via imported-copy replacement
  const wsNode = decodeGraph({
    nodes: [{
      id: 'ws-only',
      data: {
        kind: 'file',
        question: 'live.md',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'live.md',
        workspacePathStatus: 'matched',
      },
    }],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState(state => ({ nodes: [...state.nodes, wsNode] }));
  await assert.rejects(
    replaceImportedCopySource('p-loader', 'ws-only', newFile, { workspaceId: 'ws-live' }),
    /工作区引用/,
  );
});
