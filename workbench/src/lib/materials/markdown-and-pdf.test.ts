import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { useWorkbench } from '../../store.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import { excerptPdfImage, excerptPdfText } from '../research-excerpt.ts';
import { markdownMaterialPlugin } from './plugins/markdown.ts';
import { textMaterialPlugin } from './plugins/text.ts';
import { defaultMaterialRegistry } from './registry.ts';
import { parseSafeMarkdown, parseSafeMath, sanitizeMarkdownHref } from './safe-markdown.ts';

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
              get: () => ({ result: undefined, onsuccess: null }),
              put: (_v: unknown, k: IDBValidKey) => {
                const r = { result: k, onsuccess: null as (() => void) | null };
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
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-md-pdf',
    projectName: 'MD/PDF 测试',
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

test('sanitizeMarkdownHref allows safe schemes and rejects XSS / obfuscated schemes', () => {
  assert.equal(sanitizeMarkdownHref('https://example.org/a?x=1'), 'https://example.org/a?x=1');
  assert.equal(sanitizeMarkdownHref('http://localhost:3082/#top'), 'http://localhost:3082/#top');
  assert.equal(sanitizeMarkdownHref('mailto:research@example.org'), 'mailto:research@example.org');
  assert.equal(sanitizeMarkdownHref('#section-1'), '#section-1');

  assert.equal(sanitizeMarkdownHref('javascript:alert(1)'), null);
  assert.equal(sanitizeMarkdownHref('java\tscript:alert(1)'), null);
  assert.equal(sanitizeMarkdownHref('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeMarkdownHref('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeMarkdownHref('//evil.example/payload'), null);
});

test('parseSafeMarkdown parses headings, lists, code blocks, blockquotes, tables, and escapes raw HTML', () => {
  const md = [
    '# 主标题',
    '',
    '包含 **加粗**、*斜体*、~~删除~~、`code`、[安全](https://example.org) 与 [危险](javascript:alert(1)) 以及 ![实验图](plot.png)。',
    '',
    '> 引用文本 <script>alert(1)</script>',
    '',
    '- 列表项 1',
    '- 列表项 2',
    '',
    '3. 有序项',
    '',
    '```ts',
    'const x = "<img onerror=alert(1)>";',
    '```',
    '',
    '| 样本 | 根长 |',
    '| :--- | ---: |',
    '| A1 | 12.4 |',
    '',
    '---',
    '<img src=x onerror=alert(1)>',
  ].join('\n');

  const blocks = parseSafeMarkdown(md);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'paragraph');
  if (blocks[1].type === 'paragraph') {
    const link = blocks[1].children.find(n => n.type === 'link');
    assert.ok(link && link.type === 'link' && link.href === 'https://example.org/');
    assert.equal(blocks[1].children.filter(n => n.type === 'link').length, 1, 'javascript link downgraded to plain text');
    const imgAlt = blocks[1].children.find(n => n.type === 'image-alt');
    assert.deepEqual(imgAlt, { type: 'image-alt', alt: '实验图' });
  }
  assert.equal(blocks[2].type, 'blockquote');
  assert.equal(blocks[3].type, 'list');
  assert.equal(blocks[4].type, 'list');
  if (blocks[4].type === 'list') {
    assert.equal(blocks[4].ordered, true);
    assert.equal(blocks[4].start, 3);
  }
  assert.equal(blocks[5].type, 'code');
  assert.equal(blocks[6].type, 'table');
  assert.equal(blocks[7].type, 'hr');
  assert.equal(blocks[8].type, 'paragraph');
  if (blocks[8].type === 'paragraph') {
    assert.deepEqual(blocks[8].children, [{ type: 'text', text: '<img src=x onerror=alert(1)>' }]);
  }
});

test('parseSafeMarkdown keeps intraword underscores literal while preserving standalone _em_ and __strong__', () => {
  const blocks = parseSafeMarkdown('BRCA1_gene_expr and END_OF_15K_DOC_MARKER and foo__bar__baz vs _italic_ and __bold__ and _snake_case_');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'paragraph');
  if (blocks[0].type === 'paragraph') {
    assert.deepEqual(blocks[0].children, [
      { type: 'text', text: 'BRCA1_gene_expr and END_OF_15K_DOC_MARKER and foo__bar__baz vs ' },
      { type: 'em', children: [{ type: 'text', text: 'italic' }] },
      { type: 'text', text: ' and ' },
      { type: 'strong', children: [{ type: 'text', text: 'bold' }] },
      { type: 'text', text: ' and ' },
      { type: 'em', children: [{ type: 'text', text: 'snake_case' }] },
    ]);
  }
});

