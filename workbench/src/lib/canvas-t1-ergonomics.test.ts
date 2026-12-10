import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripMarkdown } from './model.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_CSS_PATH = resolve(LIB_DIR, '../styles/workbench.css');

const TABLE_ONLY_MARKDOWN = [
  '| 研究问题 | 推荐方法 | 备注 |',
  '| --- | :--- | ---: |',
  '| 诊断组差异 | 回归调混杂 | 需控年龄 |',
  '| 连续指标随访 | 线性混合效应模型 | 随机截距 |',
  '| 病情转归 | Cox 生存分析 | 处理右删失 |',
].join('\n');

const PROSE_AND_TABLE_WITH_CITATION = [
  '基于样本结构，核心方法对比如下 [S1]：',
  '',
  TABLE_ONLY_MARKDOWN,
  '',
  '建议优先校验随机效应结构。',
].join('\n');

test('F6 compact preview: stripMarkdown and CompactCitationResponse summarize Markdown tables without raw pipe walls', async () => {
  const plain = stripMarkdown(TABLE_ONLY_MARKDOWN);
  assert.doesNotMatch(plain, /\|\s*---/, 'stripMarkdown must never emit raw GFM table delimiter syntax');
  assert.doesNotMatch(plain, /\|/, 'stripMarkdown must not emit raw pipe wall characters for tables');
  assert.match(plain, /表格/);
  assert.match(plain, /研究问题/);
  assert.match(plain, /推荐方法/);
  assert.match(plain, /3\s*行/);

  const mixed = stripMarkdown([
    '前导说明文字。',
    '',
    TABLE_ONLY_MARKDOWN,
    '',
    '后置总结。',
  ].join('\n'));
  assert.match(mixed, /前导说明文字/);
  assert.match(mixed, /表格（研究问题 \/ 推荐方法 \/ 备注，共 3 行）/);
  assert.match(mixed, /后置总结/);
  assert.doesNotMatch(mixed, /\|\s*---/);

  const harness = await loadTsxHarness<{
    renderTablePreviews: () => {
      compactWithCitationHtml: string;
      thoughtNoCitationHtml: string;
      thoughtWithCitationHtml: string;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 't1-table-preview-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
      import { CompactCitationResponse } from '../canvas/InlineCitationText.tsx';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { decodeGraph } from './model.ts';

      export function renderTablePreviews() {
        const mdCitation = ${JSON.stringify(PROSE_AND_TABLE_WITH_CITATION)};
        const mdPlain = ${JSON.stringify(`核心对照：\n\n${TABLE_ONLY_MARKDOWN}`)};
        const compactWithCitationHtml = renderToStaticMarkup(
          React.createElement(CompactCitationResponse, {
            markdown: mdCitation,
            context: { nodes: [] },
          }),
        );
        const graph = decodeGraph({
          nodes: [
            {
              id: 'tbl-plain',
              position: { x: 0, y: 0 },
              data: { kind: 'thought', question: '表格对比', response: mdPlain, dshTurnState: 'completed' },
            },
            {
              id: 'tbl-cite',
              position: { x: 400, y: 0 },
              data: { kind: 'thought', question: '带引用表格', response: mdCitation, dshTurnState: 'completed' },
            },
          ],
          edges: [],
        })!;
        const SeedZoom = ({ zoom, children }: { zoom: number; children: React.ReactNode }) => {
          const rfStore = useStoreApi();
          rfStore.getState().transform[2] = zoom;
          return React.createElement(React.Fragment, null, children);
        };
        const wrap = (el: React.ReactElement, zoom = 1) => renderToStaticMarkup(
          React.createElement(ReactFlowProvider, null, React.createElement(SeedZoom, { zoom }, el)),
        );
        return {
          compactWithCitationHtml,
          thoughtNoCitationHtml: wrap(React.createElement(ThoughtNodeCard, { id: 'tbl-plain', data: graph.nodes[0].data, selected: false })),
          thoughtWithCitationHtml: wrap(React.createElement(ThoughtNodeCard, { id: 'tbl-cite', data: graph.nodes[1].data, selected: false })),
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderTablePreviews();
    for (const html of [out.compactWithCitationHtml, out.thoughtNoCitationHtml, out.thoughtWithCitationHtml]) {
      assert.doesNotMatch(html, /\|\s*---/, 'rendered compact preview must not dump raw | --- | table delimiters');
      assert.match(html, /表格（研究问题 \/ 推荐方法 \/ 备注，共 3 行）/);
    }
    assert.match(out.compactWithCitationHtml, /data-inline-citation=/, 'surrounding prose citations must remain tokenized');
  } finally {
    await harness.dispose();
  }
});

test('F4 retry strip: reopened failed draft card keeps model/effort/reset in retry strip and exposes a single unified mode selector', async () => {
  const harness = await loadTsxHarness<{
    renderReopenedDraft: () => string;
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 't1-retry-strip-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
      import { CanvasDraftNodeCard } from '../canvas/CanvasDraftNodeCard.tsx';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';
      import { reopenFailedDshDraft } from './canvas-turn/index.ts';

      export function renderReopenedDraft() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'failed-retry-1',
              position: { x: 80, y: 80 },
              data: {
                kind: 'thought',
                question: '重新分析协变量残差',
                response: '',
                dshTurnState: 'error',
                dshTurnError: 'HTTP 504 Gateway Timeout',
                dshPreset: 'ptc',
                dshModel: 'deepseek-account::deepseek-r1',
                dshReasoningEffort: 'high',
              },
            },
          ],
          edges: [],
        })!;

        const init = useWorkbench.getInitialState();
        const prev = {
          ready: init.ready,
          source: init.source,
          projectId: init.projectId,
          readOnly: init.readOnly,
          presentation: init.presentation,
          switchingProject: init.switchingProject,
          nodes: init.nodes,
          edges: init.edges,
          agentPreset: init.agentPreset,
          agentModel: init.agentModel,
          agentReasoningEffort: init.agentReasoningEffort,
        };
        try {
          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-t1-retry',
            projectName: 'T1 Retry Test',
            readOnly: false,
            presentation: false,
            switchingProject: false,
            locale: 'zh',
            agentPreset: 'standard',
            agentModel: 'harness/agent',
            agentReasoningEffort: '',
            nodes: graph.nodes,
            edges: graph.edges,
            history: emptyHistory(),
          });
          reopenFailedDshDraft('failed-retry-1', { openChannelOverride: true });
          const reopened = useWorkbench.getState().nodes.find(n => n.id === 'failed-retry-1')!;
          Object.assign(init, {
            ready: true,
            source: 'project',
            projectId: 'proj-t1-retry',
            readOnly: false,
            presentation: false,
            switchingProject: false,
            nodes: useWorkbench.getState().nodes,
            edges: useWorkbench.getState().edges,
            agentPreset: 'standard',
            agentModel: 'harness/agent',
            agentReasoningEffort: '',
          });
          return renderToStaticMarkup(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(CanvasDraftNodeCard, {
                id: reopened.id,
                data: reopened.data,
                selected: true,
                type: 'workbench',
                dragging: false,
                zIndex: 0,
                isConnectable: true,
                positionAbsoluteX: 0,
                positionAbsoluteY: 0,
              }),
            ),
          );
        } finally {
          Object.assign(init, prev);
        }
      }
    `,
  });

  try {
    const html = harness.exports.renderReopenedDraft();
    assert.match(html, /data-draft-retry-channel-strip="failed-retry-1"/);
    assert.match(html, /data-draft-retry-model-select=""/);
    assert.match(html, /恢复默认/);
    assert.doesNotMatch(
      html,
      /data-draft-retry-preset-select/,
      'DraftRetryChannelStrip must NOT render a duplicate mode <select> above the bottom mode selector',
    );
    const modeTriggers = html.match(/data-domain-mode-trigger="draft"/g) ?? [];
    assert.equal(modeTriggers.length, 1, 'Reopened draft card must expose exactly one unified mode selector in its bottom bar');
    // Override badge in draft head must also omit internal provider:: prefix
    assert.match(html, /data-node-override-badge=""[^>]*>PTC 模式 · deepseek-r1 · 高</);
    assert.doesNotMatch(html, /data-node-override-badge=""[^>]*deepseek-account::/);
  } finally {
    await harness.dispose();
  }
});

test('F6 ThoughtNodeCard work-tier subtraction: omits duplicate summary, removes selection-injected card excerpt, moves excerpt to Right Drawer, and deduplicates rejected badge', async () => {
  const harness = await loadTsxHarness<{
    runChecks: () => {
      workUnselectedHtml: string;
      workSelectedHtml: string;
      overviewHtml: string;
      rejectedWorkOnlyHtml: string;
      rejectedOverviewHtml: string;
      replayWorkHtml: string;
      drawerWritableHtml: string;
      drawerReadOnlyHtml: string;
      drawerErrorHtml: string;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 't1-thought-card-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';

      export function runChecks() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 't-normal',
              position: { x: 0, y: 0 },
              data: {
                kind: 'thought',
                question: '如何设计双盲对照组？',
                response: '建议采用区组随机化并记录盲法揭盲条件。',
                summary: '区组随机化可降低基线失衡',
                dshTurnState: 'completed',
              },
            },
            {
              id: 't-rejected-only',
              position: { x: 400, y: 0 },
              data: {
                kind: 'thought',
                question: '尝试直接线性拟合非线性数据',
                response: '残差呈系统性偏倚，方案不可行。',
                dshTurnState: 'completed',
                rejectedExploration: {
                  rejectedAt: '2026-12-10T10:00:00Z',
                  reason: '残差存在明显二次项趋势',
                },
              },
            },
            {
              id: 't-replay',
              position: { x: 800, y: 0 },
              data: {
                kind: 'thought',
                question: '对比非线性样条拟合',
                response: '自然三次样条 AIC 下降 18.4。',
                dshTurnState: 'completed',
                replayOf: 't-rejected-only',
              },
            },
            {
              id: 't-err',
              position: { x: 1200, y: 0 },
              data: {
                kind: 'thought',
                question: '超时节点',
                response: '',
                dshTurnState: 'error',
                dshTurnError: 'HTTP 504',
                dshModel: 'deepseek-account::deepseek-r1',
              },
            },
          ],
          edges: [],
        })!;

        const init = useWorkbench.getInitialState();
        const prev = {
          ready: init.ready,
          source: init.source,
          projectId: init.projectId,
          readOnly: init.readOnly,
          presentation: init.presentation,
          switchingProject: init.switchingProject,
          nodes: init.nodes,
          edges: init.edges,
          viewport: init.viewport,
          zoomTier: init.zoomTier,
        };
        const setStore = (patch: Record<string, unknown>) => {
          useWorkbench.setState(patch);
          Object.assign(init, patch);
        };
        const SeedZoom = ({ zoom, children }: { zoom: number; children: React.ReactNode }) => {
          const rfStore = useStoreApi();
          rfStore.getState().transform[2] = zoom;
          return React.createElement(React.Fragment, null, children);
        };
        const wrap = (el: React.ReactElement, zoom = 1) => renderToStaticMarkup(
          React.createElement(ReactFlowProvider, null, React.createElement(SeedZoom, { zoom }, el)),
        );
        try {
          setStore({
            ready: true,
            source: 'project',
            projectId: 'proj-t1-card',
            readOnly: false,
            presentation: false,
            switchingProject: false,
            nodes: graph.nodes,
            edges: graph.edges,
            history: emptyHistory(),
            viewport: { x: 0, y: 0, zoom: 1 },
            zoomTier: 'work',
          });
          const normal = graph.nodes[0];
          const rejected = graph.nodes[1];
          const replay = graph.nodes[2];
          const errored = graph.nodes[3];

          const workUnselectedHtml = wrap(React.createElement(ThoughtNodeCard, { id: normal.id, data: normal.data, selected: false }));
          const workSelectedHtml = wrap(React.createElement(ThoughtNodeCard, { id: normal.id, data: normal.data, selected: true }));
          const rejectedWorkOnlyHtml = wrap(React.createElement(ThoughtNodeCard, { id: rejected.id, data: rejected.data, selected: false }));
          const replayWorkHtml = wrap(React.createElement(ThoughtNodeCard, { id: replay.id, data: replay.data, selected: false }));
          const drawerWritableHtml = wrap(React.createElement(CanvasRightDrawer, { node: normal, onClose: () => {} }));
          const drawerErrorHtml = wrap(React.createElement(CanvasRightDrawer, { node: errored, onClose: () => {} }));

          setStore({ readOnly: true });
          const drawerReadOnlyHtml = wrap(React.createElement(CanvasRightDrawer, { node: normal, onClose: () => {} }));

          setStore({ readOnly: false, viewport: { x: 0, y: 0, zoom: 0.35 }, zoomTier: 'overview' });
          const overviewHtml = wrap(React.createElement(ThoughtNodeCard, { id: normal.id, data: normal.data, selected: false }), 0.35);
          const rejectedOverviewHtml = wrap(React.createElement(ThoughtNodeCard, { id: rejected.id, data: rejected.data, selected: false }), 0.35);

          return {
            workUnselectedHtml,
            workSelectedHtml,
            overviewHtml,
            rejectedWorkOnlyHtml,
            rejectedOverviewHtml,
            replayWorkHtml,
            drawerWritableHtml,
            drawerReadOnlyHtml,
            drawerErrorHtml,
          };
        } finally {
          Object.assign(init, prev);
          useWorkbench.setState(prev);
        }
      }
    `,
  });

  try {
    const out = harness.exports.runChecks();

    // 1. Work tier omits redundant summary takeaway, while overview tier preserves summary
    assert.doesNotMatch(out.workUnselectedHtml, /data-node-takeaway|wb-takeaway|区组随机化可降低基线失衡/);
    assert.match(out.overviewHtml, /data-overview-summary=""[^>]*>区组随机化可降低基线失衡/);

    // 2. Work tier never dynamically injects ResearchAnswerExcerpt on selection (constant height)
    assert.doesNotMatch(out.workUnselectedHtml, /data-research-answer-excerpt|摘录回答原文/);
    assert.doesNotMatch(out.workSelectedHtml, /data-research-answer-excerpt|摘录回答原文/);

    // 3. Right Drawer carries ResearchAnswerExcerpt when writable, omits it when read-only
    assert.match(out.drawerWritableHtml, /data-research-answer-excerpt=""/);
    assert.match(out.drawerWritableHtml, /摘录回答原文/);
    assert.doesNotMatch(out.drawerReadOnlyHtml, /data-research-answer-excerpt|摘录回答原文/);

    // 4. Expanded work-tier rejected node shows inline .wb-rejected-reason without duplicating meta-strip pill
    assert.match(out.rejectedWorkOnlyHtml, /data-rejected-exploration-reason=""/);
    assert.match(out.rejectedWorkOnlyHtml, /残差存在明显二次项趋势/);
    assert.doesNotMatch(out.rejectedWorkOnlyHtml, /data-rejected-exploration-badge/);
    assert.doesNotMatch(out.rejectedWorkOnlyHtml, /data-node-meta-strip=/, 'rejected-only card needs no empty meta strip');
    // Overview tier keeps rejected pill since inline reason banner is not rendered in overview
    assert.match(out.rejectedOverviewHtml, /data-rejected-exploration-badge=""/);

    // 5. Comparative replay badge wording distinguishes status from bottom action button
    assert.match(out.replayWorkHtml, /data-comparative-replay-badge="t-rejected-only"[^>]*>对照重跑分支</);
    assert.match(out.replayWorkHtml, /data-comparative-replay-btn="t-replay"[^>]*>对照重跑</);

    // 6. Drawer error model label strips provider:: prefix
    assert.match(out.drawerErrorHtml, /模型：deepseek-r1/);
    assert.doesNotMatch(out.drawerErrorHtml, /deepseek-account::/);
  } finally {
    await harness.dispose();
  }
});

