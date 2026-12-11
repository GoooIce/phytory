import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { useWorkbench } from '../../store.ts';
import { removeBranchReference, isBranchReferenceEdge, openBranchDraft, openThoughtDraft, addBranchReference } from '../canvas-draft-store.ts';
import { parseDelimitedProfile } from '../canvas-material-import.ts';
import { describeCanvasWire } from '../canvas-wire-reading.ts';
import { compileExecutionContext } from '../execution-context.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import { snapshotResearchMaterials } from '../research-material-snapshot.ts';
import { prepareResearchSubmission } from '../structured-research/index.ts';
import { markUsedReferenceEdges, summarizeMaterialContext } from './context-summary.ts';
import { sha256Hex } from './byte-source.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import { importBatchToCanvas } from './import-batch.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { replaceImportedCopySource } from './source-loader.ts';
import {
  formatFrozenColumnLabels,
  freezeTableCitation,
  resolveSelectedIndices,
  selectedIndicesForSheet,
  shouldLoadTablePreview,
  tableMaterialPlugin,
  upsertSheetColumnSelection,
} from './plugins/table.ts';
import { defaultMaterialRegistry } from './registry.ts';
import type { MaterialEntry, MaterialPlugin } from './types.ts';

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
                queueMicrotask(() => { r.onsuccess?.(); (tx.oncomplete as (() => void) | undefined)?.(); });
                return r;
              },
              delete: (key: IDBValidKey) => {
                idbData.delete(String(key));
                const r = { result: undefined, onsuccess: null as (() => void) | null };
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
  idbData.clear();
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-m2',
    projectName: 'M2 测试',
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

test('parseDelimitedProfile supports RFC 4180 multiline quotes, BOM, caps, and malformed quote warnings', () => {
  const csv = '\uFEFF"样本\n编号",根长,备注\r\n"S""01""",12.5,"第一行\n第二行"\r\nS02,15.0\r\n';
  const prof = parseDelimitedProfile(csv, 'traits.csv');
  assert.equal(prof.columns, 3);
  assert.equal(prof.rowCount, 2);
  assert.deepEqual(prof.header, ['样本\n编号', '根长', '备注']);
  assert.deepEqual(prof.rows[0], ['S"01"', '12.5', '第一行\n第二行']);
  assert.deepEqual(prof.rows[1], ['S02', '15.0', '']);
  assert.equal(prof.warnings, 1, 'ragged row triggers warning');

  const unclosed = parseDelimitedProfile('a,b\n"unclosed,2', 'bad.csv');
  assert.ok(unclosed.warnings >= 1);
});

test('tableMaterialPlugin handles legacy .xls fallback and per-sheet frozen turn citations', async () => {
  assert.equal(defaultMaterialRegistry.resolve({ name: 'book.xlsx' }).id, 'table');
  assert.equal(defaultMaterialRegistry.resolve({ name: 'legacy.xls' }).id, 'table');

  const xlsFile = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], 'legacy.xls', {
    type: 'application/vnd.ms-excel',
  });
  const xlsSummary = await tableMaterialPlugin.extractSummary({ file: xlsFile });
  assert.equal(xlsSummary.kind, 'excel');
  assert.equal(xlsSummary.legacyFormat, 'xls');

  const xlsNode = decodeGraph({
    nodes: [{
      id: 'xls-1',
      data: {
        kind: 'file',
        question: 'legacy.xls',
        materialPreview: { kind: 'excel', title: 'legacy.xls', size: 8, legacyFormat: 'xls' },
      },
    }],
    edges: [],
  })!.nodes[0];
  const xlsRef = tableMaterialPlugin.formatReference(xlsNode, { workspaceBound: false });
  assert.equal(xlsRef.mention, '@legacy.xls');
  assert.match(xlsRef.summary, /旧版二进制 \.xls/);

  // Per-sheet column selection & frozen turn citation immunity
  const sheet1 = { headerVersion: 1 as const, sheetName: '主表', header: ['样本', '根长', '鲜重'], columns: 3, rows: [['A', '12', '3']], rowCount: 1, warnings: 0 };
  const sheet2 = { headerVersion: 1 as const, sheetName: '副表', header: ['编号', '注释'], columns: 2, rows: [['1', 'ok']], rowCount: 1, warnings: 0 };
  let selections = upsertSheetColumnSelection(undefined, '主表', [1, 2]);
  selections = upsertSheetColumnSelection(selections, '副表', [0]);
  assert.deepEqual(selectedIndicesForSheet(selections, '主表'), [1, 2]);
  assert.deepEqual(selectedIndicesForSheet(selections, '副表'), [0]);

  const frozen = freezeTableCitation('tbl-1', 'traits.xlsx', sheet1, [1]);
  assert.deepEqual(frozen.fieldPositions, [2]);
  assert.deepEqual(frozen.header, ['根长']);
  assert.deepEqual(formatFrozenColumnLabels(frozen), ['根长（第 2 列）']);

  idbData.set('h-xlsx', new File(['placeholder'], 'traits.xlsx'));
  const tableNode = decodeGraph({
    nodes: [{
      id: 'tbl-1',
      data: {
        kind: 'file',
        question: 'traits.xlsx',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'data/traits.xlsx',
        workspacePathStatus: 'matched',
        columnSelections: selections,
        materialPreview: { kind: 'excel', title: 'traits.xlsx', profile: sheet1, sheets: [sheet1, sheet2] },
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-xlsx', name: 'traits.xlsx', size: 11, mode: 'copy', selectedColumns: ['根长', '鲜重'] },
      },
    }],
    edges: [],
  })!.nodes[0];

  const prepared = await prepareResearchSubmission('分析主表', [tableNode], ['tbl-1']);
  const fileRefSnap = prepared.snapshot.materials[0];
  assert.equal(fileRefSnap.kind, 'file-ref');
  if (fileRefSnap.kind === 'file-ref') {
    assert.equal(fileRefSnap.frozenTable?.sheetName, '主表');
    assert.deepEqual(fileRefSnap.frozenTable?.fieldPositions, [2, 3]);
    assert.deepEqual(fileRefSnap.frozenTable?.header, ['根长', '鲜重']);
  }
  assert.match(prepared.text, /引用列名：根长（第 2 列）、鲜重（第 3 列）/);

  // Editing columnSelections later does NOT mutate the frozen snapshot
  tableNode.data.columnSelections = upsertSheetColumnSelection(selections, '主表', [0]);
  if (fileRefSnap.kind === 'file-ref') {
    assert.deepEqual(fileRefSnap.frozenTable?.fieldPositions, [2, 3]);
  }
});

