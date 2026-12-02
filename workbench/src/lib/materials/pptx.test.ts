import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph } from '../model.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { OoxmlZipError } from './ooxml-zip.ts';
import {
  formatPageRangesCompact,
  isPageInRanges,
  parsePageRangesInput,
  togglePageInRanges,
} from './page-ranges.ts';
import {
  parsePptx,
  renderPptxToMarkdown,
} from './pptx-parser.ts';
import { isLegacyPptFile, isPptxFile, pptxMaterialPlugin } from './plugins/pptx.ts';

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

async function buildSamplePptx(): Promise<ArrayBuffer> {
  return buildTestZip({
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rId2"/>
          <p:sldId id="257" r:id="rId1"/>
        </p:sldIdLst>
      </p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`,
    'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld>
          <p:spTree>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>实验进展汇报</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="3" name="Sub"/><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>2026 年度阶段总结</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="4" name="Num"/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody>
            </p:sp>
          </p:spTree>
        </p:cSld>
      </p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`,
    'ppt/notesSlides/notesSlide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld>
          <p:spTree>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>开场强调样本批次控制与盲测方案。</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="3" name="SlideNum"/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody>
            </p:sp>
          </p:spTree>
        </p:cSld>
      </p:notes>`,
    'ppt/slides/slide2.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld>
          <p:spTree>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
              <p:txBody><a:p><a:r><a:t>核心指标对比</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
              <p:txBody>
                <a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>处理组响应提升 28%</a:t></a:r></a:p>
                <a:p><a:pPr lvl="1"><a:buChar char="–"/></a:pPr><a:r><a:t>p &lt; 0.01，n = 36</a:t></a:r></a:p>
              </p:txBody>
            </p:sp>
            <p:graphicFrame>
              <a:graphic>
                <a:graphicData>
                  <a:tbl>
                    <a:tr>
                      <a:tc><a:txBody><a:p><a:r><a:t>条件</a:t></a:r></a:p></a:txBody></a:tc>
                      <a:tc><a:txBody><a:p><a:r><a:t>均值</a:t></a:r></a:p></a:txBody></a:tc>
                    </a:tr>
                    <a:tr>
                      <a:tc><a:txBody><a:p><a:r><a:t>低氮</a:t></a:r></a:p></a:txBody></a:tc>
                      <a:tc><a:txBody><a:p><a:r><a:t>1.42</a:t></a:r></a:p></a:txBody></a:tc>
                    </a:tr>
                  </a:tbl>
                </a:graphicData>
              </a:graphic>
            </p:graphicFrame>
            <p:pic>
              <p:nvPicPr><p:cNvPr id="5" name="Chart 1" descr="柱状对比图"/></p:nvPicPr>
              <p:blipFill><a:blip r:embed="rIdPic1"/></p:blipFill>
            </p:pic>
          </p:spTree>
        </p:cSld>
      </p:sld>`,
    'ppt/slides/_rels/slide2.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rIdPic1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/chart1.png"/>
      </Relationships>`,
    'ppt/media/chart1.png': TINY_PNG,
  });
}

test('parsePptx respects presentation.xml slide order, extracts titles, body, tables, images, speaker notes, and renders Markdown', async () => {
  const buf = await buildSamplePptx();
  const deck = await parsePptx(buf);

  assert.equal(deck.slideCount, 2);
  assert.equal(deck.slides[0].slideNumber, 1);
  assert.equal(deck.slides[0].title, '实验进展汇报');
  assert.equal(deck.slides[0].subtitle, '2026 年度阶段总结');
  assert.equal(deck.slides[0].notes, '开场强调样本批次控制与盲测方案。');
  assert.equal(deck.notesCount, 1);

  assert.equal(deck.slides[1].slideNumber, 2);
  assert.equal(deck.slides[1].title, '核心指标对比');
  assert.equal(deck.slides[1].body.length, 2);
  assert.equal(deck.slides[1].body[1].text, 'p < 0.01，n = 36');
  assert.equal(deck.slides[1].body[1].level, 1);
  assert.equal(deck.slides[1].tables.length, 1);
  assert.deepEqual(deck.slides[1].tables[0].rows[1], ['低氮', '1.42']);
  assert.equal(deck.slides[1].images.length, 1);
  assert.equal(deck.slides[1].images[0].alt, '柱状对比图');

  assert.equal(deck.outline.length, 2);
  assert.equal(deck.outline[0].slide, 1);
  assert.equal(deck.outline[1].title, '核心指标对比');

  const md = renderPptxToMarkdown(deck, 'talk.pptx');
  assert.match(md, /## Slide 1: 实验进展汇报/);
  assert.match(md, /演讲者备注/);
  assert.match(md, /开场强调样本批次控制与盲测方案/);
  assert.match(md, /## Slide 2: 核心指标对比/);
  assert.match(md, /\| 条件 \| 均值 \|/);
  assert.match(md, /\[内嵌图片：柱状对比图\]/);
});

test('page range helpers parse, toggle, coalesce, and format slide ranges accurately (including spaced hyphen "1 - 3")', () => {
  const parsed = parsePageRangesInput('1 - 3, 5、7-8, 2-4', 10);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.ranges, [{ start: 1, end: 5 }, { start: 7, end: 8 }]);
    assert.equal(formatPageRangesCompact(parsed.ranges), '1–5、7–8');
    assert.equal(isPageInRanges(3, parsed.ranges), true);
    assert.equal(isPageInRanges(6, parsed.ranges), false);

    const toggledOff = togglePageInRanges(3, parsed.ranges, 10);
    assert.deepEqual(toggledOff, [{ start: 1, end: 2 }, { start: 4, end: 5 }, { start: 7, end: 8 }]);

    const toggledOn = togglePageInRanges(6, toggledOff, 10);
    assert.deepEqual(toggledOn, [{ start: 1, end: 2 }, { start: 4, end: 8 }]);
  }

  const invalid = parsePageRangesInput('1-99', 10);
  assert.equal(invalid.ok, false);
});

test('pptxMaterialPlugin extracts skeleton, formats selected slide ranges and companion cache, and degrades legacy .ppt honestly', async () => {
  assert.equal(isPptxFile('talk.pptx'), true);
  assert.equal(isPptxFile('talk.ppt'), false);
  assert.equal(isLegacyPptFile('talk.ppt'), true);
  assert.equal(isLegacyPptFile('talk.pptx'), false);

  const buf = await buildSamplePptx();
  const pptxFile = new File([buf], 'talk.pptx', {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  const summary = await pptxMaterialPlugin.extractSummary({ file: pptxFile });
  assert.equal(summary.kind, 'pptx');
  assert.equal(summary.text, undefined, 'skeleton must not embed full slide body text');
  assert.equal(summary.slideCount, 2);
  assert.equal(summary.outline?.length, 2);

  const pptxNode = decodeGraph({
    nodes: [{
      id: 'pptx-1',
      data: {
        kind: 'file',
        question: 'talk.pptx',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'slides/talk.pptx',
        workspacePathStatus: 'matched',
        slideCount: 2,
        outline: summary.outline,
        structuralRange: { pageRanges: [{ start: 2, end: 2 }] },
        companionCachePath: '.phytory/runtime/source-cache/' + 'b'.repeat(64) + '.md',
        materialPreview: {
          kind: 'pptx',
          title: 'talk.pptx',
          size: pptxFile.size,
          slideCount: 2,
          outline: summary.outline,
          companionCachePath: '.phytory/runtime/source-cache/' + 'b'.repeat(64) + '.md',
        },
      },
    }],
    edges: [],
  })!.nodes[0];

  const ref = pptxMaterialPlugin.formatReference(pptxNode, { workspaceBound: true });
  assert.equal(ref.mention, '@slides/talk.pptx');
  assert.match(ref.summary, /共 2 页幻灯片/);
  assert.match(ref.summary, /已选幻灯片：第 2 页/);
  assert.match(ref.summary, /核心指标对比/);
  assert.match(ref.summary, /\.phytory\/runtime\/source-cache\/b{64}\.md/);

  // Legacy .ppt binary
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  const legacyFile = new File([ole2], 'old.ppt', { type: 'application/vnd.ms-powerpoint' });
  const legacySummary = await pptxMaterialPlugin.extractSummary({ file: legacyFile });
  assert.equal(legacySummary.kind, 'pptx');
  assert.equal(legacySummary.legacyFormat, 'ppt');

  const legacyNode = decodeGraph({
    nodes: [{
      id: 'ppt-legacy',
      data: {
        kind: 'file',
        question: 'old.ppt',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'archive/old.ppt',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'pptx', title: 'old.ppt', size: 2048, legacyFormat: 'ppt' },
      },
    }],
    edges: [],
  })!.nodes[0];
  const legacyRef = pptxMaterialPlugin.formatReference(legacyNode, { workspaceBound: true });
  assert.equal(legacyRef.mention, '@archive/old.ppt');
  assert.match(legacyRef.summary, /旧版二进制格式，无内置可读文本缓存/);

  // Encrypted PPTX rejected cleanly
  const encZip = await buildTestZip({ EncryptedPackage: 'secret' }, { method: 0 });
  await assert.rejects(parsePptx(encZip), (err: unknown) => err instanceof OoxmlZipError && err.code === 'encrypted');
});