test('parseSafeMarkdown scans large unclosed _x_y runs in linear time', () => {
  const payload = '_x_y '.repeat(12000);
  const start = performance.now();
  const blocks = parseSafeMarkdown(payload);
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 200, `expected linear-time parse (<200ms), got ${elapsedMs.toFixed(1)}ms`);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'paragraph');
  if (blocks[0].type === 'paragraph') {
    assert.deepEqual(blocks[0].children, [{ type: 'text', text: payload }]);
  }
});

test('markdownMaterialPlugin and textMaterialPlugin extract lightweight skeleton metadata without storing body text', async () => {
  assert.equal(defaultMaterialRegistry.resolve({ name: 'notes.md' }).id, 'markdown');
  assert.equal(defaultMaterialRegistry.resolve({ name: 'log.txt' }).id, 'text');

  const longMd = '# 长文档\n\n## 实验方法\n\n' + 'A'.repeat(10500);
  const mdFile = new File([longMd], 'long.md', { type: 'text/markdown' });
  const mdSummary = await markdownMaterialPlugin.extractSummary({ file: mdFile });
  assert.equal(mdSummary.text, undefined, 'ADR-0011: markdown extractSummary must never store full document text');
  assert.equal(mdSummary.lineCount, 5);
  assert.deepEqual(mdSummary.outline?.map(item => item.title), ['长文档', '实验方法']);

  const longTxt = 'line1\n' + 'B'.repeat(10200);
  const txtFile = new File([longTxt], 'long.txt', { type: 'text/plain' });
  const txtSummary = await textMaterialPlugin.extractSummary({ file: txtFile });
  assert.equal(txtSummary.text, undefined, 'ADR-0011: text extractSummary must never store full document text');
  assert.equal(txtSummary.lineCount, 2);
});

