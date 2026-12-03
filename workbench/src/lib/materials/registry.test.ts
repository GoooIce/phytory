import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyImportedFile } from '../canvas-material-import.ts';
import { decodeGraph } from '../model.ts';
import { readBoundedFileBytes } from './byte-source.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import { formatDshFileMention, isSafeDshMentionPath, tryFormatDshFileMention } from './mention.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { folderMaterialPlugin } from './plugins/folder.ts';
import { tableMaterialPlugin } from './plugins/table.ts';
import { createDefaultMaterialPluginRegistry, defaultMaterialRegistry, MaterialPluginRegistry } from './registry.ts';
import type { MaterialEntry, MaterialKind, MaterialPlugin } from './types.ts';
import { matchFileReferenceCandidates, resolveNodeWorkspacePath } from './workspace-match.ts';

test('MaterialPluginRegistry resolves built-in plugins by priority and falls back to generic file plugin', () => {
  const registry = createDefaultMaterialPluginRegistry();
  assert.equal(registry.resolve({ name: 'exp1', isDirectory: true }).id, 'folder');
  assert.equal(registry.resolve({ name: 'plot.png', mimeType: 'image/png' }).id, 'image');
  assert.equal(registry.resolve({ name: 'voice.mp3', mimeType: 'audio/mpeg' }).id, 'audio');
  assert.equal(registry.resolve({ name: 'clip.mp4', mimeType: 'video/mp4' }).id, 'video');
  assert.equal(registry.resolve({ name: 'paper.pdf', mimeType: 'application/pdf' }).id, 'pdf');
  assert.equal(registry.resolve({ name: 'counts.csv', mimeType: 'text/csv' }).id, 'table');
  assert.equal(registry.resolve({ name: 'README.md', mimeType: 'text/markdown' }).id, 'markdown');
  assert.equal(registry.resolve({ name: 'notes.txt', mimeType: 'text/plain' }).id, 'text');
  assert.equal(registry.resolve({ name: 'weights.bin', mimeType: 'application/octet-stream' }).id, 'file');
});

test('MaterialPluginRegistry supports replacing existing plugin id and custom priority ordering', () => {
  const registry = new MaterialPluginRegistry();
  const base = createDefaultMaterialPluginRegistry();
  for (const plugin of base.list()) registry.register(plugin);

  const customXlsx: MaterialPlugin = {
    id: 'custom-xlsx',
    kind: 'excel',
    priority: 90,
    label: 'Excel',
    match: candidate => candidate.name.toLowerCase().endsWith('.xlsx'),
    extractSummary: source => ({ kind: 'excel', title: source.file?.name ?? 'book.xlsx' }),
    formatReference: () => ({
      mention: '@book.xlsx',
      summary: '[Excel]',
      isDirectory: false,
      resolvedPath: 'book.xlsx',
      status: 'unmatched',
    }),
  };
  registry.register(customXlsx);
  assert.equal(registry.resolve({ name: 'traits.xlsx' }).id, 'custom-xlsx');
  assert.equal(registry.list()[0].id, 'folder');
  assert.equal(registry.list()[1].id, 'custom-xlsx');
});

test('formatDshFileMention formats plain paths, quoted spaces, closed directory quotes, and rejects unsafe chars', () => {
  assert.equal(formatDshFileMention('data/counts.csv', false), '@data/counts.csv');
  assert.equal(formatDshFileMention('data\\my counts.csv', false), '@"data/my counts.csv"');
  assert.equal(formatDshFileMention('raw/exp1', true), '@raw/exp1/');
  assert.equal(formatDshFileMention('raw/my exp/', true), '@"raw/my exp/"');
  assert.equal(formatDshFileMention(' spaced name .bin', false), '@" spaced name .bin"');
  assert.equal(formatDshFileMention(' dir with space /', true), '@" dir with space /"');
  assert.equal(isSafeDshMentionPath('ok/file.txt'), true);
  assert.equal(isSafeDshMentionPath('bad\nfile.txt'), false);
  assert.equal(isSafeDshMentionPath('bad"file.txt'), false);
  assert.equal(tryFormatDshFileMention('bad\x00file.txt', false), null);
  assert.equal(tryFormatDshFileMention('bad"quote.txt', false), null);
  assert.equal(formatDshFileMention('bad"quote\n.txt', false), '@bad_quote.txt');
  assert.equal(tryFormatDshFileMention('   /', true), null);
  assert.equal(tryFormatDshFileMention('///', true), null);
  assert.throws(() => formatDshFileMention('   ', false), /无效/);
  assert.throws(() => formatDshFileMention('   /', true), /无效/);
});

