import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyImportedFile } from '../canvas-material-import.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import { summarizeMaterialContext } from './context-summary.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import {
  nextLastProbeKeyOnCleanup,
  probeLocalDatabase,
  shouldStartDatabaseProbe,
} from './database-probe.ts';
import {
  DATABASE_ISOLATION_NOTICE,
  databaseMaterialPlugin,
  detectDatabaseFormat,
  engineForDatabaseFormat,
} from './plugins/database.ts';
import { folderMaterialPlugin } from './plugins/folder.ts';
import { createDefaultMaterialPluginRegistry } from './registry.ts';
import type { MaterialEntry } from './types.ts';
import { validateWorkspacePathDraft } from './workspace-match.ts';

test('MaterialPluginRegistry 与 classifyImportedFile 准确识别数据库格式并保留 .sql 为 text', () => {
  const registry = createDefaultMaterialPluginRegistry();
  assert.equal(databaseMaterialPlugin.priority, 68);

  for (const [name, expectedFmt, expectedEngine] of [
    ['study.sqlite', 'sqlite', 'sqlite'],
    ['legacy.sqlite3', 'sqlite', 'sqlite'],
    ['records.db', 'db', 'sqlite'],
    ['cohort.duckdb', 'duckdb', 'duckdb'],
    ['gwas.parquet', 'parquet', 'parquet'],
    ['UPPER.PARQUET', 'parquet', 'parquet'],
  ] as const) {
    assert.equal(detectDatabaseFormat(name, 'text/plain'), expectedFmt);
    assert.equal(engineForDatabaseFormat(expectedFmt), expectedEngine);
    assert.equal(registry.resolve({ name, mimeType: 'text/plain' }).id, 'database');
    assert.equal(registry.resolve({ name, mimeType: 'application/octet-stream' }).id, 'database');
    assert.equal(classifyImportedFile(name, 'text/plain'), 'database');
  }

  assert.equal(registry.resolve({ name: 'query.sql', mimeType: 'text/plain' }).id, 'text');
  assert.equal(classifyImportedFile('query.sql', 'text/plain'), 'text');
});

test('validateWorkspacePathDraft 拒绝路径穿越与绝对路径且不回显非法输入，允许空值解绑', () => {
  for (const bad of [
    '../../etc/passwd',
    '..\\secret.sqlite',
    '/etc/passwd',
    'C:\\data\\study.sqlite',
    'D:/data/study.sqlite',
    'data//study.sqlite',
    'data/./study.sqlite',
    'data/"quoted".sqlite',
    'data/bad\u0000.sqlite',
  ]) {
    const res = validateWorkspacePathDraft(bad);
    assert.equal(res.valid, false, `expected invalid for ${bad}`);
    if (!res.valid) {
      assert.ok(!res.error.includes(bad), 'error message must not echo raw invalid input');
    }
  }

  assert.deepEqual(validateWorkspacePathDraft(''), { valid: true, normalized: undefined });
  assert.deepEqual(validateWorkspacePathDraft('   '), { valid: true, normalized: undefined });
  assert.deepEqual(validateWorkspacePathDraft(' data/study.sqlite '), {
    valid: true,
    normalized: 'data/study.sqlite',
  });
  assert.deepEqual(validateWorkspacePathDraft('experiments/nested-folder/'), {
    valid: true,
    normalized: 'experiments/nested-folder',
  });
  assert.deepEqual(validateWorkspacePathDraft('experiments/nested-folder///'), {
    valid: true,
    normalized: 'experiments/nested-folder',
  });
});

test('databaseMaterialPlugin.formatReference 输出 @path、选表选列摘要与隔离标注', () => {
  const graph = decodeGraph({
    nodes: [{
      id: 'db-1',
      position: { x: 10, y: 20 },
      data: {
        kind: 'file',
        question: 'study.sqlite',
        attachments: [{ name: 'study.sqlite' }],
        workspacePath: 'data/my study.sqlite',
        workspacePathStatus: 'matched',
        materialPreview: {
          kind: 'database',
          title: 'study.sqlite',
          size: 4096,
          database: {
            format: 'sqlite',
            engine: 'sqlite',
            probedPath: 'data/my study.sqlite',
            tables: [
              {
                name: 'samples',
                kind: 'table',
                rowCount: 2,
                columns: [
                  { name: 'id', type: 'INTEGER' },
                  { name: 'gene', type: 'TEXT' },
                  { name: 'expr', type: 'REAL' },
                ],
              },
              {
                name: 'phenotypes',
                kind: 'table',
                rowCount: 5,
                columns: [{ name: 'height', type: 'REAL' }],
              },
            ],
          },
        },
        dbSelections: [{ table: 'samples', columns: ['id', 'gene'] }],
        researchFile: {
          version: 1,
          kind: 'local-file',
          handleId: 'h-1',
          name: 'study.sqlite',
          size: 4096,
          mode: 'copy',
          selectedColumns: [],
        },
      },
    }],
  });
  const node = graph!.nodes[0];
  const ref = databaseMaterialPlugin.formatReference(node, { workspaceBound: true });
  assert.equal(ref.mention, '@"data/my study.sqlite"');
  assert.ok(ref.summary.includes('samples'));
  assert.ok(ref.summary.includes('gene'));
  assert.ok(ref.summary.includes('2 行'));
  assert.ok(!ref.summary.includes('phenotypes'));
  assert.ok(ref.summary.includes(DATABASE_ISOLATION_NOTICE));

  // Unselected schema overview fallback
  const overviewNode = structuredClone(node);
  overviewNode.data.dbSelections = undefined;
  const overviewRef = databaseMaterialPlugin.formatReference(overviewNode, { workspaceBound: true });
  assert.ok(overviewRef.summary.includes('表结构概览'));
  assert.ok(overviewRef.summary.includes('phenotypes'));
  assert.ok(overviewRef.summary.includes(DATABASE_ISOLATION_NOTICE));
});

