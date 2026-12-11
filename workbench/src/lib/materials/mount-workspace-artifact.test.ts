import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useWorkbench } from '../../store.ts';
import { decodeGraph, encodeGraph, type WorkbenchNode } from '../model.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import {
  buildWorkspaceArtifactFileNode,
  mountWorkspaceArtifactCard,
} from './mount-workspace-artifact.ts';
import { buildTestZip } from './ooxml-test-zip.ts';

function makeSourceNode(overrides: Partial<WorkbenchNode> = {}): WorkbenchNode {
  return {
    id: 'lit-node-1',
    position: { x: 120, y: 160 },
    width: 408,
    height: 300,
    data: {
      kind: 'thought',
      question: '/lit-review 玉米低氮',
      response: '已完成文献检索并落盘。',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      record: null,
      validationRecord: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: false,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
    },
    ...overrides,
  };
}

test('buildWorkspaceArtifactFileNode constructs a zero-upload @path file node and round-trips through graph codec', () => {
  const source = makeSourceNode();
  const node = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'markdown', workspace_path: 'reports/lit-review/maize-ln.md', label: '综述报告' },
    { content: '# 玉米低氮文献综述\n\n已核实 12 篇。', size: 128 },
  );

  assert.equal(node.data.kind, 'file');
  assert.equal(node.data.question, 'maize-ln.md');
  assert.deepEqual(node.data.attachmentNames, ['maize-ln.md']);
  assert.equal(node.data.workspacePath, 'reports/lit-review/maize-ln.md');
  assert.equal(node.data.workspacePathStatus, 'matched');
  assert.deepEqual(node.data.workspacePathCandidates, ['reports/lit-review/maize-ln.md']);

  const rf = node.data.researchFile as Record<string, unknown>;
  assert.equal(rf.version, 1);
  assert.equal(rf.kind, 'local-file');
  assert.equal(rf.name, 'maize-ln.md');
  assert.equal(rf.mode, 'reference');
  assert.equal('handleId' in rf, false);

  const preview = node.data.materialPreview as Record<string, unknown>;
  assert.equal(preview.kind, 'markdown');
  assert.equal(preview.title, 'maize-ln.md');
  assert.equal('text' in preview, false, 'ADR-0011: canvas artifact card must store skeleton only, never full body text');
  assert.equal(node.data.sourceOrigin, 'workspace-ref');
  assert.equal(node.data.lineCount, 3);
  assert.deepEqual(node.data.outline?.map(item => item.title), ['玉米低氮文献综述']);
  assert.ok(node.position.y >= source.position.y + 300, 'should be placed adjacent without overlapping source');

  const decoded = decodeGraph({ nodes: [], edges: [] });
  assert.ok(decoded);
  const encoded = encodeGraph({ nodes: [source, node], edges: [] }, decoded);
  const roundTripped = decodeGraph(encoded);
  assert.ok(roundTripped);
  const rtNode = roundTripped.nodes.find(item => item.id === node.id);
  assert.ok(rtNode);
  assert.equal(rtNode.data.workspacePath, 'reports/lit-review/maize-ln.md');
  assert.equal(rtNode.data.workspacePathStatus, 'matched');
  assert.equal((rtNode.data.materialPreview as { text?: string })?.text, undefined);
  assert.equal(rtNode.data.lineCount, 3);
  assert.deepEqual(rtNode.data.outline?.map(item => item.title), ['玉米低氮文献综述']);
});

test('buildWorkspaceArtifactFileNode handles bibtex, csv, svg, and pdf artifacts', () => {
  const source = makeSourceNode();

  const bib = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'bibtex', workspace_path: 'reports/lit-review/refs.bib' },
    '@article{wang2025, title={Maize N}}',
  );
  assert.equal((bib.data.materialPreview as { kind?: string; text?: string })?.kind, 'text');
  assert.equal((bib.data.materialPreview as { text?: string })?.text, undefined);
  assert.equal(bib.data.lineCount, 1);

  const csv = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'table', workspace_path: 'outputs/summary.csv' },
    'gene,log2fc\nZm00001eb0001,1.8\n',
  );
  assert.equal((csv.data.materialPreview as { kind?: string })?.kind, 'table');
  assert.deepEqual((csv.data.materialPreview as { table?: { headers?: string[] } })?.table?.headers, ['gene', 'log2fc']);

  const pdf = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'pdf', workspace_path: 'outputs/fig1.pdf' },
  );
  assert.equal((pdf.data.researchFile as { kind?: string; mode?: string })?.kind, 'local-pdf');
  assert.equal((pdf.data.researchFile as { mode?: string })?.mode, 'reference');
  assert.equal('handleId' in (pdf.data.researchFile as Record<string, unknown>), false);
});