test('matchFileReferenceCandidates handles matched, ambiguous, unmatched, and folder child resolution', () => {
  assert.deepEqual(
    matchFileReferenceCandidates([{ path: 'data/counts.csv', kind: 'file' }], 'counts.csv', false),
    { workspacePath: 'data/counts.csv', workspacePathStatus: 'matched', workspacePathCandidates: ['data/counts.csv'] },
  );
  assert.deepEqual(
    matchFileReferenceCandidates(
      [{ path: 'a/counts.csv', kind: 'file' }, { path: 'b/counts.csv', kind: 'file' }],
      'counts.csv',
      false,
    ),
    { workspacePath: undefined, workspacePathStatus: 'ambiguous', workspacePathCandidates: ['a/counts.csv', 'b/counts.csv'] },
  );
  assert.deepEqual(
    matchFileReferenceCandidates([{ path: 'data/counts.csv', kind: 'directory' }], 'counts.csv', false),
    { workspacePath: undefined, workspacePathStatus: 'unmatched', workspacePathCandidates: ['data/counts.csv'] },
  );

  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-1',
      data: {
        kind: 'file',
        question: 'exp1',
        workspacePath: 'raw/exp1',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'folder', title: 'exp1' },
        entries: [{ id: 'e1', name: 'a.csv', path: 'exp1/sub/a.csv', kind: 'table', size: 10 }],
      },
    }],
    edges: [],
  })!.nodes[0];

  assert.deepEqual(
    resolveNodeWorkspacePath(folderNode, 'exp1'),
    { resolvedPath: 'raw/exp1', status: 'matched', isDirectory: true },
  );
  assert.deepEqual(
    resolveNodeWorkspacePath(folderNode, 'exp1', folderNode.data.entries![0] as never),
    { resolvedPath: 'raw/exp1/sub/a.csv', status: 'matched', isDirectory: false },
  );
});