test('folderMaterialPlugin.formatReference 支持目录内嵌套数据库条目与选表/隔离标注', () => {
  const dbEntry: MaterialEntry = {
    id: 'entry-db-1',
    name: 'cohort.duckdb',
    path: 'cohort/cohort.duckdb',
    kind: 'database',
    size: 8192,
    database: {
      format: 'duckdb',
      engine: 'duckdb',
      probedPath: 'data/cohort/cohort.duckdb',
      tables: [
        {
          name: 'variants',
          rowCount: 120,
          columns: [
            { name: 'rsid', type: 'VARCHAR' },
            { name: 'pval', type: 'DOUBLE' },
          ],
        },
      ],
    },
    dbSelections: [{ table: 'variants', columns: ['rsid'] }],
  };

  const graph = decodeGraph({
    nodes: [{
      id: 'folder-1',
      position: { x: 0, y: 0 },
      data: {
        kind: 'file',
        question: 'cohort',
        workspacePath: 'data/cohort',
        workspacePathStatus: 'matched',
        entries: [dbEntry],
        reader: { entryId: 'entry-db-1', pages: {} },
        materialPreview: {
          kind: 'folder',
          title: 'cohort',
          entries: [dbEntry],
        },
      },
    }],
  });
  const node = graph!.nodes[0];
  const ref = folderMaterialPlugin.formatReference(node, {
    workspaceBound: true,
    activeEntry: dbEntry,
  });
  assert.equal(ref.mention, '@data/cohort/');
  assert.ok(ref.summary.includes('@data/cohort/cohort.duckdb'));
  assert.ok(ref.summary.includes('variants'));
  assert.ok(ref.summary.includes('rsid'));
  assert.ok(ref.summary.includes(DATABASE_ISOLATION_NOTICE));
});

test('folderMaterialPlugin.formatReference 在 返回目录 后（activeEntry 为 undefined）保留嵌套数据库的 dbSelections 与隔离标注', () => {
  const dbEntry: MaterialEntry = {
    id: 'entry-db-1',
    name: 'cohort.duckdb',
    path: 'cohort/cohort.duckdb',
    kind: 'database',
    size: 8192,
    database: {
      format: 'duckdb',
      engine: 'duckdb',
      probedPath: 'data/cohort/cohort.duckdb',
      tables: [
        {
          name: 'variants',
          rowCount: 120,
          columns: [
            { name: 'rsid', type: 'VARCHAR' },
            { name: 'pval', type: 'DOUBLE' },
          ],
        },
      ],
    },
    dbSelections: [{ table: 'variants', columns: ['rsid'] }],
  };
  const unselectedDbEntry: MaterialEntry = {
    id: 'entry-db-2',
    name: 'other.sqlite',
    path: 'cohort/other.sqlite',
    kind: 'database',
    size: 2048,
    dbSelections: [],
  };

  const graph = decodeGraph({
    nodes: [{
      id: 'folder-db-returned',
      position: { x: 0, y: 0 },
      data: {
        kind: 'file',
        question: 'cohort',
        workspacePath: 'data/cohort',
        workspacePathStatus: 'matched',
        entries: [dbEntry, unselectedDbEntry],
        reader: { entryId: null, pages: {} },
        materialPreview: {
          kind: 'folder',
          title: 'cohort',
          entries: [dbEntry, unselectedDbEntry],
        },
      },
    }],
  });
  const node = graph!.nodes[0];
  const ref = folderMaterialPlugin.formatReference(node, { workspaceBound: true });
  assert.equal(ref.mention, '@data/cohort/');
  assert.ok(ref.summary.includes('已选子文件引用：@data/cohort/cohort.duckdb'));
  assert.ok(ref.summary.includes('variants'));
  assert.ok(ref.summary.includes('rsid'));
  assert.ok(ref.summary.includes(DATABASE_ISOLATION_NOTICE));
  assert.ok(!ref.summary.includes('已选子文件引用：@data/cohort/other.sqlite'));

  node.data.entries![0].dbSelections = [];
  const clearedRef = folderMaterialPlugin.formatReference(node, { workspaceBound: true });
  assert.ok(!clearedRef.summary.includes('已选子文件引用：'));
});

