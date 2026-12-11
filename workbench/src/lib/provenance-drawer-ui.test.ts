import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

test('CanvasRightDrawer independently renders TurnProvenancePanel (input snapshot + tool-read receipts) even with zero inline citations, handles zero-tool honesty and legacy nodes, and wires click navigation to focusNode & openSourceReader', async () => {
  const harness = await loadTsxHarness<{
    runDrawerProvenanceChecks: () => {
      richDrawerHtml: string;
      noToolsDrawerHtml: string;
      legacyDrawerHtml: string;
      navResults: {
        focusParentTarget: string | null;
        focusCitedTarget: string | null;
        readerMaterialNodeId: string | null;
        readerExcerptNodeId: string | null;
        readerExcerptPage: number | null;
        readerReceiptNodeId: string | null;
        readerReceiptStartLine: number | null;
        readerReceiptEndLine: number | null;
      };
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'ticket-111-drawer-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import {
        navigateProvenanceNode,
        navigateProvenanceMaterial,
        navigateProvenanceExcerpt,
        navigateProvenanceReceiptFile,
      } from '../canvas/TurnProvenancePanel.tsx';

      export function runDrawerProvenanceChecks() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'parent-node',
              position: { x: 40, y: 40 },
              data: {
                kind: 'thought',
                question: '父主线：初筛酶活结果',
                response: '父结论',
                dshSessionId: 'sess-p1',
              },
            },
            {
              id: 'cited-node',
              position: { x: 40, y: 200 },
              data: {
                kind: 'thought',
                question: '对照分支：热稳定性测试',
                response: '对照结论',
                academicArtifacts: [{ kind: 'report', workspace_path: 'reports/heat.md' }],
              },
            },
            {
              id: 'file-pdf',
              position: { x: 40, y: 360 },
              data: {
                kind: 'file',
                question: 'protocol.pdf',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'docs/protocol.pdf',
                workspacePathStatus: 'matched',
                fileVersion: 'abcd1234ef567890',
                pageCount: 14,
                structuralRange: { pageRanges: [{ start: 2, end: 4 }] },
                materialPreview: { kind: 'pdf', title: 'protocol.pdf', size: 10240 },
              },
            },
            {
              id: 'file-csv',
              position: { x: 40, y: 500 },
              data: {
                kind: 'file',
                question: 'metrics.csv',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'data/metrics.csv',
                workspacePathStatus: 'matched',
                fileVersion: '9988776655443322',
                materialPreview: { kind: 'table', title: 'metrics.csv', size: 2048 },
              },
            },
            {
              id: 'exc-pdf',
              position: { x: 40, y: 640 },
              data: {
                kind: 'note',
                question: '第 3 页摘录：缓冲液浓度 50mM。',
                researchExcerpt: {
                  version: 1,
                  kind: 'pdf-text',
                  sourceKind: 'pdf',
                  sourceNodeId: 'file-pdf',
                  filename: 'protocol.pdf',
                  fileVersion: 'abcd1234ef567890',
                  page: 3,
                  anchor: { page: 3, quote: '缓冲液浓度 50mM' },
                },
              },
            },
            {
              id: 'rich-answer',
              position: { x: 380, y: 120 },
              data: {
                kind: 'thought',
                question: '请结合 @data/metrics.csv 核验实验结论',
                // Intentionally ZERO inline citation markers in model response!
                response: '结论已复核完成，此处未输出任何正文角标。',
                dshSessionId: 'sess-p1',
                dshTurnState: 'completed',
                turnProvenance: {
                  version: 1,
                  capturedAt: '2026-12-02T08:40:00.000Z',
                  strategyKind: 'continue',
                  carryParentNodeId: 'parent-node',
                  carryParentSessionId: 'sess-p1',
                  nodes: [
                    { nodeId: 'parent-node', passMode: 'session-carry', title: '父主线：初筛酶活结果', kind: 'thought' },
                    { nodeId: 'cited-node', passMode: 'output-citation', title: '对照分支：热稳定性测试', kind: 'thought', artifactPaths: ['reports/heat.md'] },
                    { nodeId: 'file-pdf', passMode: 'output-citation', title: 'protocol.pdf', kind: 'file', fileVersion: 'abcd1234ef567890' },
                    { nodeId: 'exc-pdf', passMode: 'output-citation', title: '第 3 页摘录：缓冲液浓度 50mM。', kind: 'note', excerptSourceNodeId: 'file-pdf' },
                  ],
                  materials: [
                    {
                      kind: 'file-ref',
                      nodeId: 'file-pdf',
                      name: 'protocol.pdf',
                      mention: '@docs/protocol.pdf',
                      summary: 'PDF 文档（14 页）',
                      resolvedPath: 'docs/protocol.pdf',
                      pathStatus: 'matched',
                      isDirectory: false,
                      selectedColumns: [],
                      materialKind: 'pdf',
                      structuralRange: { pageRanges: [{ start: 2, end: 4 }] },
                      pageCount: 14,
                      version: 'abcd1234ef567890',
                    },
                    {
                      kind: 'excerpt',
                      nodeId: 'exc-pdf',
                      text: '第 3 页摘录：缓冲液浓度 50mM。',
                      provenance: {
                        kind: 'pdf-text',
                        sourceKind: 'pdf',
                        sourceNodeId: 'file-pdf',
                        filename: 'protocol.pdf',
                        fileVersion: 'abcd1234ef567890',
                        page: 3,
                        anchor: { page: 3 },
                      },
                    },
                  ],
                  inlineWorkspaceMentions: [
                    { path: 'data/metrics.csv', isDirectory: false, mountedNodeId: 'file-csv', fileVersion: '9988776655443322' },
                    { path: 'scripts/check.py', isDirectory: false },
                  ],
                },
                toolReadReceipt: {
                  version: 1,
                  sessionId: 'sess-p1',
                  turn: 2,
                  extractedAt: '2026-12-02T08:41:00.000Z',
                  entries: [
                    {
                      id: 'c1',
                      kind: 'file-read',
                      tool: 'read',
                      status: 'ok',
                      path: 'data/metrics.csv',
                      lineRange: { start: 10, end: 35 },
                    },
                    {
                      id: 'c2',
                      kind: 'file-read',
                      tool: 'read',
                      status: 'error',
                      path: 'data/missing.csv',
                      errorDetail: 'ENOENT',
                    },
                    {
                      id: 'c3',
                      kind: 'command',
                      tool: 'bash',
                      status: 'ok',
                      summary: 'python3 scripts/check.py',
                    },
                    {
                      id: 'c4',
                      kind: 'artifact-write',
                      tool: 'write',
                      status: 'ok',
                      path: 'reports/final.md',
                    },
                    {
                      id: 'c5',
                      kind: 'evidence',
                      tool: 'submit_answer',
                      status: 'ok',
                      evidenceRecordId: 'ev-99',
                      summary: 'p=0.003',
                    },
                  ],
                },
              },
            },
            {
              id: 'no-tools-answer',
              position: { x: 380, y: 360 },
              data: {
                kind: 'thought',
                question: '直接推理对比',
                response: '纯文本回答。',
                dshTurnState: 'completed',
                turnProvenance: {
                  version: 1,
                  capturedAt: '2026-12-02T08:45:00.000Z',
                  strategyKind: 'create',
                  nodes: [
                    { nodeId: 'file-pdf', passMode: 'output-citation', title: 'protocol.pdf', kind: 'file', fileVersion: 'abcd1234ef567890' },
                  ],
                  materials: [
                    {
                      kind: 'file-ref',
                      nodeId: 'file-pdf',
                      name: 'protocol.pdf',
                      mention: '@docs/protocol.pdf',
                      summary: 'PDF 文档',
                      resolvedPath: 'docs/protocol.pdf',
                      pathStatus: 'matched',
                      isDirectory: false,
                      selectedColumns: [],
                      version: 'abcd1234ef567890',
                    },
                  ],
                  inlineWorkspaceMentions: [],
                },
                toolReadReceipt: {
                  version: 1,
                  sessionId: 'sess-no-tools',
                  turn: 1,
                  extractedAt: '2026-12-02T08:45:10.000Z',
                  entries: [],
                },
              },
            },
            {
              id: 'legacy-answer',
              position: { x: 380, y: 560 },
              data: {
                kind: 'thought',
                question: '旧版历史节点问题',
                response: '旧版历史节点回答。',
                dshTurnState: 'completed',
              },
            },
          ],
          edges: [],
        })!;

        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-111-ui',
          projectName: 'Drawer Provenance Test',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          projectRecovery: null,
          nodes: graph.nodes,
          edges: graph.edges,
          history: emptyHistory(),
          revision: 0,
          sourceReader: null,
        });

        const richNode = graph.nodes.find(n => n.id === 'rich-answer')!;
        const noToolsNode = graph.nodes.find(n => n.id === 'no-tools-answer')!;
        const legacyNode = graph.nodes.find(n => n.id === 'legacy-answer')!;

        const richDrawerHtml = renderToStaticMarkup(
          <CanvasRightDrawer node={richNode} onClose={() => {}} />,
        );
        const noToolsDrawerHtml = renderToStaticMarkup(
          <CanvasRightDrawer node={noToolsNode} onClose={() => {}} />,
        );
        const legacyDrawerHtml = renderToStaticMarkup(
          <CanvasRightDrawer node={legacyNode} onClose={() => {}} />,
        );

        // Verify interactive navigation handlers update workbench store accurately
        navigateProvenanceNode('parent-node');
        const focusParentTarget = useWorkbench.getState().focusRequest?.id ?? null;

        navigateProvenanceNode('cited-node');
        const focusCitedTarget = useWorkbench.getState().focusRequest?.id ?? null;

        navigateProvenanceMaterial('file-pdf');
        const readerMaterialNodeId = useWorkbench.getState().sourceReader?.nodeId ?? null;

        useWorkbench.getState().closeSourceReader();
        const excMat = richNode.data.turnProvenance!.materials[1];
        if (excMat.kind === 'excerpt') {
          navigateProvenanceExcerpt(excMat);
        }
        const readerAfterExcerpt = useWorkbench.getState().sourceReader;
        const readerExcerptNodeId = readerAfterExcerpt?.nodeId ?? null;
        const readerExcerptPage = readerAfterExcerpt?.highlight?.anchor?.page ?? null;

        useWorkbench.getState().closeSourceReader();
        navigateProvenanceReceiptFile(richNode.data.toolReadReceipt!.entries[0]);
        const readerAfterReceipt = useWorkbench.getState().sourceReader;
        const readerReceiptNodeId = readerAfterReceipt?.nodeId ?? null;
        const readerReceiptStartLine = readerAfterReceipt?.highlight?.anchor?.startLine ?? null;
        const readerReceiptEndLine = readerAfterReceipt?.highlight?.anchor?.endLine ?? null;

        return {
          richDrawerHtml,
          noToolsDrawerHtml,
          legacyDrawerHtml,
          navResults: {
            focusParentTarget,
            focusCitedTarget,
            readerMaterialNodeId,
            readerExcerptNodeId,
            readerExcerptPage,
            readerReceiptNodeId,
            readerReceiptStartLine,
            readerReceiptEndLine,
          },
        };
      }
    `,
  });

  try {
    const res = harness.exports.runDrawerProvenanceChecks();

    // 1. Rich answer with ZERO inline citations still displays full independent provenance & receipts
    assert.match(res.richDrawerHtml, /data-drawer-provenance-panel/);
    assert.match(res.richDrawerHtml, /来源与实读回执/);
    assert.match(res.richDrawerHtml, /data-provenance-input-snapshot/);
    assert.match(res.richDrawerHtml, /data-provenance-carry-parent/);
    assert.match(res.richDrawerHtml, /父主线：初筛酶活结果/);
    assert.match(res.richDrawerHtml, /sess-p1/);
    assert.match(res.richDrawerHtml, /data-provenance-cited-nodes/);
    assert.match(res.richDrawerHtml, /对照分支：热稳定性测试/);
    assert.match(res.richDrawerHtml, /reports\/heat\.md/);
    assert.match(res.richDrawerHtml, /data-provenance-materials/);
    assert.match(res.richDrawerHtml, /protocol\.pdf/);
    assert.match(res.richDrawerHtml, /abcd1234/);
    assert.match(res.richDrawerHtml, /data-provenance-excerpts/);
    assert.match(res.richDrawerHtml, /缓冲液浓度 50mM/);
    assert.match(res.richDrawerHtml, /data-provenance-inline-mentions/);
    assert.match(res.richDrawerHtml, /@data\/metrics\.csv/);
    assert.match(res.richDrawerHtml, /@scripts\/check\.py/);

    // Tool-read receipts: verified ok vs error clearly separated
    assert.match(res.richDrawerHtml, /data-provenance-tool-receipts/);
    assert.match(res.richDrawerHtml, /data-receipt-status="ok"/);
    assert.match(res.richDrawerHtml, /data-receipt-status="error"/);
    assert.match(res.richDrawerHtml, /L10–L35/);
    assert.match(res.richDrawerHtml, /data\/missing\.csv/);
    assert.match(res.richDrawerHtml, /ENOENT/);
    assert.match(res.richDrawerHtml, /python3 scripts\/check\.py/);
    assert.match(res.richDrawerHtml, /reports\/final\.md/);
    assert.match(res.richDrawerHtml, /ev-99/);

    // 2. Zero tool calls MUST honestly show "本回合未执行工具实读" and NEVER show prompt input protocol.pdf as a tool read
    assert.match(res.noToolsDrawerHtml, /data-provenance-no-tool-reads/);
    assert.match(res.noToolsDrawerHtml, /本回合未执行工具实读/);
    assert.doesNotMatch(res.noToolsDrawerHtml, /data-receipt-status="ok"/);

    // 3. Legacy node degrades gracefully without crashing
    assert.match(res.legacyDrawerHtml, /data-drawer-provenance-panel/);
    assert.match(res.legacyDrawerHtml, /data-provenance-no-tool-reads/);

    // 4. Interactive navigation wired cleanly to focusNode and single-instance Source Reader
    assert.equal(res.navResults.focusParentTarget, 'parent-node');
    assert.equal(res.navResults.focusCitedTarget, 'cited-node');
    assert.equal(res.navResults.readerMaterialNodeId, 'file-pdf');
    assert.equal(res.navResults.readerExcerptNodeId, 'file-pdf');
    assert.equal(res.navResults.readerExcerptPage, 3);
    assert.equal(res.navResults.readerReceiptNodeId, 'file-csv');
    assert.equal(res.navResults.readerReceiptStartLine, 10);
    assert.equal(res.navResults.readerReceiptEndLine, 35);
  } finally {
    await harness.dispose();
  }
});
