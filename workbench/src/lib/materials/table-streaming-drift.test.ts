import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { folderMaterialPlugin } from './plugins/folder.ts';
import {
  clearSheetStaleColumnNotices,
  detectTableHeaderDrift,
  mergeStaleColumnNotices,
  resolveSelectedIndices,
  tableMaterialPlugin,
  upsertSheetColumnSelection,
} from './plugins/table.ts';
import { loadAndAnalyzeTableSource, replaceImportedCopySource } from './source-loader.ts';
import { sha256Hex } from './workspace-reference.ts';
import type { MaterialEntry, TableSheetProfile } from './types.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph } from '../model.ts';
import { snapshotResearchMaterials } from '../research-material-snapshot.ts';
import { prepareResearchSubmission } from '../research-submission.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { useWorkbench } from '../../store.ts';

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
    projectId: 'p-104',
    projectName: 'Slice 104',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: [],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });
});

test('Slice 1: CSV bounded-prefix streaming sampling avoids file.text(), prevents mid-line cut warnings, and formats sampled summary', async () => {
  const header = 'sample_id,trait,note\n';
  const rowLine = 'S001,12.5,"normal observation across days"\n';
  // Build ~4 KB CSV and sample only 320 bytes so cut lands mid-quote/mid-row
  const fullText = header + rowLine.repeat(100);
  const fullBytes = new TextEncoder().encode(fullText);
  const realFile = new File([fullBytes], 'large-traits.csv', { type: 'text/csv' });

  const guardedFile = new Proxy(realFile, {
    get(target, prop) {
      if (prop === 'text') {
        return () => {
          throw new Error('must not call file.text() on CSV/TSV');
        };
      }
      if (prop === 'arrayBuffer') {
        return () => {
          throw new Error('must not call full-file file.arrayBuffer() on CSV/TSV');
        };
      }
      // Bind getter receiver to `target` so Node 22's private `#name` field on `File` does not throw TypeError.
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });

  const summary = await tableMaterialPlugin.extractSummary(
    { file: guardedFile },
    { maxPreviewBytes: 320 },
  );

  assert.equal(summary.kind, 'table');
  assert.ok(summary.profile, 'profile should be populated');
  assert.deepEqual(summary.profile.header, ['sample_id', 'trait', 'note']);
  assert.equal(summary.profile.sampled, true, 'truncated prefix must mark profile.sampled = true');
  assert.equal(summary.profile.warnings, 0, 'mid-row/mid-quote truncation at byte cap must not emit false warnings');
  assert.ok(
    typeof summary.profile.estimatedRowCount === 'number' && summary.profile.estimatedRowCount > summary.profile.rowCount,
    'sampled profile should estimate total rows above sampled count',
  );
  assert.equal('text' in summary, false, 'must never store full CSV text in summary');

  const node = decodeGraph({
    nodes: [{
      id: 'csv-large',
      data: {
        kind: 'file',
        question: 'large-traits.csv',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'data/large-traits.csv',
        workspacePathStatus: 'matched',
        materialPreview: {
          kind: 'table',
          title: 'large-traits.csv',
          size: fullBytes.byteLength,
          profile: summary.profile,
          sheets: summary.sheets,
        },
      },
    }],
    edges: [],
  })!.nodes[0];

  const ref = tableMaterialPlugin.formatReference(node, { workspaceBound: true });
  assert.equal(ref.mention, '@data/large-traits.csv');
  assert.match(ref.summary, /已抽样 \d+ 行/);
  assert.match(ref.summary, /估算约 \d+ 行/);
});

function encodeUtf16LeWithBom(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(2 + text.length * 2));
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[2 + i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function encodeUtf16BeWithBom(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(2 + text.length * 2));
  out[0] = 0xfe;
  out[1] = 0xff;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = (code >> 8) & 0xff;
    out[2 + i * 2 + 1] = code & 0xff;
  }
  return out;
}