test('decodeGraph / encodeGraph 往返保留 dbSelections、materialPreview.database 与文件夹条目标注', () => {
  const raw = {
    nodes: [{
      id: 'db-roundtrip',
      position: { x: 100, y: 120 },
      data: {
        kind: 'file',
        question: 'gwas.parquet',
        workspacePath: 'data/gwas.parquet',
        workspacePathStatus: 'matched',
        dbSelections: [{ table: 'gwas', columns: ['snp', 'pval'] }],
        materialPreview: {
          kind: 'database',
          title: 'gwas.parquet',
          size: 1024,
          database: {
            format: 'parquet',
            engine: 'parquet',
            probedPath: 'data/gwas.parquet',
            tables: [{ name: 'gwas', rowCount: 3, columns: [{ name: 'snp', type: 'string' }, { name: 'pval', type: 'double' }] }],
          },
        },
      },
    }],
    edges: [],
  };

  const decoded = decodeGraph(raw);
  assert.ok(decoded);
  assert.deepEqual(decoded.nodes[0].data.dbSelections, [{ table: 'gwas', columns: ['snp', 'pval'] }]);
  const encoded = encodeGraph({ nodes: decoded.nodes, edges: decoded.edges }, decoded);
  const encodedNodes = encoded.nodes as Array<{ data: Record<string, unknown> }>;
  const encodedData = encodedNodes[0].data;
  assert.deepEqual(encodedData.dbSelections, [{ table: 'gwas', columns: ['snp', 'pval'] }]);
  assert.equal((encodedData.materialPreview as { database?: { engine?: string } }).database?.engine, 'parquet');
});

test('summarizeMaterialContext 将数据库节点归类为 file（Q 份文件）而非 table', () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'db-node',
        position: { x: 0, y: 0 },
        data: {
          kind: 'file',
          question: 'gwas.parquet',
          materialPreview: { kind: 'database', title: 'gwas.parquet' },
          researchFile: { version: 1, kind: 'local-file', handleId: 'h-db', name: 'gwas.parquet', size: 512, mode: 'copy', selectedColumns: [] },
        },
      },
      {
        id: 'xlsx-node',
        position: { x: 20, y: 20 },
        data: {
          kind: 'file',
          question: 'multi-sheet.xlsx',
          materialPreview: { kind: 'excel', title: 'multi-sheet.xlsx' },
        },
      },
    ],
  });
  const summary = summarizeMaterialContext({
    scope: 'next',
    sourceIds: ['db-node', 'xlsx-node'],
    nodes: graph!.nodes,
  });
  assert.equal(summary.counts.file, 1);
  assert.equal(summary.counts.table, 1);
  assert.equal(summary.caption, '新增 1 份数据表和 1 份文件');
});

test('probeLocalDatabase 在缺少参数或接口返回失败时规范化 probeError 而不抛出，并通过 MaterialsHost 返回探测表结构', async () => {
  const missing = await probeLocalDatabase({
    workspaceId: '',
    path: 'data/study.sqlite',
    format: 'sqlite',
    engine: 'sqlite',
  });
  assert.ok(missing.probeError);
  assert.deepEqual(missing.tables, []);

  const host = createInMemoryMaterialsHost({
    workspaces: [{ workspaceId: 'ws-1' }],
    databases: {
      'ws-1:data/study.sqlite': {
        ok: true,
        engine: 'sqlite',
        tables: [{ name: 'samples', kind: 'table', rowCount: 4, columns: [{ name: 'gene', type: 'TEXT' }] }],
        truncated: false,
        warnings: [],
      },
    },
  });
  const okMeta = await probeLocalDatabase({
    workspaceId: 'ws-1',
    path: 'data/study.sqlite',
    format: 'sqlite',
    engine: 'sqlite',
    host,
  });
  assert.equal(okMeta.probeError, undefined);
  assert.equal(okMeta.tables[0].name, 'samples');
  assert.equal(host.calls.probeDatabase, 1);
});

