import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { resetWorkbenchStore, syncWorkbenchSsrState } from './test-adapters.ts';
import { enableTsxSsrEnvironment } from './test-tsx-ssr.ts';
import { decodeGraph } from './model.ts';
import { compareRevisionInvariance } from './academic/revision-invariance.ts';

const restoreTsxEnv = enableTsxSsrEnvironment({ portalInline: true });
const CJK_RE = /[\u4e00-\u9fff]/;

function syncZustandSsr<T extends object>(
  store: { setState: (partial: Partial<T>) => void; getState: () => T; getInitialState: () => T },
  partial: Partial<T>,
): () => void {
  const prevInitial = { ...store.getInitialState() };
  const prevCurrent = { ...store.getState() };
  store.setState(partial);
  Object.assign(store.getInitialState(), store.getState());
  return () => {
    store.setState(prevCurrent);
    Object.assign(store.getInitialState(), prevInitial);
  };
}

after(() => {
  resetWorkbenchStore();
  restoreTsxEnv();
});

const SAMPLE_LITERATURE_AUDIT = {
  schema_version: 'literature-review/1' as const,
  topic: 'CRISPR drought resilience',
  query_summary: 'PubMed + Crossref 2020-2025',
  prisma: { identified: 42, deduplicated: 30, screened: 12, included: 4 },
  sources_queried: ['PubMed', 'Crossref'],
  sources_unavailable: [{ source: 'OpenAlex', reason: 'HTTP 503 timeout' }],
  items: [
    {
      id: 'lit-1',
      title: 'Drought response signaling in Arabidopsis',
      authors: ['Alice Chen', 'Bob Lee', 'Carol Wu'],
      year: 2024,
      venue: 'Nature Plants',
      doi: '10.1038/s41477-024-00001-x',
      source: 'PubMed',
      status: 'verified_fulltext' as const,
      local_pdf_path: 'papers/chen2024.pdf',
      abstract_snippet: 'Measured stomatal conductance under osmotic stress.',
    },
    {
      id: 'lit-2',
      title: 'Retracted study on osmotic tolerance',
      authors: ['Dan Park'],
      year: 2021,
      venue: 'Plant J',
      doi: '10.1111/tpj.00002',
      source: 'Crossref',
      status: 'retracted' as const,
      retraction_note: 'Image duplication notice 2023',
    },
    {
      id: 'lit-3',
      title: 'Unverified preprint candidate',
      authors: [],
      year: null,
      source: 'PubMed',
      status: 'unverified' as const,
    },
    {
      id: 'lit-4',
      title: 'Abstract-only field study',
      authors: ['Eve Lin', 'Frank Ho'],
      year: 2023,
      source: 'Crossref',
      status: 'abstract_only' as const,
    },
  ],
  artifacts: [
    { kind: 'bibtex', workspace_path: 'research/lit/refs.bib' },
  ],
  provenance: {
    evidence_boundary: 'external_not_evidence' as const,
    script_ref: 'scripts/lit_audit.py',
    fetched_at: '2026-01-10T10:00:00Z',
  },
};

const SAMPLE_PEER_REVIEW = {
  schema_version: 'paper-review/1' as const,
  read_only: true as const,
  review_scope: 'four_dimension' as const,
  draft_path: 'research/drafts/manuscript.md',
  audit_source_path: 'research/paper-audits/audit.md',
  summary: { major: 1, minor: 1, polish: 2 },
  items: [
    {
      id: 'rev-1',
      dimension: 'evidence_boundary' as const,
      severity: 'major' as const,
      location: 'Results §2.1 L18',
      issue: 'Causal claim exceeds observational design.',
      suggestion: 'Downgrade to association language.',
      claim_boundary_flag: true,
    },
    {
      id: 'rev-2',
      dimension: 'methods_stats' as const,
      severity: 'minor' as const,
      location: 'Methods §1.3 L42',
      issue: 'Specify multiple-testing correction method.',
      suggestion: 'State Benjamini-Hochberg FDR threshold.',
      claim_boundary_flag: false,
    },
    {
      id: 'rev-3',
      dimension: 'narrative_structure' as const,
      severity: 'polish' as const,
      location: 'Discussion §4.2 L88',
      issue: 'Tighten transition to limitations paragraph.',
      suggestion: 'Lead with sample size limitation.',
      claim_boundary_flag: false,
    },
    {
      id: 'rev-4',
      dimension: 'prose_humanizer' as const,
      severity: 'polish' as const,
      location: 'Abstract L4',
      issue: 'Remove repetitive framing clause.',
      suggestion: 'State primary metric directly.',
      claim_boundary_flag: false,
    },
  ],
  artifacts: [
    { kind: 'review_memo' as const, workspace_path: 'research/reviews/memo.md' },
  ],
};