test('buildWorkspaceArtifactFileNode fails closed on traversal, absolute, or empty paths', () => {
  const source = makeSourceNode();
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: '../secret.md' }));
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: '/etc/passwd' }));
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: 'dir\\bad.md' }));
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: '   ' }));
});

test('mountWorkspaceArtifactCard fetches workspace preview, inserts card, and deduplicates repeat clicks', async () => {
  const prevState = useWorkbench.getState();

  try {
    const source = makeSourceNode();
    useWorkbench.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-artifacts',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      nodes: [source],
      edges: [],
    });

    const host = createInMemoryMaterialsHost({
      workspaces: [{
        workspaceId: 'ws-1',
        path: '/tmp/ws-1',
        files: {
          'reports/lit-review/summary.md': '# Summary\nOK',
        },
      }],
    });

    const first = await mountWorkspaceArtifactCard(
      source.id,
      {
        kind: 'markdown',
        workspace_path: 'reports/lit-review/summary.md',
      },
      { host },
    );
    assert.equal(first.alreadyMounted, false);
    assert.equal(host.calls.readWorkspaceBytes, 1);
    assert.equal(host.calls.readWorkspaceText, 0);

    const mounted = useWorkbench.getState().nodes.find(item => item.id === first.nodeId);
    assert.ok(mounted);
    assert.equal(mounted.data.workspacePath, 'reports/lit-review/summary.md');
    assert.equal((mounted.data.materialPreview as { text?: string })?.text, undefined);
    assert.equal(mounted.data.lineCount, 2);
    assert.deepEqual(mounted.data.outline?.map(item => item.title), ['Summary']);

    const second = await mountWorkspaceArtifactCard(
      source.id,
      {
        kind: 'markdown',
        workspace_path: 'reports/lit-review/summary.md',
      },
      { host },
    );
    assert.equal(second.alreadyMounted, true);
    assert.equal(second.nodeId, first.nodeId);
    assert.equal(host.calls.readWorkspaceBytes, 1);
    assert.equal(useWorkbench.getState().nodes.length, 2);
  } finally {
    useWorkbench.setState(prevState, true);
  }
});