test('MaterialPluginRegistry.classify preserves resolve().id === table for .xlsx/.xls while unifying classifyImportedFile', () => {
  const cases: Array<{ name: string; mimeType?: string; isDirectory?: boolean; expectedId: string; expectedKind: MaterialKind }> = [
    { name: 'exp1', isDirectory: true, expectedId: 'folder', expectedKind: 'folder' },
    { name: 'book.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expectedId: 'table', expectedKind: 'excel' },
    { name: 'legacy.xls', mimeType: 'application/vnd.ms-excel', expectedId: 'table', expectedKind: 'excel' },
    { name: 'counts.csv', mimeType: 'text/csv', expectedId: 'table', expectedKind: 'table' },
    { name: 'counts.tsv', mimeType: 'text/tab-separated-values', expectedId: 'table', expectedKind: 'table' },
    { name: 'plan.docx', expectedId: 'docx', expectedKind: 'docx' },
    { name: 'old.doc', mimeType: 'application/msword', expectedId: 'docx', expectedKind: 'docx' },
    { name: 'deck.pptx', expectedId: 'pptx', expectedKind: 'pptx' },
    { name: 'old.ppt', mimeType: 'application/vnd.ms-powerpoint', expectedId: 'pptx', expectedKind: 'pptx' },
    { name: 'report.html', mimeType: 'text/html', expectedId: 'html', expectedKind: 'html' },
    { name: 'README.md', mimeType: 'text/markdown', expectedId: 'markdown', expectedKind: 'markdown' },
    { name: 'refs.bib', expectedId: 'text', expectedKind: 'text' },
    { name: 'refs.bibtex', expectedId: 'text', expectedKind: 'text' },
    { name: 'refs.ris', expectedId: 'text', expectedKind: 'text' },
    { name: 'refs.nbib', expectedId: 'text', expectedKind: 'text' },
    { name: 'paper.pdf', mimeType: 'application/pdf', expectedId: 'pdf', expectedKind: 'pdf' },
    { name: 'cohort.duckdb', expectedId: 'database', expectedKind: 'database' },
    { name: 'protein.pdb', expectedId: 'model3d', expectedKind: 'model3d' },
    { name: 'plot.svg', mimeType: 'image/svg+xml', expectedId: 'image', expectedKind: 'image' },
    { name: 'voice.mp3', expectedId: 'audio', expectedKind: 'audio' },
    { name: 'clip.mp4', expectedId: 'video', expectedKind: 'video' },
    { name: 'weights.bin', mimeType: 'application/octet-stream', expectedId: 'file', expectedKind: 'file' },
  ];

  for (const item of cases) {
    assert.equal(defaultMaterialRegistry.resolve(item).id, item.expectedId, `resolve(${item.name})`);
    assert.equal(defaultMaterialRegistry.classify(item), item.expectedKind, `classify(${item.name})`);
    if (!item.isDirectory) {
      assert.equal(classifyImportedFile(item.name, item.mimeType), item.expectedKind, `classifyImportedFile(${item.name})`);
    }
  }
});

test('readBoundedFileBytes slices large File reads at maxBytes and marks truncated', async () => {
  const payload = new Uint8Array(32);
  payload.fill(65);
  const file = new File([payload], 'sample.txt', { type: 'text/plain' });

  const capped = await readBoundedFileBytes(file, { maxBytes: 8 });
  assert.equal(capped.bytes.byteLength, 8);
  assert.equal(capped.size, 32);
  assert.equal(capped.truncated, true);
  assert.equal(capped.name, 'sample.txt');

  const full = await readBoundedFileBytes(file, { maxBytes: 64 });
  assert.equal(full.bytes.byteLength, 32);
  assert.equal(full.size, 32);
  assert.equal(full.truncated, false);
});

test('defaultMaterialRegistry.extractSummaryFromBytes matches extractSummaryFromFile and enforces legacy/binary/ADR-0011 bounds', async () => {
  // 1. Markdown GBK bytes vs File
  const gbkMdBytes = new Uint8Array([
    0x23, 0x20, 0xd7, 0xdb, 0xca, 0xf6, 0x0a, // "# 综述\n" in GBK
    0xd6, 0xd0, 0xce, 0xc4, 0xd5, 0xfd, 0xce, 0xc4, // "中文正文" in GBK
  ]);
  const mdFile = new File([gbkMdBytes], 'notes.md', { type: 'text/markdown' });
  const mdFromFile = await defaultMaterialRegistry.extractSummaryFromFile(mdFile);
  const mdFromBytes = await defaultMaterialRegistry.extractSummaryFromBytes({
    bytes: gbkMdBytes,
    name: 'notes.md',
    mimeType: 'text/markdown',
    size: gbkMdBytes.byteLength,
    truncated: false,
  });
  assert.deepEqual(mdFromBytes, mdFromFile);
  assert.equal(mdFromBytes.encoding, 'gbk');
  assert.equal(mdFromBytes.lineCount, 2);
  assert.deepEqual(mdFromBytes.outline?.map(i => i.title), ['综述']);
  assert.equal(mdFromBytes.text, undefined);

  // 2. Binary bytes disguised as .md / .html / .csv degrade cleanly
  const binBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02]);
  const binMd = await defaultMaterialRegistry.extractSummaryFromBytes({ bytes: binBytes, name: 'fake.md', size: binBytes.byteLength, truncated: false });
  assert.equal(binMd.lineCount, undefined);
  assert.equal(binMd.outline, undefined);
  assert.equal(binMd.encodingResolved, false);

  const binHtml = await defaultMaterialRegistry.extractSummaryFromBytes({ bytes: binBytes, name: 'fake.html', size: binBytes.byteLength, truncated: false });
  assert.equal(binHtml.lineCount, undefined);
  assert.equal(binHtml.outline, undefined);
  assert.equal(binHtml.encodingResolved, false);

  const binCsv = await defaultMaterialRegistry.extractSummaryFromBytes({ bytes: binBytes, name: 'fake.csv', size: binBytes.byteLength, truncated: false });
  assert.ok(binCsv.parseError);

  // 3. HTML <meta charset="gbk"> + outline
  const htmlHead = new TextEncoder().encode('<meta charset="gbk"><title>');
  const htmlTitleGbk = new Uint8Array([0xb1, 0xea, 0xcc, 0xe2]); // "标题" in GBK
  const htmlTail = new TextEncoder().encode('</title><h1>H1</h1>');
  const htmlBytes = new Uint8Array(htmlHead.length + htmlTitleGbk.length + htmlTail.length);
  htmlBytes.set(htmlHead, 0);
  htmlBytes.set(htmlTitleGbk, htmlHead.length);
  htmlBytes.set(htmlTail, htmlHead.length + htmlTitleGbk.length);
  const htmlFile = new File([htmlBytes], 'report.html', { type: 'text/html' });
  const htmlFromFile = await defaultMaterialRegistry.extractSummaryFromFile(htmlFile);
  const htmlFromBytes = await defaultMaterialRegistry.extractSummaryFromBytes({
    bytes: htmlBytes,
    name: 'report.html',
    mimeType: 'text/html',
    size: htmlBytes.byteLength,
    truncated: false,
  });
  assert.deepEqual(htmlFromBytes, htmlFromFile);
  assert.equal(htmlFromBytes.encoding, 'gbk');
  assert.equal(htmlFromBytes.outline?.[0]?.title, '标题');

  // 4. CSV bounded 5-row ADR-0011 cap
  const csvRows = ['gene,val', ...Array.from({ length: 12 }, (_, idx) => `G${idx},${idx}`)].join('\n');
  const csvBytes = new TextEncoder().encode(csvRows);
  const csvSummary = await defaultMaterialRegistry.extractSummaryFromBytes({
    bytes: csvBytes,
    name: 'counts.csv',
    mimeType: 'text/csv',
    size: csvBytes.byteLength,
    truncated: false,
  });
  assert.equal(csvSummary.table?.rows.length, 5);
  assert.equal(csvSummary.profile?.rows.length, 5);
  assert.equal(csvSummary.table?.truncated, true);

  // 5. Legacy binary formats (.doc / .ppt / .xls)
  for (const legacy of [
    { name: 'old.doc', expected: 'doc' as const },
    { name: 'old.ppt', expected: 'ppt' as const },
    { name: 'old.xls', expected: 'xls' as const },
  ]) {
    const plugin = defaultMaterialRegistry.resolve({ name: legacy.name });
    assert.equal(plugin.detectLegacyFormat?.({ name: legacy.name }), legacy.expected);
    assert.equal(plugin.getSkeletonReadSpec?.({ name: legacy.name }).supportsSkeleton, false);
    const res = await defaultMaterialRegistry.extractSummaryFromBytes({
      bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
      name: legacy.name,
      size: 4,
      truncated: false,
    });
    assert.equal(res.legacyFormat, legacy.expected);
  }

  // 6. PDF lightweight pageCount
  const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj << /Type /Pages /Count 7 /Kids [] >> endobj\n');
  const pdfFromFile = await defaultMaterialRegistry.extractSummaryFromFile(new File([pdfBytes], 'paper.pdf', { type: 'application/pdf' }));
  const pdfFromBytes = await defaultMaterialRegistry.extractSummaryFromBytes({
    bytes: pdfBytes,
    name: 'paper.pdf',
    mimeType: 'application/pdf',
    size: pdfBytes.byteLength,
    truncated: false,
  });
  assert.deepEqual(pdfFromBytes, pdfFromFile);
  assert.equal(pdfFromBytes.pageCount, 7);

  // 7. DOCX & PPTX File vs Uint8Array parity + companion cache via MaterialsHost
  const host = createInMemoryMaterialsHost({ workspaces: [{ workspaceId: 'ws-reg' }] });
  const docxBuf = await buildTestZip({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>方法章节</w:t></w:r></w:p>
          <w:p><w:r><w:t>Hello maize research</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
  });
  const docxBytes = new Uint8Array(docxBuf);
  const docxFromFile = await defaultMaterialRegistry.extractSummaryFromFile(
    new File([docxBytes], 'plan.docx'),
    { workspaceId: 'ws-reg', sourcePath: 'plan.docx', host },
  );
  const docxFromBytes = await defaultMaterialRegistry.extractSummaryFromBytes(
    { bytes: docxBytes, name: 'plan.docx', size: docxBytes.byteLength, truncated: false },
    { workspaceId: 'ws-reg', sourcePath: 'plan.docx', host },
  );
  assert.deepEqual(docxFromBytes, docxFromFile);
  assert.ok(docxFromBytes.companionCachePath?.startsWith('.phytory/runtime/source-cache/'));
  assert.equal(docxFromBytes.outline?.[0]?.title, '方法章节');
  assert.ok((docxFromBytes.wordCount ?? 0) > 0);

  // 8. XLSX File vs Uint8Array parity
  const xlsxBuf = await buildTestZip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Genes" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Gene</t></is></c><c r="B1" t="inlineStr"><is><t>Score</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Zm1</t></is></c><c r="B2"><v>4.2</v></c></row></sheetData></worksheet>',
  });
  const xlsxBytes = new Uint8Array(xlsxBuf);
  const xlsxFromFile = await defaultMaterialRegistry.extractSummaryFromFile(new File([xlsxBytes], 'traits.xlsx'));
  const xlsxFromBytes = await defaultMaterialRegistry.extractSummaryFromBytes({
    bytes: xlsxBytes,
    name: 'traits.xlsx',
    size: xlsxBytes.byteLength,
    truncated: false,
  });
  assert.deepEqual(xlsxFromBytes, xlsxFromFile);
  assert.equal(xlsxFromBytes.kind, 'excel');
  assert.deepEqual(xlsxFromBytes.profile?.header, ['Gene', 'Score']);

  // 9. Model3D OBJ File vs Uint8Array parity
  const objBytes = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  const objFromFile = await defaultMaterialRegistry.extractSummaryFromFile(new File([objBytes], 'mesh.obj'));
  const objFromBytes = await defaultMaterialRegistry.extractSummaryFromBytes({
    bytes: objBytes,
    name: 'mesh.obj',
    size: objBytes.byteLength,
    truncated: false,
  });
  assert.deepEqual(objFromBytes, objFromFile);
  assert.equal(objFromBytes.model3d?.vertexCount, 3);
  assert.equal(objFromBytes.model3d?.faceCount, 1);
});

