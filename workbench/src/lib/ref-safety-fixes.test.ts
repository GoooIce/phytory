import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { ANALYSIS_CHART_SCHEMA_VERSION } from './figures/analysis-chart.ts';

const harness = await loadTsxHarness<{
  resolveFocusReturnTarget: (target: unknown) => unknown;
  canRestoreConfirmationFocus: (
    active: boolean,
    currentOwner: string | undefined,
    pendingOwner: string | undefined,
  ) => boolean;
  isIncomingDirectedRelation: <L>(
    directed: number | undefined,
    applied: { owner: string; location: L } | null,
    readerOwner: string,
    locatedRow: L,
  ) => boolean;
  renderClosedFullscreenModal: () => string;
  renderLocatedSpecimen: (answer: unknown, locatedRow: unknown) => string;
  renderNomogramExport: (payload: unknown, variant: 'compact' | 'drawer') => { html: string; slotCalls: number; getterReturn: unknown };
  renderMetaForestExport: (payload: unknown, variant: 'compact' | 'drawer') => { html: string; slotCalls: number; getterReturn: unknown };
}>({
  resolveDir: import.meta.dirname,
  sourcefile: 'ref-safety-fixes-harness.tsx',
  prefix: 'ref-safety-fixes-',
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { CardFullscreenModal, resolveFocusReturnTarget } from '../canvas/CardFullscreenModal.tsx';
    import { canRestoreConfirmationFocus } from '../evidence/RequestConfirmation.tsx';
    import { isIncomingDirectedRelation } from '../evidence/CurrentRelationReading.tsx';
    import { EvidenceSpecimen } from '../evidence/EvidenceSpecimen.tsx';
    import { recordFromAnswer } from './evidence/record.ts';
    import { InteractiveNomogram } from '../figures/InteractiveNomogram.tsx';
    import { MetaForestChart } from '../figures/MetaForestChart.tsx';

    export { resolveFocusReturnTarget, canRestoreConfirmationFocus, isIncomingDirectedRelation };

    export function renderClosedFullscreenModal() {
      const ref = { current: null };
      return renderToStaticMarkup(
        <CardFullscreenModal open={false} title="测试全屏" root={null} returnFocusTo={ref} onClose={() => {}}>
          <span>content</span>
        </CardFullscreenModal>
      );
    }

    export function renderLocatedSpecimen(answer, locatedRow) {
      const record = recordFromAnswer(answer, '{}');
      return renderToStaticMarkup(
        <EvidenceSpecimen
          record={record}
          variant="full"
          locatedRow={locatedRow}
          onCopyCitation={() => {}}
          onExport={() => {}}
        />
      );
    }

    export function renderNomogramExport(payload, variant) {
      let slotCalls = 0;
      let getterReturn = 'not-called';
      const html = renderToStaticMarkup(
        <InteractiveNomogram
          payload={payload}
          variant={variant}
          exportSlot={({ getSvgElement, getCanvasElement }) => {
            slotCalls += 1;
            getterReturn = [getSvgElement(), getCanvasElement()];
            return <span data-test-export-slot="nomogram">export</span>;
          }}
        />
      );
      return { html, slotCalls, getterReturn };
    }

    export function renderMetaForestExport(payload, variant) {
      let slotCalls = 0;
      let getterReturn = 'not-called';
      const html = renderToStaticMarkup(
        <MetaForestChart
          payload={payload}
          variant={variant}
          exportSlot={({ getSvgElement, getCanvasElement }) => {
            slotCalls += 1;
            getterReturn = [getSvgElement(), getCanvasElement()];
            return <span data-test-export-slot="meta">export</span>;
          }}
        />
      );
      return { html, slotCalls, getterReturn };
    }
  `,
});

after(() => harness.dispose());

const {
  resolveFocusReturnTarget,
  canRestoreConfirmationFocus,
  isIncomingDirectedRelation,
  renderClosedFullscreenModal,
  renderLocatedSpecimen,
  renderNomogramExport,
  renderMetaForestExport,
} = harness.exports;

const sampleProvenance = {
  stat_engine: 'python',
  script_ref: 'processed/stat-charts/test_chart.py',
  data_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  dataset_source: 'user_file',
  packages: ['pandas==3.0.0'],
};

const sampleNomogramPayload = {
  schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
  id: 'nomogram-1',
  title: '测试列线图',
  renderer: 'nomogram',
  provenance: sampleProvenance,
  model_payload: {
    kind: 'nomogram',
    modelType: 'logistic',
    outcomeLabel: '发生概率',
    intercept: -2.0,
    maxAxisPoints: 100,
    predictors: [
      {
        name: 'age',
        label: '年龄',
        kind: 'continuous',
        min: 30,
        max: 80,
        step: 1,
        defaultValue: 55,
        unit: '岁',
        coefficient: 0.05,
        reference: 30,
      },
    ],
  },
};

const sampleMetaForestPayload = {
  schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
  id: 'meta-1',
  title: '测试森林图',
  renderer: 'meta_forest',
  provenance: sampleProvenance,
  model_payload: {
    kind: 'meta_forest',
    mode: 'two_arm_rate',
    effectMeasure: 'OR',
    nullValue: 1,
    logScale: true,
    rows: [
      { label: 'Chen 2022', effect: 0.72, ciLow: 0.51, ciHigh: 1.02, weight: 100, events: 24, n: 100, eventsControl: 32, nControl: 100 },
    ],
    pooled: {
      label: '总体合并效应 (Random)',
      effect: 0.72,
      ciLow: 0.51,
      ciHigh: 1.02,
      model: 'random',
      i2: 0,
      qStat: 0,
      qP: 1,
      tau2: 0,
      zStat: -1.8,
      pValue: 0.07,
    },
  },
};

test('resolveFocusReturnTarget supports RefObject, direct HTMLElement, and empty targets', () => {
  const button = { tagName: 'BUTTON' };
  assert.equal(resolveFocusReturnTarget({ current: button }), button);
  assert.equal(resolveFocusReturnTarget({ current: null }), null);
  assert.equal(resolveFocusReturnTarget(button), button);
  assert.equal(resolveFocusReturnTarget(null), null);
  assert.equal(resolveFocusReturnTarget(undefined), null);
  assert.equal(renderClosedFullscreenModal(), '');
});

test('canRestoreConfirmationFocus blocks focus restoration after unmount or owner change', () => {
  assert.equal(canRestoreConfirmationFocus(true, 'owner-a', 'owner-a'), true);
  assert.equal(canRestoreConfirmationFocus(true, undefined, undefined), true);
  assert.equal(canRestoreConfirmationFocus(false, 'owner-a', 'owner-a'), false);
  // Owner switched from owner-a to owner-b while owner-a dialog was closing.
  assert.equal(canRestoreConfirmationFocus(true, 'owner-b', 'owner-a'), false);
  assert.equal(canRestoreConfirmationFocus(true, 'owner-b', undefined), false);
});

test('isIncomingDirectedRelation applies new located rows once without undoing later user clicks', () => {
  const loc1 = { kind: 'relation', index: 1, edgeId: 'e2' };
  const loc2 = { kind: 'relation', index: 0, edgeId: 'e1' };

  // First directed render wins immediately before layout commit.
  assert.equal(isIncomingDirectedRelation(1, null, 'owner-1', loc1), true);
  // Once applied for the same (owner, location), subsequent user clicks remain active.
  assert.equal(isIncomingDirectedRelation(1, { owner: 'owner-1', location: loc1 }, 'owner-1', loc1), false);
  // Changing location or owner re-triggers incoming direction.
  assert.equal(isIncomingDirectedRelation(0, { owner: 'owner-1', location: loc1 }, 'owner-1', loc2), true);
  assert.equal(isIncomingDirectedRelation(1, { owner: 'owner-1', location: loc1 }, 'owner-2', loc1), true);
  // Clearing location and re-applying loc1 triggers again.
  assert.equal(isIncomingDirectedRelation(undefined, { owner: 'owner-1', location: loc1 }, 'owner-1', undefined), false);
  assert.equal(isIncomingDirectedRelation(1, { owner: 'owner-1', location: undefined }, 'owner-1', loc1), true);
});

test('EvidenceSpecimen applies directed locatedRow on initial SSR render without render-time refs', () => {
  const answer = {
    answer_type: 'entity_relations',
    dataset_version: 'ds1',
    entity: { type: 'gene', id: 'G1' },
    condition: 'ln',
    relations: ['M1', 'M2'].map((id, index) => ({
      edge: {
        edge_id: `e${index + 1}`,
        src: { type: 'gene', id: 'G1' },
        dst: { type: 'metabolite', id },
        evidence: { condition: 'ln', stat_name: 'spearman_rho', stat_value: index ? -0.3 : 0.8, n_eff: 205 },
      },
      narration: id,
    })),
    narration: '已登记配对',
    caveats: [],
    tool_trace: [],
  };

  const html = renderLocatedSpecimen(answer, { kind: 'relation', index: 1, edgeId: 'e2' });
  assert.match(html, /data-specimen-relation="1" data-current-relation="true"/);
  assert.match(html, /data-specimen-relation="0" data-current-relation="false"/);
});

test('InteractiveNomogram and MetaForestChart invoke exportSlot safely in drawer mode and skip it in compact mode', () => {
  const nomoCompact = renderNomogramExport(sampleNomogramPayload, 'compact');
  assert.equal(nomoCompact.slotCalls, 0);
  assert.doesNotMatch(nomoCompact.html, /data-test-export-slot=/);

  const nomoDrawer = renderNomogramExport(sampleNomogramPayload, 'drawer');
  assert.equal(nomoDrawer.slotCalls, 1);
  assert.deepEqual(nomoDrawer.getterReturn, [null, null]);
  assert.match(nomoDrawer.html, /data-test-export-slot="nomogram"/);

  const metaCompact = renderMetaForestExport(sampleMetaForestPayload, 'compact');
  assert.equal(metaCompact.slotCalls, 0);
  assert.doesNotMatch(metaCompact.html, /data-test-export-slot=/);

  const metaDrawer = renderMetaForestExport(sampleMetaForestPayload, 'drawer');
  assert.equal(metaDrawer.slotCalls, 1);
  assert.deepEqual(metaDrawer.getterReturn, [null, null]);
  assert.match(metaDrawer.html, /data-test-export-slot="meta"/);
});
