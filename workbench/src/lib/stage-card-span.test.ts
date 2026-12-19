import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';

function makeStageCard(overrides: Partial<ReportStageCard> = {}): ReportStageCard {
  return {
    id: overrides.id ?? 'card-1',
    kind: overrides.kind ?? 'artifact',
    title: overrides.title ?? 'Exploration Card',
    badge: overrides.badge ?? '生成式探索',
    source: overrides.source ?? 'session_artifact',
    status: overrides.status ?? 'ready',
    pinned: overrides.pinned ?? false,
    stale: overrides.stale ?? false,
    ...overrides,
  };
}

test('Issue #282 (F3): single visible card on Exploration Stage always resolves to full span', async () => {
  const { resolveCardSpan } = await import('../session/ReportStageCard.tsx');

  assert.equal(
    resolveCardSpan(makeStageCard({ span: undefined }), { visibleCardCount: 1 }),
    'full',
  );
  assert.equal(
    resolveCardSpan(makeStageCard({ span: 'half' }), { visibleCardCount: 1 }),
    'full',
  );
  assert.equal(
    resolveCardSpan(makeStageCard({ span: 'compact' }), { visibleCardCount: 1 }),
    'full',
  );
  assert.equal(
    resolveCardSpan(makeStageCard({ span: 'wide' }), { visibleCardCount: 1 }),
    'full',
  );
  assert.equal(
    resolveCardSpan(makeStageCard({ span: 'full' }), { visibleCardCount: 1 }),
    'full',
  );
});

test('Issue #282 (F3): multi-card layout widens undeclared cards containing DataTable, table block, or companion table', async () => {
  const { resolveCardSpan } = await import('../session/ReportStageCard.tsx');

  const dataTableCode = [
    'tbl = DataTable(["sample", "group", "dose", "mean", "p"], [["S1", "A", 10, 0.82, 0.01]])',
    'root = Stack([tbl])',
  ].join('\n');

  const nestedTabsDataTableCode = [
    '$tab = "tbl"',
    'kpi = Metric("N", 120)',
    'tbl = DataTable(["sample", "score"], [["S1", 0.9]])',
    't1 = TabItem("kpi", "Overview", kpi)',
    't2 = TabItem("tbl", "Detail", tbl)',
    'root = Tabs([t1, t2], $tab)',
  ].join('\n');

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: dataTableCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g2', kind: 'generative_layout', payload: { code: nestedTabsDataTableCode } }],
      }),
      { visibleCardCount: 3 },
    ),
    'wide',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        table: {
          columns: ['id', 'metric', 'delta'],
          rows: [['r1', 12.4, 0.8]],
          totalRows: 1,
          truncated: false,
        },
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [
          {
            id: 't1',
            kind: 'table',
            payload: { columns: ['id', 'value'], rows: [['a', 1]], totalRows: 1, truncated: false },
          },
        ],
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );

  // Single-arg backwards compatibility: explicit span preserved, content-aware default applies without options
  assert.equal(resolveCardSpan({ span: 'compact' }), 'compact');
  assert.equal(resolveCardSpan({ span: undefined }), 'half');
  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: dataTableCode } }],
      }),
    ),
    'wide',
  );
});