test('folderMaterialPlugin.formatReference delegates active and selected entries to sibling plugins without format ladders', () => {
  const s1 = { headerVersion: 1 as const, sheetName: 'S1', header: ['Gene', 'Expr'], columns: 2, rows: [['Zm1', '1.0']], rowCount: 1, warnings: 0 };
  const s2 = { headerVersion: 1 as const, sheetName: 'S2', header: ['Sample', 'Note'], columns: 2, rows: [['A1', 'ok']], rowCount: 1, warnings: 0 };

  const entries: MaterialEntry[] = [
    {
      id: 'e-docx',
      name: 'plan.docx',
      path: 'proj/plan.docx',
      kind: 'docx',
      size: 2048,
      wordCount: 520,
      tableCount: 3,
      outline: [{ id: 'h1', title: '研究方法', level: 1 }],
      companionCachePath: `.phytory/runtime/source-cache/${'a'.repeat(64)}.md`,
    },
    {
      id: 'e-html',
      name: 'qc.html',
      path: 'proj/qc.html',
      kind: 'html',
      size: 1024,
      encoding: 'gbk',
      lineCount: 44,
      outline: [
        { id: 'html-title', title: 'QC 报告', level: 0 },
        { id: 'h1', title: 'Summary', level: 1 },
      ],
    },
    {
      id: 'e-xlsx',
      name: 'multi.xlsx',
      path: 'proj/multi.xlsx',
      kind: 'excel',
      size: 4096,
      profile: s1,
      sheets: [s1, s2],
      columnSelections: [
        { sheet: 'S1', indices: [0] },
        { sheet: 'S2', indices: [1] },
      ],
    },
    {
      id: 'e-noprof',
      name: 'raw.csv',
      path: 'proj/raw.csv',
      kind: 'table',
      size: 512,
      columnSelections: [{ sheet: '', indices: [2] }],
    },
    {
      id: 'e-pdf',
      name: 'ref.pdf',
      path: 'proj/ref.pdf',
      kind: 'pdf',
      size: 8192,
      pageCount: 12,
      structuralRange: { pageRanges: [{ start: 2, end: 4 }] },
    },
    {
      id: 'e-doc-legacy',
      name: 'old.doc',
      path: 'proj/old.doc',
      kind: 'docx',
      size: 1024,
      legacyFormat: 'doc',
    },
  ];

  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-deleg',
      data: {
        kind: 'file',
        question: 'proj',
        workspacePath: 'workspace/proj',
        workspacePathStatus: 'matched',
        entries,
        materialPreview: { kind: 'folder', title: 'proj', entries },
      },
    }],
    edges: [],
  })!.nodes[0];

  // Active docx includes tableCount (delegated from docxMaterialPlugin) and background selected entries
  const docxActiveRef = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[0] });
  assert.match(docxActiveRef.summary, /当前展开子文件：@workspace\/proj\/plan\.docx（Word 文档 plan\.docx/);
  assert.match(docxActiveRef.summary, /3 张表格/);
  assert.match(docxActiveRef.summary, /已选子文件引用：@workspace\/proj\/multi\.xlsx.*工作表：S1/);
  assert.match(docxActiveRef.summary, /已选子文件引用：@workspace\/proj\/raw\.csv.*引用列：第 3 列/);
  assert.match(docxActiveRef.summary, /已选子文件引用：@workspace\/proj\/ref\.pdf.*已选页范围：第 2–4 页/);

  // Active html includes documentTitle (delegated from htmlMaterialPlugin)
  const htmlActiveRef = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[1] });
  assert.match(htmlActiveRef.summary, /标题：QC 报告/);
  assert.match(htmlActiveRef.summary, /编码：GBK/);

  // Active multi-sheet excel entry includes both S1 and S2 via tableMaterialPlugin
  const xlsxActiveRef = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[2] });
  assert.match(xlsxActiveRef.summary, /工作表：S1/);
  assert.match(xlsxActiveRef.summary, /S2/);
  assert.match(xlsxActiveRef.summary, /选列：Note/);

  // tableMaterialPlugin directly handles entry-mode multi-sheet and profile-less fallback
  const directXlsxRef = tableMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[2] });
  assert.match(directXlsxRef.summary, /工作表：S1/);
  assert.match(directXlsxRef.summary, /S2/);
  const directNoProfRef = tableMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[3] });
  assert.match(directNoProfRef.summary, /引用列：第 3 列/);

  // Active legacy .doc delegates cleanly
  const legacyRef = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[5] });
  assert.match(legacyRef.summary, /旧版二进制格式/);
});