test('summarizeMaterialContext emits categorized Chinese counts, used/next captions, and used-edge round-trip', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'c1', data: { kind: 'note', question: '段落摘录', researchExcerpt: { version: 1, kind: 'pdf-text', sourceNodeId: 'p1', page: 1 } } },
      { id: 'c2', data: { kind: 'note', question: '截图摘录', researchExcerpt: { version: 1, kind: 'pdf-image', sourceNodeId: 'p1', page: 2 } } },
      { id: 't1', data: { kind: 'file', question: 'traits.xlsx', materialPreview: { kind: 'excel', title: 'traits.xlsx' } } },
      { id: 'n1', data: { kind: 'note', question: '我的便签' } },
      { id: 'f1', data: { kind: 'file', question: 'readme.md', materialPreview: { kind: 'markdown', title: 'readme.md' } } },
      { id: 'q1', data: { kind: 'thought', question: '上一轮', response: '上一轮答复' } },
      { id: 'q2', data: { kind: 'thought', question: '本轮问题', response: '本轮答复' } },
    ],
    edges: [
      { id: 'e-turn', source: 'q1', target: 'q2', data: {} },
      { id: 'e-clip', source: 'c1', target: 'q2', data: { isCrossLink: true } },
      { id: 'e-table', source: 't1', target: 'q2', data: { isCrossLink: true } },
    ],
  })!;

  const usedAll = summarizeMaterialContext({
    scope: 'used',
    sourceIds: ['c1', 'c2', 't1', 'n1', 'f1', 'q1'],
    nodes: graph.nodes,
  });
  assert.equal(usedAll.caption, '本轮引用了 1 段文字、1 张截图、1 份数据表、1 张便签、1 份文件和 1 轮问答');

  assert.equal(
    summarizeMaterialContext({ scope: 'next', sourceIds: ['t1', 'n1'], nodes: graph.nodes, hasHistory: true }).caption,
    '沿用上文，新增 1 份数据表和 1 张便签',
  );
  assert.equal(
    summarizeMaterialContext({ scope: 'next', sourceIds: ['c2'], nodes: graph.nodes, hasHistory: false }).caption,
    '新增 1 张截图',
  );
  assert.equal(
    summarizeMaterialContext({ scope: 'next', sourceIds: [], nodes: graph.nodes, hasHistory: true }).caption,
    '沿用上文',
  );
  assert.equal(
    summarizeMaterialContext({ scope: 'next', sourceIds: [], nodes: graph.nodes, hasHistory: false }).caption,
    '可拖入引用资料',
  );

  const markedEdges = markUsedReferenceEdges(graph.edges, graph.nodes, 'q2', ['q1', 'c1', 't1'], 'q1');
  const encoded = encodeGraph({ nodes: graph.nodes, edges: markedEdges }, graph);
  const restored = decodeGraph(encoded)!;

  const turnWire = describeCanvasWire(restored.edges[0], restored.nodes, restored.edges);
  assert.equal(turnWire.isUsedReference, false);
  assert.equal(turnWire.contextPassMode, 'session-carry');
  assert.equal(turnWire.kindLabel, '会话延续');
  const clipWire = describeCanvasWire(restored.edges[1], restored.nodes, restored.edges);
  assert.equal(clipWire.kindLabel, '输出引用 · 已引用');
  assert.equal(clipWire.contextPassMode, 'output-citation');
  assert.equal(clipWire.disconnectable, false);
  assert.equal(restored.edges[1].data.usedRefKind, 'usedClip');
  assert.equal(restored.edges[2].data.usedRefKind, 'usedTable');
});

test('thought draft supports attaching and removing pending material references', () => {
  const note = decodeGraph({ nodes: [{ id: 'note-1', data: { kind: 'note', question: '便签内容' } }], edges: [] })!.nodes[0];
  useWorkbench.setState(s => ({ nodes: [...s.nodes, note] }));
  const thoughtId = openThoughtDraft({ position: { x: 100, y: 100 } });
  addBranchReference(thoughtId, 'note-1');
  let state = useWorkbench.getState();
  const edge = state.edges.find(e => e.source === 'note-1' && e.target === thoughtId)!;
  assert.equal(isBranchReferenceEdge(edge, state.nodes), true);
  removeBranchReference(thoughtId, 'note-1');
  state = useWorkbench.getState();
  assert.deepEqual(state.nodes.find(n => n.id === thoughtId)!.data.questionDraft!.sourceNodeIds, []);
  assert.equal(state.edges.some(e => e.source === 'note-1' && e.target === thoughtId), false);
});

