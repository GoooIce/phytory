import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from '../test-tsx-ssr.ts';

const MATERIALS_DIR = dirname(fileURLToPath(import.meta.url));

test('SafeMarkdownView, LinedTextView, MarkdownReaderView, and TextReaderView SSR contracts', async () => {
  const harness = await loadTsxHarness({
    resolveDir: MATERIALS_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { decodeGraph } from '../model.ts';
      import { defaultMaterialRegistry } from './registry.ts';
      import { MATERIAL_PREVIEW_RENDERERS, renderMaterialPreview } from '../../canvas/materials/plugin-views.tsx';
      import { SafeMarkdownView } from '../../canvas/materials/SafeMarkdownView.tsx';
      import { LinedTextView } from '../../canvas/materials/LinedTextView.tsx';
      import { MarkdownReaderView } from '../../canvas/materials/MarkdownReaderView.tsx';
      import { TextReaderView } from '../../canvas/materials/TextReaderView.tsx';
      import type { SourceReaderPluginContext } from './types.ts';

      function makeReaderContext(overrides: Partial<SourceReaderPluginContext> = {}): SourceReaderPluginContext {
        return {
          readerMode: 'drawer',
          workspaceId: 'ws-1',
          liveFileVersion: 'sha-live-v1',
          versionDrifted: false,
          sourceHighlight: null,
          readerMemory: {},
          onUpdateReaderMemory: () => {},
          onRefreshMetadata: () => {},
          onOpenSystemApp: async () => {},
          onCreateTextExcerpt: () => 'exc-new',
          ...overrides,
        };
      }

      export function runReaderChecks() {
        const expectedKinds = ['folder', 'pdf', 'html', 'docx', 'pptx', 'table', 'excel', 'markdown', 'text', 'image', 'audio', 'video', 'model3d', 'database', 'file'] as const;
        for (const k of expectedKinds) {
          if (typeof MATERIAL_PREVIEW_RENDERERS[k] !== 'function') {
            throw new Error('Missing preview renderer for ' + k);
          }
        }

        const mdRich = [
          '# 实验背景',
          '',
          '## 结果分析',
          '',
          '- 第一项：低氮促进侧根伸长 32%',
          '',
          '| 样本 | 根长 |',
          '| --- | --- |',
          '| Zm01 | 14.8 |',
          '',
          '\`\`\`python',
          'mean_root_len = 14.8',
          '\`\`\`',
        ].join('\\n');

        const mdListHighlight = renderToString(React.createElement(SafeMarkdownView, {
          text: mdRich,
          highlightAnchor: { quote: '低氮促进侧根伸长 32%' },
        }));
        const mdTableHighlight = renderToString(React.createElement(SafeMarkdownView, {
          text: mdRich,
          highlightAnchor: { quote: 'Zm01 14.8' },
        }));
        const mdCodeHighlight = renderToString(React.createElement(SafeMarkdownView, {
          text: mdRich,
          highlightAnchor: { quote: 'mean_root_len = 14.8' },
        }));

        const lined = renderToString(React.createElement(LinedTextView, {
          text: Array.from({ length: 12 }, (_v, idx) => \`line \${idx + 1}: val=\${idx}\`).join('\\n'),
          visibleLineLimit: 8,
          highlightAnchor: { startLine: 3, endLine: 4 },
        }));

        const mdNode = decodeGraph({
          nodes: [{
            id: 'md-1',
            data: {
              kind: 'file',
              question: 'notes.md',
              sourceOrigin: 'workspace-ref',
              workspacePath: 'docs/notes.md',
              workspacePathStatus: 'matched',
              encoding: 'gbk',
              outline: [
                { id: 'h-1', title: '实验背景', level: 1, line: 1 },
                { id: 'h-2', title: '结果分析', level: 2, line: 3 },
              ],
              lineCount: 12,
              materialPreview: { kind: 'markdown', title: 'notes.md', size: 256, encoding: 'gbk' },
            },
          }],
          edges: [],
        })!.nodes[0];

        const mdRenderedHtml = renderToString(React.createElement(MarkdownReaderView, {
          nodeId: 'md-1',
          node: mdNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-1',
          workspaceId: 'ws-1',
          readerContext: makeReaderContext(),
          initialChunkState: {
            text: mdRich,
            encoding: 'gbk',
            isUtf8: false,
            totalSize: 1024,
            bytesLoaded: 512,
            nextOffset: 512,
            hasMoreBytes: true,
            fileVersion: 'sha-live-v1',
            name: 'notes.md',
          },
        }));

        const mdSourceHtml = renderToString(React.createElement(MarkdownReaderView, {
          nodeId: 'md-1',
          node: mdNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-1',
          workspaceId: 'ws-1',
          readerContext: makeReaderContext({ readerMemory: { viewMode: 'source' } }),
          initialChunkState: {
            text: mdRich,
            encoding: 'utf-8',
            isUtf8: true,
            totalSize: 256,
            bytesLoaded: 256,
            nextOffset: 256,
            hasMoreBytes: false,
            fileVersion: 'sha-live-v1',
            name: 'notes.md',
          },
        }));

        const mdDriftMissHtml = renderToString(React.createElement(MarkdownReaderView, {
          nodeId: 'md-1',
          node: mdNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-1',
          workspaceId: 'ws-1',
          sourceHighlight: {
            excerptNodeId: 'exc-old',
            sourceKind: 'md',
            fileVersion: 'sha-old-v0',
            snapshotText: '已删除段落内容',
            anchor: { headingId: 'h-deleted-9', headingText: '已删除章节', quote: '已删除段落内容' },
          },
          readerContext: makeReaderContext({
            liveFileVersion: 'sha-live-v2',
            versionDrifted: true,
          }),
          initialChunkState: {
            text: '# 新版标题\\n\\n完全重写后的正文。',
            encoding: 'utf-8',
            isUtf8: true,
            totalSize: 64,
            bytesLoaded: 64,
            nextOffset: 64,
            hasMoreBytes: false,
            fileVersion: 'sha-live-v2',
            name: 'notes.md',
          },
        }));

        const txtNode = decodeGraph({
          nodes: [{
            id: 'txt-1',
            data: {
              kind: 'file',
              question: 'run.log',
              sourceOrigin: 'workspace-ref',
              workspacePath: 'logs/run.log',
              workspacePathStatus: 'matched',
              encoding: 'utf-16le',
              lineCount: 30,
              materialPreview: { kind: 'text', title: 'run.log', size: 1024, encoding: 'utf-16le' },
            },
          }],
          edges: [],
        })!.nodes[0];

        const txtHtml = renderToString(React.createElement(TextReaderView, {
          nodeId: 'txt-1',
          node: txtNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-1',
          workspaceId: 'ws-1',
          sourceHighlight: {
            excerptNodeId: 'exc-txt',
            sourceKind: 'txt',
            fileVersion: 'sha-live-v1',
            snapshotText: 'epoch 2 loss=0.11',
            anchor: { startLine: 2, endLine: 2, quote: 'epoch 2 loss=0.11' },
          },
          readerContext: makeReaderContext(),
          initialChunkState: {
            text: 'epoch 1 loss=0.25\\nepoch 2 loss=0.11\\nepoch 3 loss=0.05',
            encoding: 'utf-16le',
            isUtf8: false,
            totalSize: 4096,
            bytesLoaded: 1024,
            nextOffset: 1024,
            hasMoreBytes: true,
            fileVersion: 'sha-live-v1',
            name: 'run.log',
          },
        }));

        const txtDriftOutOfBoundsHtml = renderToString(React.createElement(TextReaderView, {
          nodeId: 'txt-1',
          node: txtNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-1',
          workspaceId: 'ws-1',
          sourceHighlight: {
            excerptNodeId: 'exc-txt-old',
            sourceKind: 'txt',
            fileVersion: 'sha-old',
            snapshotText: 'removed line 99',
            anchor: { startLine: 99, endLine: 100, quote: 'removed line 99' },
          },
          readerContext: makeReaderContext({
            liveFileVersion: 'sha-live-v2',
            versionDrifted: true,
          }),
          initialChunkState: {
            text: 'shortened line 1\\nshortened line 2',
            encoding: 'utf-8',
            isUtf8: true,
            totalSize: 40,
            bytesLoaded: 40,
            nextOffset: 40,
            hasMoreBytes: false,
            fileVersion: 'sha-live-v2',
            name: 'run.log',
          },
        }));

        const mdPluginHtml = renderToString(React.createElement(() => renderMaterialPreview(defaultMaterialRegistry.classify({ name: 'a.md' }), {
          nodeId: 'md-1',
          node: mdNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-1',
          workspaceId: 'ws-1',
        })));
        const txtPluginHtml = renderToString(React.createElement(() => renderMaterialPreview(defaultMaterialRegistry.classify({ name: 'a.txt' }), {
          nodeId: 'txt-1',
          node: txtNode,
          viewMode: 'expanded',
          readOnly: false,
          projectId: 'p-1',
          workspaceId: 'ws-1',
        })));

        return {
          mdListHighlight,
          mdTableHighlight,
          mdCodeHighlight,
          lined,
          mdRenderedHtml,
          mdSourceHtml,
          mdDriftMissHtml,
          txtHtml,
          txtDriftOutOfBoundsHtml,
          mdPluginHtml,
          txtPluginHtml,
        };
      }
    `,
  });

  try {
    const res = (harness.exports.runReaderChecks as () => Record<string, string>)();

    assert.equal(res.mdListHighlight.includes('data-source-highlight-match="true"'), true);
    assert.equal(res.mdTableHighlight.includes('data-source-highlight-match="true"'), true);
    assert.equal(res.mdCodeHighlight.includes('data-source-highlight-match="true"'), true);

    assert.equal(res.lined.includes('data-reader-lined-text=""'), true);
    assert.equal(res.lined.includes('data-line-number="3"'), true);
    assert.equal(res.lined.includes('data-source-highlight-match="true"'), true);
    assert.equal(res.lined.includes('data-text-show-more-lines=""'), true);

    assert.equal(res.mdRenderedHtml.includes('data-md-outline=""'), true);
    assert.equal(res.mdRenderedHtml.includes('data-md-outline-item='), true);
    assert.equal(res.mdRenderedHtml.includes('结果分析'), true);
    assert.equal(res.mdRenderedHtml.includes('data-md-mode-btn="rendered"'), true);
    assert.equal(res.mdRenderedHtml.includes('data-md-mode-btn="source"'), true);
    assert.equal(res.mdRenderedHtml.includes('data-reader-encoding="GBK"'), true);
    assert.equal(res.mdRenderedHtml.includes('data-text-load-more=""'), true);
    assert.equal(res.mdRenderedHtml.includes('data-safe-markdown=""'), true);

    assert.equal(res.mdSourceHtml.includes('data-reader-lined-text=""'), true);
    assert.equal(res.mdSourceHtml.includes('data-line-number="1"'), true);
    assert.equal(res.mdSourceHtml.includes('data-safe-markdown=""'), false);

    assert.equal(res.mdDriftMissHtml.includes('data-md-drift-fallback-note=""'), true);

    assert.equal(res.txtHtml.includes('data-reader-lined-text=""'), true);
    assert.equal(res.txtHtml.includes('data-reader-encoding="UTF-16 LE"'), true);
    assert.equal(res.txtHtml.includes('data-text-load-more=""'), true);
    assert.equal(res.txtHtml.includes('data-source-highlight-match="true"'), true);

    assert.equal(res.txtDriftOutOfBoundsHtml.includes('data-txt-drift-fallback-note=""'), true);

    assert.equal(res.mdPluginHtml.includes('data-material-preview="markdown"'), true);
    assert.equal(res.txtPluginHtml.includes('data-material-preview="text"'), true);
  } finally {
    await harness.dispose();
  }
});