test('tableMaterialPlugin and folderMaterialPlugin preserve sheet labels and secondary sheets on profile-less active entries', () => {
  const entries: MaterialEntry[] = [
    {
      id: 'e-noprof-single-sheet',
      name: 'single-sheet.xlsx',
      path: 'proj/single-sheet.xlsx',
      kind: 'excel',
      size: 512,
      columnSelections: [{ sheet: 'S1', indices: [0] }],
    },
    {
      id: 'e-noprof-two-sheets',
      name: 'two-sheets.xlsx',
      path: 'proj/two-sheets.xlsx',
      kind: 'excel',
      size: 512,
      columnSelections: [
        { sheet: 'Sheet1', indices: [0] },
        { sheet: 'Sheet2', indices: [1] },
      ],
    },
    {
      id: 'e-noprof-empty-then-named',
      name: 'mixed-sheets.xlsx',
      path: 'proj/mixed-sheets.xlsx',
      kind: 'excel',
      size: 512,
      columnSelections: [
        { sheet: '', indices: [0] },
        { sheet: 'S2', indices: [1] },
      ],
    },
  ];

  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-noprof-sheets',
      data: {
        kind: 'file',
        question: 'proj',
        workspacePath: 'workspace/proj',
        workspacePathStatus: 'matched',
        entries,
        materialPreview: { kind: 'folder', title: 'proj', entries },
      },
    }],
    edges: [],
  })!.nodes[0];

  // 1. Single named sheet without profile: [{ sheet: 'S1', indices: [0] }]
  const tableSingle = tableMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[0] });
  const tableSingleLines = tableSingle.summary.split('\n');
  assert.equal(tableSingleLines.length, 1);
  assert.match(tableSingleLines[0], /工作表：S1/);
  assert.match(tableSingleLines[0], /引用列：第 1 列/);

  const folderSingle = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[0] });
  const folderSingleActiveLine = folderSingle.summary.split('\n').find(line => line.startsWith('当前展开子文件：')) ?? '';
  assert.match(folderSingleActiveLine, /工作表：S1/);
  assert.match(folderSingleActiveLine, /引用列：第 1 列/);
  assert.equal(
    folderSingle.summary.split('\n').filter(line => line.startsWith('已选子文件引用：@workspace/proj/single-sheet.xlsx')).length,
    0,
  );

  // 2. Two named sheets without profile: [{ sheet: 'Sheet1', indices: [0] }, { sheet: 'Sheet2', indices: [1] }]
  const tableTwo = tableMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[1] });
  const tableTwoLines = tableTwo.summary.split('\n');
  assert.equal(tableTwoLines.length, 2);
  assert.match(tableTwoLines[0], /工作表：Sheet1/);
  assert.match(tableTwoLines[0], /引用列：第 1 列/);
  assert.match(tableTwoLines[1], /工作表：Sheet2/);
  assert.match(tableTwoLines[1], /引用列：第 2 列/);

  const folderTwo = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[1] });
  const folderTwoLines = folderTwo.summary.split('\n');
  const folderTwoActive = folderTwoLines.find(line => line.startsWith('当前展开子文件：')) ?? '';
  assert.match(folderTwoActive, /工作表：Sheet1/);
  assert.match(folderTwoActive, /引用列：第 1 列/);
  assert.ok(
    folderTwoLines.some(line => line.startsWith('已选子文件引用：@workspace/proj/two-sheets.xlsx') && /工作表：Sheet2/.test(line) && /引用列：第 2 列/.test(line)),
  );

  // 3. Empty first sheet + named second sheet without profile: [{ sheet: '', indices: [0] }, { sheet: 'S2', indices: [1] }]
  const tableMixed = tableMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[2] });
  const tableMixedLines = tableMixed.summary.split('\n');
  assert.equal(tableMixedLines.length, 2);
  assert.doesNotMatch(tableMixedLines[0], /工作表：/);
  assert.match(tableMixedLines[0], /引用列：第 1 列/);
  assert.match(tableMixedLines[1], /工作表：S2/);
  assert.match(tableMixedLines[1], /引用列：第 2 列/);

  const folderMixed = folderMaterialPlugin.formatReference(folderNode, { workspaceBound: true, activeEntry: entries[2] });
  const folderMixedLines = folderMixed.summary.split('\n');
  const folderMixedActive = folderMixedLines.find(line => line.startsWith('当前展开子文件：')) ?? '';
  assert.doesNotMatch(folderMixedActive, /工作表：/);
  assert.match(folderMixedActive, /引用列：第 1 列/);
  assert.ok(
    folderMixedLines.some(line => line.startsWith('已选子文件引用：@workspace/proj/mixed-sheets.xlsx') && /工作表：S2/.test(line) && /引用列：第 2 列/.test(line)),
  );
});