test('compileExecutionContext omitMaterials removes duplicate material block while keeping sources', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'f1', data: { kind: 'file', question: 'data.csv', materialPreview: { kind: 'table', title: 'data.csv' } } },
      { id: 'q1', data: { kind: 'thought', question: '追问', response: '' } },
    ],
    edges: [{ id: 'e1', source: 'f1', target: 'q1', data: { isCrossLink: true } }],
  })!;
  const res = compileExecutionContext({
    projectId: 'p',
    requestId: 'q1',
    question: '请分析',
    intent: 'branch',
    sourceNodeIds: ['f1'],
    nodes: graph.nodes,
    edges: graph.edges,
    omitMaterials: true,
  });
  assert.equal(res.sources.length, 1);
  assert.equal(res.sources[0].layer, 'material');
  assert.equal(res.text, '请分析');
});

test('importBatchToCanvas cleans up stored IndexedDB handles if plugin.extractSummary throws', async () => {
  const failingPlugin: MaterialPlugin = {
    id: 'failing-test-plugin',
    kind: 'file',
    priority: 999,
    label: 'Failing',
    match: candidate => candidate.name === 'boom.custom',
    extractSummary: () => {
      throw new Error('boom extract');
    },
    formatReference: () => ({
      mention: '@boom.custom',
      summary: '[boom]',
      isDirectory: false,
      resolvedPath: 'boom.custom',
      status: 'unmatched',
    }),
  };

  const origTable = defaultMaterialRegistry.get('table')!;
  defaultMaterialRegistry.register(failingPlugin);
  try {
    const boomFile = new File(['hello'], 'boom.custom', { type: 'application/octet-stream' });
    await assert.rejects(
      importBatchToCanvas([boomFile], 'p-m2', { x: 100, y: 100 }),
      /boom extract/,
    );
    assert.equal(idbData.size, 0, 'IDB handle must be deleted when extractSummary fails');
  } finally {
  // Restore clean state: replace failing plugin with a benign low-priority dummy or note
    defaultMaterialRegistry.register({ ...failingPlugin, priority: -999, match: () => false });
    defaultMaterialRegistry.register(origTable);
  }
});

test('importBatchToCanvas and replaceImportedCopySource extract folder/single skeletons via registry without double-reading File', async () => {
  const host = createInMemoryMaterialsHost({ workspaces: [{ workspaceId: 'ws-single-read' }] });
  let singleReads = 0;
  let singleSlices = 0;
  const csvFile = new File(['gene,val\nZm1,1.5\n'], 'single.csv', { type: 'text/csv' });
  const origArrayBuffer = csvFile.arrayBuffer.bind(csvFile);
  const origSlice = csvFile.slice.bind(csvFile);
  Object.defineProperty(csvFile, 'arrayBuffer', {
    value: () => {
      singleReads += 1;
      return origArrayBuffer();
    },
  });
  Object.defineProperty(csvFile, 'slice', {
    value: (...args: Parameters<File['slice']>) => {
      singleSlices += 1;
      return origSlice(...args);
    },
  });

  const singleRes = await importBatchToCanvas([csvFile], 'p-m2', { x: 100, y: 100 }, { workspaceId: 'ws-single-read', host });
  assert.equal(singleSlices, 0, 'importBatchToCanvas must pass pre-read bytes to extractSummary without re-slicing File');
  assert.equal(singleReads, 2, 'importBatchToCanvas reads File only for IDB verification + host import, never a 3rd time in extractSummary');
  const singleNode = useWorkbench.getState().nodes.find(n => n.id === singleRes.firstId)!;
  assert.deepEqual((singleNode.data.materialPreview as { profile?: { header: string[] } })?.profile?.header, ['gene', 'val']);

  // Replace with newer File -> also zero extra extractSummary reads
  let replaceReads = 0;
  let replaceSlices = 0;
  const newCsvFile = new File(['gene,score\nZm1,2.5\n'], 'single.csv', { type: 'text/csv' });
  const origRepAb = newCsvFile.arrayBuffer.bind(newCsvFile);
  const origRepSlice = newCsvFile.slice.bind(newCsvFile);
  Object.defineProperty(newCsvFile, 'arrayBuffer', {
    value: () => {
      replaceReads += 1;
      return origRepAb();
    },
  });
  Object.defineProperty(newCsvFile, 'slice', {
    value: (...args: Parameters<File['slice']>) => {
      replaceSlices += 1;
      return origRepSlice(...args);
    },
  });
  await replaceImportedCopySource('p-m2', singleNode.id, newCsvFile, { workspaceId: 'ws-single-read', host });
  assert.equal(replaceSlices, 0, 'replaceImportedCopySource must pass pre-read bytes to extractSummary without re-slicing File');
  assert.equal(replaceReads, 2, 'replaceImportedCopySource reads File only for IDB verification + host import');

  // Folder batch extracts skeletons across all formats via registry (not just model3d/database)
  const mdChild = new File(['# Folder Note\nBody line'], 'note.md', { type: 'text/markdown' });
  Object.defineProperty(mdChild, 'webkitRelativePath', { value: 'bundle/note.md' });
  const csvChild = new File(['a,b\n1,2\n'], 'data.csv', { type: 'text/csv' });
  Object.defineProperty(csvChild, 'webkitRelativePath', { value: 'bundle/data.csv' });
  const dbChild = new File([new Uint8Array([1, 2, 3])], 'lab.sqlite');
  Object.defineProperty(dbChild, 'webkitRelativePath', { value: 'bundle/lab.sqlite' });

  const folderRes = await importBatchToCanvas([mdChild, csvChild, dbChild], 'p-m2', { x: 200, y: 200 }, { workspaceId: 'ws-single-read', host });
  const folderNode = useWorkbench.getState().nodes.find(n => n.id === folderRes.firstId)!;
  const entries = (folderNode.data.entries ?? []) as MaterialEntry[];
  const mdEntry = entries.find(e => e.name === 'note.md');
  const csvEntry = entries.find(e => e.name === 'data.csv');
  const dbEntry = entries.find(e => e.name === 'lab.sqlite');
  assert.equal(mdEntry?.lineCount, 2);
  assert.deepEqual(mdEntry?.outline?.map(o => o.title), ['Folder Note']);
  assert.deepEqual(csvEntry?.profile?.header, ['a', 'b']);
  assert.equal(dbEntry?.database?.engine, 'sqlite');
});