test('F1/F5/F4/F6: CardFullscreenModal, modal dialogs, and workbench.css enforce 3-theme fullscreen, fit-content dialog sizing, unclipped retry select, and shared Markdown rules', async () => {
  const harness = await loadTsxHarness<{
    renderModalsAndMarkdown: () => {
      fullscreenLightHtml: string;
      fullscreenPrecisionHtml: string;
      fullscreenCommandHtml: string;
      importDialogDarkHtml: string;
      quickSearchDarkHtml: string;
      markdownHtml: string;
      outsideClickInsideRect: boolean;
      outsideClickBackdrop: boolean;
      outsideClickZeroRect: boolean;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 't1-modals-markdown-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { CardFullscreenModal, isClickOutsideDialog } from '../canvas/CardFullscreenModal.tsx';
      import { CanvasImportDialog } from '../canvas/CanvasImportDialog.tsx';
      import { CanvasQuickSearch } from '../canvas/CanvasQuickSearch.tsx';
      import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
      import { useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';

      export function renderModalsAndMarkdown() {
        const fakeRoot = {} as unknown as ShadowRoot;
        const init = useWorkbench.getInitialState();
        const prev = {
          ready: init.ready,
          source: init.source,
          projectId: init.projectId,
          readOnly: init.readOnly,
          presentation: init.presentation,
          switchingProject: init.switchingProject,
          theme: init.theme,
          nodes: init.nodes,
          edges: init.edges,
        };
        const setTheme = (theme: 'archival-light' | 'precision-dark' | 'command-dark') => {
          const patch = {
            ready: true,
            source: 'project' as const,
            projectId: 'proj-t1-modal',
            readOnly: false,
            presentation: false,
            switchingProject: false,
            theme,
            nodes: [],
            edges: [],
            history: emptyHistory(),
          };
          useWorkbench.setState(patch);
          Object.assign(init, patch);
        };

        try {
          const sampleMd = [
            '# 标题一',
            '',
            '## 标题二',
            '',
            '- 要点甲',
            '- 要点乙',
            '',
            '1. 步骤一',
            '2. 步骤二',
            '',
            '> 引用说明',
            '',
            '\`\`\`ts',
            'const x = 1;',
            '\`\`\`',
          ].join('\\n');

          setTheme('archival-light');
          const fullscreenLightHtml = renderToStaticMarkup(
            React.createElement(
              CardFullscreenModal,
              { open: true, title: '全屏精读测试', root: fakeRoot, onClose: () => {} },
              React.createElement('div', { className: 'wb-drawer-markdown' }, React.createElement(SafeMarkdownView, { text: sampleMd })),
            ),
          );

          setTheme('precision-dark');
          const fullscreenPrecisionHtml = renderToStaticMarkup(
            React.createElement(
              CardFullscreenModal,
              { open: true, title: '暗色精读测试', root: fakeRoot, onClose: () => {} },
              React.createElement('pre', { className: 'wb-fullscreen-text' }, '便签正文'),
            ),
          );
          const importDialogDarkHtml = renderToStaticMarkup(
            React.createElement(CanvasImportDialog, {
              open: true,
              position: { x: 0, y: 0 },
              root: fakeRoot,
              workspaceId: null,
              onClose: () => {},
            }),
          );
          const quickSearchDarkHtml = renderToStaticMarkup(
            React.createElement(CanvasQuickSearch, {
              open: true,
              root: fakeRoot,
              onClose: () => {},
              onNewNode: () => {},
              onImport: () => {},
            }),
          );

          setTheme('command-dark');
          const fullscreenCommandHtml = renderToStaticMarkup(
            React.createElement(
              CardFullscreenModal,
              { open: true, title: '指挥暗色测试', root: fakeRoot, onClose: () => {} },
              React.createElement('div', { className: 'wb-composed-body' }, '组合视图块'),
            ),
          );

          const markdownHtml = renderToStaticMarkup(React.createElement(SafeMarkdownView, { text: sampleMd }));

          const boxRect = { left: 100, right: 500, top: 80, bottom: 400, width: 400, height: 320 } as DOMRect;
          const zeroRect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } as DOMRect;
          return {
            fullscreenLightHtml,
            fullscreenPrecisionHtml,
            fullscreenCommandHtml,
            importDialogDarkHtml,
            quickSearchDarkHtml,
            markdownHtml,
            outsideClickInsideRect: isClickOutsideDialog({ clientX: 110, clientY: 90 }, boxRect),
            outsideClickBackdrop: isClickOutsideDialog({ clientX: 40, clientY: 90 }, boxRect),
            outsideClickZeroRect: isClickOutsideDialog({ clientX: 0, clientY: 0 }, zeroRect),
          };
        } finally {
          Object.assign(init, prev);
          useWorkbench.setState(prev);
        }
      }
    `,
    portalInline: true,
  });

  try {
    const out = harness.exports.renderModalsAndMarkdown();

    // F1: Native <dialog> semantics + 3-theme propagation + light dismiss attribute
    assert.match(out.fullscreenLightHtml, /<dialog[^>]*class="wb-root wb-card-fullscreen-dialog[^"]*"/);
    assert.match(out.fullscreenLightHtml, /data-theme="archival-light"/);
    assert.match(out.fullscreenPrecisionHtml, /data-theme="precision-dark"/);
    assert.match(out.fullscreenCommandHtml, /data-theme="command-dark"/);
    assert.match(out.fullscreenLightHtml, /closedby="any"/);
    assert.match(out.fullscreenLightHtml, /aria-labelledby="[^"]+"/);
    assert.match(out.fullscreenLightHtml, /<h1[^>]*class="wb-card-fullscreen-title"[^>]*>全屏精读测试<\/h1>/);
    assert.doesNotMatch(out.fullscreenLightHtml, /\baria-modal=/, 'native modal <dialog> must not add redundant aria-modal');
    assert.doesNotMatch(out.fullscreenLightHtml, /\brole="dialog"/, 'native modal <dialog> must not add redundant role="dialog"');
    assert.match(out.fullscreenLightHtml, /data-card-fullscreen-close=""/);
    assert.match(out.fullscreenLightHtml, /class="wb-card-fullscreen-body"/);

    // Light-dismiss hit-testing protects clicks inside dialog padding while dismissing backdrop clicks
    assert.equal(out.outsideClickInsideRect, false);
    assert.equal(out.outsideClickBackdrop, true);
    assert.equal(out.outsideClickZeroRect, true);

    // F5: Modal dialogs propagate active theme and declarative closedby
    assert.match(out.importDialogDarkHtml, /data-canvas-import-dialog=""/);
    assert.match(out.importDialogDarkHtml, /data-theme="precision-dark"/);
    assert.match(out.importDialogDarkHtml, /closedby="any"/);
    assert.match(out.quickSearchDarkHtml, /data-canvas-quick-search=""/);
    assert.match(out.quickSearchDarkHtml, /data-theme="precision-dark"/);
    assert.match(out.quickSearchDarkHtml, /closedby="any"/);

    // F6: Markdown structure emitted under shared .wb-markdown-view across surfaces
    assert.match(out.markdownHtml, /class="markdownText wb-markdown-view"/);
    assert.match(out.markdownHtml, /<h1[^>]*>标题一<\/h1>/);
    assert.match(out.markdownHtml, /<ul><li><span>要点甲<\/span><\/li>/);
    assert.match(out.markdownHtml, /<ol[^>]*><li><span>步骤一<\/span><\/li>/);
    assert.match(out.markdownHtml, /<blockquote><p>引用说明<\/p><\/blockquote>/);
    assert.match(out.markdownHtml, /class="wb-md-code-block"/);
  } finally {
    await harness.dispose();
  }

  // Stylesheet stop-bleed invariants in workbench.css
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');

  // F5: .wb-root full-height & paper background decoupled from <dialog> & :host dark theme propagation
  assert.match(css, /\.wb-root:not\(dialog\)\s*\{[^}]*height:\s*100%[^}]*background:\s*var\(--color-paper\)/);
  assert.match(css, /dialog\.wb-root\s*\{[^}]*height:\s*fit-content/);
  assert.match(css, /dialog\.wb-source-reader-fullscreen[\s\S]*?h-\[92vh\]/);
  assert.match(css, /:host\(\[data-theme="precision-dark"\]\)[\s\S]*?--color-paper:\s*#0a0f14/);
  assert.match(css, /:host\(\[data-theme="command-dark"\]\)[\s\S]*?--color-paper:\s*#050c17/);
  assert.doesNotMatch(css, /\.wb-quick-search-list\s*\{[^}]*max-h-\[340px\]/);
  assert.match(css, /\.wb-quick-search-list\s*\{[^}]*max-h-\[calc\(85vh-/);

  // F1: Fullscreen modal selectors + backdrop + scroll containment
  assert.match(css, /\.wb-card-fullscreen-dialog\s*\{/);
  assert.match(css, /\.wb-card-fullscreen-inner\s*\{/);
  assert.match(css, /\.wb-card-fullscreen-head\s*\{/);
  assert.match(css, /\.wb-card-fullscreen-body\s*\{[^}]*overflow-y-auto/);
  assert.match(css, /dialog\.wb-card-fullscreen-dialog::backdrop[\s\S]*?overscroll-behavior:\s*contain/);
  assert.match(css, /dialog\.wb-card-fullscreen-dialog:not\(\[open\]\)[\s\S]*?display:\s*none/);

  // F4: Retry channel select specificity overrides .wb-root select py-1.5
  assert.match(css, /\.wb-root select\.wb-draft-retry-select\s*\{[^}]*h-7[^}]*py-0/);

  // F6: Thought card question/response hierarchy & hoisted cross-surface .wb-markdown-view rules
  assert.match(css, /\.wb-question\s*\{/);
  assert.match(css, /\.wb-question--lead\s*\{/);
  assert.match(css, /\.wb-response\s*\{/);
  assert.match(css, /\.wb-drawer-markdown\s*\{/);
  assert.doesNotMatch(css, /\.wb-reader-text-container\s+\.wb-markdown-view\s+ul/);
  assert.match(css, /(?:^|\n)\s*\.wb-markdown-view\s+ul\s*\{[^}]*list-disc/);
  assert.match(css, /(?:^|\n)\s*\.wb-markdown-view\s+ol\s*\{[^}]*list-decimal/);
  assert.match(css, /(?:^|\n)\s*\.wb-markdown-view\s+blockquote\s*\{/);
  assert.match(css, /(?:^|\n)\s*\.wb-markdown-view\s+\.wb-md-code-block\s*\{/);
  assert.match(css, /(?:^|\n)\s*\.wb-markdown-view\s+\.wb-md-table-wrap\s*\{/);
});