test('Tail #223 Seam 1: academic specialty cards & banners render cleanly in EN without Chinese leakage and preserve ZH parity', async () => {
  const { LiteratureAuditCard, InvalidAcademicCard } = await import('../academic/LiteratureAuditCard.tsx');
  const { PeerReviewChecklistCard } = await import('../academic/PeerReviewChecklistCard.tsx');
  const { RevisionInvarianceBanner } = await import('../academic/RevisionInvarianceBanner.tsx');
  const { DraftPerspectiveForkBar } = await import('../academic/DraftPerspectiveForkBar.tsx');
  const { ArtifactPathChips } = await import('../academic/ArtifactPathChips.tsx');

  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-ac',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '/paper-draft @research/drafts/manuscript.md',
          response: 'Draft ready at @research/drafts/manuscript.md',
          dshTurnState: 'completed',
          literatureAuditState: {
            '0:CRISPR drought resilience': { selectedIds: ['lit-1', 'lit-3'], retractedConfirmedIds: [] },
          },
          paperReviewState: {
            '0:research/drafts/manuscript.md': { 'rev-1': { decision: 'partial', note: 'Adjust wording' } },
          },
        },
      },
    ],
    edges: [],
  })!;

  const diffCheck = compareRevisionInvariance({
    beforeText: 'Sample n = 48, p < 0.01, DOI 10.1038/s41477-024-00001-x, verdict: supported',
    afterText: 'Sample n = 52, p < 0.05, DOI 10.1038/s41477-024-99999-x, verdict: inconclusive',
  });
  const okCheck = compareRevisionInvariance({
    beforeText: 'Sample n = 48, p < 0.01',
    afterText: 'Cohort n = 48 with p < 0.01',
  });

  try {
    // EN checks — zero Chinese leakage
    syncWorkbenchSsrState({ ready: true, locale: 'en', nodes: graph.nodes, edges: graph.edges });

    const litCompactEn = renderToStaticMarkup(createElement(LiteratureAuditCard, {
      nodeId: 'n-ac',
      auditIndex: 0,
      payload: SAMPLE_LITERATURE_AUDIT,
      variant: 'compact',
      onOpenDrawer: () => {},
      onOpenFullscreen: () => {},
    }));
    const litDrawerEn = renderToStaticMarkup(createElement(LiteratureAuditCard, {
      nodeId: 'n-ac',
      auditIndex: 0,
      payload: SAMPLE_LITERATURE_AUDIT,
      variant: 'drawer',
    }));
    const invalidEn = renderToStaticMarkup(createElement(InvalidAcademicCard, {
      errors: ['Missing required field'],
      rawPayload: { bad: true },
    }));
    const revCompactEn = renderToStaticMarkup(createElement(PeerReviewChecklistCard, {
      nodeId: 'n-ac',
      reviewIndex: 0,
      payload: SAMPLE_PEER_REVIEW,
      variant: 'compact',
      onOpenDrawer: () => {},
      onOpenFullscreen: () => {},
    }));
    const revDrawerEn = renderToStaticMarkup(createElement(PeerReviewChecklistCard, {
      nodeId: 'n-ac',
      reviewIndex: 0,
      payload: SAMPLE_PEER_REVIEW,
      variant: 'drawer',
    }));
    const invOkEn = renderToStaticMarkup(createElement(RevisionInvarianceBanner, {
      nodeId: 'n-ac',
      check: okCheck,
      variant: 'drawer',
    }));
    const invDiffEn = renderToStaticMarkup(createElement(RevisionInvarianceBanner, {
      nodeId: 'n-ac',
      check: diffCheck,
      variant: 'drawer',
    }));
    const forkBarEn = renderToStaticMarkup(createElement(DraftPerspectiveForkBar, {
      nodeId: 'n-ac',
      data: graph.nodes[0].data,
      variant: 'drawer',
    }));
    const chipsEn = renderToStaticMarkup(createElement(ArtifactPathChips, {
      sourceNodeId: 'n-ac',
      artifacts: SAMPLE_LITERATURE_AUDIT.artifacts,
      variant: 'drawer',
    }));

    for (const [label, html] of [
      ['LiteratureAuditCard compact', litCompactEn],
      ['LiteratureAuditCard drawer', litDrawerEn],
      ['InvalidAcademicCard', invalidEn],
      ['PeerReviewChecklistCard compact', revCompactEn],
      ['PeerReviewChecklistCard drawer', revDrawerEn],
      ['RevisionInvarianceBanner ok', invOkEn],
      ['RevisionInvarianceBanner diff', invDiffEn],
      ['DraftPerspectiveForkBar', forkBarEn],
      ['ArtifactPathChips', chipsEn],
    ] as const) {
      assert.doesNotMatch(html, CJK_RE, `${label} in EN must not leak Chinese characters:\n${html}`);
    }

    assert.match(litDrawerEn, /External literature/);
    assert.match(litDrawerEn, /Verified/);
    assert.match(revDrawerEn, /Read-only review/);
    assert.match(revDrawerEn, /Accept/);
    assert.match(invOkEn, /Fact invariance passed/);
    assert.match(invDiffEn, /Fact drift alert/);
    assert.match(forkBarEn, /Fork review by perspective/);
    assert.match(chipsEn, /Mount as source card/);

    // ZH parity checks
    syncWorkbenchSsrState({ ready: true, locale: 'zh', nodes: graph.nodes, edges: graph.edges });
    const litDrawerZh = renderToStaticMarkup(createElement(LiteratureAuditCard, {
      nodeId: 'n-ac',
      auditIndex: 0,
      payload: SAMPLE_LITERATURE_AUDIT,
      variant: 'drawer',
    }));
    const revDrawerZh = renderToStaticMarkup(createElement(PeerReviewChecklistCard, {
      nodeId: 'n-ac',
      reviewIndex: 0,
      payload: SAMPLE_PEER_REVIEW,
      variant: 'drawer',
    }));
    const invDiffZh = renderToStaticMarkup(createElement(RevisionInvarianceBanner, {
      nodeId: 'n-ac',
      check: diffCheck,
      variant: 'drawer',
    }));

    assert.match(litDrawerZh, /外部文献 · 非冻结证据库记录/);
    assert.match(revDrawerZh, /只读审稿 · 未改原稿/);
    assert.match(invDiffZh, /事实差异告警/);
  } finally {
    resetWorkbenchStore();
  }
});