test('importBatchToCanvas syncs companion Markdown cache and sets companionCachePath on folder .docx children', async () => {
  const host = createInMemoryMaterialsHost({ workspaces: [{ workspaceId: 'ws-folder-cache' }] });
  const docxBuf = await buildTestZip({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>目录章节</w:t></w:r></w:p>
          <w:p><w:r><w:t>文件夹内伴生缓存正文</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
  });
  const docxBytes = new Uint8Array(docxBuf);
  const expectedSha = sha256Hex(docxBytes);
  const docxChild = new File([docxBytes], 'report.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  Object.defineProperty(docxChild, 'webkitRelativePath', { value: 'ooxml-bundle/report.docx' });
  const noteChild = new File(['readme\n'], 'readme.txt', { type: 'text/plain' });
  Object.defineProperty(noteChild, 'webkitRelativePath', { value: 'ooxml-bundle/readme.txt' });

  const folderRes = await importBatchToCanvas(
    [docxChild, noteChild],
    'p-m2',
    { x: 240, y: 200 },
    { workspaceId: 'ws-folder-cache', host },
  );
  const folderNode = useWorkbench.getState().nodes.find(n => n.id === folderRes.firstId)!;
  const entries = (folderNode.data.entries ?? []) as MaterialEntry[];
  const docEntry = entries.find(e => e.name === 'report.docx');
  assert.ok(docEntry);
  assert.equal(host.calls.writeSourceCache, 1);
  assert.equal(docEntry.companionCachePath, `.phytory/runtime/source-cache/${expectedSha}.md`);

  const cached = await host.readSourceCache({
    workspaceId: 'ws-folder-cache',
    sha256: expectedSha,
    sourcePath: `${folderNode.data.workspacePath}/report.docx`,
  });
  assert.equal(cached.ok, true);
  assert.equal(cached.hit, true);
  assert.equal(cached.stale, false);
  assert.match(cached.content ?? '', /文件夹内伴生缓存正文/);
});

test('prepareResearchSubmission includes frozenTable sheet and column citations for folder-nested table entry', async () => {
  idbData.set('h-folder-xlsx', new File(['xlsx-bytes'], 'counts.xlsx'));
  const sheet1 = { headerVersion: 1 as const, sheetName: '表达量', header: ['gene', '根长', 'tissue'], columns: 3, rows: [['Zm01', '12.4', 'root']], rowCount: 1, warnings: 0 };
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-tbl',
      data: {
        kind: 'file',
        question: 'exp-data',
        workspacePath: 'raw/exp-data',
        workspacePathStatus: 'matched',
        reader: { entryId: 'e-xlsx' },
        entries: [{
          id: 'e-xlsx',
          name: 'counts.xlsx',
          path: 'exp-data/counts.xlsx',
          kind: 'excel',
          size: 2048,
          handleId: 'h-folder-xlsx',
          profile: sheet1,
          sheets: [sheet1],
          columnSelections: [{ sheet: '表达量', indices: [1] }],
        }],
        materialPreview: { kind: 'folder', title: 'exp-data' },
      },
    }],
    edges: [],
  })!.nodes[0];

  const prepared = await prepareResearchSubmission('分析文件夹中的表格', [folderNode], ['folder-tbl'], 'ws-1');
  const snap = prepared.snapshot.materials[0];
  assert.equal(snap.kind, 'file-ref');
  if (snap.kind === 'file-ref') {
    assert.equal(snap.frozenTable?.sheetName, '表达量');
    assert.deepEqual(snap.frozenTable?.fieldPositions, [2]);
    assert.deepEqual(snap.frozenTable?.header, ['根长']);
    assert.deepEqual(snap.selectedColumns, ['根长']);
  }
  assert.match(prepared.text, /当前展开子文件：@raw\/exp-data\/counts\.xlsx/);
  assert.match(prepared.text, /工作表：表达量/);
  assert.match(prepared.text, /引用列名：根长（第 2 列）/);
  assert.match(prepared.text, /选列：根长/);
});