test('Slice 2: CSV/TSV decodes GBK, GB18030, UTF-16LE/BE, UTF-8 BOM and emits non-UTF-8 encoding hints in Agent reference summaries', async () => {
  // GBK: "样本,根长\n玉米,12.5"
  const gbkBytes = new Uint8Array([
    0xd1, 0xf9, 0xb1, 0xbe, 0x2c, 0xb8, 0xf9, 0xb3, 0xa4, 0x0a,
    0xd3, 0xf1, 0xc3, 0xd7, 0x2c, 0x31, 0x32, 0x2e, 0x35,
  ]);
  const gbkSummary = await tableMaterialPlugin.extractSummary({
    file: new File([gbkBytes], 'gbk-traits.csv', { type: 'text/csv' }),
  });
  assert.equal(gbkSummary.encoding, 'gbk');
  assert.deepEqual(gbkSummary.profile?.header, ['样本', '根长']);
  assert.deepEqual(gbkSummary.profile?.rows[0], ['玉米', '12.5']);

  const gbkNode = decodeGraph({
    nodes: [{
      id: 'csv-gbk',
      data: {
        kind: 'file',
        question: 'gbk-traits.csv',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'raw/gbk-traits.csv',
        workspacePathStatus: 'matched',
        encoding: gbkSummary.encoding,
        columnSelections: [{ sheet: '', indices: [1] }],
        materialPreview: {
          kind: 'table',
          title: 'gbk-traits.csv',
          size: gbkBytes.byteLength,
          encoding: gbkSummary.encoding,
          profile: gbkSummary.profile,
          sheets: gbkSummary.sheets,
        },
      },
    }],
    edges: [],
  })!.nodes[0];

  const gbkRef = tableMaterialPlugin.formatReference(gbkNode, { workspaceBound: true });
  assert.match(gbkRef.summary, /编码：GBK/);

  const prepared = await prepareResearchSubmission('分析根长', [gbkNode], ['csv-gbk'], 'ws-1');
  assert.match(prepared.text, /编码：GBK/);
  assert.match(prepared.text, /引用列名：根长（第 2 列）/);

  // GB18030 TSV: "样本\t注释\n玉米\t𠀀"
  const gb18030Bytes = new Uint8Array([
    0xd1, 0xf9, 0xb1, 0xbe, 0x09, 0xd7, 0xa2, 0xca, 0xcd, 0x0a,
    0xd3, 0xf1, 0xc3, 0xd7, 0x09, 0x95, 0x32, 0x82, 0x36,
  ]);
  const gb18030Summary = await tableMaterialPlugin.extractSummary({
    file: new File([gb18030Bytes], 'notes.tsv', { type: 'text/tab-separated-values' }),
  });
  assert.equal(gb18030Summary.encoding, 'gb18030');
  assert.deepEqual(gb18030Summary.profile?.header, ['样本', '注释']);
  assert.deepEqual(gb18030Summary.profile?.rows[0], ['玉米', '\u{20000}']);

  // UTF-16LE & UTF-16BE
  const utf16LeBytes = encodeUtf16LeWithBom('样本,数值\nA,42\n');
  const utf16LeSummary = await tableMaterialPlugin.extractSummary({
    file: new File([utf16LeBytes], 'le.csv', { type: 'text/csv' }),
  });
  assert.equal(utf16LeSummary.encoding, 'utf-16le');
  assert.deepEqual(utf16LeSummary.profile?.header, ['样本', '数值']);

  const utf16BeBytes = encodeUtf16BeWithBom('样本,数值\nB,99\n');
  const utf16BeSummary = await tableMaterialPlugin.extractSummary({
    file: new File([utf16BeBytes], 'be.csv', { type: 'text/csv' }),
  });
  assert.equal(utf16BeSummary.encoding, 'utf-16be');
  assert.deepEqual(utf16BeSummary.profile?.header, ['样本', '数值']);

  // UTF-8 BOM does NOT emit a non-UTF-8 encoding hint
  const utf8BomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('样本,根长\nS1,5\n')]);
  const utf8BomSummary = await tableMaterialPlugin.extractSummary({
    file: new File([utf8BomBytes], 'utf8bom.csv', { type: 'text/csv' }),
  });
  assert.equal(utf8BomSummary.encoding, undefined);
  assert.deepEqual(utf8BomSummary.profile?.header, ['样本', '根长']);

  // Folder-nested GBK CSV emits encoding hint too
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-gbk',
      data: {
        kind: 'file',
        question: 'tables',
        workspacePath: 'tables',
        workspacePathStatus: 'matched',
        reader: { entryId: 'e-gbk' },
        entries: [{
          id: 'e-gbk',
          name: 'gbk-traits.csv',
          path: 'tables/gbk-traits.csv',
          kind: 'table',
          size: gbkBytes.byteLength,
          encoding: 'gbk',
          profile: gbkSummary.profile,
          sheets: gbkSummary.sheets,
          columnSelections: [{ sheet: '', indices: [1] }],
        }],
        materialPreview: { kind: 'folder', title: 'tables' },
      },
    }],
    edges: [],
  })!.nodes[0];
  const folderRef = folderMaterialPlugin.formatReference(folderNode, {
    workspaceBound: true,
    activeEntry: folderNode.data.entries![0] as MaterialEntry,
  });
  assert.match(folderRef.summary, /编码：GBK/);

  // Binary payload disguised as .csv degrades honestly
  const binarySummary = await tableMaterialPlugin.extractSummary({
    file: new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02])], 'fake.csv', { type: 'text/csv' }),
  });
  assert.ok(binarySummary.parseError, 'binary payload disguised as .csv should set parseError');
});