test('mountWorkspaceArtifactCard extracts skeletons & encoding via registry for docx, pptx, xlsx, html, gbk csv/md, pdf, and legacy binaries', async () => {
  const prevState = useWorkbench.getState();

  try {
    const docxBuf = await buildTestZip({
      'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>实验方案</w:t></w:r></w:p>
            <w:p><w:r><w:t>Maize low nitrogen summary body</w:t></w:r></w:p>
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
              <p:txBody><a:p><a:r><a:t>汇报首页</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:sld>`,
    });
    const xlsxBuf = await buildTestZip({
      '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
      'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
        + '<row r="1"><c r="A1" t="inlineStr"><is><t>Gene</t></is></c></row>'
        + Array.from({ length: 8 }, (_, idx) => `<row r="${idx + 2}"><c r="A${idx + 2}" t="inlineStr"><is><t>G${idx}</t></is></c></row>`).join('')
        + '</sheetData></worksheet>',
    });

    const gbkCsv = new Uint8Array([
      0xd1, 0xf9, 0xb1, 0xbe, 0x2c, 0xd6, 0xb5, 0x0a, // 样本,值\n
      0x41, 0x2c, 0x31, 0x0a,
    ]);
    const gbkMd = new Uint8Array([
      0x23, 0x20, 0xd7, 0xdb, 0xca, 0xf6, 0x0a, // # 综述\n
      0xd5, 0xfd, 0xce, 0xc4,
    ]);
    const htmlHead = new TextEncoder().encode('<meta charset="gbk"><title>');
    const htmlTitleGbk = new Uint8Array([0xb1, 0xea, 0xcc, 0xe2]); // 标题
    const htmlTail = new TextEncoder().encode('</title><h1>Stats</h1>');
    const gbkHtml = new Uint8Array(htmlHead.length + htmlTitleGbk.length + htmlTail.length);
    gbkHtml.set(htmlHead, 0);
    gbkHtml.set(htmlTitleGbk, htmlHead.length);
    gbkHtml.set(htmlTail, htmlHead.length + htmlTitleGbk.length);

    const source = makeSourceNode();
    useWorkbench.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-artifacts-rich',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      nodes: [source],
      edges: [],
    });

    const host = createInMemoryMaterialsHost({
      workspaces: [{
        workspaceId: 'ws-rich',
        path: '/tmp/ws-rich',
        files: {
          'out/plan.docx': new Uint8Array(docxBuf),
          'out/deck.pptx': new Uint8Array(pptxBuf),
          'out/metrics.xlsx': new Uint8Array(xlsxBuf),
          'out/report.html': gbkHtml,
          'out/gbk.csv': gbkCsv,
          'out/gbk.md': gbkMd,
          'out/paper.pdf': '%PDF-1.4\n1 0 obj << /Type /Pages /Count 5 /Kids [] >> endobj\n',
          'out/legacy.doc': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
          'out/legacy.xls': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
        },
      }],
    });

    const docxMount = await mountWorkspaceArtifactCard(source.id, { kind: 'docx', workspace_path: 'out/plan.docx' }, { host });
    const docxNode = useWorkbench.getState().nodes.find(n => n.id === docxMount.nodeId)!;
    assert.ok(docxNode.data.companionCachePath?.startsWith('.phytory/runtime/source-cache/'));
    assert.equal(docxNode.data.outline?.[0]?.title, '实验方案');
    assert.ok(((docxNode.data.materialPreview as { wordCount?: number })?.wordCount ?? 0) > 0);
    assert.equal((docxNode.data.materialPreview as { text?: string })?.text, undefined);

    const pptxMount = await mountWorkspaceArtifactCard(source.id, { kind: 'pptx', workspace_path: 'out/deck.pptx' }, { host });
    const pptxNode = useWorkbench.getState().nodes.find(n => n.id === pptxMount.nodeId)!;
    assert.ok(pptxNode.data.companionCachePath?.startsWith('.phytory/runtime/source-cache/'));
    assert.equal(pptxNode.data.slideCount, 1);
    assert.equal(pptxNode.data.outline?.[0]?.title, '汇报首页');

    const xlsxMount = await mountWorkspaceArtifactCard(source.id, { kind: 'excel', workspace_path: 'out/metrics.xlsx' }, { host });
    const xlsxNode = useWorkbench.getState().nodes.find(n => n.id === xlsxMount.nodeId)!;
    const xlsxPreview = xlsxNode.data.materialPreview as { kind?: string; profile?: { header: string[]; rows: string[][] }; sheets?: unknown[] };
    assert.equal(xlsxPreview.kind, 'excel');
    assert.deepEqual(xlsxPreview.profile?.header, ['Gene']);
    assert.equal(xlsxPreview.profile?.rows.length, 5);
    assert.equal(xlsxPreview.sheets?.length, 1);

    const htmlMount = await mountWorkspaceArtifactCard(source.id, { kind: 'html', workspace_path: 'out/report.html' }, { host });
    const htmlNode = useWorkbench.getState().nodes.find(n => n.id === htmlMount.nodeId)!;
    assert.equal(htmlNode.data.encoding, 'gbk');
    assert.equal(htmlNode.data.outline?.[0]?.title, '标题');

    const csvMount = await mountWorkspaceArtifactCard(source.id, { kind: 'table', workspace_path: 'out/gbk.csv' }, { host });
    const csvNode = useWorkbench.getState().nodes.find(n => n.id === csvMount.nodeId)!;
    assert.equal(csvNode.data.encoding, 'gbk');
    assert.deepEqual((csvNode.data.materialPreview as { profile?: { header: string[] } })?.profile?.header, ['样本', '值']);

    const mdMount = await mountWorkspaceArtifactCard(source.id, { kind: 'markdown', workspace_path: 'out/gbk.md' }, { host });
    const mdNode = useWorkbench.getState().nodes.find(n => n.id === mdMount.nodeId)!;
    assert.equal(mdNode.data.encoding, 'gbk');
    assert.deepEqual(mdNode.data.outline?.map(o => o.title), ['综述']);

    const pdfMount = await mountWorkspaceArtifactCard(source.id, { kind: 'pdf', workspace_path: 'out/paper.pdf' }, { host });
    const pdfNode = useWorkbench.getState().nodes.find(n => n.id === pdfMount.nodeId)!;
    assert.equal(pdfNode.data.pageCount, 5);

    const legacyDocMount = await mountWorkspaceArtifactCard(source.id, { kind: 'docx', workspace_path: 'out/legacy.doc' }, { host });
    const legacyDocNode = useWorkbench.getState().nodes.find(n => n.id === legacyDocMount.nodeId)!;
    assert.equal((legacyDocNode.data.materialPreview as { legacyFormat?: string })?.legacyFormat, 'doc');

    const legacyXlsMount = await mountWorkspaceArtifactCard(source.id, { kind: 'excel', workspace_path: 'out/legacy.xls' }, { host });
    const legacyXlsNode = useWorkbench.getState().nodes.find(n => n.id === legacyXlsMount.nodeId)!;
    assert.equal((legacyXlsNode.data.materialPreview as { legacyFormat?: string })?.legacyFormat, 'xls');
  } finally {
    useWorkbench.setState(prevState, true);
  }
});