test('prepareResearchSubmission preserves folder child columnSelections after 返回目录 (reader.entryId = null) and keeps folder counted as file', async () => {
  idbData.set('h-folder-csv', new File(['gene,condition,score\nZm01,ctrl,1\n'], 'data.csv'));
  idbData.set('h-folder-multi', new File(['xlsx-bytes'], 'multi.xlsx'));
  const csvProfile = { headerVersion: 1 as const, header: ['gene', 'condition', 'score'], columns: 3, rows: [['Zm01', 'ctrl', '1']], rowCount: 1, warnings: 0 };
  const sheet1 = { headerVersion: 1 as const, sheetName: 'Sheet1', header: ['sample', 'tissue'], columns: 2, rows: [['S1', 'root']], rowCount: 1, warnings: 0 };
  const sheet2 = { headerVersion: 1 as const, sheetName: 'Sheet2', header: ['id', 'note'], columns: 2, rows: [['1', 'ok']], rowCount: 1, warnings: 0 };

  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-returned',
      data: {
        kind: 'file',
        question: 'nested-folder',
        workspacePath: 'nested-folder',
        workspacePathStatus: 'matched',
        reader: { entryId: null, pages: {} },
        entries: [
          {
            id: 'e-csv',
            name: 'data.csv',
            path: 'nested-folder/sub/data.csv',
            kind: 'table',
            size: 128,
            handleId: 'h-folder-csv',
            profile: csvProfile,
            sheets: [csvProfile],
            columnSelections: [{ sheet: '', indices: [0] }],
          },
          {
            id: 'e-multi',
            name: 'multi.xlsx',
            path: 'nested-folder/multi.xlsx',
            kind: 'excel',
            size: 512,
            handleId: 'h-folder-multi',
            profile: sheet2,
            sheets: [sheet1, sheet2],
            columnSelections: [{ sheet: 'Sheet1', indices: [1] }],
          },
        ],
        materialPreview: { kind: 'folder', title: 'nested-folder' },
      },
    }],
    edges: [],
  })!.nodes[0];

  const prepared = await prepareResearchSubmission('分析目录中的选列', [folderNode], ['folder-returned'], 'ws-1');
  const snap = prepared.snapshot.materials[0];
  assert.equal(snap.kind, 'file-ref');
  if (snap.kind === 'file-ref') {
    assert.equal(snap.materialKind, 'folder');
    assert.equal(snap.frozenTable?.name, 'data.csv');
    assert.deepEqual(snap.frozenTable?.header, ['gene']);
    assert.equal(snap.frozenTables?.length, 2);
    assert.equal(snap.frozenTables?.[1].sheetName, 'Sheet1');
    assert.deepEqual(snap.frozenTables?.[1].header, ['tissue']);
    assert.deepEqual(snap.selectedColumns, ['gene', 'tissue']);
  }
  assert.match(prepared.text, /@nested-folder\//);
  assert.match(prepared.text, /已选子文件引用：@nested-folder\/sub\/data\.csv/);
  assert.match(prepared.text, /引用列名：gene（第 1 列）/);
  assert.match(prepared.text, /选列：gene/);
  assert.match(prepared.text, /已选子文件引用：@nested-folder\/multi\.xlsx/);
  assert.match(prepared.text, /工作表：Sheet1/);
  assert.match(prepared.text, /引用列名：tissue（第 2 列）/);
  assert.match(prepared.text, /选列：tissue/);

  const summaryWithNodes = summarizeMaterialContext({
    scope: 'used',
    sourceIds: ['folder-returned'],
    nodes: [folderNode],
    snapshot: prepared.snapshot.materials,
  });
  assert.equal(summaryWithNodes.counts.file, 1);
  assert.equal(summaryWithNodes.counts.table, 0);
  assert.equal(summaryWithNodes.caption, '本轮引用了 1 份文件');

  const summaryFromSnapshotOnly = summarizeMaterialContext({
    scope: 'used',
    sourceIds: ['folder-returned'],
    nodes: [],
    snapshot: prepared.snapshot.materials,
  });
  assert.equal(summaryFromSnapshotOnly.counts.file, 1);
  assert.equal(summaryFromSnapshotOnly.counts.table, 0);
  assert.equal(summaryFromSnapshotOnly.caption, '本轮引用了 1 份文件');

  // compileExecutionContext omits frozenTable, so both returned and activeEntry paths must keep selections
  const thoughtNode = decodeGraph({
    nodes: [{ id: 'q-exec', data: { kind: 'thought', question: '分析', response: '' } }],
    edges: [],
  })!.nodes[0];
  const execAfterReturn = compileExecutionContext({
    projectId: 'p',
    requestId: 'q-exec',
    question: '分析',
    intent: 'branch',
    sourceNodeIds: ['folder-returned'],
    nodes: [folderNode, thoughtNode],
    edges: [{ id: 'e-exec', source: 'folder-returned', target: 'q-exec', data: { isCrossLink: true } } as never],
  });
  assert.match(execAfterReturn.text, /已选子文件引用：@nested-folder\/sub\/data\.csv/);
  assert.match(execAfterReturn.text, /引用列名：gene（第 1 列）/);
  assert.match(execAfterReturn.text, /引用列名：tissue（第 2 列）/);

  folderNode.data.reader = { entryId: 'e-csv', pages: {} };
  const execWithActive = compileExecutionContext({
    projectId: 'p',
    requestId: 'q-exec',
    question: '分析',
    intent: 'branch',
    sourceNodeIds: ['folder-returned'],
    nodes: [folderNode, thoughtNode],
    edges: [{ id: 'e-exec', source: 'folder-returned', target: 'q-exec', data: { isCrossLink: true } } as never],
  });
  assert.match(execWithActive.text, /当前展开子文件：@nested-folder\/sub\/data\.csv/);
  assert.match(execWithActive.text, /引用列名：gene（第 1 列）/);
  assert.match(execWithActive.text, /已选子文件引用：@nested-folder\/multi\.xlsx/);

  // Clearing columnSelections produces byte-identical folder output without child selection lines
  folderNode.data.reader = { entryId: null, pages: {} };
  for (const entry of folderNode.data.entries!) {
    entry.columnSelections = [];
  }
  const cleared = await prepareResearchSubmission('无选列目录', [folderNode], ['folder-returned'], 'ws-1');
  const clearedSnap = cleared.snapshot.materials[0];
  assert.equal(clearedSnap.kind, 'file-ref');
  if (clearedSnap.kind === 'file-ref') {
    assert.equal(clearedSnap.frozenTable, undefined);
    assert.equal(clearedSnap.frozenTables, undefined);
    assert.deepEqual(clearedSnap.selectedColumns, []);
  }
  assert.doesNotMatch(cleared.text, /已选子文件引用：/);
});

