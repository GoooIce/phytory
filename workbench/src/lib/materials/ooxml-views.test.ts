import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyImportedFile } from '../canvas-material-import.ts';
import { decodeGraph } from '../model.ts';
import { prepareResearchSubmission } from '../structured-research/index.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { parseDocx } from './docx-parser.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { parsePptx } from './pptx-parser.ts';
import { createDefaultMaterialPluginRegistry } from './registry.ts';

const MATERIALS_DIR = dirname(fileURLToPath(import.meta.url));
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

test('default registry and classifyImportedFile route .docx/.doc/.pptx/.ppt and prepareResearchSubmission emits zero-upload @path summaries', async () => {
  const registry = createDefaultMaterialPluginRegistry();
  assert.equal(registry.resolve({ name: 'draft.docx' }).id, 'docx');
  assert.equal(registry.resolve({ name: 'legacy.doc' }).id, 'docx');
  assert.equal(registry.resolve({ name: 'deck.pptx' }).id, 'pptx');
  assert.equal(registry.resolve({ name: 'old.ppt' }).id, 'pptx');

  assert.equal(classifyImportedFile('draft.docx'), 'docx');
  assert.equal(classifyImportedFile('legacy.doc'), 'docx');
  assert.equal(classifyImportedFile('deck.pptx'), 'pptx');
  assert.equal(classifyImportedFile('old.ppt'), 'pptx');

  const cacheDoc = `.phytory/runtime/source-cache/${'c'.repeat(64)}.md`;
  const cachePpt = `.phytory/runtime/source-cache/${'d'.repeat(64)}.md`;

  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-docx',
        data: {
          kind: 'file',
          question: 'draft.docx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/draft.docx',
          workspacePathStatus: 'matched',
          outline: [{ id: 'h-1', title: '研究方法', level: 1 }],
          companionCachePath: cacheDoc,
          materialPreview: {
            kind: 'docx',
            title: 'draft.docx',
            size: 16384,
            wordCount: 1200,
            tableCount: 2,
            outline: [{ id: 'h-1', title: '研究方法', level: 1 }],
            companionCachePath: cacheDoc,
          },
        },
      },
      {
        id: 'n-pptx',
        data: {
          kind: 'file',
          question: 'deck.pptx',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'slides/deck.pptx',
          workspacePathStatus: 'matched',
          slideCount: 10,
          outline: [
            { id: 'slide-1', title: '封面', level: 1, slide: 1 },
            { id: 'slide-2', title: '核心结果', level: 1, slide: 2 },
          ],
          structuralRange: { pageRanges: [{ start: 2, end: 4 }] },
          companionCachePath: cachePpt,
          materialPreview: {
            kind: 'pptx',
            title: 'deck.pptx',
            size: 32768,
            slideCount: 10,
            companionCachePath: cachePpt,
          },
        },
      },
      {
        id: 'n-doc-old',
        data: {
          kind: 'file',
          question: 'legacy.doc',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'archive/legacy.doc',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'docx', title: 'legacy.doc', size: 4096, legacyFormat: 'doc' },
        },
      },
      {
        id: 'n-ppt-old',
        data: {
          kind: 'file',
          question: 'old.ppt',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'archive/old.ppt',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'pptx', title: 'old.ppt', size: 8192, legacyFormat: 'ppt' },
        },
      },
    ],
    edges: [],
  })!;

  const prepared = await prepareResearchSubmission(
    '请汇总这些 Office 资料',
    graph.nodes,
    ['n-docx', 'n-pptx', 'n-doc-old', 'n-ppt-old'],
  );
  assert.deepEqual(prepared.attachments, []);
  assert.match(prepared.text, /@docs\/draft\.docx/);
  assert.match(prepared.text, /研究方法/);
  assert.match(prepared.text, /约 1200 字/);
  assert.match(prepared.text, /2 张表格/);
  assert.match(prepared.text, new RegExp(cacheDoc.replaceAll('.', '\\.')));

  assert.match(prepared.text, /@slides\/deck\.pptx/);
  assert.match(prepared.text, /共 10 页幻灯片/);
  assert.match(prepared.text, /已选幻灯片：第 2–4 页/);
  assert.match(prepared.text, new RegExp(cachePpt.replaceAll('.', '\\.')));

  assert.match(prepared.text, /@archive\/legacy\.doc/);
  assert.match(prepared.text, /@archive\/old\.ppt/);
  assert.match(prepared.text, /旧版二进制格式，无内置可读文本缓存/);
});

