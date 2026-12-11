import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { UseStore } from 'idb-keyval';
import { useWorkbench } from '../../store.ts';
import { compileExecutionContext } from '../execution-context.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import {
  flushPendingExcerptsForProject,
  listPendingExcerpts,
  queuePendingExcerpt,
  type PendingExcerptRecord,
} from '../pending-excerpts.ts';
import { snapshotResearchMaterials } from '../research-material-snapshot.ts';
import { prepareResearchSubmission } from '../structured-research/index.ts';
import { createInMemoryMaterialsHost } from './host.ts';

function createMemoryUseStore(map = new Map<string, unknown>()): UseStore {
  const tx: {
    oncomplete: (() => void) | null;
    objectStore: () => typeof store;
  } = {
    oncomplete: null,
    objectStore: () => store,
  };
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
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    delete(key: IDBValidKey) {
      map.delete(String(key));
      const req = { result: undefined, onsuccess: null as (() => void) | null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    getAllKeys() {
      const req = { result: [...map.keys()], onsuccess: null as (() => void) | null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };
  return ((_mode, cb) => {
    const p = Promise.resolve(cb(store as unknown as IDBObjectStore));
    queueMicrotask(() => tx.oncomplete?.());
    return p;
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
    projectId: 'p-submit',
    projectName: '提交测试',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: [],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });
});

test('decodeGraph/encodeGraph round-trips additive MaterialReferenceMetadata fields', () => {
  const graph = decodeGraph({
    nodes: [{
      id: 'folder-meta',
      data: {
        kind: 'file',
        question: 'my exp',
        workspacePath: 'raw/my exp',
        workspacePathStatus: 'matched',
        workspacePathCandidates: ['raw/my exp'],
        entries: [{ id: 'e1', name: 'a.csv', path: 'my exp/a.csv', kind: 'table', size: 12, handleId: 'h-1' }],
        reader: { entryId: 'e1', pages: { pdf1: 3 } },
        columnSelections: [{ sheet: 'Sheet1', indices: [0, 2] }],
      },
    }],
    edges: [],
  })!;
  const restored = decodeGraph(encodeGraph(graph, graph))!;
  const node = restored.nodes[0];
  assert.equal(node.data.workspacePath, 'raw/my exp');
  assert.equal(node.data.workspacePathStatus, 'matched');
  assert.deepEqual(node.data.workspacePathCandidates, ['raw/my exp']);
  assert.equal(node.data.entries?.length, 1);
  assert.deepEqual(node.data.reader, { entryId: 'e1', pages: { pdf1: 3 } });
  assert.deepEqual(node.data.columnSelections, [{ sheet: 'Sheet1', indices: [0, 2] }]);
});

test('zero-upload compileExecutionContext and prepareResearchSubmission emit @path + summary with empty attachments', async () => {
  idbData.set('h-csv', new File(['gene,root_len\nZm01,14\n'], 'counts.csv', { type: 'text/csv' }));
  idbData.set('h-png', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'plot.png', { type: 'image/png' }));
  idbData.set('h-pdf', new File(['%PDF-1.4\n'], 'paper.pdf', { type: 'application/pdf' }));

  const graph = decodeGraph({
    nodes: [
      {
        id: 'csv-1',
        data: {
          kind: 'file',
          question: 'counts.csv',
          workspacePath: 'data/my counts.csv',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'table', title: 'counts.csv', table: { headers: ['gene', 'root_len'], rows: [['Zm01', '14']], totalRows: 1, truncated: false } },
          researchFile: { version: 1, kind: 'local-file', handleId: 'h-csv', name: 'counts.csv', mimeType: 'text/csv', size: 22, mode: 'copy', selectedColumns: ['root_len'] },
        },
      },
      {
        id: 'png-1',
        data: {
          kind: 'file',
          question: 'plot.png',
          sourceOrigin: 'imported-copy',
          workspacePath: '.phytory/runtime/imports/abc-plot.png',
          workspacePathStatus: 'matched',
          researchFile: { version: 1, kind: 'local-file', handleId: 'h-png', name: 'plot.png', mimeType: 'image/png', size: 4, mode: 'copy', selectedColumns: [] },
        },
      },
      {
        id: 'pdf-1',
        data: {
          kind: 'file',
          question: 'paper.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'papers/paper.pdf',
          workspacePathStatus: 'matched',
          researchFile: { version: 1, kind: 'local-pdf', handleId: 'h-pdf', name: 'paper.pdf', size: 9, mode: 'copy' },
        },
      },
      {
        id: 'folder-1',
        data: {
          kind: 'file',
          question: 'exp1',
          workspacePath: 'raw/my exp',
          workspacePathStatus: 'matched',
          entries: [{ id: 'e1', name: 'plot.png', path: 'exp1/plot.png', kind: 'image', size: 4, handleId: 'h-png' }],
          materialPreview: { kind: 'folder', title: 'exp1' },
        },
      },
      {
        id: 'excerpt-1',
        data: {
          kind: 'note',
          question: '摘自 paper.pdf 第 3 页',
          researchExcerpt: {
            version: 1,
            kind: 'pdf-image',
            sourceNodeId: 'pdf-1',
            filename: 'paper.pdf',
            page: 3,
            fileVersion: 'v1',
            persistedPath: '.phytory/materials/excerpt-1.png',
            persistenceStatus: 'persisted',
            image: 'data:image/png;base64,iVBORw0KGgo=',
          },
        },
      },
      {
        id: 'draft-1',
        data: { kind: 'thought', question: '请对比' },
      },
    ],
    edges: [
      { id: 'e1', source: 'csv-1', target: 'draft-1', data: { isCrossLink: true } },
      { id: 'e2', source: 'png-1', target: 'draft-1', data: { isCrossLink: true } },
      { id: 'e3', source: 'pdf-1', target: 'draft-1', data: { isCrossLink: true } },
      { id: 'e4', source: 'folder-1', target: 'draft-1', data: { isCrossLink: true } },
      { id: 'e5', source: 'excerpt-1', target: 'draft-1', data: { isCrossLink: true } },
    ],
  })!;

  const compiled = compileExecutionContext({
    projectId: 'p-submit',
    requestId: 'draft-1',
    question: '请对比',
    intent: 'fan-in',
    sourceNodeIds: ['csv-1', 'png-1', 'pdf-1', 'folder-1', 'excerpt-1'],
    nodes: graph.nodes,
    edges: graph.edges,
  });
  assert.match(compiled.text, /@"data\/my counts\.csv"/);
  assert.match(compiled.text, /@\.phytory\/runtime\/imports\/abc-plot\.png/);
  assert.match(compiled.text, /@papers\/paper\.pdf/);
  assert.match(compiled.text, /@"raw\/my exp\/"/);
  assert.match(compiled.text, /@\.phytory\/materials\/excerpt-1\.png/);
  assert.doesNotMatch(compiled.text, /Zm01,14|data:image\/png;base64/);

  const prepared = await prepareResearchSubmission(
    '请对比',
    graph.nodes,
    ['csv-1', 'png-1', 'pdf-1', 'folder-1', 'excerpt-1'],
  );
  assert.deepEqual(prepared.attachments, []);
  assert.match(prepared.text, /@"data\/my counts\.csv"/);
  assert.match(prepared.text, /选列：root_len/);
  assert.match(prepared.text, /@\.phytory\/materials\/excerpt-1\.png/);
  assert.doesNotMatch(prepared.text, /Zm01,14|data:image\/png;base64|iVBORw0KGgo=/);
  assert.equal(prepared.snapshot.materials.some(item => item.kind === 'file-ref'), true);
});

