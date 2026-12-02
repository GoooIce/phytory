import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useWorkbench } from '../../store.ts';
import { classifyImportedFile } from '../canvas-material-import.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import {
  buildSourceHighlightFromExcerpt,
  excerptSourceText,
  formatSourceExcerptAnchorLabel,
} from '../research-excerpt.ts';
import { snapshotResearchMaterials } from '../research-material-snapshot.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import {
  extractHtmlSkeleton,
  sanitizeHtmlHref,
  sanitizeHtmlImageSrc,
  sanitizeHtmlToDocument,
  type SanitizedHtmlNode,
} from './html-sanitizer.ts';
import { htmlMaterialPlugin } from './plugins/html.ts';
import { createDefaultMaterialPluginRegistry } from './registry.ts';

const MATERIALS_DIR = dirname(fileURLToPath(import.meta.url));

beforeEach(() => {
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-html-test',
    projectName: 'HTML 测试',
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

function collectElements(nodes: SanitizedHtmlNode[]): Array<Extract<SanitizedHtmlNode, { type: 'element' }>> {
  const out: Array<Extract<SanitizedHtmlNode, { type: 'element' }>> = [];
  const walk = (list: SanitizedHtmlNode[]) => {
    for (const node of list) {
      if (node.type === 'element') {
        out.push(node);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

test('sanitizeHtmlHref and sanitizeHtmlImageSrc enforce ADR-0005 URI boundaries', () => {
  assert.equal(sanitizeHtmlHref('https://example.org/report?id=1'), 'https://example.org/report?id=1');
  assert.equal(sanitizeHtmlHref('mailto:lab@example.org'), 'mailto:lab@example.org');
  assert.equal(sanitizeHtmlHref('#summary'), '#summary');

  assert.equal(sanitizeHtmlHref('javascript:alert(1)'), null);
  assert.equal(sanitizeHtmlHref('java\tscript:alert(1)'), null);
  assert.equal(sanitizeHtmlHref('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeHtmlHref('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeHtmlHref('//evil.example/payload'), null);

  assert.deepEqual(
    sanitizeHtmlImageSrc('data:image/png;base64,iVBORw0KGgo='),
    { ok: true, src: 'data:image/png;base64,iVBORw0KGgo=' },
  );
  assert.deepEqual(
    sanitizeHtmlImageSrc('data:image/webp;base64,UklGRg=='),
    { ok: true, src: 'data:image/webp;base64,UklGRg==' },
  );
  assert.deepEqual(
    sanitizeHtmlImageSrc('https://cdn.example.org/plot.png'),
    { ok: false, reason: 'external' },
  );
  assert.deepEqual(
    sanitizeHtmlImageSrc('//cdn.example.org/plot.png'),
    { ok: false, reason: 'external' },
  );
  assert.deepEqual(
    sanitizeHtmlImageSrc('data:image/svg+xml;base64,PHN2Zz4='),
    { ok: false, reason: 'unsafe' },
  );
  assert.deepEqual(
    sanitizeHtmlImageSrc('javascript:alert(1)'),
    { ok: false, reason: 'unsafe' },
  );
});

test('sanitizeHtmlToDocument strips scripts, handlers, active elements, external subresources, and preserves safe structure', () => {
  const maliciousHtml = `<!doctype html>
  <html>
    <head>
      <title>MultiQC Quality Report</title>
      <base href="https://evil.example/">
      <meta http-equiv="refresh" content="0;url=https://evil.example/phish">
      <link rel="stylesheet" href="https://cdn.example.org/bootstrap.min.css">
      <style>
        @import url("https://evil.example/track.css");
        body { background-image: url(https://evil.example/bg.png); }
      </style>
    </head>
    <body onload="alert(1)">
      <h1>General Statistics</h1>
      <p style="color: #1F5E4B; background-image: url('https://evil.example/pixel.png')">
        Sample count is <strong>42</strong> with <a href="java&#x09;script:alert(1)" onclick="steal()">unsafe link</a>
        and <a href="https://example.org/docs">safe docs</a>.
      </p>
      <h2>QC Metrics</h2>
      <table>
        <thead><tr><th>Sample</th><th>Reads</th></tr></thead>
        <tbody><tr><td>S1</td><td>1.2M</td></tr></tbody>
      </table>
      <ul><li>Pass: 40</li><li>Warn: 2</li></ul>
      <img src="https://evil.example/tracker.png" srcset="https://evil.example/2x.png 2x" onerror="alert(2)" alt="Remote plot">
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="Inline plot">
      <iframe src="https://evil.example/frame.html"></iframe>
      <object data="https://evil.example/obj.swf"></object>
      <embed src="https://evil.example/emb">
      <svg onload="alert(3)"><script>window.parent.postMessage({ leak: true }, "*")</script></svg>
      <script>
        const payload = "<p>fake</p>";
        window.parent.postMessage({ type: "audit:leak" }, "*");
      </script>
    </body>
  </html>`;

  const doc = sanitizeHtmlToDocument(maliciousHtml);
  assert.equal(doc.title, 'MultiQC Quality Report');
  assert.deepEqual(
    doc.outline.map(item => ({ title: item.title, level: item.level })),
    [
      { title: 'MultiQC Quality Report', level: 0 },
      { title: 'General Statistics', level: 1 },
      { title: 'QC Metrics', level: 2 },
    ],
  );

  const elements = collectElements(doc.blocks);
  const tags = new Set(elements.map(el => el.tag));
  for (const forbidden of ['script', 'style', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'svg']) {
    assert.equal(tags.has(forbidden as never), false, `must not keep <${forbidden}>`);
  }
  assert.equal(tags.has('h1'), true);
  assert.equal(tags.has('h2'), true);
  assert.equal(tags.has('table'), true);
  assert.equal(tags.has('ul'), true);

  // Only safe inline data:image/png remains
  const imgs = elements.filter(el => el.tag === 'img');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].attrs.src, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(imgs[0].attrs.alt, 'Inline plot');

  // External img was converted to blocked-media placeholder
  const blockedMedia = doc.blocks.filter(node => node.type === 'blocked-media');
  assert.equal(blockedMedia.length, 1);
  assert.equal(blockedMedia[0].type === 'blocked-media' ? blockedMedia[0].alt : '', 'Remote plot');

  // Only safe https link retains href; javascript: link was neutralized
  const links = elements.filter(el => el.tag === 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs.href, 'https://example.org/docs');
  assert.equal(links[0].attrs.rel, 'noopener noreferrer');

  // Inline style keeps safe color, strips url(...)
  const pEl = elements.find(el => el.tag === 'p');
  assert.equal(pEl?.attrs.style?.color, '#1F5E4B');
  assert.equal(pEl?.attrs.style?.backgroundImage, undefined);

  // Plain text never contains script/postMessage body
  assert.equal(doc.plainText.includes('postMessage'), false);
  assert.equal(doc.plainText.includes('General Statistics'), true);
  assert.equal(doc.plainText.includes('Sample count is 42'), true);

  // Blocked stats recorded accurately
  assert.ok(doc.blockedStats.scripts >= 1);
  assert.ok(doc.blockedStats.handlers >= 3);
  assert.ok(doc.blockedStats.activeElements >= 6);
  assert.ok(doc.blockedStats.externalResources >= 5);
  assert.ok(doc.blockedStats.unsafeLinks >= 1);
});

test('extractHtmlSkeleton extracts title, headings, and lineCount without body payload', () => {
  const html = '<html><head><title>Summary</title></head><body><h1>Intro</h1>\n<h2>Methods</h2>\n<p>Body</p></body></html>';
  const skeleton = extractHtmlSkeleton(html);
  assert.equal(skeleton.title, 'Summary');
  assert.equal(skeleton.lineCount, 3);
  assert.deepEqual(
    skeleton.outline.map(item => ({ id: item.id, title: item.title, level: item.level })),
    [
      { id: 'html-title', title: 'Summary', level: 0 },
      { id: 'h-intro-1', title: 'Intro', level: 1 },
      { id: 'h-methods-2', title: 'Methods', level: 2 },
    ],
  );
});

test('classifyImportedFile and defaultMaterialRegistry classify .html/.htm and text/html as html ahead of text', () => {
  assert.equal(classifyImportedFile('multiqc_report.html'), 'html');
  assert.equal(classifyImportedFile('REPORT.HTM'), 'html');
  assert.equal(classifyImportedFile('unnamed', 'text/html'), 'html');

  const registry = createDefaultMaterialPluginRegistry();
  const htmlPlugin = registry.resolve({ name: 'multiqc_report.html' });
  const textPlugin = registry.resolve({ name: 'notes.txt' });
  assert.equal(htmlPlugin.id, 'html');
  assert.equal(htmlPlugin.kind, 'html');
  assert.ok(htmlPlugin.priority > textPlugin.priority);
  assert.equal(registry.resolve({ name: 'legacy.htm', mimeType: 'text/html' }).id, 'html');
});

test('htmlMaterialPlugin extracts skeleton without body text and formats @path + outline for Agent snapshot', async () => {
  const html = `<!doctype html><html><head><title>RNA-seq QC 报告</title></head><body>
    <h1>样本质控总览</h1>
    <h2>比对率统计</h2>
    <p>${'BODY_TEXT_NOT_IN_GRAPH_'.repeat(30)}</p>
  </body></html>`;
  const file = new File([html], 'qc_report.html', { type: 'text/html' });
  const summary = await htmlMaterialPlugin.extractSummary({ file });

  assert.equal(summary.kind, 'html');
  assert.equal(summary.title, 'qc_report.html');
  assert.equal(summary.text, undefined, 'canvas graph must never store full HTML source');
  assert.deepEqual(
    summary.outline?.map(item => ({ id: item.id, title: item.title, level: item.level })),
    [
      { id: 'html-title', title: 'RNA-seq QC 报告', level: 0 },
      { id: 'h-样本质控总览-1', title: '样本质控总览', level: 1 },
      { id: 'h-比对率统计-2', title: '比对率统计', level: 2 },
    ],
  );

  const graph = decodeGraph({
    nodes: [{
      id: 'html-1',
      data: {
        kind: 'file',
        question: 'qc_report.html',
        attachmentNames: ['qc_report.html'],
        sourceOrigin: 'workspace-ref',
        workspacePath: 'reports/qc_report.html',
        workspacePathStatus: 'matched',
        outline: summary.outline,
        lineCount: summary.lineCount,
        materialPreview: {
          kind: 'html',
          title: 'qc_report.html',
          size: summary.size,
          outline: summary.outline,
          lineCount: summary.lineCount,
        },
      },
    }],
    edges: [],
  })!;
  const node = graph.nodes[0];

  const encoded = encodeGraph(graph, graph);
  const serialized = JSON.stringify(encoded);
  assert.equal(serialized.includes('BODY_TEXT_NOT_IN_GRAPH_'), false);

  const formatted = htmlMaterialPlugin.formatReference(node, { workspaceBound: true });
  assert.equal(formatted.mention, '@reports/qc_report.html');
  assert.match(formatted.summary, /RNA-seq QC 报告/);
  assert.match(formatted.summary, /样本质控总览/);
  assert.match(formatted.summary, /比对率统计/);

  const snapshots = await snapshotResearchMaterials([node], [node.id], { workspaceId: 'ws-1' });
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].kind, 'file-ref');
  if (snapshots[0].kind === 'file-ref') {
    assert.equal(snapshots[0].materialKind, 'html');
    assert.equal(snapshots[0].mention, '@reports/qc_report.html');
    assert.match(snapshots[0].summary, /RNA-seq QC 报告/);
  }
});

test('html-text Source Excerpt round-trips anchor & builds jump-back highlight', () => {
  const htmlNode = decodeGraph({
    nodes: [{
      id: 'html-src-1',
      data: {
        kind: 'file',
        question: 'qc_report.html',
        attachmentNames: ['qc_report.html'],
        sourceOrigin: 'workspace-ref',
        workspacePath: 'reports/qc_report.html',
        workspacePathStatus: 'matched',
        fileVersion: 'sha-html-v1',
        materialPreview: { kind: 'html', title: 'qc_report.html', size: 1024 },
      },
    }],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState({ nodes: [htmlNode] });

  const excerptId = excerptSourceText('p-html-test', 'html-src-1', {
    sourceKind: 'html',
    filename: 'qc_report.html',
    fileVersion: 'sha-html-v1',
    text: '比对率达到 96.4%',
    anchor: {
      headingId: 'h-比对率统计-2',
      headingText: '比对率统计',
      blockIndex: 3,
      quote: '比对率达到 96.4%',
    },
  });

  const excerptNode = useWorkbench.getState().nodes.find(n => n.id === excerptId)!;
  const highlight = buildSourceHighlightFromExcerpt(excerptId, excerptNode.data.question, excerptNode.data.researchExcerpt);
  assert.ok(highlight);
  assert.equal(highlight.sourceKind, 'html');
  assert.equal(highlight.anchor.headingId, 'h-比对率统计-2');
  assert.equal(highlight.anchor.blockIndex, 3);
  assert.equal(
    formatSourceExcerptAnchorLabel({
      kind: 'html-text',
      sourceKind: 'html',
      anchor: highlight.anchor,
    }),
    '章节「比对率统计」',
  );
});

test('SSR UI contracts: HtmlPreviewView renders ADR-0005 static sanitized view, mode switcher, browser button, and jump-back highlight', async () => {
  const harness = await loadTsxHarness({
    resolveDir: MATERIALS_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { useWorkbench } from '../../store.ts';
      import { sanitizeHtmlToDocument } from './html-sanitizer.ts';
      import { HtmlPreviewView, SanitizedHtmlStaticView } from '../../canvas/materials/HtmlPreviewView.tsx';
      import { ensureBuiltinMaterialViewsRegistered } from '../../canvas/materials/plugin-views.tsx';
      import { SourceReaderPanel } from '../../canvas/SourceReaderPanel.tsx';

      export function runHtmlUiChecks() {
        ensureBuiltinMaterialViewsRegistered();
        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-ssr-html',
          readOnly: false,
          presentation: false,
        });

        const doc = sanitizeHtmlToDocument(
          '<html><head><title>QC Report</title><link rel="stylesheet" href="https://evil.example/a.css"></head>'
          + '<body><h1>General Stats</h1><p>Alignment 96.4% passed.</p>'
          + '<img src="https://evil.example/tracker.png" onerror="alert(1)" alt="Remote">'
          + '<img src="data:image/png;base64,iVBORw0KGgo=" alt="SafeChart">'
          + '<script>alert(1);window.parent.postMessage("x","*")</script></body></html>'
        );

        const staticHtml = renderToString(React.createElement(SanitizedHtmlStaticView, {
          doc,
          highlightAnchor: { headingId: 'h-general-stats-1', quote: 'Alignment 96.4%' },
        }));

        const htmlNode = {
          id: 'html-card-1',
          position: { x: 0, y: 0 },
          data: {
            kind: 'file' as const,
            question: 'qc_report.html',
            attachmentNames: ['qc_report.html'],
            sourceOrigin: 'workspace-ref' as const,
            workspacePath: 'reports/qc_report.html',
            workspacePathStatus: 'matched' as const,
            fileVersion: 'sha-v1',
            materialPreview: { kind: 'html' as const, title: 'qc_report.html', size: 1024 },
          },
        };

        const previewShell = renderToString(React.createElement(HtmlPreviewView, {
          nodeId: 'html-card-1',
          node: htmlNode as never,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-ssr-html',
          workspaceId: 'ws-1',
          readerContext: {
            readerMode: 'drawer',
            workspaceId: 'ws-1',
            onUpdateReaderMemory: () => {},
            onRefreshMetadata: () => {},
            onOpenSystemApp: async () => {},
            onCreateTextExcerpt: () => 'exc-1',
          },
        }));

        const readerHtml = renderToString(React.createElement(SourceReaderPanel, {
          node: htmlNode as never,
          mode: 'drawer',
          highlight: null,
          projectId: 'p-ssr-html',
          readOnly: false,
          workspaceId: 'ws-1',
          onSetMode: () => {},
          onClose: () => {},
          onClearHighlight: () => {},
        }));

        return { staticHtml, previewShell, readerHtml };
      }
    `,
  });

  try {
    const res = (harness.exports.runHtmlUiChecks as () => Record<string, string>)();
    assert.equal(res.staticHtml.includes('<script'), false);
    assert.equal(res.staticHtml.includes('onerror'), false);
    assert.equal(res.staticHtml.includes('postMessage'), false);
    assert.equal(res.staticHtml.includes('https://evil.example'), false);
    assert.equal(res.staticHtml.includes('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(res.staticHtml.includes('data-html-blocked-media="external"'), true);
    assert.equal(res.staticHtml.includes('data-source-highlight-match="true"'), true);
    assert.equal(res.staticHtml.includes('General Stats'), true);

    assert.equal(res.previewShell.includes('data-material-preview="html"'), true);
    assert.equal(res.previewShell.includes('data-html-view-tab="static"'), true);
    assert.equal(res.previewShell.includes('data-html-view-tab="text"'), true);
    assert.equal(res.previewShell.includes('data-html-view-tab="source"'), true);
    assert.equal(res.previewShell.includes('data-html-open-browser=""'), true);
    assert.equal(res.previewShell.includes('用系统默认浏览器打开'), true);

    assert.equal(res.readerHtml.includes('网页'), true);
    assert.equal(res.readerHtml.includes('data-material-preview="html"'), true);
  } finally {
    await harness.dispose();
  }
});