test('textMaterialPlugin excludes HTML files and surfaces non-UTF-8 encoding in skeleton and @path reference', async () => {
  assert.equal(textMaterialPlugin.match({ name: 'report.html', mimeType: 'text/html' }), false);
  assert.equal(textMaterialPlugin.match({ name: 'report.htm' }), false);
  assert.equal(textMaterialPlugin.match({ name: 'report.html', kindHint: 'text' }), false);
  assert.equal(textMaterialPlugin.match({ name: 'report.html', kindHint: 'html' }), false);
  assert.equal(textMaterialPlugin.match({ name: 'pipeline.log', mimeType: 'text/plain' }), true);
  assert.equal(textMaterialPlugin.match({ name: 'script.py' }), true);

  // GBK bytes for: "# 实验记录\n第一行"
  const gbkBytes = new Uint8Array([
    0x23, 0x20, 0xca, 0xb5, 0xd1, 0xe9, 0xbc, 0xc7, 0xc2, 0xbc, 0x0a,
    0xb5, 0xda, 0xd2, 0xbb, 0xd0, 0xd0,
  ]);
  const gbkMdFile = new File([gbkBytes], 'notes-gbk.md', { type: 'text/markdown' });
  const mdSummary = await markdownMaterialPlugin.extractSummary({ file: gbkMdFile });
  assert.equal(mdSummary.text, undefined);
  assert.equal(mdSummary.encoding, 'gbk');
  assert.equal(mdSummary.lineCount, 2);
  assert.deepEqual(mdSummary.outline?.map(item => item.title), ['实验记录']);

  const gbkTxtFile = new File([gbkBytes], 'run-gbk.log', { type: 'text/plain' });
  const txtSummary = await textMaterialPlugin.extractSummary({ file: gbkTxtFile });
  assert.equal(txtSummary.text, undefined);
  assert.equal(txtSummary.encoding, 'gbk');
  assert.equal(txtSummary.lineCount, 2);

  const mdNode = decodeGraph({
    nodes: [{
      id: 'md-gbk',
      data: {
        kind: 'file',
        question: 'notes-gbk.md',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'docs/notes-gbk.md',
        workspacePathStatus: 'matched',
        encoding: mdSummary.encoding,
        lineCount: mdSummary.lineCount,
        outline: mdSummary.outline,
        materialPreview: {
          kind: 'markdown',
          title: 'notes-gbk.md',
          size: gbkBytes.byteLength,
          encoding: mdSummary.encoding,
          lineCount: mdSummary.lineCount,
          outline: mdSummary.outline,
        },
      },
    }],
    edges: [],
  })!.nodes[0];
  const mdRef = markdownMaterialPlugin.formatReference(mdNode, { workspaceBound: true });
  assert.equal(mdRef.mention, '@docs/notes-gbk.md');
  assert.match(mdRef.summary, /约 2 行/);
  assert.match(mdRef.summary, /编码：GBK/);
  assert.match(mdRef.summary, /大纲：实验记录/);

  const txtNode = decodeGraph({
    nodes: [{
      id: 'txt-gbk',
      data: {
        kind: 'file',
        question: 'run-gbk.log',
        sourceOrigin: 'workspace-ref',
        workspacePath: 'logs/run-gbk.log',
        workspacePathStatus: 'matched',
        encoding: txtSummary.encoding,
        lineCount: txtSummary.lineCount,
        materialPreview: {
          kind: 'text',
          title: 'run-gbk.log',
          size: gbkBytes.byteLength,
          encoding: txtSummary.encoding,
          lineCount: txtSummary.lineCount,
        },
      },
    }],
    edges: [],
  })!.nodes[0];
  const txtRef = textMaterialPlugin.formatReference(txtNode, { workspaceBound: true });
  assert.equal(txtRef.mention, '@logs/run-gbk.log');
  assert.match(txtRef.summary, /约 2 行/);
  assert.match(txtRef.summary, /编码：GBK/);
});

test('excerptPdfText and excerptPdfImage preserve entryId, rect, and rects provenance through graph round-trip', () => {
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-pdf',
      data: {
        kind: 'file',
        question: 'papers',
        entries: [{ id: 'e-pdf-1', name: 'paper.pdf', path: 'papers/paper.pdf', kind: 'pdf', size: 100 }],
      },
    }],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState({ nodes: [folderNode] });

  const textId = excerptPdfText('p-md-pdf', 'folder-pdf', {
    filename: 'paper.pdf',
    page: 3,
    fileVersion: 'sha-v1',
    text: '低氮处理促进主根伸长',
    entryId: 'e-pdf-1',
    rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.05 },
    rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.05 }],
  });

  const imgId = excerptPdfImage('p-md-pdf', 'folder-pdf', {
    filename: 'paper.pdf',
    page: 4,
    fileVersion: 'sha-v1',
    entryId: 'e-pdf-1',
    rect: { x: 0.2, y: 0.3, width: 0.4, height: 0.3 },
    rects: [{ x: 0.2, y: 0.3, w: 0.4, h: 0.3 }],
    image: 'data:image/png;base64,iVBORw0KGgo=',
  });

  const state = useWorkbench.getState();
  const graph = decodeGraph({ nodes: state.nodes, edges: state.edges })!;
  const restored = decodeGraph(encodeGraph(graph, graph))!;

  const textNode = restored.nodes.find(n => n.id === textId)!;
  const textExc = textNode.data.researchExcerpt as Record<string, unknown>;
  assert.equal(textExc.entryId, 'e-pdf-1');
  assert.equal(textExc.page, 3);
  assert.deepEqual(textExc.rects, [{ x: 0.1, y: 0.2, w: 0.5, h: 0.05 }]);

  const imgNode = restored.nodes.find(n => n.id === imgId)!;
  const imgExc = imgNode.data.researchExcerpt as Record<string, unknown>;
  assert.equal(imgExc.entryId, 'e-pdf-1');
  assert.equal(imgExc.page, 4);
  assert.deepEqual(imgExc.rects, [{ x: 0.2, y: 0.3, w: 0.4, h: 0.3 }]);
});