test('Tail #223 Seam 2: triage, promotion, work-item projection, diagnostic loop, and drawer work-item editor render cleanly in EN and preserve ZH parity', async () => {
  const { TriageCreateDialog } = await import('../canvas/TriageCreateDialog.tsx');
  const { TriageWorkPanel } = await import('../canvas/TriageWorkPanel.tsx');
  const { WorkItemPromotionDialog } = await import('../canvas/WorkItemPromotionDialog.tsx');
  const { WorkItemNodeCard } = await import('../canvas/nodes/WorkItemNodeCard.tsx');
  const { DiagnosticLoopCard } = await import('../canvas/nodes/DiagnosticLoopCard.tsx');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');

  const triageItem = {
    id: 'TR-001',
    kind: 'triage' as const,
    domain: 'research' as const,
    slug: 'tr-001-batch-drift',
    title: 'Batch drift investigation',
    body: '## Triage Notes\n### Confirmed Facts\n- CSV rows dropped on import\n### Open Questions\n- Should threshold be 5%?\n',
    state: 'needs-info' as const,
    relativePath: '.phytory/work/triage/TR-001.md',
    etag: 'etag-1',
    claimedBy: 'alice',
    blockedBy: ['TR-000'],
    triageMeta: {
      category: 'research-lead' as const,
      briefPresent: false,
      closed: false,
      outOfScopeRef: '.phytory/out-of-scope/duplicate-csv.md',
    },
    extensions: { 'bio-pack': {} },
  };

  const readyTriageItem = {
    ...triageItem,
    id: 'TR-002',
    state: 'ready-for-agent' as const,
    triageMeta: {
      category: 'bug' as const,
      briefPresent: true,
      closed: false,
    },
  };

  const diagItem = {
    id: 'DIAG-001',
    kind: 'diagnostic' as const,
    domain: 'engineering' as const,
    slug: 'diag-001-nan',
    title: 'NaN variance in normalization',
    body: 'Reproduced on cohort B',
    state: 'in_progress' as const,
    relativePath: '.phytory/work/diagnostics/DIAG-001.md',
    etag: 'etag-d1',
    redReproRecorded: true,
    diagnostic: {
      phase: 1 as const,
      redRepros: [
        {
          id: 'r1',
          kind: 'unit-test' as const,
          command: 'pytest tests/test_norm.py',
          exitCode: 1,
          status: 'failed' as const,
          output: 'AssertionError: NaN encountered',
          recordedAt: '2026-01-10T10:00:00Z',
        },
      ],
      minimization: { command: 'pytest -k nan', inputSummary: '3 rows', notes: 'isolated', updatedAt: null },
      hypotheses: [
        { id: 'h1', rank: 1, statement: 'Zero variance denominator', falsificationTest: 'Check std == 0', status: 'testing' as const, excluded: false },
      ],
      probes: [
        { id: 'p1', tag: '[DEBUG-var]', hypothesisId: 'h1', variable: 'std_eps', observation: 'std was 0', verdict: 'supported' as const, recordedAt: '2026-01-10T10:01:00Z' },
      ],
      regressionFix: { command: 'pytest tests/test_norm.py', exitCode: 0, status: 'passed' as const, output: '1 passed', summary: 'Guarded zero std', recordedAt: null },
      missingSeamFinding: { recorded: false, summary: '', targetPath: '', recordedAt: null },
      cleanupChecklist: [
        { id: 'remove_debug_probes', label: '已移除全部 [DEBUG-<tag>] 调试探针和临时插桩代码', required: true, checked: false },
        { id: 'clean_temp_logs', label: '已清理临时排错日志、差分脚本与临时复现文件', required: true, checked: true },
      ],
      redactionCount: 2,
    },
  };

  const graph = decodeGraph({
    nodes: [
      { id: 'thought-src', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Check variance bug', response: 'Found NaN in col 3', dshTurnState: 'completed' } },
      { id: 'wi:TR-001', position: { x: 320, y: 0 }, data: { kind: 'thought', question: triageItem.title, response: triageItem.body } },
      { id: 'wi:parse-err', position: { x: 640, y: 0 }, data: { kind: 'thought' } },
      { id: 'wi:DIAG-001', position: { x: 960, y: 0 }, data: { kind: 'thought', question: diagItem.title, response: diagItem.body } },
    ],
    edges: [],
  })!;

  graph.nodes[1].data.workItemProjection = {
    item: triageItem,
    blockers: ['TR-000'],
    isFrontier: false,
    isAttention: false,
    activeLease: { runId: 'run-42' },
    isRecoverable: false,
    linkedArtifacts: [{ id: 'art-1', category: 'deliveries', packId: null, title: 'Brief A', relativePath: '.phytory/artifacts/deliveries/a.md', workItemIds: ['TR-001'], mtimeMs: 1 }],
  } as never;
  graph.nodes[2].data.workItemParseError = {
    fileName: 'TR-999.md',
    relativePath: '.phytory/work/triage/TR-999.md',
    line: 4,
    message: 'Unexpected YAML token',
    rawPreview: '---\nstate: [broken',
  } as never;
  graph.nodes[3].data.workItemProjection = {
    item: diagItem,
    blockers: [],
    isFrontier: true,
    isAttention: false,
    activeLease: null,
    isRecoverable: false,
    linkedArtifacts: [],
  } as never;

  try {
    syncWorkbenchSsrState({
      ready: true,
      locale: 'en',
      projectId: 'p-seam2',
      phytoryWorkspaceId: 'ws-seam2',
      nodes: graph.nodes,
      edges: graph.edges,
      selectedId: 'wi:TR-001',
      triageCreatePromptOpen: true,
      promotionPrompt: { sourceNodeId: 'thought-src' },
      workItemConflicts: {
        'TR-001': {
          workItemId: 'TR-001',
          relativePath: '.phytory/work/triage/TR-001.md',
          diskTitle: 'Disk title',
          localTitle: 'Local title',
          diskBody: 'line A',
          localBody: 'line B',
          diskEtag: 'etag-2',
        },
      },
    } as never);

    const createDlgEn = renderToStaticMarkup(createElement(TriageCreateDialog));
    const triagePanelNeedsInfoEn = renderToStaticMarkup(createElement(TriageWorkPanel, {
      nodeId: 'wi:TR-001',
      item: triageItem as never,
      missingBriefHint: 'State updated; structured Brief is still missing.',
      onDismissMissingBriefHint: () => {},
    }));
    const triagePanelReadyEn = renderToStaticMarkup(createElement(TriageWorkPanel, {
      nodeId: 'wi:TR-001',
      item: readyTriageItem as never,
      missingBriefHint: null,
      onDismissMissingBriefHint: () => {},
    }));
    const promoteDlgEn = renderToStaticMarkup(createElement(WorkItemPromotionDialog));
    const workCardEn = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(WorkItemNodeCard, {
      id: 'wi:TR-001',
      data: graph.nodes[1].data,
      selected: false,
    } as never)));
    const parseErrCardEn = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(WorkItemNodeCard, {
      id: 'wi:parse-err',
      data: graph.nodes[2].data,
      selected: false,
    } as never)));
    const drawerWorkEn = renderToStaticMarkup(createElement(CanvasRightDrawer, {
      node: graph.nodes[3],
      initialTab: 'content',
      onClose: () => {},
    } as never));

    const diagPhasesEn: Array<[string, string]> = [];
    for (const phase of [1, 2, 3, 4, 5, 6] as const) {
      const phaseItem = { ...diagItem, diagnostic: { ...diagItem.diagnostic, phase } };
      diagPhasesEn.push([
        `DiagnosticLoopCard phase ${phase}`,
        renderToStaticMarkup(createElement(DiagnosticLoopCard, {
          nodeId: 'wi:DIAG-001',
          item: phaseItem as never,
          readOnly: false,
        })),
      ]);
    }

    for (const [label, html] of [
      ['TriageCreateDialog', createDlgEn],
      ['TriageWorkPanel needs-info', triagePanelNeedsInfoEn],
      ['TriageWorkPanel ready', triagePanelReadyEn],
      ['WorkItemPromotionDialog', promoteDlgEn],
      ['WorkItemNodeCard', workCardEn],
      ['WorkItemNodeCard parseError', parseErrCardEn],
      ['CanvasRightDrawer work-item', drawerWorkEn],
      ...diagPhasesEn,
    ] as const) {
      assert.doesNotMatch(html, CJK_RE, `${label} in EN must not leak Chinese characters:\n${html}`);
    }

    assert.match(createDlgEn, /New triage item/);
    assert.match(promoteDlgEn, /Convert to work item/);
    assert.match(workCardEn, /Triage item/);
    assert.match(drawerWorkEn, /Human Wizard/);

    // ZH parity
    syncWorkbenchSsrState({
      ready: true,
      locale: 'zh',
      projectId: 'p-seam2',
      phytoryWorkspaceId: 'ws-seam2',
      nodes: graph.nodes,
      edges: graph.edges,
      selectedId: 'wi:TR-001',
      triageCreatePromptOpen: true,
      promotionPrompt: { sourceNodeId: 'thought-src' },
    } as never);
    assert.match(renderToStaticMarkup(createElement(TriageCreateDialog)), /新建接诊单/);
    assert.match(renderToStaticMarkup(createElement(WorkItemPromotionDialog)), /转为工作项/);
    assert.match(renderToStaticMarkup(createElement(CanvasRightDrawer, {
      node: graph.nodes[3],
      initialTab: 'content',
      onClose: () => {},
    } as never)), /工作项编辑与操作/);
  } finally {
    resetWorkbenchStore();
  }
});