test('shouldStartDatabaseProbe 与 nextLastProbeKeyOnCleanup 在文件夹/单卡探测失败后不重复探测，仅在显式重试或路径/条目变更时重新探测', () => {
  // 1. Folder-nested DB initial expanded probe starts once
  const first = shouldStartDatabaseProbe({
    viewMode: 'expanded',
    paused: false,
    workspaceId: 'ws-1',
    resolvedPath: 'cohort/corrupt.sqlite',
    retryNonce: 0,
    cachedMeta: undefined,
    lastProbeKey: null,
    entryId: 'entry-db-1',
  });
  assert.equal(first.start, true);
  let lastProbeKey: string | null = first.probeKey;

  // 2. Request settles with probeError (404 / 422), store.updateNodeData replaces entry object identity.
  // Cleanup runs (e.g. paused toggle or rerender) after settled=true -> lastProbeKey is preserved.
  lastProbeKey = nextLastProbeKeyOnCleanup({
    lastProbeKey,
    probeKey: first.probeKey!,
    settled: true,
  });
  assert.equal(lastProbeKey, first.probeKey);

  const settledErrorMeta = {
    format: 'sqlite' as const,
    engine: 'sqlite' as const,
    tables: [],
    probedPath: 'cohort/corrupt.sqlite',
    probeError: '数据库文件损坏、加密或无法只读解析',
  };

  // Subsequent check with cached probeError must NOT re-probe automatically
  const afterError = shouldStartDatabaseProbe({
    viewMode: 'expanded',
    paused: false,
    workspaceId: 'ws-1',
    resolvedPath: 'cohort/corrupt.sqlite',
    retryNonce: 0,
    cachedMeta: settledErrorMeta,
    lastProbeKey,
    entryId: 'entry-db-1',
  });
  assert.equal(afterError.start, false);

  // Standalone DB (entryId: null) settled probeError also must NOT fire a duplicate probe
  const standaloneFirst = shouldStartDatabaseProbe({
    viewMode: 'expanded',
    paused: false,
    workspaceId: 'ws-1',
    resolvedPath: 'standalone-missing.duckdb',
    retryNonce: 0,
    cachedMeta: undefined,
    lastProbeKey: null,
    entryId: null,
  });
  assert.equal(standaloneFirst.start, true);
  const standaloneKeyAfterSettle = nextLastProbeKeyOnCleanup({
    lastProbeKey: standaloneFirst.probeKey,
    probeKey: standaloneFirst.probeKey!,
    settled: true,
  });
  const standaloneSecond = shouldStartDatabaseProbe({
    viewMode: 'expanded',
    paused: false,
    workspaceId: 'ws-1',
    resolvedPath: 'standalone-missing.duckdb',
    retryNonce: 0,
    cachedMeta: {
      format: 'duckdb',
      engine: 'duckdb',
      tables: [],
      probedPath: 'standalone-missing.duckdb',
      probeError: '工作区中未找到该数据库文件',
    },
    lastProbeKey: standaloneKeyAfterSettle,
    entryId: null,
  });
  assert.equal(standaloneSecond.start, false);

  // 3. Unsettled cleanup (e.g. StrictMode double mount / abort before completion) resets lastProbeKey
  const resetOnAbort = nextLastProbeKeyOnCleanup({
    lastProbeKey: first.probeKey,
    probeKey: first.probeKey!,
    settled: false,
  });
  assert.equal(resetOnAbort, null);
  const afterAbort = shouldStartDatabaseProbe({
    viewMode: 'expanded',
    paused: false,
    workspaceId: 'ws-1',
    resolvedPath: 'cohort/corrupt.sqlite',
    retryNonce: 0,
    cachedMeta: undefined,
    lastProbeKey: resetOnAbort,
    entryId: 'entry-db-1',
  });
  assert.equal(afterAbort.start, true);

  // 4. Explicit retry ("重新探测": retryNonce increments & ref cleared) starts a new probe
  const retry = shouldStartDatabaseProbe({
    viewMode: 'expanded',
    paused: false,
    workspaceId: 'ws-1',
    resolvedPath: 'cohort/corrupt.sqlite',
    retryNonce: 1,
    cachedMeta: settledErrorMeta,
    lastProbeKey: null,
    entryId: 'entry-db-1',
  });
  assert.equal(retry.start, true);
  assert.notEqual(retry.probeKey, first.probeKey);

  // 5. Switching entry, resolvedPath, or workspaceId starts a new probe even with previous lastProbeKey
  assert.equal(
    shouldStartDatabaseProbe({
      viewMode: 'expanded',
      paused: false,
      workspaceId: 'ws-1',
      resolvedPath: 'cohort/other.sqlite',
      retryNonce: 0,
      cachedMeta: settledErrorMeta,
      lastProbeKey,
      entryId: 'entry-db-2',
    }).start,
    true,
  );
  assert.equal(
    shouldStartDatabaseProbe({
      viewMode: 'expanded',
      paused: false,
      workspaceId: 'ws-2',
      resolvedPath: 'cohort/corrupt.sqlite',
      retryNonce: 0,
      cachedMeta: settledErrorMeta,
      lastProbeKey,
      entryId: 'entry-db-1',
    }).start,
    true,
  );
});