test('parseSafeMarkdown supports nested/task lists, callouts, math, bare URLs, rel-paths, sup/sub, footnotes, and setext headings', () => {
  const md = [
    '报告总览',
    '========',
    '',
    '> [!WARNING]',
    '> 仅限合成数据探索，价格区间 $10 至 $20 不应误判为公式，显著性阈值 $p < 10^{-4}$ 且 $\\chi^2 = 3.74$。',
    '',
    '$$',
    'OR = \\frac{a \\cdot d}{b \\cdot c}',
    '$$',
    '',
    '- [x] 已完成回归，见 [analyze.py](.artifacts/nacc75-stats/analyze.py) 与 https://doi.org/10.1000/xyz。',
    '  - 嵌套子项含 H<sub>2</sub>O 与 R<sup>2</sup>[^1]',
    '- [ ] 待真实队列复验',
    '',
    '| 指标 | 数值 |',
    '| - | - |',
    '| 样本<br/>说明 | 330 |',
    '',
    '[^1]: 脚注说明文本。',
  ].join('\n');

  const blocks = parseSafeMarkdown(md);
  assert.equal(blocks[0].type, 'heading');
  if (blocks[0].type === 'heading') assert.equal(blocks[0].level, 1);

  assert.equal(blocks[1].type, 'blockquote');
  if (blocks[1].type === 'blockquote') {
    assert.equal(blocks[1].callout, 'warning');
    const p = blocks[1].blocks[0];
    assert.equal(p.type, 'paragraph');
    if (p.type === 'paragraph') {
      const maths = p.children.filter(c => c.type === 'math');
      assert.equal(maths.length, 2, 'must parse both math expressions while keeping $10/$20 literal');
    }
  }

  assert.equal(blocks[2].type, 'math-block');
  if (blocks[2].type === 'math-block') {
    const mathNodes = parseSafeMath(blocks[2].tex);
    assert.ok(mathNodes.some(n => n.type === 'frac'), 'display math must parse \\frac');
  }

  assert.equal(blocks[3].type, 'list');
  if (blocks[3].type === 'list') {
    assert.equal(blocks[3].items.length, 2);
    assert.equal(blocks[3].items[0].checked, true);
    assert.equal(blocks[3].items[1].checked, false);
    assert.ok(blocks[3].items[0].children.some(c => c.type === 'rel-path' && c.path === '.artifacts/nacc75-stats/analyze.py'));
    assert.ok(blocks[3].items[0].children.some(c => c.type === 'link' && c.href === 'https://doi.org/10.1000/xyz'));
    assert.equal(blocks[3].items[0].sublists?.length, 1);
    const subItem = blocks[3].items[0].sublists![0].items[0];
    assert.ok(subItem.children.some(c => c.type === 'sub'));
    assert.ok(subItem.children.some(c => c.type === 'sup'));
    assert.ok(subItem.children.some(c => c.type === 'footnote-ref' && c.id === '1'));
  }

  assert.equal(blocks[4].type, 'table');
  if (blocks[4].type === 'table') {
    assert.ok(blocks[4].rows[0][0].some(c => c.type === 'br'), '<br/> inside table cell must parse as line break');
  }

  assert.equal(blocks[5].type, 'footnotes');
  if (blocks[5].type === 'footnotes') {
    assert.equal(blocks[5].items[0].id, '1');
  }
});