test('unbound image excerpt fails closed while unbound text excerpt degrades cleanly; pending queue flushes on bind', async () => {
  const imgNode = decodeGraph({
    nodes: [{
      id: 'img-unbound',
      data: {
        kind: 'note',
        question: '摘自 paper.pdf 第 2 页',
        researchExcerpt: {
          version: 1,
          kind: 'pdf-image',
          sourceNodeId: 'pdf-1',
          filename: 'paper.pdf',
          page: 2,
          fileVersion: 'v1',
          image: 'data:image/png;base64,QUJD',
        },
      },
    }],
    edges: [],
  })!.nodes[0];

  await assert.rejects(
    prepareResearchSubmission('解释图', [imgNode], ['img-unbound']),
    /请先绑定工作区/,
  );

  const textNode = decodeGraph({
    nodes: [{
      id: 'txt-unbound',
      data: {
        kind: 'note',
        question: '关键对照数据段落',
        researchExcerpt: { version: 1, kind: 'answer-text', sourceNodeId: 'ans-1' },
      },
    }],
    edges: [],
  })!.nodes[0];

  const unboundTextRes = await prepareResearchSubmission('解释段落', [textNode], ['txt-unbound']);
  assert.deepEqual(unboundTextRes.attachments, []);
  assert.match(unboundTextRes.text, /尚未绑定工作区，未写入 \.phytory\/materials\//);

  // Pending IDB queue & flush
  const pendingStore = createMemoryUseStore();
  const pendingRecord: PendingExcerptRecord = {
    excerptId: 'txt-unbound',
    projectId: 'p-submit',
    sourceNodeId: 'ans-1',
    kind: 'text',
    content: '关键对照数据段落',
    provenance: { kind: 'answer-text' },
    createdAt: '2026-11-27T00:00:00Z',
  };
  await queuePendingExcerpt(pendingRecord, pendingStore);
  assert.equal((await listPendingExcerpts('p-submit', pendingStore)).length, 1);

  useWorkbench.setState({ nodes: [textNode] });
  const host = createInMemoryMaterialsHost({ workspaces: [{ workspaceId: 'ws-bound' }] });
  const flushed = await flushPendingExcerptsForProject('p-submit', 'ws-bound', {
    store: pendingStore,
    host,
  });
  assert.equal(flushed.get('txt-unbound'), '.phytory/materials/excerpt-txt-unbound.md');
  assert.equal((await listPendingExcerpts('p-submit', pendingStore)).length, 0);
  const patchedNode = useWorkbench.getState().nodes.find(n => n.id === 'txt-unbound')!;
  assert.equal((patchedNode.data.researchExcerpt as Record<string, unknown>).persistedPath, '.phytory/materials/excerpt-txt-unbound.md');

  // Unavailable handle produces unavailable snapshot
  const missingNode = decodeGraph({
    nodes: [{
      id: 'missing-1',
      data: {
        kind: 'file',
        question: 'gone.csv',
        researchFile: { version: 1, kind: 'local-file', handleId: 'does-not-exist', name: 'gone.csv', mode: 'copy', selectedColumns: ['c1'] },
      },
    }],
    edges: [],
  })!.nodes[0];
  const snap = await snapshotResearchMaterials([missingNode], ['missing-1']);
  assert.deepEqual(snap, [{
    kind: 'unavailable',
    nodeId: 'missing-1',
    name: 'gone.csv',
    mention: '@gone.csv',
    explanation: '本轮无法读取gone.csv',
    selectedColumns: ['c1'],
  }]);
});