test('Tail #223 Seam 3: wayfinder, spec/tickets/handoff, execution, review/delivery, slice controls, and delivery brief render cleanly in EN and preserve ZH parity', async () => {
  const { WayfinderOverviewHeader, WayfinderBottomPanels } = await import('../canvas/WayfinderMapPanels.tsx');
  const { WayfinderDecisionControls } = await import('../canvas/WayfinderDecisionControls.tsx');
  const { SpecRegionHeader, SpecRegionWorkflowPanel } = await import('../canvas/PhytorySpecTicketsPanel.tsx');
  const { WayfinderToSpecInlinePanel } = await import('../canvas/PhytorySpecHandoffPanel.tsx');
  const { getCanvasCopy } = await import('./canvas-i18n.ts');
  const { getSpecWorkflowCopy } = await import('./canvas-specialty-i18n.ts');
  const { SpecExecutionBar, SliceExecutionStatus } = await import('../canvas/PhytoryExecutionPanel.tsx');
  const { SpecReviewDeliveryPanel, SliceReviewDeliveryPanel, DeliveryBriefDrawerPanel } = await import('../canvas/PhytoryReviewDeliveryPanel.tsx');
  const { PhytorySliceControls } = await import('../canvas/PhytorySliceControls.tsx');
  const { DeliveryBriefCopilotSurface, PinnedDeliveryBriefNodeCard } = await import('../canvas/DeliveryBriefCopilotSurface.tsx');
  const { usePhytoryExecutionStore } = await import('./phytory-execution.ts');
  const { usePhytoryReviewDeliveryStore } = await import('./phytory-review-delivery.ts');

  const effortRegion = {
    regionId: 'region:effort:drought-map',
    kind: 'effort' as const,
    slug: 'drought-map',
    workItemId: 'EFF-01',
    title: 'Drought Tolerance Exploration',
    destination: 'Select validated osmotic screening panel',
    totalCount: 4,
    resolvedCount: 2,
    frontierCount: 1,
    fogItems: [{ id: 'fog-1', text: 'Batch normalization baseline' }],
    outOfScopeItems: [{ id: 'oos-1', text: 'Field greenhouse trials' }],
    decisionsSoFar: [{ workItemId: 'DEC-01', title: 'Normalization metric', summary: 'Use DESeq2 VST', researchPath: 'work/efforts/drought-map/research/norm.md' }],
    handedOffSpecs: [{ specId: 'SPEC-01', specSlug: 'drought-spec', title: 'Screening Spec', state: 'locked', relativePath: '.phytory/work/specs/drought-spec/spec.md' }],
  };

  const draftSpecRegion = {
    regionId: 'region:spec:drought-spec-draft',
    kind: 'spec' as const,
    slug: 'drought-spec-draft',
    workItemId: 'SPEC-02',
    title: 'Screening Draft Spec',
    specState: 'draft' as const,
    partialSpec: true,
    verificationSeam: 'End-to-end pipeline contract test',
    totalCount: 0,
    resolvedCount: 0,
    frontierCount: 0,
    fogItems: [],
    outOfScopeItems: [],
  };

  const lockedSpecRegion = {
    ...draftSpecRegion,
    regionId: 'region:spec:drought-spec',
    slug: 'drought-spec',
    workItemId: 'SPEC-01',
    title: 'Screening Spec',
    specState: 'locked' as const,
    totalCount: 2,
    resolvedCount: 1,
    frontierCount: 1,
  };

  const decisionItem = {
    id: 'DEC-02',
    kind: 'decision' as const,
    domain: 'research' as const,
    slug: 'dec-02',
    title: 'Compare RNA-seq normalization methods',
    body: 'Evaluate VST vs rlog',
    state: 'open' as const,
    relativePath: '.phytory/work/efforts/drought-map/issues/DEC-02.md',
    etag: 'e1',
    decisionType: 'research' as const,
    executionMode: 'afk' as const,
    researchPath: '.phytory/work/efforts/drought-map/research/dec-02.md',
  };

  const sliceItem = {
    id: 'SL-01',
    kind: 'slice' as const,
    domain: 'engineering' as const,
    slug: 'sl-01',
    title: 'Implement schema validator',
    body: 'Vertical slice 1',
    state: 'open' as const,
    relativePath: '.phytory/work/specs/drought-spec/tickets/SL-01.md',
    etag: 'e-sl1',
    slicePattern: 'vertical' as const,
    boundSkill: 'paper-review',
    requireHumanGate: true,
    brakeStage: 'brake3' as const,
    pauseReason: 'awaiting_human_gate' as const,
  };

  const sampleRun = {
    runId: 'run-exec-1',
    specId: 'SPEC-01',
    specSlug: 'drought-spec',
    track: 'git-worktree' as const,
    isGitRepo: true,
    baseBranch: 'main',
    integrationBranch: 'phytory/drought-spec',
    status: 'running' as const,
    createdAt: '2026-01-10T10:00:00Z',
    windowsSandboxBoundary: { active: true, showWarning: true, aclIsolationLevel: 'partial' as const, notice: 'Restricted ACL isolation' },
    slices: {
      'SL-01': {
        sliceId: 'SL-01',
        status: 'paused_conflict' as const,
        dispatchMode: 'top-level-fresh' as const,
        boundSkill: 'paper-review',
        awaitingUserSkill: 'paper-review',
        pauseReason: 'merge_conflict' as const,
        conflictTrack: 'git-worktree' as const,
        conflictFiles: ['src/validator.ts'],
        conflictResolutionOptions: ['top-level-session', 'external-editor-reverify', 'rerun'] as const,
        takeoverActive: true,
        takeoverReason: 'Awaiting manual verification',
        branchName: 'slice/sl-01',
        sandboxCwd: '/tmp/sandbox',
        brake1Round: 2,
        brake1MaxRounds: 2,
        latestBrake1: {
          round: 2,
          maxRounds: 2,
          status: 'fused_human_intervention' as const,
          fused: true,
          summary: 'Brake 1 failed twice',
          checks: [{ id: 'c1', name: 'unit-tests', status: 'fail' as const, summary: '1 failed' }],
          failureLogs: ['AssertionError: expected 1 to equal 2'],
        },
      },
    },
  };

  const sampleReview = {
    reviewId: 'rev-1',
    targetId: 'SPEC-01',
    slug: 'drought-spec',
    status: 'fused_human_intervention' as const,
    round: 2,
    maxRounds: 2,
    fused: true,
    paperReviewMode: 'overlay' as const,
    columns: {
      standardsAxis: {
        axis: 'standards' as const,
        status: 'pass' as const,
        freshContext: true,
        summary: 'Standards clean',
        findings: [],
      },
      specAxis: {
        axis: 'spec' as const,
        status: 'fail' as const,
        freshContext: true,
        summary: 'Missing edge case test',
        findings: [{ id: 'f1', severity: 'blocking' as const, title: 'Missing test', location: 'src/a.ts:10', detail: 'Cover null input' }],
      },
    },
    paperReview: {
      summary: { major: 0, minor: 1, polish: 0 },
      items: [{ id: 'pr1', severity: 'minor' as const, location: 'Sec 2', issue: 'Clarify cohort N' }],
    },
    rounds: [{ round: 2, decision: { summary: '2nd round still blocked' } }],
  };

  const sampleBrief = {
    slug: 'drought-spec',
    relativePath: '.phytory/artifacts/deliveries/drought-spec.md',
    signedOff: false,
    rawMarkdown: '',
    payload: {
      schema_version: 'delivery-brief/1' as const,
      slug: 'drought-spec',
      title: 'Screening Spec Delivery',
      target_kind: 'spec' as const,
      target_id: 'SPEC-01',
      domain_mode: 'hybrid' as const,
      summary: { view_kind: 'diff' as const, headline: 'Added validator', content: '+ valid()', key_points: ['Verified schema'] },
      evidence: { grade_s: [], grade_a: [], pointers: [] },
      merge_danger: {
        door_type: 'two-way' as const,
        rationale: 'Pure additive module',
        rollback_plan: 'Revert commit',
        blast_radius: { scope: 'hybrid' as const, engineering_consumers: [], downstream_claims: [], downstream_charts: [], analysis_scripts: [], summary: 'Isolated to validator' },
      },
      brake_status: { brake1: 'pass' as const, brake2: 'pass' as const, brake2_rounds: 1, paper_review_mode: 'off' as const },
      git_delivery: { is_git_repo: true, base_branch: 'main', integration_branch: 'phytory/drought-spec', slice_branch: null, head_sha: null, base_branch_untouched: true },
    },
  };

  const graph = decodeGraph({
    nodes: [
      { id: 'n-session', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '/grill-with-docs Design schema', response: 'Agreed on Zod', dshTurnState: 'completed' } },
      { id: 'pin-brief', position: { x: 200, y: 0 }, data: { kind: 'thought', question: 'Delivery brief', phytoryPinnedArtifactPath: '.phytory/artifacts/deliveries/drought-spec.md' } },
    ],
    edges: [],
  })!;

  const restoreExecStore = syncZustandSsr(usePhytoryExecutionStore, {
    workspaceId: 'ws-s3',
    trackInfo: { track: 'git-worktree', requestedTrack: 'auto', isGitRepo: true, platform: 'darwin', windowsSandboxBoundary: { active: false, showWarning: false, aclIsolationLevel: 'full', notice: null } },
    runsById: { 'run-exec-1': sampleRun as never },
    latestRunIdBySpec: { 'SPEC-01': 'run-exec-1', 'drought-spec': 'run-exec-1' },
    latestRunIdBySlice: { 'SL-01': 'run-exec-1' },
    error: null,
  });
  const restoreReviewStore = syncZustandSsr(usePhytoryReviewDeliveryStore, {
    reviewsByTarget: { 'SPEC-01': sampleReview as never, 'drought-spec': sampleReview as never },
    briefsBySlug: { 'drought-spec': sampleBrief as never },
    latestBriefSlugByTarget: { 'SPEC-01': 'drought-spec', 'drought-spec': 'drought-spec', 'SL-01': 'drought-spec' },
    errorByTarget: {},
    errorByBriefSlug: {},
  });

  try {
    syncWorkbenchSsrState({
      ready: true,
      locale: 'en',
      projectId: 'p-s3',
      phytoryWorkspaceId: 'ws-s3',
      phytorySnapshot: { initialized: true, workItems: [], edges: [], frontierIds: [], attentionIds: [] } as never,
      nodes: graph.nodes,
      edges: graph.edges,
    });

    const wfHeaderWorkEn = renderToStaticMarkup(createElement(WayfinderOverviewHeader, { region: effortRegion as never, tier: 'work' }));
    const wfHeaderOverEn = renderToStaticMarkup(createElement(WayfinderOverviewHeader, { region: effortRegion as never, tier: 'overview' }));
    const wfBottomEn = renderToStaticMarkup(createElement(WayfinderBottomPanels, { region: effortRegion as never }));
    const wfDecisionEn = renderToStaticMarkup(createElement(WayfinderDecisionControls, { nodeId: 'wi:DEC-02', item: decisionItem as never }));
    const specHeadWorkEn = renderToStaticMarkup(createElement(SpecRegionHeader, { region: lockedSpecRegion as never, tier: 'work', quizOpen: false, onToggleQuiz: () => {} }));
    const specHeadOverEn = renderToStaticMarkup(createElement(SpecRegionHeader, { region: lockedSpecRegion as never, tier: 'overview', quizOpen: false, onToggleQuiz: () => {} }));
    const specDraftLockEn = renderToStaticMarkup(createElement(SpecRegionWorkflowPanel, { region: draftSpecRegion as never, quizOpen: false, onCloseQuiz: () => {} }));
    const specQuizEn = renderToStaticMarkup(createElement(SpecRegionWorkflowPanel, { region: lockedSpecRegion as never, quizOpen: true, onCloseQuiz: () => {} }));
    const wfToSpecEn = renderToStaticMarkup(createElement(WayfinderToSpecInlinePanel, { region: effortRegion as never, onClose: () => {} }));
    const execBarEn = renderToStaticMarkup(createElement(SpecExecutionBar, { region: lockedSpecRegion as never }));
    const sliceExecEn = renderToStaticMarkup(createElement(SliceExecutionStatus, { item: sliceItem as never, isBlocked: false }));
    const sliceControlsEn = renderToStaticMarkup(createElement(PhytorySliceControls, { nodeId: 'wi:SL-01', item: sliceItem as never, isBlocked: false, isFrontier: true }));
    const specReviewEn = renderToStaticMarkup(createElement(SpecReviewDeliveryPanel, { region: lockedSpecRegion as never, activeRun: sampleRun as never }));
    const sliceReviewEn = renderToStaticMarkup(createElement(SliceReviewDeliveryPanel, { item: sliceItem as never }));
    const briefDrawerEmptyEn = renderToStaticMarkup(createElement(DeliveryBriefDrawerPanel, { node: graph.nodes[0], workspaceId: 'ws-s3' }));
    const briefFallbackEn = renderToStaticMarkup(createElement(DeliveryBriefCopilotSurface, { rawPayload: { bad: 1 }, variant: 'drawer' }));
    const pinnedBriefEn = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(PinnedDeliveryBriefNodeCard, { id: 'pin-brief', data: graph.nodes[1].data, selected: false } as never)));

    for (const [label, html] of [
      ['WayfinderOverviewHeader work', wfHeaderWorkEn],
      ['WayfinderOverviewHeader overview', wfHeaderOverEn],
      ['WayfinderBottomPanels', wfBottomEn],
      ['WayfinderDecisionControls', wfDecisionEn],
      ['SpecRegionHeader work', specHeadWorkEn],
      ['SpecRegionHeader overview', specHeadOverEn],
      ['SpecRegionWorkflowPanel draft', specDraftLockEn],
      ['SpecRegionWorkflowPanel quiz', specQuizEn],
      ['WayfinderToSpecInlinePanel', wfToSpecEn],
      ['SpecExecutionBar', execBarEn],
      ['SliceExecutionStatus', sliceExecEn],
      ['PhytorySliceControls', sliceControlsEn],
      ['SpecReviewDeliveryPanel', specReviewEn],
      ['SliceReviewDeliveryPanel', sliceReviewEn],
      ['DeliveryBriefDrawerPanel empty', briefDrawerEmptyEn],
      ['DeliveryBriefCopilotSurface fallback', briefFallbackEn],
      ['PinnedDeliveryBriefNodeCard', pinnedBriefEn],
    ] as const) {
      assert.doesNotMatch(html, CJK_RE, `${label} in EN must not leak Chinese characters:\n${html}`);
    }

    assert.match(wfBottomEn, /Not yet specified/);
    assert.match(specDraftLockEn, /Verification Seam/);
    assert.match(specReviewEn, /Standards axis/);
    assert.match(sliceControlsEn, /Executable frontier/);

    // Bilingual copy consolidation (#242): jargon-free labels & dead drawer/session-to-spec keys removed
    const enCopy = getCanvasCopy('en');
    const zhCopy = getCanvasCopy('zh');
    assert.equal(enCopy.contextMenu.promoteToWorkItem, 'Convert to work item…');
    assert.equal(zhCopy.contextMenu.promoteToWorkItem, '转为工作项…');
    assert.equal(enCopy.contextMenu.markRejected, 'Exclude branch');
    assert.equal(zhCopy.contextMenu.markRejected, '排除此分支');
    assert.equal(enCopy.contextMenu.unmarkRejected, 'Restore branch');
    assert.equal(zhCopy.contextMenu.unmarkRejected, '恢复此分支');
    assert.equal(enCopy.drawer.unmarkRejected, 'Restore branch');
    assert.equal(zhCopy.drawer.unmarkRejected, '恢复此分支');
    for (const deadKey of ['nodeActions', 'comparativeReplay', 'markRejected', 'promote', 'plainExplain', 'plainExplaining', 'handoff', 'handoffBusy']) {
      assert.equal(deadKey in enCopy.drawer, false, `dead drawer key ${deadKey} should be removed`);
    }
    const enHandoff = getSpecWorkflowCopy('en').handoff;
    for (const deadKey of ['sessionDefaultTitle', 'sessionDecisionFallback', 'sessionProtoTitle', 'notifyCreatedFromSession', 'sessionTriggerBtn', 'sessionHeading', 'cancel', 'sessionProtoLabel', 'sessionProtoPlaceholder', 'creatingSessionDraft', 'createSessionDraftBtn']) {
      assert.equal(deadKey in enHandoff, false, `dead handoff key ${deadKey} should be removed`);
    }

    // ZH parity
    syncWorkbenchSsrState({
      ready: true,
      locale: 'zh',
      projectId: 'p-s3',
      phytoryWorkspaceId: 'ws-s3',
      phytorySnapshot: { initialized: true, workItems: [], edges: [], frontierIds: [], attentionIds: [] } as never,
      nodes: graph.nodes,
      edges: graph.edges,
    });
    assert.match(renderToStaticMarkup(createElement(WayfinderBottomPanels, { region: effortRegion as never })), /迷雾区 · Not yet specified/);
    assert.match(renderToStaticMarkup(createElement(SpecRegionWorkflowPanel, { region: draftSpecRegion as never, quizOpen: false, onCloseQuiz: () => {} })), /最高层验证接缝/);
    assert.match(renderToStaticMarkup(createElement(SpecReviewDeliveryPanel, { region: lockedSpecRegion as never, activeRun: sampleRun as never })), /冷眼双轴复核与刹车 3 交付签收/);
  } finally {
    restoreExecStore();
    restoreReviewStore();
    resetWorkbenchStore();
  }
});

