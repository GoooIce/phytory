import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph } from '../model.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { defaultMaterialRegistry } from './registry.ts';
import {
  applyHydratedSkeletonToNode,
  hydrateNodeSkeletonForSubmission,
  hydrateWorkspaceFileSkeleton,
  needsWorkspaceSkeletonHydration,
} from './skeleton-hydration.ts';
import type { MaterialPlugin } from './types.ts';

test('hydrateWorkspaceFileSkeleton and needsWorkspaceSkeletonHydration handle all 8 skeleton formats, legacy degradation, and binary guards', async () => {
  const docxBuf = await buildTestZip({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>方法设计</w:t></w:r></w:p>
          <w:p><w:r><w:t>Maize low nitrogen trial</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
  });
  const pptxBuf = await buildTestZip({
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
      </p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`,
    'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>第一页</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:sld>`,
  });
  const xlsxBuf = await buildTestZip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Yield" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Plot</t></is></c><c r="B1" t="inlineStr"><is><t>Kg</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>P1</t></is></c><c r="B2"><v>9.5</v></c></row></sheetData></worksheet>',
  });

  const binaryBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02]);
  const gbkCsvBytes = new Uint8Array([
    0xd1, 0xf9, 0xb1, 0xbe, 0x2c, 0xd6, 0xb5, 0x0a, // "样本,值\n"
    0x41, 0x2c, 0x31, 0x0a,
  ]);

  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-hyd',
      files: {
        'docs/plan.docx': new Uint8Array(docxBuf),
        'slides/deck.pptx': new Uint8Array(pptxBuf),
        'data/yield.xlsx': new Uint8Array(xlsxBuf),
        'data/gbk.csv': gbkCsvBytes,
        'docs/notes.md': '# Title\nBody',
        'docs/report.html': '<html><head><title>QC</title></head><body><h1>Stats</h1></body></html>',
        'logs/run.txt': 'line 1\nline 2\nline 3',
        'papers/study.pdf': '%PDF-1.4\n1 0 obj << /Type /Pages /Count 4 /Kids [] >> endobj\n',
        'bad/fake.md': binaryBytes,
        'bad/fake.csv': binaryBytes,
        'legacy/old.doc': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
        'legacy/old.ppt': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
        'legacy/old.xls': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
      },
    }],
  });

  const docxRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'docs/plan.docx', name: 'plan.docx', host });
  assert.ok(docxRes?.companionCachePath?.startsWith('.phytory/runtime/source-cache/'));
  assert.equal(docxRes?.outline?.[0]?.title, '方法设计');

  const pptxRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'slides/deck.pptx', name: 'deck.pptx', host });
  assert.ok(pptxRes?.companionCachePath?.startsWith('.phytory/runtime/source-cache/'));
  assert.equal(pptxRes?.slideCount, 1);

  const xlsxRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'data/yield.xlsx', name: 'yield.xlsx', host });
  assert.deepEqual(xlsxRes?.profile?.header, ['Plot', 'Kg']);
  assert.equal(xlsxRes?.clearedParseError, true);

  const csvRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'data/gbk.csv', name: 'gbk.csv', host });
  assert.equal(csvRes?.encoding, 'gbk');
  assert.equal(csvRes?.encodingResolved, true);
  assert.deepEqual(csvRes?.profile?.header, ['样本', '值']);

  const mdRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'docs/notes.md', name: 'notes.md', host });
  assert.equal(mdRes?.lineCount, 2);
  assert.deepEqual(mdRes?.outline?.map(o => o.title), ['Title']);

  const htmlRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'docs/report.html', name: 'report.html', host });
  assert.ok((htmlRes?.outline?.length ?? 0) >= 1);

  const txtRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'logs/run.txt', name: 'run.txt', host });
  assert.equal(txtRes?.lineCount, 3);

  const pdfRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'papers/study.pdf', name: 'study.pdf', host });
  assert.equal(pdfRes?.pageCount, 4);

  const binMdRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'bad/fake.md', name: 'fake.md', host });
  assert.equal(binMdRes?.lineCount, undefined);
  assert.equal(binMdRes?.encodingResolved, undefined);

  const binCsvRes = await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'bad/fake.csv', name: 'fake.csv', host });
  assert.ok(binCsvRes?.parseError);

  assert.equal(await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'legacy/old.doc', name: 'old.doc', host }), null);
  assert.equal(await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'legacy/old.ppt', name: 'old.ppt', host }), null);
  assert.equal(await hydrateWorkspaceFileSkeleton({ workspaceId: 'ws-hyd', workspacePath: 'legacy/old.xls', name: 'old.xls', host }), null);

  // Stale parseError clearing via applyHydratedSkeletonToNode
  const staleNode = decodeGraph({
    nodes: [{
      id: 'n-csv-stale',
      data: {
        kind: 'file',
        question: 'gbk.csv',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'data/gbk.csv',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'table', title: 'gbk.csv', parseError: 'old error' },
      },
    }],
    edges: [],
  })!.nodes[0];
  assert.equal(needsWorkspaceSkeletonHydration(staleNode), false);
  const patched = applyHydratedSkeletonToNode(staleNode, csvRes!);
  assert.equal((patched.data.materialPreview as { parseError?: string })?.parseError, undefined);

  // Hydrate PDF node through hydrateNodeSkeletonForSubmission
  const pdfNode = decodeGraph({
    nodes: [{
      id: 'n-pdf',
      data: {
        kind: 'file',
        question: 'study.pdf',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'papers/study.pdf',
        workspacePathStatus: 'matched',
        researchFile: { version: 1, kind: 'local-pdf', name: 'study.pdf', mode: 'reference' },
      },
    }],
    edges: [],
  })!.nodes[0];
  assert.equal(needsWorkspaceSkeletonHydration(pdfNode), true);
  const hydratedPdf = await hydrateNodeSkeletonForSubmission(pdfNode, 'ws-hyd', { host });
  assert.equal(hydratedPdf.data.pageCount, 4);
  assert.equal(needsWorkspaceSkeletonHydration(hydratedPdf), false);
});

