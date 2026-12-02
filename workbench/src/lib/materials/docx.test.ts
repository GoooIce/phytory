import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph } from '../model.ts';
import { parseDocx, renderDocxToMarkdown } from './docx-parser.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { OoxmlZipError } from './ooxml-zip.ts';
import { docxMaterialPlugin, isDocxFile, isLegacyDocFile } from './plugins/docx.ts';

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

async function buildSampleDocx(): Promise<ArrayBuffer> {
  return buildTestZip({
    'word/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="Heading1">
          <w:name w:val="heading 1"/>
          <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
        </w:style>
        <w:style w:type="paragraph" w:styleId="2">
          <w:name w:val="heading 2"/>
        </w:style>
      </w:styles>`,
    'word/numbering.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="1">
          <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
          <w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl>
        </w:abstractNum>
        <w:abstractNum w:abstractNumId="2">
          <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
        <w:num w:numId="20"><w:abstractNumId w:val="2"/></w:num>
      </w:numbering>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/figure1.png"/>
        <Relationship Id="rIdExtImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://evil.example/track.png" TargetMode="External"/>
      </Relationships>`,
    'word/media/figure1.png': TINY_PNG,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document
        xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
            <w:r><w:t>研究背景与目标</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:t>本文对比 </w:t></w:r>
            <w:r><w:rPr><w:b/></w:rPr><w:t>WT</w:t></w:r>
            <w:r><w:t> 与突变体表型。</w:t></w:r>
            <w:del><w:r><w:t>已删除草稿</w:t></w:r></w:del>
          </w:p>
          <w:p>
            <w:pPr><w:pStyle w:val="2"/></w:pPr>
            <w:r><w:t>实验步骤</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="20"/></w:numPr></w:pPr>
            <w:r><w:t>配制低氮培养基</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="20"/></w:numPr></w:pPr>
            <w:r><w:t>采集第 14 天根系图像</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
            <w:r><w:t>重复三组生物样本</w:t></w:r>
          </w:p>
          <w:tbl>
            <w:tr>
              <w:trPr><w:tblHeader/></w:trPr>
              <w:tc><w:p><w:r><w:t>组别</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>侧根数</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>WT</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>12.4</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
          <w:p>
            <w:r>
              <w:drawing>
                <wp:inline>
                  <wp:docPr id="1" name="Figure 1" descr="根系显微图"/>
                  <a:blip r:embed="rIdImg1"/>
                </wp:inline>
              </w:drawing>
            </w:r>
            <w:r>
              <w:drawing>
                <wp:inline>
                  <wp:docPr id="2" name="Tracker" descr="外链追踪图"/>
                  <a:blip r:link="rIdExtImg"/>
                </wp:inline>
              </w:drawing>
            </w:r>
          </w:p>
        </w:body>
      </w:document>`,
  });
}

test('parseDocx extracts headings outline, paragraphs, ordered/unordered lists, tables, embedded images (skipping external URLs), and renders Markdown', async () => {
  const buf = await buildSampleDocx();
  const parsed = await parseDocx(buf);

  assert.equal(parsed.outline.length, 2);
  assert.equal(parsed.outline[0].title, '研究背景与目标');
  assert.equal(parsed.outline[0].level, 1);
  assert.equal(parsed.outline[1].title, '实验步骤');
  assert.equal(parsed.outline[1].level, 2);

  assert.equal(parsed.tableCount, 1);
  assert.equal(parsed.imageCount, 1, 'only local embedded raster image is extracted, external link skipped');
  assert.equal(parsed.images[0].mimeType, 'image/png');
  assert.equal(parsed.images[0].alt, '根系显微图');
  assert.ok(parsed.wordCount >= 20);

  const paraBlock = parsed.blocks.find((b) => b.type === 'paragraph' && b.text.includes('WT'));
  assert.ok(paraBlock && paraBlock.type === 'paragraph');
  assert.equal(paraBlock.text.includes('已删除草稿'), false, 'tracked deletions w:del must be ignored');
  assert.equal(paraBlock.headingText, '研究背景与目标');

  const orderedList = parsed.blocks.find((b) => b.type === 'list' && b.ordered);
  assert.ok(orderedList && orderedList.type === 'list');
  assert.equal(orderedList.items.length, 2);
  assert.equal(orderedList.items[0].text, '配制低氮培养基');

  const unorderedList = parsed.blocks.find((b) => b.type === 'list' && !b.ordered);
  assert.ok(unorderedList && unorderedList.type === 'list');
  assert.equal(unorderedList.items.length, 1);

  const md = renderDocxToMarkdown(parsed, 'report.docx');
  assert.match(md, /^# 研究背景与目标/m);
  assert.match(md, /^## 实验步骤/m);
  assert.match(md, /^1\. 配制低氮培养基/m);
  assert.match(md, /^- 重复三组生物样本/m);
  assert.match(md, /\| 组别 \| 侧根数 \|/);
  assert.match(md, /\[内嵌图片：根系显微图\]/);
  assert.equal(md.includes('https://evil.example'), false);
});

test('parseDocx rejects encrypted and malformed archives cleanly', async () => {
  const encZip = await buildTestZip({ EncryptedPackage: 'secret' }, { method: 0 });
  await assert.rejects(parseDocx(encZip), (err: unknown) => err instanceof OoxmlZipError && err.code === 'encrypted');

  const missingDoc = await buildTestZip({ 'docProps/core.xml': '<coreProperties/>' }, { method: 0 });
  await assert.rejects(parseDocx(missingDoc), /word\/document\.xml/);
});

test('docxMaterialPlugin extracts zero-body skeleton for .docx, degrades legacy .doc honestly, and formats @path references', async () => {
  assert.equal(isDocxFile('paper.docx'), true);
  assert.equal(isDocxFile('paper.doc'), false);
  assert.equal(isLegacyDocFile('paper.doc'), true);
  assert.equal(isLegacyDocFile('paper.docx'), false);

  const buf = await buildSampleDocx();
  const docxFile = new File([buf], 'paper.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  const summary = await docxMaterialPlugin.extractSummary({ file: docxFile });
  assert.equal(summary.kind, 'docx');
  assert.equal(summary.text, undefined, 'skeleton summary must never embed document body text');
  assert.equal(summary.outline?.length, 2);
  assert.equal(summary.tableCount, 1);
  assert.ok((summary.wordCount ?? 0) >= 20);

  const docxNode = decodeGraph({
    nodes: [{
      id: 'docx-1',
      data: {
        kind: 'file',
        question: 'paper.docx',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'docs/paper.docx',
        workspacePathStatus: 'matched',
        outline: summary.outline,
        companionCachePath: '.phytory/runtime/source-cache/' + 'a'.repeat(64) + '.md',
        materialPreview: {
          kind: 'docx',
          title: 'paper.docx',
          size: docxFile.size,
          outline: summary.outline,
          wordCount: summary.wordCount,
          tableCount: summary.tableCount,
          companionCachePath: '.phytory/runtime/source-cache/' + 'a'.repeat(64) + '.md',
        },
      },
    }],
    edges: [],
  })!.nodes[0];

  const docxRef = docxMaterialPlugin.formatReference(docxNode, { workspaceBound: true });
  assert.equal(docxRef.mention, '@docs/paper.docx');
  assert.match(docxRef.summary, /Word 文档 paper\.docx/);
  assert.match(docxRef.summary, /研究背景与目标/);
  assert.match(docxRef.summary, /1 张表格/);
  assert.match(docxRef.summary, /\.phytory\/runtime\/source-cache\/a{64}\.md/);

  // Legacy .doc binary
  const ole2Bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  const docFile = new File([ole2Bytes], 'legacy.doc', { type: 'application/msword' });
  const legacySummary = await docxMaterialPlugin.extractSummary({ file: docFile });
  assert.equal(legacySummary.kind, 'docx');
  assert.equal(legacySummary.legacyFormat, 'doc');

  const legacyNode = decodeGraph({
    nodes: [{
      id: 'doc-legacy',
      data: {
        kind: 'file',
        question: 'legacy.doc',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'archive/legacy.doc',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'docx', title: 'legacy.doc', size: 1024, legacyFormat: 'doc' },
      },
    }],
    edges: [],
  })!.nodes[0];
  const legacyRef = docxMaterialPlugin.formatReference(legacyNode, { workspaceBound: true });
  assert.equal(legacyRef.mention, '@archive/legacy.doc');
  assert.match(legacyRef.summary, /旧版二进制格式，无内置可读文本缓存/);
});