test('multi-sheet column selections never bleed legacy researchFile.selectedColumns across sheets', async () => {
  const sheet1 = { headerVersion: 1 as const, sheetName: 'Sheet1', header: ['gene', 'tissue'], columns: 2, rows: [['Zm01', 'root']], rowCount: 1, warnings: 0 };
  const sheet2 = { headerVersion: 1 as const, sheetName: 'Sheet2', header: ['gene', 'tissue'], columns: 2, rows: [['Zm02', 'leaf']], rowCount: 1, warnings: 0 };

  // (a) Sheet1 selected 'gene' + rf.selectedColumns: ['gene']; switching to Sheet2 yields []
  const selAfterSheet1 = upsertSheetColumnSelection(undefined, 'Sheet1', [0]);
  assert.deepEqual(resolveSelectedIndices(sheet2, selAfterSheet1, ['gene']), []);

  // (b) Both Sheet1 ([0]) and Sheet2 ([1]) selected while rf.selectedColumns holds stale ['tissue'] and active profile is Sheet1
  let bothSelections = upsertSheetColumnSelection(undefined, 'Sheet1', [0]);
  bothSelections = upsertSheetColumnSelection(bothSelections, 'Sheet2', [1]);
  idbData.set('h-multi-xlsx', new File(['placeholder'], 'multi.xlsx'));
  const node = decodeGraph({
    nodes: [{
      id: 'n-xlsx',
      data: {
        kind: 'file',
        question: 'multi.xlsx',
        columnSelections: bothSelections,
        materialPreview: { kind: 'excel', title: 'multi.xlsx', profile: sheet1, sheets: [sheet1, sheet2] },
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-multi-xlsx', name: 'multi.xlsx', size: 11, mode: 'copy', selectedColumns: ['tissue'] },
      },
    }],
    edges: [],
  })!.nodes[0];

  const snaps = await snapshotResearchMaterials([node], ['n-xlsx'], { workspaceId: 'ws-1' });
  assert.equal(snaps.length, 1);
  const snap = snaps[0];
  assert.equal(snap.kind, 'file-ref');
  if (snap.kind === 'file-ref') {
    assert.deepEqual(snap.selectedColumns, ['gene', 'tissue']);
    assert.equal(snap.frozenTable?.sheetName, 'Sheet1');
    assert.deepEqual(snap.frozenTable?.header, ['gene']);
    assert.equal(snap.frozenTables?.length, 2);
    assert.equal(snap.frozenTables?.[0].sheetName, 'Sheet1');
    assert.deepEqual(snap.frozenTables?.[0].header, ['gene']);
    assert.equal(snap.frozenTables?.[1].sheetName, 'Sheet2');
    assert.deepEqual(snap.frozenTables?.[1].header, ['tissue']);
    const [sheet1Line, sheet2Line] = snap.summary.split('\n');
    assert.match(sheet1Line, /引用列名：gene（第 1 列）/);
    assert.match(sheet1Line, /选列：gene\]/);
    assert.doesNotMatch(sheet1Line, /选列：[^；]*tissue/);
    assert.match(sheet2Line ?? '', /Sheet2/);
    assert.match(sheet2Line ?? '', /选列：tissue/);
  }

  // (c) Only Sheet1 ([0]) selected while rf.selectedColumns holds stale ['tissue']: 'tissue' must never appear in 选列 or Sheet2
  const onlySheet1Node = decodeGraph({
    nodes: [{
      id: 'n-xlsx-s1',
      data: {
        kind: 'file',
        question: 'multi.xlsx',
        columnSelections: selAfterSheet1,
        materialPreview: { kind: 'excel', title: 'multi.xlsx', profile: sheet1, sheets: [sheet1, sheet2] },
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-multi-xlsx', name: 'multi.xlsx', size: 11, mode: 'copy', selectedColumns: ['tissue'] },
      },
    }],
    edges: [],
  })!.nodes[0];
  const onlyS1Snaps = await snapshotResearchMaterials([onlySheet1Node], ['n-xlsx-s1'], { workspaceId: 'ws-1' });
  assert.equal(onlyS1Snaps[0].kind, 'file-ref');
  if (onlyS1Snaps[0].kind === 'file-ref') {
    assert.deepEqual(onlyS1Snaps[0].selectedColumns, ['gene']);
    assert.doesNotMatch(onlyS1Snaps[0].summary, /选列：[^；]*tissue/);
    assert.doesNotMatch(onlyS1Snaps[0].summary, /Sheet2/);
  }
});