test('hydrateWorkspaceFileSkeleton and needsWorkspaceSkeletonHydration delegate through defaultMaterialRegistry', async () => {
  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-reg-hyd',
      files: { 'custom/sample.customhyd': 'hello\nworld' },
    }],
  });

  const customPlugin: MaterialPlugin = {
    id: 'custom-hyd-plugin',
    kind: 'text',
    priority: 950,
    label: 'CustomHyd',
    match: c => c.name.endsWith('.customhyd'),
    getSkeletonReadSpec: () => ({ supportsSkeleton: true, maxBytes: 1024 }),
    isSkeletonComplete: n => typeof n.data.lineCount === 'number',
    extractSummary: async source => ({
      kind: 'text',
      title: source.fileName ?? 'sample.customhyd',
      size: source.size ?? source.bytes?.byteLength ?? 0,
      lineCount: 42,
      encodingResolved: true,
    }),
    formatReference: () => ({
      mention: '@custom/sample.customhyd',
      summary: '[custom]',
      isDirectory: false,
      resolvedPath: 'custom/sample.customhyd',
      status: 'matched',
    }),
  };

  defaultMaterialRegistry.register(customPlugin);
  try {
    const customNode = decodeGraph({
      nodes: [{
        id: 'n-custom',
        data: {
          kind: 'file',
          question: 'sample.customhyd',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'custom/sample.customhyd',
          workspacePathStatus: 'matched',
        },
      }],
      edges: [],
    })!.nodes[0];
    assert.equal(needsWorkspaceSkeletonHydration(customNode), true);
    const hydrated = await hydrateNodeSkeletonForSubmission(customNode, 'ws-reg-hyd', { host });
    assert.equal(hydrated.data.lineCount, 42);
    assert.equal(needsWorkspaceSkeletonHydration(hydrated), false);
  } finally {
    defaultMaterialRegistry.register({ ...customPlugin, priority: -999, match: () => false });
  }
});