test('Slice 3: detectTableHeaderDrift catches renamed, removed, reordered columns and removed sheets while preventing silent shifted citations', async () => {
  const prevSheet1: TableSheetProfile = {
    headerVersion: 1,
    sheetName: '主表',
    header: ['样本', '根长', '鲜重'],
    columns: 3,
    rows: [['S1', '12.5', '3.1']],
    rowCount: 1,
    warnings: 0,
  };
  const prevSheet2: TableSheetProfile = {
    headerVersion: 1,
    sheetName: '副表',
    header: ['编号', '注释'],
    columns: 2,
    rows: [['1', 'ok']],
    rowCount: 1,
    warnings: 0,
  };

  let selections = upsertSheetColumnSelection(undefined, '主表', [0, 1], prevSheet1.header);
  selections = upsertSheetColumnSelection(selections, '副表', [1], prevSheet2.header);
  assert.deepEqual(selections.find(s => s.sheet === '主表')?.headers, ['样本', '根长']);

  // 1) Reordered columns ('根长' and '鲜重' swapped) + renamed column in 副表
  //    '样本' (index 0) is unchanged; '根长' (index 1) shifted to '鲜重' -> must drift!
  const reorderedSheet1: TableSheetProfile = {
    ...prevSheet1,
    header: ['样本', '鲜重', '根长'],
  };
  const renamedSheet2: TableSheetProfile = {
    ...prevSheet2,
    header: ['编号', '备注'],
  };

  const drift = detectTableHeaderDrift({
    previousSheets: [prevSheet1, prevSheet2],
    nextSheets: [reorderedSheet1, renamedSheet2],
    columnSelections: selections,
    now: '2026-12-02T04:00:00.000Z',
  });

  assert.equal(drift.drifted, true);
  assert.deepEqual(drift.staleColumns, [
    { sheet: '主表', missingColumns: ['根长'], detectedAt: '2026-12-02T04:00:00.000Z' },
    { sheet: '副表', missingColumns: ['注释'], detectedAt: '2026-12-02T04:00:00.000Z' },
  ]);
  // Valid non-drifted index 0 ('样本') stays; shifted index 1 ('鲜重') & renamed index 1 ('备注') are removed
  assert.deepEqual(drift.cleanedSelections, [
    { sheet: '主表', indices: [0], headers: ['样本'] },
  ]);

  // 2) Even if resolveSelectedIndices is called on stale uncleaned selections against reordered headers,
  //    it must NOT silently cite the shifted column ('鲜重')!
  assert.deepEqual(resolveSelectedIndices(reorderedSheet1, selections, undefined), [0]);

  // 3) Column removal & entire sheet removal also trigger drift
  const shrunkSheet1: TableSheetProfile = {
    ...prevSheet1,
    header: ['样本'],
    columns: 1,
    rows: [['S1']],
  };
  const removedDrift = detectTableHeaderDrift({
    previousSheets: [prevSheet1, prevSheet2],
    nextSheets: [shrunkSheet1],
    columnSelections: selections,
    now: '2026-12-02T04:01:00.000Z',
  });
  assert.equal(removedDrift.drifted, true);
  assert.equal(removedDrift.staleColumns.length, 2);
  assert.deepEqual(removedDrift.staleColumns[0].missingColumns, ['根长']);
  assert.deepEqual(removedDrift.staleColumns[1], {
    sheet: '副表',
    missingColumns: ['注释'],
    detectedAt: '2026-12-02T04:01:00.000Z',
  });

  // 4) Unrelated column addition does NOT trigger drift
  const expandedSheet1: TableSheetProfile = {
    ...prevSheet1,
    header: ['样本', '根长', '鲜重', '备注'],
    columns: 4,
  };
  const noDrift = detectTableHeaderDrift({
    previousSheets: [prevSheet1, prevSheet2],
    nextSheets: [expandedSheet1, prevSheet2],
    columnSelections: selections,
  });
  assert.equal(noDrift.drifted, false);
  assert.deepEqual(noDrift.staleColumns, []);

  // 5) Merge & per-sheet clear helpers preserve other sheets' notices
  const merged = mergeStaleColumnNotices(
    [{ sheet: '副表', missingColumns: ['旧列'], detectedAt: '2026-12-02T03:00:00.000Z' }],
    drift.staleColumns,
  );
  assert.equal(merged.length, 2);
  const afterClearMain = clearSheetStaleColumnNotices(merged, '主表');
  assert.equal(afterClearMain.length, 1);
  assert.equal(afterClearMain[0].sheet, '副表');

  // 6) formatReference & snapshotResearchMaterials warn clearly and never emit shifted column names
  const driftedNode = decodeGraph({
    nodes: [{
      id: 'tbl-drifted',
      data: {
        kind: 'file',
        question: 'traits.xlsx',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'data/traits.xlsx',
        workspacePathStatus: 'matched',
        columnSelections: selections, // uncleaned stale selections with frozen headers!
        staleColumns: [{ sheet: '主表', missingColumns: ['根长'], detectedAt: '2026-12-02T04:00:00.000Z' }],
        materialPreview: {
          kind: 'excel',
          title: 'traits.xlsx',
          profile: reorderedSheet1,
          sheets: [reorderedSheet1, renamedSheet2],
        },
      },
    }],
    edges: [],
  })!.nodes[0];

  const snaps = await snapshotResearchMaterials([driftedNode], ['tbl-drifted'], { workspaceId: 'ws-1' });
  const snap = snaps[0];
  assert.equal(snap.kind, 'file-ref');
  if (snap.kind === 'file-ref') {
    assert.deepEqual(snap.selectedColumns, ['样本']);
    assert.doesNotMatch(snap.summary, /引用列名：[^；]*鲜重/);
    assert.doesNotMatch(snap.summary, /引用列名：[^；]*备注/);
    assert.match(snap.summary, /表头漂移警示/);
    assert.match(snap.summary, /根长/);
    assert.match(snap.summary, /请重选引用列/);
  }

  // 7) replaceImportedCopySource on a table detects header drift instead of wiping staleColumns
  const oldCsv = new File(['sample,root_len\nS1,12\n'], 'traits.csv', { type: 'text/csv' });
  idbData.set('h-csv-old', oldCsv);
  const oldCsvSha = sha256Hex(new Uint8Array(await oldCsv.arrayBuffer()));
  const oldCsvProf: TableSheetProfile = {
    headerVersion: 1,
    header: ['sample', 'root_len'],
    columns: 2,
    rows: [['S1', '12']],
    rowCount: 1,
    warnings: 0,
  };
  const importedTbl = decodeGraph({
    nodes: [{
      id: 'imp-csv',
      data: {
        kind: 'file',
        question: 'traits.csv',
        sourceOrigin: 'imported-copy',
        workspacePath: '.phytory/runtime/imports/traits-old.csv',
        workspacePathStatus: 'matched',
        fileVersion: oldCsvSha,
        columnSelections: upsertSheetColumnSelection(undefined, '', [1], oldCsvProf.header),
        materialPreview: { kind: 'table', title: 'traits.csv', profile: oldCsvProf, sheets: [oldCsvProf] },
        researchFile: { version: 1, kind: 'local-file', handleId: 'h-csv-old', name: 'traits.csv', size: oldCsv.size, mode: 'copy', selectedColumns: ['root_len'] },
      },
    }],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState({ nodes: [importedTbl] });

  const newCsv = new File(['sample,renamed_len\nS1,15\n'], 'traits.csv', { type: 'text/csv' });
  await replaceImportedCopySource('p-104', 'imp-csv', newCsv, {
    workspaceId: 'ws-1',
    importFile: async ({ filename, bytes }) => ({
      ok: true,
      workspaceId: 'ws-1',
      relativePath: `.phytory/runtime/imports/${filename}`,
      filename,
      size: bytes.byteLength,
      sha256: sha256Hex(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)),
    }),
  });
  const updatedImp = useWorkbench.getState().nodes.find(n => n.id === 'imp-csv')!;
  assert.equal(updatedImp.data.staleColumns?.length, 1);
  assert.deepEqual(updatedImp.data.staleColumns?.[0].missingColumns, ['root_len']);
  assert.deepEqual(updatedImp.data.columnSelections, []);
});

test('Slice 4: loadAndAnalyzeTableSource handles live workspace-ref GBK streaming, header drift, legacy .xls, and encrypted/corrupted .xlsx', async () => {
  const prevProfile: TableSheetProfile = {
    headerVersion: 1,
    header: ['样本', '根长'],
    columns: 2,
    rows: [['玉米', '12.5']],
    rowCount: 1,
    warnings: 0,
  };
  const csvNode = decodeGraph({
    nodes: [{
      id: 'ws-gbk-csv',
      data: {
        kind: 'file',
        question: 'traits.csv',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'data/traits.csv',
        workspacePathStatus: 'matched',
        columnSelections: upsertSheetColumnSelection(undefined, '', [1], prevProfile.header),
        materialPreview: { kind: 'table', title: 'traits.csv', profile: prevProfile, sheets: [prevProfile] },
      },
    }],
    edges: [],
  })!.nodes[0];

  // Live workspace disk changed header "根长" (B8 F9 B3 A4) -> "株高" (D6 EA B8 DF) in GBK
  // "样本,株高\n玉米,12.5"
  const liveGbkBytes = new Uint8Array([
    0xd1, 0xf9, 0xb1, 0xbe, 0x2c, 0xd6, 0xea, 0xb8, 0xdf, 0x0a,
    0xd3, 0xf1, 0xc3, 0xd7, 0x2c, 0x31, 0x32, 0x2e, 0x35,
  ]);
  const gbkLoaded = await loadAndAnalyzeTableSource(
    { node: csvNode, workspaceId: 'ws-1' },
    {
      previousSheets: [prevProfile],
      columnSelections: csvNode.data.columnSelections,
      maxCsvBytes: 128,
      readWorkspaceBytesFn: async ({ path, length }) => {
        assert.equal(path, 'data/traits.csv');
        assert.equal(length, 128);
        return {
          ok: true,
          status: 200,
          bytes: liveGbkBytes,
          size: 4096,
          offset: 0,
          bytesRead: liveGbkBytes.byteLength,
          truncated: true,
          sha256: 'sha-gbk-v2',
        };
      },
    },
  );
  assert.equal(gbkLoaded.ok, true);
  if (gbkLoaded.ok) {
    assert.equal(gbkLoaded.encoding, 'gbk');
    assert.equal(gbkLoaded.profile.sampled, true);
    assert.deepEqual(gbkLoaded.profile.header, ['样本', '株高']);
    assert.equal(gbkLoaded.drift.drifted, true);
    assert.deepEqual(gbkLoaded.drift.staleColumns[0].missingColumns, ['根长']);
    assert.deepEqual(gbkLoaded.drift.cleanedSelections, []);
  }

  // Encrypted OLE2 .xlsx & corrupted .xlsx degrade cleanly
  const xlsxNode = decodeGraph({
    nodes: [{
      id: 'ws-xlsx-bad',
      data: {
        kind: 'file',
        question: 'locked.xlsx',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'data/locked.xlsx',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'excel', title: 'locked.xlsx' },
      },
    }],
    edges: [],
  })!.nodes[0];

  const ole2Encrypted = await loadAndAnalyzeTableSource(
    { node: xlsxNode, workspaceId: 'ws-1' },
    {
      readWorkspaceBytesFn: async () => ({
        ok: true,
        status: 200,
        bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]),
        size: 9,
        offset: 0,
        bytesRead: 9,
        truncated: false,
        sha256: 'sha-ole2',
      }),
    },
  );
  assert.equal(ole2Encrypted.ok, false);
  if (!ole2Encrypted.ok) {
    assert.equal(ole2Encrypted.errorCode, 'encrypted');
  }

  const corruptXlsx = await loadAndAnalyzeTableSource(
    { node: xlsxNode, workspaceId: 'ws-1' },
    {
      readWorkspaceBytesFn: async () => ({
        ok: true,
        status: 200,
        bytes: new Uint8Array([0x50, 0x4b, 0x00, 0x00]),
        size: 4,
        offset: 0,
        bytesRead: 4,
        truncated: false,
        sha256: 'sha-badzip',
      }),
    },
  );
  assert.equal(corruptXlsx.ok, false);
  if (!corruptXlsx.ok) {
    assert.equal(corruptXlsx.errorCode, 'corrupted');
  }
});