test('standalone multi-sheet .xlsx preserves non-empty columnSelections when active sheet is switched to an unselected sheet', async () => {
  const metabolites = { headerVersion: 1 as const, sheetName: 'Metabolites', header: ['metabolite_id', 'mz'], columns: 2, rows: [['M01', '123.4']], rowCount: 1, warnings: 0 };
  const genes = { headerVersion: 1 as const, sheetName: 'Genes', header: ['gene_id', 'score'], columns: 2, rows: [['Zm01', '0.9']], rowCount: 1, warnings: 0 };
  idbData.set('h-standalone-multi', new File(['xlsx'], 'multi.xlsx'));

  const node = decodeGraph({
    nodes: [{
      id: 'xlsx-1',
      data: {
        kind: 'file',
        question: 'multi.xlsx',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'data/multi.xlsx',
        workspacePathStatus: 'matched',
        columnSelections: [{ sheet: 'Metabolites', indices: [0] }],
        materialPreview: { kind: 'excel', title: 'multi.xlsx', profile: genes, sheets: [metabolites, genes] },
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-standalone-multi', name: 'multi.xlsx', size: 4, mode: 'copy', selectedColumns: [] },
      },
    }],
    edges: [],
  })!.nodes[0];

  const prepared = await prepareResearchSubmission('analyze', [node], ['xlsx-1']);
  const snap = prepared.snapshot.materials[0];
  assert.equal(snap.kind, 'file-ref');
  if (snap.kind === 'file-ref') {
    assert.equal(snap.frozenTable?.sheetName, 'Metabolites');
    assert.deepEqual(snap.frozenTable?.fieldPositions, [1]);
    assert.deepEqual(snap.frozenTable?.header, ['metabolite_id']);
    assert.equal(snap.frozenTables?.length, 1);
    assert.equal(snap.frozenTables?.[0].sheetName, 'Metabolites');
    assert.deepEqual(snap.selectedColumns, ['metabolite_id']);
  }
  assert.match(prepared.text, /multi\.xlsx · Metabolites/);
  assert.match(prepared.text, /引用列名：metabolite_id（第 1 列）/);
  assert.match(prepared.text, /选列：metabolite_id/);

  // compileExecutionContext (without frozenTable) must also preserve Metabolites
  const thoughtNode = decodeGraph({
    nodes: [{ id: 'q-standalone', data: { kind: 'thought', question: '分析', response: '' } }],
    edges: [],
  })!.nodes[0];
  const exec = compileExecutionContext({
    projectId: 'p',
    requestId: 'q-standalone',
    question: '分析',
    intent: 'branch',
    sourceNodeIds: ['xlsx-1'],
    nodes: [node, thoughtNode],
    edges: [{ id: 'e-s', source: 'xlsx-1', target: 'q-standalone', data: { isCrossLink: true } } as never],
  });
  assert.match(exec.text, /multi\.xlsx · Metabolites/);
  assert.match(exec.text, /引用列名：metabolite_id（第 1 列）/);

  // When ALL sheets have 0 selections, preserve existing empty fallback on active sheet
  node.data.columnSelections = [];
  const emptyPrepared = await prepareResearchSubmission('analyze empty', [node], ['xlsx-1']);
  const emptySnap = emptyPrepared.snapshot.materials[0];
  assert.equal(emptySnap.kind, 'file-ref');
  if (emptySnap.kind === 'file-ref') {
    assert.equal(emptySnap.frozenTable?.sheetName, 'Genes');
    assert.deepEqual(emptySnap.frozenTable?.header, []);
    assert.equal(emptySnap.frozenTables, undefined);
    assert.deepEqual(emptySnap.selectedColumns, []);
  }
});

test('folder table fallback filters non-integer/negative column indices and folder named .csv classifies as file', async () => {
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-csv-name',
      data: {
        kind: 'file',
        question: 'exports.csv',
        materialPreview: { kind: 'folder', title: 'exports.csv' },
        entries: [{
          id: 'e-no-prof',
          name: 'raw.xlsx',
          path: 'exports.csv/raw.xlsx',
          kind: 'excel',
          size: 120,
          columnSelections: [{ sheet: 'S1', indices: [-1, 1.5, 2] }],
        }],
      },
    }],
    edges: [],
  })!.nodes[0];

  const ctxSummary = summarizeMaterialContext({
    scope: 'used',
    sourceIds: ['folder-csv-name'],
    nodes: [folderNode],
  });
  assert.equal(ctxSummary.counts.file, 1);
  assert.equal(ctxSummary.counts.table, 0);

  const ref = defaultMaterialRegistry.resolve({ name: 'exports.csv', isDirectory: true, node: folderNode })
    .formatReference(folderNode, { workspaceBound: false });
  assert.match(ref.summary, /引用列：第 3 列/);
  assert.doesNotMatch(ref.summary, /第 0 列|第 2\.5 列/);
});

test('root thought draft allows non-LIFO reference removal while follow-up branch protects primary source', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'f1', data: { kind: 'file', question: 'a.csv', researchFile: { version: 1, kind: 'local-file', handleId: 'h1', name: 'a.csv', mode: 'copy', selectedColumns: [] } } },
      { id: 't1', data: { kind: 'note', question: '便签 B' } },
      { id: 'q-parent', data: { kind: 'thought', question: '父问题', response: '父回答' } },
    ],
    edges: [],
  })!;
  useWorkbench.setState(s => ({ nodes: [...s.nodes, ...graph.nodes] }));

  const cid = openThoughtDraft({ position: { x: 100, y: 100 } });
  addBranchReference(cid, 'f1');
  addBranchReference(cid, 't1');
  assert.deepEqual(useWorkbench.getState().nodes.find(n => n.id === cid)!.data.questionDraft!.sourceNodeIds, ['f1', 't1']);

  // Non-LIFO removal of first attached reference f1 succeeds and shifts branchParentNodeId to t1
  removeBranchReference(cid, 'f1');
  let draft = useWorkbench.getState().nodes.find(n => n.id === cid)!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['t1']);
  assert.equal(draft.branchParentNodeId, 't1');

  removeBranchReference(cid, 't1');
  draft = useWorkbench.getState().nodes.find(n => n.id === cid)!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, []);
  assert.equal(draft.branchParentNodeId, undefined);

  // Follow-up branch draft must still forbid removing primary source
  const branchId = openBranchDraft('q-parent', { position: { x: 200, y: 200 } });
  addBranchReference(branchId, 't1');
  assert.throws(() => removeBranchReference(branchId, 'q-parent'), /不能移除追问的主来源/);
});

