import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

test('Slice C: SafeMarkdownView, CanvasRightDrawer, and compact ThoughtNodeCard render verified vs self-annotated inline citations safely, preserve code/math/link immunity & Source Reader plain rendering, and route verified clicks without forging self-annotated jumps', async () => {
  const harness = await loadTsxHarness<{
    runInlineCitationUiChecks: () => {
      sourceReaderMdHtml: string;
      drawerHtml: string;
      compactHtml: string;
      navResults: {
        nodeClick: unknown;
        focusNodeId: string | null;
        pdfPageClick: unknown;
        pdfReaderNodeId: string | null;
        pdfReaderPage: number | null;
        mdLineClick: unknown;
        mdReaderNodeId: string | null;
        mdReaderStartLine: number | null;
        mdReaderEndLine: number | null;
        pptxSlideClick: unknown;
        pptxReaderNodeId: string | null;
        pptxReaderSlide: number | null;
        excerptClick: unknown;
        excerptReaderNodeId: string | null;
        excerptReaderPage: number | null;
        selfAnnotatedClick: unknown;
        selfAnnotatedFocusChanged: boolean;
        selfAnnotatedReaderOpened: boolean;
        selfAnnotatedNotice: string | null;
        unmountedVerifiedClick: unknown;
        unmountedReaderOpened: boolean;
      };
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'ticket-112-ui-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';
      import { buildTurnProvenanceSnapshot } from './turn-provenance.ts';
      import { resolveInlineCitation, type InlineCitationContext } from './inline-citations.ts';
      import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { CompactCitationResponse, navigateInlineCitation } from '../canvas/InlineCitationText.tsx';

      export function runInlineCitationUiChecks() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'parent-node',
              position: { x: 40, y: 40 },
              data: {
                kind: 'thought',
                question: '父主线：初筛酶活条件',
                response: '父回答',
                dshSessionId: 'sess-ui-1',
              },
            },
            {
              id: 'file-pdf',
              position: { x: 40, y: 200 },
              data: {
                kind: 'file',
                question: 'protocol.pdf',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'docs/protocol.pdf',
                workspacePathStatus: 'matched',
                fileVersion: 'sha256-pdf-ui',
                pageCount: 12,
                materialPreview: { kind: 'pdf', title: 'protocol.pdf', size: 10240, pageCount: 12 },
              },
            },
            {
              id: 'file-md',
              position: { x: 40, y: 340 },
              data: {
                kind: 'file',
                question: 'notes.md',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'docs/notes.md',
                workspacePathStatus: 'matched',
                fileVersion: 'sha256-md-ui',
                lineCount: 60,
                materialPreview: { kind: 'markdown', title: 'notes.md', size: 2048, lineCount: 60 },
              },
            },
            {
              id: 'file-pptx',
              position: { x: 40, y: 480 },
              data: {
                kind: 'file',
                question: 'deck.pptx',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'slides/deck.pptx',
                workspacePathStatus: 'matched',
                fileVersion: 'sha256-pptx-ui',
                slideCount: 10,
                materialPreview: { kind: 'pptx', title: 'deck.pptx', size: 40960, slideCount: 10 },
              },
            },
            {
              id: 'exc-pdf',
              position: { x: 40, y: 620 },
              data: {
                kind: 'note',
                question: '缓冲液浓度 50mM。',
                researchExcerpt: {
                  version: 1,
                  kind: 'pdf-text',
                  sourceKind: 'pdf',
                  sourceNodeId: 'file-pdf',
                  filename: 'protocol.pdf',
                  fileVersion: 'sha256-pdf-ui',
                  page: 4,
                  anchor: { page: 4, quote: '缓冲液浓度 50mM。' },
                },
              },
            },
          ],
          edges: [],
        })!;

        const provenance = buildTurnProvenanceSnapshot({
          question: '请综合核验并参考 @data/unread.csv',
          strategy: {
            kind: 'continue',
            sessionId: 'sess-ui-1',
            preset: 'standard',
            carryParentId: 'parent-node',
            compileContext: false,
            extraSourceIds: ['file-pdf', 'file-md', 'file-pptx', 'exc-pdf'],
          },
          sourceNodeIds: ['parent-node', 'file-pdf', 'file-md', 'file-pptx', 'exc-pdf'],
          nodes: graph.nodes,
          materials: [
            {
              kind: 'file-ref',
              nodeId: 'file-pdf',
              name: 'protocol.pdf',
              mention: '@docs/protocol.pdf',
              summary: 'PDF（12 页）',
              resolvedPath: 'docs/protocol.pdf',
              pathStatus: 'matched',
              isDirectory: false,
              selectedColumns: [],
              materialKind: 'pdf',
              pageCount: 12,
              version: 'sha256-pdf-ui',
            },
            {
              kind: 'file-ref',
              nodeId: 'file-md',
              name: 'notes.md',
              mention: '@docs/notes.md',
              summary: 'MD（60 行）',
              resolvedPath: 'docs/notes.md',
              pathStatus: 'matched',
              isDirectory: false,
              selectedColumns: [],
              materialKind: 'markdown',
              version: 'sha256-md-ui',
            },
            {
              kind: 'file-ref',
              nodeId: 'file-pptx',
              name: 'deck.pptx',
              mention: '@slides/deck.pptx',
              summary: 'PPTX（10 页幻灯片）',
              resolvedPath: 'slides/deck.pptx',
              pathStatus: 'matched',
              isDirectory: false,
              selectedColumns: [],
              materialKind: 'pptx',
              version: 'sha256-pptx-ui',
            },
            {
              kind: 'excerpt',
              nodeId: 'exc-pdf',
              text: '缓冲液浓度 50mM。',
              provenance: {
                kind: 'pdf-text',
                sourceKind: 'pdf',
                sourceNodeId: 'file-pdf',
                filename: 'protocol.pdf',
                fileVersion: 'sha256-pdf-ui',
                page: 4,
                anchor: { page: 4, quote: '缓冲液浓度 50mM。' },
              },
            },
          ],
          capturedAt: '2026-12-02T10:00:00.000Z',
        });

        const toolReadReceipt = {
          version: 1 as const,
          sessionId: 'sess-ui-1',
          turn: 2,
          extractedAt: '2026-12-02T10:01:00.000Z',
          entries: [
            { id: 'c1', kind: 'file-read' as const, tool: 'read_pdf', status: 'ok' as const, path: 'docs/protocol.pdf' },
            { id: 'c2', kind: 'file-read' as const, tool: 'read', status: 'ok' as const, path: 'docs/notes.md', lineRange: { start: 10, end: 30 } },
            { id: 'c3', kind: 'file-read' as const, tool: 'read', status: 'ok' as const, path: 'slides/deck.pptx' },
            { id: 'c4', kind: 'file-read' as const, tool: 'read', status: 'ok' as const, path: 'scripts/unmounted.py' },
          ],
        };

        const answerMarkdown = [
          '关键结论来自 [N1]、[S1:p3]、[S2:L12-20]、[S3:slide5] 和摘录 [E1]，并复核了 @scripts/unmounted.py。',
          '',
          '以下须降级为自注：越界页码 [S1:p999]、未读文件 [M1] 与未知短码 [S99]。',
          '',
          '免疫边界：行内代码 \`[S1:p3] [S99]\`、数学公式 $a_{[N1]}$、链接 [外部说明 [S1]](https://example.com) 与原始 HTML <script>alert(1)</script> 均不得误解析或注入。',
          '',
          '\`\`\`ts',
          'const ignored = "[N1] [S1:p3] [S99]";',
          '\`\`\`',
        ].join('\\n');

        const answerNode = decodeGraph({
          nodes: [
            {
              id: 'answer-node',
              position: { x: 420, y: 120 },
              data: {
                kind: 'thought',
                question: '请综合核验并参考 @data/unread.csv',
                response: answerMarkdown,
                dshSessionId: 'sess-ui-1',
                dshTurnState: 'completed',
                turnProvenance: provenance,
                toolReadReceipt,
              },
            },
          ],
          edges: [],
        })!.nodes[0];

        const allNodes = [...graph.nodes, answerNode];
        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'p-112-ui',
          projectName: 'Slice3 UI Test',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          projectRecovery: null,
          nodes: allNodes,
          edges: [],
          history: emptyHistory(),
          revision: 0,
          sourceReader: null,
          focusRequest: null,
        });

        // 1. Plain SafeMarkdownView (without citationContext, e.g. Source Reader) MUST stay untouched!
        const sourceReaderMdHtml = renderToStaticMarkup(
          <SafeMarkdownView text="文档里的普通方括号 [N1] 和 [S1:p3] 与 @docs/protocol.pdf 不得变成角标。" />,
        );

        // 2. CanvasRightDrawer renders verified & self-annotated pills AND preserves independent TurnProvenancePanel
        const drawerHtml = renderToStaticMarkup(
          <CanvasRightDrawer node={answerNode} onClose={() => {}} />,
        );

        // 3. Compact ThoughtNodeCard response renders verified & self-annotated pills while keeping code/math/links immune
        const ctx: InlineCitationContext = { provenance, toolReadReceipt, nodes: allNodes };
        const compactHtml = renderToStaticMarkup(
          <CompactCitationResponse markdown={answerMarkdown} context={ctx} />,
        );

        // 4. Click navigation checks
        const nodeClick = navigateInlineCitation(resolveInlineCitation('[N1]', ctx)!, { provenance });
        const focusNodeId = useWorkbench.getState().focusRequest?.id ?? null;

        useWorkbench.getState().closeSourceReader();
        const pdfPageClick = navigateInlineCitation(resolveInlineCitation('[S1:p3]', ctx)!, { provenance });
        const pdfReaderNodeId = useWorkbench.getState().sourceReader?.nodeId ?? null;
        const pdfReaderPage = useWorkbench.getState().sourceReader?.highlight?.anchor?.page ?? null;

        useWorkbench.getState().closeSourceReader();
        const mdLineClick = navigateInlineCitation(resolveInlineCitation('[S2:L12-20]', ctx)!, { provenance });
        const mdReaderNodeId = useWorkbench.getState().sourceReader?.nodeId ?? null;
        const mdReaderStartLine = useWorkbench.getState().sourceReader?.highlight?.anchor?.startLine ?? null;
        const mdReaderEndLine = useWorkbench.getState().sourceReader?.highlight?.anchor?.endLine ?? null;

        useWorkbench.getState().closeSourceReader();
        const pptxSlideClick = navigateInlineCitation(resolveInlineCitation('[S3:slide5]', ctx)!, { provenance });
        const pptxReaderNodeId = useWorkbench.getState().sourceReader?.nodeId ?? null;
        const pptxReaderSlide = useWorkbench.getState().sourceReader?.highlight?.anchor?.slideNumber ?? null;

        useWorkbench.getState().closeSourceReader();
        const excerptClick = navigateInlineCitation(resolveInlineCitation('[E1]', ctx)!, { provenance });
        const excerptReaderNodeId = useWorkbench.getState().sourceReader?.nodeId ?? null;
        const excerptReaderPage = useWorkbench.getState().sourceReader?.highlight?.anchor?.page ?? null;

        // Self-annotated click MUST NOT focus any node or open Source Reader!
        useWorkbench.setState({ focusRequest: null, sourceReader: null });
        let selfAnnotatedNotice: string | null = null;
        const selfAnnotatedClick = navigateInlineCitation(resolveInlineCitation('[S1:p999]', ctx)!, {
          provenance,
          notify: (_tone, msg) => { selfAnnotatedNotice = msg; },
        });
        const selfAnnotatedFocusChanged = useWorkbench.getState().focusRequest !== null;
        const selfAnnotatedReaderOpened = useWorkbench.getState().sourceReader !== null;

        // Verified unmounted @path click does not forge a non-existent Source Reader target
        useWorkbench.setState({ sourceReader: null });
        const unmountedVerifiedClick = navigateInlineCitation(resolveInlineCitation('@scripts/unmounted.py', ctx)!, {
          provenance,
        });
        const unmountedReaderOpened = useWorkbench.getState().sourceReader !== null;

        return {
          sourceReaderMdHtml,
          drawerHtml,
          compactHtml,
          navResults: {
            nodeClick,
            focusNodeId,
            pdfPageClick,
            pdfReaderNodeId,
            pdfReaderPage,
            mdLineClick,
            mdReaderNodeId,
            mdReaderStartLine,
            mdReaderEndLine,
            pptxSlideClick,
            pptxReaderNodeId,
            pptxReaderSlide,
            excerptClick,
            excerptReaderNodeId,
            excerptReaderPage,
            selfAnnotatedClick,
            selfAnnotatedFocusChanged,
            selfAnnotatedReaderOpened,
            selfAnnotatedNotice,
            unmountedVerifiedClick,
            unmountedReaderOpened,
          },
        };
      }
    `,
  });

  try {
    const res = harness.exports.runInlineCitationUiChecks();

    // 1. Source Reader plain SafeMarkdownView has ZERO citation pills
    assert.doesNotMatch(res.sourceReaderMdHtml, /data-inline-citation/);
    assert.match(res.sourceReaderMdHtml, /\[N1\]/);

    // 2. Drawer SafeMarkdownView renders verified & self-annotated pills with honest tooltips and zero XSS
    assert.match(res.drawerHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[N1\]"/);
    assert.match(res.drawerHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[S1:p3\]"/);
    assert.match(res.drawerHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[S2:L12-20\]"/);
    assert.match(res.drawerHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[S3:slide5\]"/);
    assert.match(res.drawerHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[E1\]"/);
    assert.match(res.drawerHtml, /data-inline-citation="verified"[^>]*data-citation-raw="@scripts\/unmounted\.py"/);
    assert.match(res.drawerHtml, /data-inline-citation="self-annotated"[^>]*data-citation-raw="\[S1:p999\]"/);
    assert.match(res.drawerHtml, /data-inline-citation="self-annotated"[^>]*data-citation-raw="\[M1\]"/);
    assert.match(res.drawerHtml, /data-inline-citation="self-annotated"[^>]*data-citation-raw="\[S99\]"/);
    assert.match(res.drawerHtml, /模型自注 · 未经工具实读核验/);
    // Zero raw HTML injection
    assert.doesNotMatch(res.drawerHtml, /<script>alert\(1\)<\/script>/);
    assert.match(res.drawerHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    // Code block & inline code & link stay completely immune from pill injection
    assert.match(res.drawerHtml, /<code>\[S1:p3\] \[S99\]<\/code>/);
    assert.match(res.drawerHtml, /const ignored = &quot;\[N1\] \[S1:p3\] \[S99\]&quot;;/);
    assert.match(res.drawerHtml, /<a href="https:\/\/example\.com\/"[^>]*>外部说明 \[S1\]<\/a>/);
    // Independent deterministic TurnProvenancePanel remains intact + shows short codes
    assert.match(res.drawerHtml, /data-drawer-provenance-panel/);
    assert.match(res.drawerHtml, /data-provenance-input-snapshot/);
    assert.match(res.drawerHtml, /data-provenance-tool-receipts/);
    assert.match(res.drawerHtml, /data-provenance-shortcode="N1"/);
    assert.match(res.drawerHtml, /data-provenance-shortcode="S1"/);
    assert.match(res.drawerHtml, /data-provenance-shortcode="E1"/);

    // 3. Compact ThoughtNodeCard response renders verified/self-annotated pills while keeping inline code & links immune!
    assert.match(res.compactHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[N1\]"/);
    assert.match(res.compactHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[S1:p3\]"/);
    assert.match(res.compactHtml, /data-inline-citation="self-annotated"[^>]*data-citation-raw="\[S1:p999\]"/);
    // Exact pill count in compactHtml: 6 verified + 3 self-annotated = 9 pills (none leaked from code/math/link!)
    const compactPillCount = (res.compactHtml.match(/data-inline-citation=/g) ?? []).length;
    assert.equal(compactPillCount, 9, `Expected exactly 9 pills in compact response (code/math/link immune), got ${compactPillCount}`);

    // 4. Click navigation checks
    assert.equal(res.navResults.focusNodeId, 'parent-node');
    assert.equal(res.navResults.pdfReaderNodeId, 'file-pdf');
    assert.equal(res.navResults.pdfReaderPage, 3);
    assert.equal(res.navResults.mdReaderNodeId, 'file-md');
    assert.equal(res.navResults.mdReaderStartLine, 12);
    assert.equal(res.navResults.mdReaderEndLine, 20);
    assert.equal(res.navResults.pptxReaderNodeId, 'file-pptx');
    assert.equal(res.navResults.pptxReaderSlide, 5);
    assert.equal(res.navResults.excerptReaderNodeId, 'file-pdf');
    assert.equal(res.navResults.excerptReaderPage, 4);

    // Self-annotated pill MUST NOT trigger focusNode or openSourceReader
    assert.deepEqual(res.navResults.selfAnnotatedClick, { navigated: false, reason: 'self-annotated' });
    assert.equal(res.navResults.selfAnnotatedFocusChanged, false);
    assert.equal(res.navResults.selfAnnotatedReaderOpened, false);
    assert.match(res.navResults.selfAnnotatedNotice ?? '', /模型自注 · 未经工具实读核验/);

    // Unmounted verified path does not forge a Source Reader open
    assert.deepEqual(res.navResults.unmountedVerifiedClick, { navigated: false, reason: 'unmounted-path' });
    assert.equal(res.navResults.unmountedReaderOpened, false);
  } finally {
    await harness.dispose();
  }
});

test('ThoughtNodeCard and CanvasRightDrawer pass carried-session ancestor receipts (stopping at output-citation cuts) into inline citation rendering', async () => {
  const harness = await loadTsxHarness<{
    runCarriedUiChecks: () => {
      carryCardHtml: string;
      carryDrawerHtml: string;
      cutCardHtml: string;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'inline-citations-carried-ui-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';
      import { buildTurnProvenanceSnapshot } from './turn-provenance.ts';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';

      export function runCarriedUiChecks() {
        const base = decodeGraph({
          nodes: [
            {
              id: 'file-pdf',
              position: { x: 0, y: 0 },
              data: {
                kind: 'file',
                question: 'assay.pdf',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'docs/assay.pdf',
                workspacePathStatus: 'matched',
                fileVersion: 'sha-assay',
                pageCount: 10,
                materialPreview: { kind: 'pdf', title: 'assay.pdf', size: 4096, pageCount: 10 },
              },
            },
          ],
          edges: [],
        })!;

        const parentProv = buildTurnProvenanceSnapshot({
          requestNodeId: 'parent-t1',
          question: '读取协议',
          strategy: { kind: 'create', preset: 'standard', compileContext: true, passMode: 'output-citation' },
          sourceNodeIds: ['file-pdf'],
          nodes: base.nodes,
          materials: [{
            kind: 'file-ref',
            nodeId: 'file-pdf',
            name: 'assay.pdf',
            mention: '@docs/assay.pdf',
            summary: 'PDF（10 页）',
            resolvedPath: 'docs/assay.pdf',
            pathStatus: 'matched',
            isDirectory: false,
            selectedColumns: [],
            materialKind: 'pdf',
            pageCount: 10,
            version: 'sha-assay',
          }],
          capturedAt: '2026-12-02T10:00:00Z',
        });

        const graph = decodeGraph({
          nodes: [
            base.nodes[0],
            {
              id: 'parent-t1',
              position: { x: 200, y: 0 },
              data: {
                kind: 'thought',
                question: '父回合读盘',
                response: '已读 [S1:p3]',
                dshTurnState: 'completed',
                dshSessionId: 'sess-c1',
                turnProvenance: parentProv,
                toolReadReceipt: {
                  version: 1,
                  sessionId: 'sess-c1',
                  turn: 1,
                  extractedAt: '2026-12-02T10:01:00Z',
                  entries: [{ id: 'r1', kind: 'file-read', tool: 'read_pdf', status: 'ok', path: 'docs/assay.pdf' }],
                },
              },
            },
            {
              id: 'child-carry',
              position: { x: 500, y: 0 },
              data: {
                kind: 'thought',
                question: '会话延续追问',
                response: '延续引用 [S1:p3] 得到复核结论。',
                dshTurnState: 'completed',
                dshSessionId: 'sess-c1',
                turnProvenance: {
                  version: 1,
                  capturedAt: '2026-12-02T10:02:00Z',
                  carryParentNodeId: 'parent-t1',
                  carryParentSessionId: 'sess-c1',
                  strategyKind: 'continue',
                  nodes: [{ nodeId: 'parent-t1', passMode: 'session-carry', title: '父回合读盘', shortCode: 'N1' }],
                  materials: [],
                  inlineWorkspaceMentions: [],
                  shortCodeIndex: [{ code: 'N1', kind: 'node', nodeId: 'parent-t1', label: '父回合读盘' }],
                },
                toolReadReceipt: { version: 1, sessionId: 'sess-c1', turn: 2, extractedAt: '2026-12-02T10:03:00Z', entries: [] },
              },
            },
            {
              id: 'child-cut',
              position: { x: 500, y: 200 },
              data: {
                kind: 'thought',
                question: '输出引用分支',
                response: '截断分支自注 [S1:p3]。',
                dshTurnState: 'completed',
                dshSessionId: 'sess-cut',
                turnProvenance: parentProv,
                toolReadReceipt: { version: 1, sessionId: 'sess-cut', turn: 1, extractedAt: '2026-12-02T10:03:00Z', entries: [] },
              },
            },
          ],
          edges: [
            { id: 'e-carry', source: 'parent-t1', target: 'child-carry', data: { contextPassMode: 'session-carry' } },
            { id: 'e-cut', source: 'parent-t1', target: 'child-cut', data: { contextPassMode: 'output-citation' } },
          ],
        })!;

        const init = useWorkbench.getInitialState();
        const prevNodes = init.nodes;
        const prevEdges = init.edges;
        try {
          init.nodes = graph.nodes;
          init.edges = graph.edges;
          useWorkbench.setState({
            ready: true,
            projectId: 'proj-carry-ui',
            source: 'project',
            readOnly: false,
            nodes: graph.nodes,
            edges: graph.edges,
            history: emptyHistory(),
          });
          const carryNode = graph.nodes.find(n => n.id === 'child-carry')!;
          const cutNode = graph.nodes.find(n => n.id === 'child-cut')!;
          const carryCardHtml = renderToStaticMarkup(
            React.createElement(ReactFlowProvider, null, React.createElement(ThoughtNodeCard, { id: carryNode.id, data: carryNode.data, selected: false })),
          );
          const carryDrawerHtml = renderToStaticMarkup(
            React.createElement(ReactFlowProvider, null, React.createElement(CanvasRightDrawer, { node: carryNode, onClose: () => {} })),
          );
          const cutCardHtml = renderToStaticMarkup(
            React.createElement(ReactFlowProvider, null, React.createElement(ThoughtNodeCard, { id: cutNode.id, data: cutNode.data, selected: false })),
          );
          return { carryCardHtml, carryDrawerHtml, cutCardHtml };
        } finally {
          init.nodes = prevNodes;
          init.edges = prevEdges;
        }
      }
    `,
  });

  try {
    const res = harness.exports.runCarriedUiChecks();
    assert.match(res.carryCardHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[S1:p3\]"/);
    assert.match(res.carryDrawerHtml, /data-inline-citation="verified"[^>]*data-citation-raw="\[S1:p3\]"/);
    assert.match(res.cutCardHtml, /data-inline-citation="self-annotated"[^>]*data-citation-raw="\[S1:p3\]"/);
  } finally {
    await harness.dispose();
  }
});