test('SSR UI contracts: DocxPreviewView, PptxPreviewView, legacy .doc/.ppt degradation, and light card badges', async () => {
  const docxBuf = await buildTestZip({
    'word/_rels/document.xml.rels': `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fig.png"/></Relationships>`,
    'word/media/fig.png': TINY_PNG,
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <w:body>
        <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>引言</w:t></w:r></w:p>
        <w:p><w:r><w:t>这是需要回跳高亮的关键段落。</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>数值</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>RMSE</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>0.12</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
        <w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" descr="实验示意图"/><a:blip r:embed="rId1"/></wp:inline></w:drawing></w:r></w:p>
      </w:body></w:document>`,
  });
  const parsedDocx = await parseDocx(docxBuf);

  const pptxBuf = await buildTestZip({
    'ppt/presentation.xml': `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>模型架构</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>三层残差编码器</a:t></a:r></a:p></p:txBody></p:sp>
        <p:pic><p:nvPicPr><p:cNvPr id="4" descr="架构框图"/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill></p:pic>
      </p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': `<Relationships>
      <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/arch.png"/>
      <Relationship Id="rIdN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
    </Relationships>`,
    'ppt/media/arch.png': TINY_PNG,
    'ppt/notesSlides/notesSlide1.xml': `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>备注：此处展示消融前后参数量变化。</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:notes>`,
  });
  const parsedPptx = await parsePptx(pptxBuf);

  const harness = await loadTsxHarness({
    resolveDir: MATERIALS_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../../store.ts';
      import { ContentNodeCard } from '../../canvas/nodes/ContentNodeCard.tsx';
      import { DocxDocumentBody, DocxPreviewView } from '../../canvas/materials/DocxPreviewView.tsx';
      import { PptxDeckBody, PptxPreviewView } from '../../canvas/materials/PptxPreviewView.tsx';

      export function renderOoxmlViews(doc: any, deck: any) {
        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-ooxml-ssr',
          readOnly: false,
          recordPresentation: false,
        });

        const htmlDocx = renderToString(React.createElement(DocxDocumentBody, {
          doc,
          imageUrlMap: new Map([[doc.images[0].id, 'blob:mock-docx-img']]),
          highlightAnchor: { blockIndex: 1, headingId: doc.outline[0].id, headingText: '引言' },
          companionCachePath: '.phytory/runtime/source-cache/abc.md',
          selectionCapture: null,
          onJumpHeading: () => {},
        }));

        const htmlLegacyDoc = renderToString(React.createElement(DocxPreviewView, {
          nodeId: 'legacy-doc',
          node: {
            id: 'legacy-doc',
            position: { x: 0, y: 0 },
            data: {
              kind: 'file',
              question: 'old.doc',
              attachmentNames: ['old.doc'],
              sourceOrigin: 'workspace-ref',
              workspacePath: 'archive/old.doc',
              workspacePathStatus: 'matched',
              materialPreview: { kind: 'docx', title: 'old.doc', size: 2048, legacyFormat: 'doc' },
            },
          } as any,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-ooxml-ssr',
          workspaceId: 'ws-1',
          readerContext: {
            readerMode: 'drawer',
            workspaceId: 'ws-1',
            onUpdateReaderMemory: () => {},
            onRefreshMetadata: () => {},
            onOpenSystemApp: async () => {},
          },
        }));

        const htmlPptx = renderToString(React.createElement(PptxDeckBody, {
          deck,
          imageUrlMap: new Map([[deck.slides[0].images[0].id, 'blob:mock-pptx-img']]),
          highlightAnchor: { slideNumber: 1, sectionTitle: '模型架构' },
          pageRanges: [{ start: 1, end: 1 }],
          rangeDraft: '1',
          rangeError: null,
          readOnly: false,
          canSelectRange: true,
          companionCachePath: '.phytory/runtime/source-cache/def.md',
          selectionCapture: null,
          onChangeRangeDraft: () => {},
          onApplyRangeDraft: () => {},
          onClearRanges: () => {},
          onToggleSlideRange: () => {},
          onJumpSlide: () => {},
        }));

        const htmlLegacyPpt = renderToString(React.createElement(PptxPreviewView, {
          nodeId: 'legacy-ppt',
          node: {
            id: 'legacy-ppt',
            position: { x: 0, y: 0 },
            data: {
              kind: 'file',
              question: 'old.ppt',
              attachmentNames: ['old.ppt'],
              sourceOrigin: 'workspace-ref',
              workspacePath: 'archive/old.ppt',
              workspacePathStatus: 'matched',
              materialPreview: { kind: 'pptx', title: 'old.ppt', size: 4096, legacyFormat: 'ppt' },
            },
          } as any,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-ooxml-ssr',
          workspaceId: 'ws-1',
          readerContext: {
            readerMode: 'drawer',
            workspaceId: 'ws-1',
            onUpdateReaderMemory: () => {},
            onRefreshMetadata: () => {},
            onOpenSystemApp: async () => {},
          },
        }));

        const htmlPptCard = renderToString(React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(ContentNodeCard, {
            id: 'ppt-card',
            data: {
              kind: 'file',
              question: 'talk.pptx',
              attachmentNames: ['talk.pptx'],
              sourceOrigin: 'workspace-ref',
              workspacePath: 'slides/talk.pptx',
              workspacePathStatus: 'matched',
              slideCount: 6,
              structuralRange: { pageRanges: [{ start: 2, end: 4 }] },
              materialPreview: { kind: 'pptx', title: 'talk.pptx', size: 12000, slideCount: 6 },
            } as any,
            selected: false,
          }),
        ));

        return { htmlDocx, htmlLegacyDoc, htmlPptx, htmlLegacyPpt, htmlPptCard };
      }
    `,
  });

  try {
    const renderOoxmlViews = harness.exports.renderOoxmlViews as (doc: unknown, deck: unknown) => Record<string, string>;
    const out = renderOoxmlViews(parsedDocx, parsedPptx);

    // DOCX structured rendering + outline + table + image + jump-back highlight
    assert.match(out.htmlDocx, /data-docx-outline/);
    assert.match(out.htmlDocx, /引言/);
    assert.match(out.htmlDocx, /这是需要回跳高亮的关键段落/);
    assert.match(out.htmlDocx, /data-source-highlight-match="true"/);
    assert.match(out.htmlDocx, /RMSE/);
    assert.match(out.htmlDocx, /blob:mock-docx-img/);
    assert.match(out.htmlDocx, /实验示意图/);

    // Legacy .doc honest degradation
    assert.match(out.htmlLegacyDoc, /data-source-degradation="legacy-binary"/);
    assert.match(out.htmlLegacyDoc, /旧版二进制 \.doc/);
    assert.match(out.htmlLegacyDoc, /用系统默认应用打开/);

    // PPTX slide cards + outline + speaker notes + range selector + image + highlight
    assert.match(out.htmlPptx, /data-pptx-outline/);
    assert.match(out.htmlPptx, /data-slide-number="1"/);
    assert.match(out.htmlPptx, /模型架构/);
    assert.match(out.htmlPptx, /三层残差编码器/);
    assert.match(out.htmlPptx, /演讲者备注/);
    assert.match(out.htmlPptx, /消融前后参数量变化/);
    assert.match(out.htmlPptx, /blob:mock-pptx-img/);
    assert.match(out.htmlPptx, /data-pptx-slide-checkbox="1"/);
    assert.match(out.htmlPptx, /data-source-highlight-match="true"/);

    // Legacy .ppt honest degradation
    assert.match(out.htmlLegacyPpt, /data-source-degradation="legacy-binary"/);
    assert.match(out.htmlLegacyPpt, /旧版二进制 \.ppt/);
    assert.match(out.htmlLegacyPpt, /用系统默认应用打开/);

    // Light summary card displays PPT badge, slideCount, and selected slide range
    assert.match(out.htmlPptCard, /PPT/);
    assert.match(out.htmlPptCard, /共 6 页幻灯片/);
    assert.match(out.htmlPptCard, /页范围：第 2–4 页/);
  } finally {
    await harness.dispose();
  }
});