test('folder open multi-sheet excel entry preserves other selected sheets when active sheet has 0 selected columns', async () => {
  idbData.set('h-multi-open', new File(['xlsx-bytes'], 'multi.xlsx'));
  const sheet1 = { headerVersion: 1 as const, sheetName: 'Sheet1', header: ['sample', 'tissue'], columns: 2, rows: [['S1', 'root']], rowCount: 1, warnings: 0 };
  const sheet2 = { headerVersion: 1 as const, sheetName: 'Sheet2', header: ['id', 'note'], columns: 2, rows: [['1', 'ok']], rowCount: 1, warnings: 0 };

  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-open-multi',
      data: {
        kind: 'file',
        question: 'nested-folder',
        workspacePath: 'nested-folder',
        workspacePathStatus: 'matched',
        reader: { entryId: 'e-multi', pages: {} },
        entries: [{
          id: 'e-multi',
          name: 'multi.xlsx',
          path: 'nested-folder/multi.xlsx',
          kind: 'excel',
          size: 512,
          handleId: 'h-multi-open',
          profile: sheet2,
          sheets: [sheet1, sheet2],
          columnSelections: [{ sheet: 'Sheet1', indices: [1] }],
        }],
        materialPreview: { kind: 'folder', title: 'nested-folder' },
      },
    }],
    edges: [],
  })!.nodes[0];

  const prepared = await prepareResearchSubmission('查看未选列工作表时保留已选工作表', [folderNode], ['folder-open-multi'], 'ws-1');
  const snap = prepared.snapshot.materials[0];
  assert.equal(snap.kind, 'file-ref');
  if (snap.kind === 'file-ref') {
    assert.equal(snap.frozenTable?.sheetName, 'Sheet1');
    assert.deepEqual(snap.frozenTable?.header, ['tissue']);
    assert.equal(snap.frozenTables?.length, 1);
    assert.equal(snap.frozenTables?.[0].sheetName, 'Sheet1');
    assert.deepEqual(snap.frozenTables?.[0].header, ['tissue']);
    assert.deepEqual(snap.selectedColumns, ['tissue']);
  }
  assert.match(prepared.text, /已选子文件引用：@nested-folder\/multi\.xlsx（excel，512 B；工作表：Sheet1；共 1 行；引用列名：tissue（第 2 列）；选列：tissue）/);

  // compileExecutionContext omits frozenTable; activeEntry must still preserve Sheet1 without dropping it
  const thoughtNode = decodeGraph({
    nodes: [{ id: 'q-multi-exec', data: { kind: 'thought', question: '分析', response: '' } }],
    edges: [],
  })!.nodes[0];
  const exec = compileExecutionContext({
    projectId: 'p',
    requestId: 'q-multi-exec',
    question: '分析',
    intent: 'branch',
    sourceNodeIds: ['folder-open-multi'],
    nodes: [folderNode, thoughtNode],
    edges: [{ id: 'e-multi-exec', source: 'folder-open-multi', target: 'q-multi-exec', data: { isCrossLink: true } } as never],
  });
  assert.match(exec.text, /工作表：Sheet1/);
  assert.match(exec.text, /引用列名：tissue（第 2 列）/);
});

test('shouldLoadTablePreview prevents re-parse loops when profiles commit or retry finishes', () => {
  assert.equal(shouldLoadTablePreview({
    handleId: undefined, isLegacy: false, retryNonce: 0, handledRetryNonce: 0, hasProfile: false, hasParseError: false,
  }), false);
  assert.equal(shouldLoadTablePreview({
    handleId: 'h-1', isLegacy: true, retryNonce: 0, handledRetryNonce: 0, hasProfile: false, hasParseError: false,
  }), false);
  assert.equal(shouldLoadTablePreview({
    handleId: 'h-1', isLegacy: false, retryNonce: 0, handledRetryNonce: 0, hasProfile: false, hasParseError: false,
  }), true);
  // Once updateNodeData commits a parsed profile or parseError, subsequent renders do not re-load.
  assert.equal(shouldLoadTablePreview({
    handleId: 'h-1', isLegacy: false, retryNonce: 0, handledRetryNonce: 0, hasProfile: true, hasParseError: false,
  }), false);
  assert.equal(shouldLoadTablePreview({
    handleId: 'h-1', isLegacy: false, retryNonce: 0, handledRetryNonce: 0, hasProfile: false, hasParseError: true,
  }), false);
  // Explicit retry triggers exactly once even when a profile or error already existed, then stops once handled.
  assert.equal(shouldLoadTablePreview({
    handleId: 'h-1', isLegacy: false, retryNonce: 1, handledRetryNonce: 0, hasProfile: true, hasParseError: true,
  }), true);
  assert.equal(shouldLoadTablePreview({
    handleId: 'h-1', isLegacy: false, retryNonce: 1, handledRetryNonce: 1, hasProfile: true, hasParseError: false,
  }), false);
});