test('Slice 4: TablePreviewView SSR renders drift banner, encoding chip, sampled badge, sheet picker, and honest degradation', async () => {
  const harness = await loadTsxHarness({
    resolveDir: MATERIALS_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../../store.ts';
      import { TablePreviewView } from '../../canvas/materials/TablePreviewView.tsx';
      import { ContentNodeCard } from '../../canvas/nodes/ContentNodeCard.tsx';

      export function runTableUiChecks() {
        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-104-ui',
          readOnly: false,
          presentation: false,
        });

        const sheet1 = {
          headerVersion: 1,
          sheetName: '主表',
          header: ['样本', '株高'],
          columns: 2,
          rows: [['S1', '12.5']],
          rowCount: 20,
          warnings: 0,
          sampled: true,
          estimatedRowCount: 400,
        };
        const sheet2 = {
          headerVersion: 1,
          sheetName: '副表',
          header: ['编号', '备注'],
          columns: 2,
          rows: [['1', 'ok']],
          rowCount: 5,
          warnings: 0,
        };

        const driftedNode = {
          id: 'tbl-ui-1',
          position: { x: 0, y: 0 },
          data: {
            kind: 'file',
            question: 'traits.xlsx',
            attachmentNames: ['traits.xlsx'],
            sourceOrigin: 'workspace-ref',
            workspacePath: 'data/traits.xlsx',
            workspacePathStatus: 'matched',
            encoding: 'gbk',
            staleColumns: [{ sheet: '主表', missingColumns: ['根长'], detectedAt: '2026-12-02T04:00:00Z' }],
            materialPreview: {
              kind: 'excel',
              title: 'traits.xlsx',
              size: 1024000,
              encoding: 'gbk',
              profile: sheet1,
              sheets: [sheet1, sheet2],
            },
          },
        };

        const htmlTableReader = renderToString(React.createElement(TablePreviewView, {
          nodeId: 'tbl-ui-1',
          node: driftedNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-104-ui',
          workspaceId: 'ws-1',
          readerContext: {
            readerMode: 'drawer',
            workspaceId: 'ws-1',
            onUpdateReaderMemory: () => {},
            onRefreshMetadata: () => {},
            onOpenSystemApp: async () => {},
          },
        }));

        const xlsNode = {
          id: 'xls-ui-1',
          position: { x: 0, y: 0 },
          data: {
            kind: 'file',
            question: 'legacy.xls',
            attachmentNames: ['legacy.xls'],
            sourceOrigin: 'workspace-ref',
            workspacePath: 'data/legacy.xls',
            workspacePathStatus: 'matched',
            materialPreview: { kind: 'excel', title: 'legacy.xls', size: 2048, legacyFormat: 'xls' },
          },
        };

        const htmlLegacyXls = renderToString(React.createElement(TablePreviewView, {
          nodeId: 'xls-ui-1',
          node: xlsNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-104-ui',
          workspaceId: 'ws-1',
          readerContext: {
            readerMode: 'drawer',
            workspaceId: 'ws-1',
            onUpdateReaderMemory: () => {},
            onRefreshMetadata: () => {},
            onOpenSystemApp: async () => {},
          },
        }));

        const htmlFolderDriftedCard = renderToString(React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(ContentNodeCard, {
            id: 'folder-drifted',
            selected: false,
            data: {
              kind: 'file',
              question: 'tables',
              attachmentNames: ['tables/a.csv'],
              sourceOrigin: 'workspace-ref',
              workspacePath: 'tables',
              workspacePathStatus: 'matched',
              materialPreview: { kind: 'folder', title: 'tables' },
              entries: [{
                id: 'e-1',
                name: 'a.csv',
                path: 'tables/a.csv',
                kind: 'table',
                size: 512,
                staleColumns: [{ sheet: '', missingColumns: ['根长'], detectedAt: '2026-12-02T04:00:00Z' }],
              }],
            },
          }),
        ));

        return { htmlTableReader, htmlLegacyXls, htmlFolderDriftedCard };
      }
    `,
  });

  try {
    const res = (harness.exports.runTableUiChecks as () => Record<string, string>)();
    assert.equal(res.htmlTableReader.includes('data-table-header-drift=""'), true);
    assert.equal(res.htmlTableReader.includes('表头已变化，请重选引用列'), true);
    assert.equal(res.htmlTableReader.includes('根长'), true);
    assert.equal(res.htmlTableReader.includes('data-reader-encoding="GBK"'), true);
    assert.equal(res.htmlTableReader.includes('data-reader-table-sampled=""'), true);
    assert.equal(res.htmlTableReader.includes('已按首段流式抽样'), true);
    assert.equal(res.htmlTableReader.includes('data-reader-sheet-select=""'), true);

    assert.equal(res.htmlLegacyXls.includes('data-source-degradation="legacy-binary"'), true);
    assert.equal(res.htmlLegacyXls.includes('用系统默认应用打开'), true);

    assert.equal(res.htmlFolderDriftedCard.includes('表头已变更，请重选列'), true);
  } finally {
    await harness.dispose();
  }
});