test('Tail #223 Seam 4: wizard, retro, handoff, wait-what, router, phase boundary, paper-draft gate, domain receipts, inline Q&A, smart zone, and workspace dialogs render cleanly in EN and preserve ZH parity', async () => {
  const { PhytoryWizardDrawer } = await import('../canvas/PhytoryWizardDrawer.tsx');
  const { RetroProposalCard } = await import('../canvas/RetroProposalCard.tsx');
  const { HandoffPanel } = await import('../canvas/HandoffPanel.tsx');
  const { WaitWhatInlineBox } = await import('../canvas/WaitWhatInlineBox.tsx');
  const { PhytoryRouterCard } = await import('../canvas/PhytoryRouterCard.tsx');
  const { PhaseBoundaryBar } = await import('../canvas/PhaseBoundaryBar.tsx');
  const { PaperDraftGateBanner } = await import('../canvas/PaperDraftGateBanner.tsx');
  const { DomainModelReceiptStrip } = await import('../canvas/DomainModelReceiptStrip.tsx');
  const { InlineSessionQaCard, SessionQaDrawerHistory } = await import('../canvas/InlineSessionQaCard.tsx');
  const { SmartZoneBadge } = await import('../canvas/SmartZoneBadge.tsx');
  const { WorkspacePathRelocatePicker, WorkspacePathRelocateDialog } = await import('../canvas/WorkspacePathRelocateDialog.tsx');
  const { WorkspaceConventionDialog } = await import('../canvas/WorkspaceConventionDialog.tsx');
  const { WorkspaceInitDialog } = await import('../canvas/WorkspaceInitDialog.tsx');
  const { usePhytoryCollabUi } = await import('./phytory-collab-ui-store.ts');
  const { smartZoneHeaderLabel } = await import('./smart-zone.ts');
  const { summarizeDecidedRound } = await import('./session-qa-rounds.ts');

  const graph = decodeGraph({
    nodes: [
      { id: 'n-qa', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Review pipeline', response: 'Done' } },
      { id: 'n-paper', position: { x: 240, y: 0 }, data: { kind: 'thought', question: '/paper-draft Draft Results §2', draftSkill: 'paper-draft' } },
      { id: 'n-file', position: { x: 480, y: 0 }, data: { kind: 'file', question: 'Old report', workspacePath: 'docs/old-report.md', sourceOrigin: 'workspace-ref' } },
    ],
    edges: [],
  })!;

  const retroData = {
    kind: 'thought' as const,
    question: '/retro',
    response: '',
    summary: '',
    topic: '',
    isCollapsed: false,
    archived: false,
    tokenCount: 0,
    branchContext: '',
    evidence: null,
    evidenceSummary: '',
    instruction: '',
    linkUrl: '',
    linkTitle: '',
    attachmentNames: [],
    frameColor: '',
    frameCarry: false,
    highlights: [],
    highlightCount: 0,
    isRoot: false,
    isBranch: false,
    isEvaluator: false,
    importSource: false,
    retroProposal: {
      workspaceId: 'ws-s4',
      report: {
        slug: 'retro-drought',
        title: 'Sprint 4 Retrospective',
        artifactPath: '.phytory/artifacts/retros/retro-drought.md',
        isGitRepo: true,
        redaction: { redactedCount: 2, categories: [] },
        appliedIds: ['p-applied'],
        proposals: [
          {
            id: 'p-check',
            severity: 'critical' as const,
            title: 'Add schema drift check',
            targetKind: 'check' as const,
            targetPath: '.phytory/checks/schema-drift.mjs',
            rationale: 'Prevent silent schema regressions.',
            applied: false,
            requiresSecondaryConfirmation: false,
            diff: { addedCount: 12, removedCount: 0, lines: [{ kind: 'added' as const, text: 'export default true;' }] },
          },
          {
            id: 'p-hook',
            severity: 'high' as const,
            title: 'Install pre-commit lint hook',
            targetKind: 'git-hook' as const,
            targetPath: '.git/hooks/pre-commit',
            rationale: 'Guard commit hygiene locally.',
            applied: false,
            requiresSecondaryConfirmation: true,
            diff: { addedCount: 3, removedCount: 0, lines: [] },
          },
          {
            id: 'p-applied',
            severity: 'low' as const,
            title: 'Document canonical terms',
            targetKind: 'glossary' as const,
            targetPath: 'GLOSSARY.md',
            rationale: 'Align glossary.',
            applied: true,
            requiresSecondaryConfirmation: false,
            diff: { addedCount: 2, removedCount: 0, lines: [] },
          },
        ],
      },
    },
  };

  const handoffPacket = {
    schemaVersion: 'handoff-packet/1' as const,
    id: 'ho-1',
    createdAt: '2026-01-10T10:00:00Z',
    title: 'Phase 2 Handoff',
    summary: 'Completed cohort audit; ready for modeling.',
    storageTier: 'runtime' as const,
    relativePath: '.phytory/runtime/handoffs/ho-1.md',
    exportPath: '/tmp/ho-1.md',
    currentState: ['Audit verified'],
    nextSteps: ['Run DESeq2'],
    pointers: [{ kind: 'node' as const, label: 'Audit Node', ref: 'n-qa' }],
    suggestedSkills: [{ skill: 'ask-phytory', reason: 'Route next step' }],
    redactionSummary: { totalRedacted: 3, categories: {} },
  };

  const waitWhatResult = {
    explanation: 'DESeq2 normalizes read counts using median of ratios.',
    zeroDiskWrite: true,
    matchedGlossaryTerms: [],
  };

  const routeCard = {
    summary: 'Recommended next skills based on current state.',
    entries: [
      {
        skill: 'to-spec',
        role: 'methodology' as const,
        actionKind: 'work-item' as const,
        label: 'Draft Spec',
        rationale: 'Scope is settled and ready to freeze.',
        prefillPrompt: 'Freeze drought Spec',
        contextPointers: [{ label: 'Decision', ref: '.phytory/work/efforts/e1/issues/DEC-01.md' }],
      },
      {
        skill: 'literature-audit',
        role: 'research-action' as const,
        actionKind: 'research-action' as const,
        label: 'Audit citations',
        rationale: 'Verify references before drafting.',
        prefillPrompt: 'Audit drought citations',
        contextPointers: [],
      },
    ],
    disambiguation: {
      comparedSkills: ['to-spec', 'wayfinder'] as [string, string],
      note: 'Use /to-spec when scope is settled; use /wayfinder for open exploration.',
    },
  };

  const domainReceipts = [
    {
      receiptId: 'rcpt-1',
      target: 'glossary' as const,
      relativePath: 'GLOSSARY.md',
      summary: 'Added canonical term "Smart Zone"',
      undone: false,
      diff: { addedCount: 2, removedCount: 0, lines: [{ kind: 'added' as const, text: '## Smart Zone' }] },
    },
    {
      receiptId: 'rcpt-2',
      target: 'adr' as const,
      relativePath: 'docs/adr/0028-test.md',
      secondaryPath: 'docs/adr/0027-old.md',
      summary: 'Recorded ADR-0028',
      undone: true,
      diff: { addedCount: 4, removedCount: 1, lines: [] },
    },
  ];

  const domainConflict = {
    proposal: { target: 'glossary' as const, term: 'Smart Zone' },
    requiresAuthorization: 'authorizeRevision' as const,
    message: 'Existing term "Smart Zone" differs from proposed wording.',
    conflicts: [
      {
        filePath: 'GLOSSARY.md',
        lineNumber: 42,
        existingTerm: 'Smart Zone',
        existingDefinition: 'Context health zone.',
      },
    ],
  };

  const qaRounds = [
    {
      roundIndex: 1,
      callId: 'call-1',
      key: 'q-1',
      status: 'recorded' as const,
      answerable: false,
      questions: [{ id: 'q1', question: 'Select normalization?' }],
      answers: [{ id: 'q1', selected: ['VST'], custom: 'keep top 500' }],
    },
    {
      roundIndex: 2,
      callId: 'call-2',
      key: 'q-2',
      status: 'open' as const,
      answerable: true,
      questions: [
        {
          id: 'q2',
          question: 'Confirm FDR threshold?',
          detail: 'Used for DEG filtering.',
          options: [
            { label: '0.05', description: 'Standard cutoff', recommended: true },
            { label: '0.01', description: 'Stricter cutoff' },
          ],
          recommendedOption: '0.05',
          recommendationRationale: 'Balances recall and precision.',
          domainProposals: [
            { id: 'dp-1', target: 'glossary' as const, term: 'FDR Cutoff', definition: 'Benjamini-Hochberg adjusted p-value threshold.', avoid: ['p-val'] },
          ],
        },
      ],
    },
  ];

  const restoreCollabUi = syncZustandSsr(usePhytoryCollabUi, {
    wizardTarget: { workItemId: 'SL-01', workItemTitle: 'Setup API token' },
  });

  try {
    syncWorkbenchSsrState({
      ready: true,
      locale: 'en',
      projectId: 'p-s4',
      phytoryWorkspaceId: 'ws-s4',
      nodes: graph.nodes,
      edges: graph.edges,
      relocateSourceNodeId: 'n-file',
      workspaceInitPrompt: {
        mode: 'onboarding',
        command: '/triage',
        reason: 'Bind a local workspace directory to persist work items.',
      },
    } as never);

    const wizardEn = renderToStaticMarkup(createElement(PhytoryWizardDrawer));
    const retroWorkEn = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(RetroProposalCard, { id: 'n-retro', data: retroData as never, selected: false } as never)));
    const handoffEn = renderToStaticMarkup(createElement(HandoffPanel, { nodeId: 'n-qa', packet: handoffPacket as never, workspaceId: 'ws-s4', onClose: () => {} }));
    const waitWhatEn = renderToStaticMarkup(createElement(WaitWhatInlineBox, { nodeId: 'n-qa', result: waitWhatResult as never, contextText: 'RNA-seq', workspaceId: 'ws-s4', onClose: () => {} }));
    const routerEn = renderToStaticMarkup(createElement(PhytoryRouterCard, { nodeId: 'n-qa', card: routeCard as never }));
    const phaseNormalEn = renderToStaticMarkup(createElement(PhaseBoundaryBar, { nodeId: 'n-qa', tokens: 20_000, visible: true }));
    const phaseWarnEn = renderToStaticMarkup(createElement(PhaseBoundaryBar, { nodeId: 'n-qa', tokens: 125_000, visible: true }));
    const phaseOverEn = renderToStaticMarkup(createElement(PhaseBoundaryBar, { nodeId: 'n-qa', tokens: 160_000, visible: true }));
    const paperGateEn = renderToStaticMarkup(createElement(PaperDraftGateBanner, { nodeId: 'n-paper', data: graph.nodes[1].data, nodes: graph.nodes, edges: graph.edges }));
    const receiptStripEn = renderToStaticMarkup(createElement(DomainModelReceiptStrip, { nodeId: 'n-qa', workspaceId: 'ws-s4', receipts: domainReceipts as never, conflict: domainConflict as never, onUndoReceipt: async () => {}, onAuthorizeConflict: async () => {}, onDismissConflict: () => {} }));
    const qaCardEn = renderToStaticMarkup(createElement(InlineSessionQaCard, { nodeId: 'n-qa', rounds: qaRounds as never, onSubmitAnswer: async () => {}, onCancelQuestion: async () => {} }));
    const qaDrawerEn = renderToStaticMarkup(createElement(SessionQaDrawerHistory, { rounds: qaRounds as never }));
    const qaDrawerEmptyEn = renderToStaticMarkup(createElement(SessionQaDrawerHistory, { rounds: [] }));
    const smartWarnEn = renderToStaticMarkup(createElement(SmartZoneBadge, { tokens: 125_000 }));
    const smartOverEn = renderToStaticMarkup(createElement(SmartZoneBadge, { tokens: 155_000 }));
    const relocateBoundEn = renderToStaticMarkup(createElement(WorkspacePathRelocatePicker, { node: graph.nodes[2], workspaceId: 'ws-s4', projectId: 'p-s4', onCancel: () => {} }));
    const relocateUnboundEn = renderToStaticMarkup(createElement(WorkspacePathRelocatePicker, { node: graph.nodes[2], workspaceId: null, projectId: 'p-s4', onCancel: () => {} }));
    const relocateDlgEn = renderToStaticMarkup(createElement(WorkspacePathRelocateDialog, { workspaceId: 'ws-s4' }));
    const conventionDlgEn = renderToStaticMarkup(createElement(WorkspaceConventionDialog, { open: true, workspaceId: 'ws-s4', workspaceTitle: 'Drought Lab', projectId: 'p-s4', portalTarget: null, onClose: () => {} }));
    const initSetupEn = renderToStaticMarkup(createElement(WorkspaceInitDialog));

    for (const [label, html] of [
      ['PhytoryWizardDrawer', wizardEn],
      ['RetroProposalCard', retroWorkEn],
      ['HandoffPanel', handoffEn],
      ['WaitWhatInlineBox', waitWhatEn],
      ['PhytoryRouterCard', routerEn],
      ['PhaseBoundaryBar normal', phaseNormalEn],
      ['PhaseBoundaryBar warn', phaseWarnEn],
      ['PhaseBoundaryBar over', phaseOverEn],
      ['PaperDraftGateBanner', paperGateEn],
      ['DomainModelReceiptStrip', receiptStripEn],
      ['InlineSessionQaCard', qaCardEn],
      ['SessionQaDrawerHistory', qaDrawerEn],
      ['SessionQaDrawerHistory empty', qaDrawerEmptyEn],
      ['SmartZoneBadge warn', smartWarnEn],
      ['SmartZoneBadge over', smartOverEn],
      ['WorkspacePathRelocatePicker bound', relocateBoundEn],
      ['WorkspacePathRelocatePicker unbound', relocateUnboundEn],
      ['WorkspacePathRelocateDialog', relocateDlgEn],
      ['WorkspaceConventionDialog', conventionDlgEn],
      ['WorkspaceInitDialog', initSetupEn],
    ] as const) {
      assert.doesNotMatch(html, CJK_RE, `${label} in EN must not leak Chinese characters:\n${html}`);
    }

    assert.doesNotMatch(smartZoneHeaderLabel(130_000, 170_000, 'en').title, CJK_RE);
    assert.doesNotMatch(summarizeDecidedRound(qaRounds[0] as never, 'en'), CJK_RE);
    assert.match(wizardEn, /Human Wizard/);
    assert.match(wizardEn, /data-wizard-empty-state=""/);
    assert.doesNotMatch(wizardEn, /Loading wizard definition…/);
    assert.match(retroWorkEn, /Fresh read-only retro/);
    assert.match(handoffEn, /Handoff Packet/);
    assert.match(paperGateEn, /authoritative evidence/i);
    assert.match(smartOverEn, /Over zone|Over/i);
    assert.match(initSetupEn, /workspace/i);

    // ZH parity
    syncWorkbenchSsrState({
      ready: true,
      locale: 'zh',
      projectId: 'p-s4',
      phytoryWorkspaceId: 'ws-s4',
      nodes: graph.nodes,
      edges: graph.edges,
      relocateSourceNodeId: 'n-file',
      workspaceInitPrompt: {
        mode: 'onboarding',
        command: '/triage',
        reason: '绑定本地工作区目录。',
      },
    } as never);
    assert.match(renderToStaticMarkup(createElement(PhytoryWizardDrawer)), /人工向导（\/wizard）/);
    assert.match(renderToStaticMarkup(createElement(HandoffPanel, { nodeId: 'n-qa', packet: handoffPacket as never, workspaceId: 'ws-s4', onClose: () => {} })), /便携交接包（\/handoff）/);
    assert.match(renderToStaticMarkup(createElement(PhaseBoundaryBar, { nodeId: 'n-qa', tokens: 20_000, visible: true })), /阶段边界引导/);
    assert.match(renderToStaticMarkup(createElement(SmartZoneBadge, { tokens: 155_000 })), /超区/);
    assert.match(renderToStaticMarkup(createElement(WorkspacePathRelocateDialog, { workspaceId: 'ws-s4' })), /重新定位引用资料路径/);
  } finally {
    restoreCollabUi();
    resetWorkbenchStore();
  }
});