test('Issue #282 (F3): multi-card layout widens undeclared cards with >= 2 interactive controls, keeps simple/single-control cards half, and preserves explicit span', async () => {
  const { resolveCardSpan } = await import('../session/ReportStageCard.tsx');

  const threeControlsCode = [
    '$alpha = 0.05',
    '$query = ""',
    '$onlySig = true',
    'c1 = Slider("Alpha", $alpha, 0.01, 0.2, 0.01)',
    'c2 = SearchInput("Search gene", $query, "Filter...")',
    'c3 = Switch("Significant only", $onlySig)',
    'controls = Grid([c1, c2, c3], 3)',
    'root = Stack([controls])',
  ].join('\n');

  const filterSelectAndToggleCode = [
    '$arm = "A"',
    '$mode = "raw"',
    'c1 = FilterSelect("Arm", $arm, ["A", "B"])',
    'c2 = ToggleGroup("Mode", $mode, ["raw", "norm"])',
    'root = Stack([c1, c2])',
  ].join('\n');

  const singleControlCode = [
    '$alpha = 0.05',
    'c1 = Slider("Alpha", $alpha, 0.01, 0.2, 0.01)',
    'm1 = Metric("Hits", 14)',
    'root = Stack([c1, m1])',
  ].join('\n');

  const simpleKpiCode = [
    'k1 = KpiStrip([{ label: "Samples", value: 120 }, { label: "Pass Rate", value: "96%" }])',
    'note = Callout("note", "Summary", "All checks passed.")',
    'root = Stack([k1, note])',
  ].join('\n');

  const invalidCode = 'x = Query("SELECT * FROM secret")';

  // >= 2 interactive controls in phytory-ui -> 'wide'
  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g-controls', kind: 'generative_layout', payload: { code: threeControlsCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g-filters', kind: 'generative_layout', payload: { code: filterSelectAndToggleCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );

  // >= 2 card-level filter controls -> 'wide'
  assert.equal(
    resolveCardSpan(
      makeStageCard({
        filters: [
          { key: 'arm', label: 'Arm', type: 'select', required: false, options: [{ value: 'A', label: 'A' }] },
          { key: 'only_sig', label: 'Significant', type: 'boolean', required: false },
        ],
        blocks: [{ id: 's1', kind: 'summary', markdown: 'Filtered summary.' }],
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );

  // 1 card-level filter + 1 phytory-ui control = 2 total interactive controls -> 'wide'
  assert.equal(
    resolveCardSpan(
      makeStageCard({
        filters: [
          { key: 'arm', label: 'Arm', type: 'select', required: false, options: [{ value: 'A', label: 'A' }] },
        ],
        blocks: [{ id: 'g-one', kind: 'generative_layout', payload: { code: singleControlCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );

  // Single interactive control or simple KPI/prose -> 'half'
  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g-single', kind: 'generative_layout', payload: { code: singleControlCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'half',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g-kpi', kind: 'generative_layout', payload: { code: simpleKpiCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'half',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 's-prose', kind: 'summary', markdown: 'Plain summary note.' }],
      }),
      { visibleCardCount: 2 },
    ),
    'half',
  );

  // Security-rejected / invalid code fails closed to 'half'
  assert.equal(
    resolveCardSpan(
      makeStageCard({
        blocks: [{ id: 'g-bad', kind: 'generative_layout', payload: { code: invalidCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'half',
  );

  // Explicit span in multi-card layout is always preserved even with tables or multi-controls
  assert.equal(
    resolveCardSpan(
      makeStageCard({
        span: 'half',
        blocks: [{ id: 'g-controls', kind: 'generative_layout', payload: { code: threeControlsCode } }],
      }),
      { visibleCardCount: 2 },
    ),
    'half',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        span: 'compact',
        table: { columns: ['a', 'b'], rows: [['x', 1]], totalRows: 1, truncated: false },
      }),
      { visibleCardCount: 2 },
    ),
    'compact',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        span: 'full',
        blocks: [{ id: 's-prose', kind: 'summary', markdown: 'Explicit full card.' }],
      }),
      { visibleCardCount: 2 },
    ),
    'full',
  );

  assert.equal(
    resolveCardSpan(
      makeStageCard({
        span: 'wide',
        blocks: [{ id: 's-prose', kind: 'summary', markdown: 'Explicit wide card.' }],
      }),
      { visibleCardCount: 2 },
    ),
    'wide',
  );
});

test('Issue #282 (F3): WorkspaceReportStage applies single-card full span and multi-card auto-wide/half/explicit spans in overview grid', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { WorkspaceReportStage } = await import('../session/WorkspaceReportStage.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { useWorkbench } = await import('../store.ts');

  const renderLive = (element: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(element);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  const prevWb = useWorkbench.getState();
  const wsId = 'ws-issue-282-auto-span';

  const dataTableCode = [
    'tbl = DataTable(["sample", "arm", "dose", "mean", "p"], [["S1", "A", 10, 0.82, 0.01]])',
    'root = Stack([tbl])',
  ].join('\n');

  const multiControlCode = [
    '$alpha = 0.05',
    '$query = ""',
    '$sig = true',
    'c1 = Slider("Alpha", $alpha, 0.01, 0.2, 0.01)',
    'c2 = SearchInput("Gene", $query, "Search...")',
    'c3 = Switch("Sig only", $sig)',
    'row = Grid([c1, c2, c3], 3)',
    'root = Stack([row])',
  ].join('\n');

  const simpleKpiCode = [
    'k = KpiStrip([{ label: "Samples", value: 48 }])',
    'root = Stack([k])',
  ].join('\n');

  const renderStage = () =>
    renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );

  const extractCardArticleTag = (html: string, cardId: string): string => {
    const re = new RegExp(`<article[^>]*data-report-stage-card="${cardId}"[^>]*>`);
    const match = re.exec(html);
    assert.ok(match, `expected article tag for card "${cardId}"`);
    return match[0];
  };

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh',
      route: 'session',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: 'sess-282',
    });
    useSessionStageStore.getState().reset();

    // 1. Single visible card (undeclared span) -> full
    useSessionStageStore.getState().reset();
    useSessionStageStore.getState().seedStageState(wsId, { loadedOnce: true });
    useSessionStageStore.getState().seedCards(wsId, [
      makeStageCard({
        id: 'solo-gen',
        title: 'Solo Generative Card',
        blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: simpleKpiCode } }],
      }),
    ]);
    const soloDefaultTag = extractCardArticleTag(renderStage(), 'solo-gen');
    assert.match(soloDefaultTag, /data-card-span="full"/);
    assert.match(soloDefaultTag, /wb-report-span-full/);

    // 2. Single visible card with explicit narrower span ('half') -> still overridden to full
    useSessionStageStore.getState().reset();
    useSessionStageStore.getState().seedStageState(wsId, { loadedOnce: true });
    useSessionStageStore.getState().seedCards(wsId, [
      makeStageCard({
        id: 'solo-half',
        span: 'half',
        title: 'Solo Explicit Half Card',
        blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: simpleKpiCode } }],
      }),
    ]);
    const soloHalfTag = extractCardArticleTag(renderStage(), 'solo-half');
    assert.match(soloHalfTag, /data-card-span="full"/);
    assert.match(soloHalfTag, /wb-report-span-full/);

    // 3. Multi-card grid: DataTable -> wide, >=2 controls -> wide, simple KPI -> half, explicit compact -> compact
    useSessionStageStore.getState().reset();
    useSessionStageStore.getState().seedStageState(wsId, { loadedOnce: true });
    useSessionStageStore.getState().seedCards(wsId, [
      makeStageCard({
        id: 'multi-table',
        title: 'DataTable Exploration',
        blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: dataTableCode } }],
      }),
      makeStageCard({
        id: 'multi-controls',
        title: 'Multi-Control Exploration',
        blocks: [{ id: 'g2', kind: 'generative_layout', payload: { code: multiControlCode } }],
      }),
      makeStageCard({
        id: 'multi-simple',
        title: 'Simple KPI Card',
        blocks: [{ id: 'g3', kind: 'generative_layout', payload: { code: simpleKpiCode } }],
      }),
      makeStageCard({
        id: 'multi-explicit-compact',
        span: 'compact',
        title: 'Explicit Compact Card With Table',
        table: { columns: ['a', 'b'], rows: [['x', 1]], totalRows: 1, truncated: false },
        blocks: [{ id: 's4', kind: 'summary', markdown: 'Compact summary' }],
      }),
    ]);
    const multiHtml = renderStage();
    const tableTag = extractCardArticleTag(multiHtml, 'multi-table');
    const controlsTag = extractCardArticleTag(multiHtml, 'multi-controls');
    const simpleTag = extractCardArticleTag(multiHtml, 'multi-simple');
    const compactTag = extractCardArticleTag(multiHtml, 'multi-explicit-compact');

    assert.match(tableTag, /data-card-span="wide"/);
    assert.match(tableTag, /wb-report-span-wide/);
    assert.match(controlsTag, /data-card-span="wide"/);
    assert.match(controlsTag, /wb-report-span-wide/);
    assert.match(simpleTag, /data-card-span="half"/);
    assert.match(simpleTag, /wb-report-span-half/);
    assert.match(compactTag, /data-card-span="compact"/);
    assert.match(compactTag, /wb-report-span-compact/);
  } finally {
    useSessionStageStore.getState().reset();
    useWorkbench.setState(prevWb);
  }
});
