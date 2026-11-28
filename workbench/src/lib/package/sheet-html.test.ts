// Ticket 06: the A4 package sheet, as deterministic HTML.
//
// One `.sheet-page` per package (one A4 page each): the package header, one
// block per selected gene, exactly four task rows with `not_run` when a run is
// missing, the identity status, the human consequence and its pinned revision,
// and the fixed footer. No score, no percentage, no support rate, no rank, no
// filesystem path, and no wording that reads as validation or a recommendation.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { PackageSelection } from './candidates.ts';
import { packageSelectionModel } from './candidates.ts';
import { basisHash, buildDraftRecord, type DraftInput } from './draft.ts';
import { renderSheetHtml, type SheetPackage } from './sheet-html.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';
import { evidenceStrip } from '../hypothesis/facts.ts';
import { holdoutFacts } from '../hypothesis/holdout.ts';
import type { IdentityFacts } from '../hypothesis/identity.ts';

const METABOLITE = 'M500T500';
const PINNED_AT = '2026-11-04T08:00:00Z';

interface DetailOptions {
  revision?: number;
  status?: string;
  floor?: number;
  analysisN?: number;
  nEff?: number;
  ciLow?: number;
  qValue?: number | null;
  p?: number | null;
  /** A third-modality confounder the primary task controlled. */
  confounderType?: string | null;
  confounderId?: string | null;
  tasks?: Array<{ taskType: string; outcome: string | null; failureMode?: string | null }>;
}

function detailOf(geneId: string, id: string, options: DetailOptions = {}): HypothesisDetail {
  const revision = options.revision ?? 2;
  const analysisN = options.analysisN ?? 84;
  const extraTasks = (options.tasks ?? []).map((task, index) => ({
    investigation_id: `inv-${id}-${task.taskType}-${index}`,
    revision,
    task_type: task.taskType,
    primary: false,
    execution_status: task.outcome === null ? 'error' : 'done',
    latest_run: task.outcome === null
      ? null
      : {
        run_id: `run-${id}-${task.taskType}`,
        outcome: task.outcome,
        failure_mode: task.failureMode ?? null,
        q_value: null,
        family_size: null,
        n: analysisN,
        p: 0.02,
        ci_low: 0.1,
        ci_high: 0.4,
        metrics: {
          n: analysisN,
          p: 0.02,
          ci_low: 0.1,
          ci_high: 0.4,
          rho: 0.3,
          ...(task.taskType === 'holdout_replication'
            ? {
              holdout_policy: 'kinship_within',
              split_policy: 'kinship_within',
              n_discovery: 60,
              n_holdout: 24,
              discovery_rho: 0.35,
              discovery_p: 0.001,
            }
            : {}),
          ...(task.taskType === 'negative_control'
            ? { k_controls: 5, control_mean_abs: 0.02, control_max_abs: 0.05, p_emp: 0.028 }
            : {}),
        },
      },
    run_count: task.outcome === null ? 0 : 1,
    runs: [],
  }));
  const primaryRun = {
    run_id: `run-${id}`,
    outcome: options.status ?? 'supported',
    failure_mode: null,
    q_value: options.qValue === undefined ? null : options.qValue,
    q_batch: options.qValue === undefined || options.qValue === null ? null : 'qb-1',
    family_size: 5,
    n: analysisN,
    p: options.p === undefined ? 0.001 : options.p,
    ci_low: options.ciLow ?? 0.21,
    ci_high: 0.55,
    primary_metric: { name: 'partial_rho', label: 'partial ρ', value: 0.42 },
    metrics: {
      n: analysisN,
      p: options.p === undefined ? 0.001 : options.p,
      ci_low: options.ciLow ?? 0.21,
      ci_high: 0.55,
      rho: 0.42,
    },
  };
  return {
    dataset_version: 'ds20261017.0',
    hypothesis: {
      hypothesis_id: id,
      status: options.status ?? 'supported',
      status_error: null,
      current_revision: revision,
      condition: 'ln',
      pair: {
        src: { type: 'gene', id: geneId, label: `gene ${geneId}` },
        dst: { type: 'metabolite', id: METABOLITE, label: 'NUE metabolite' },
      },
      floor: options.floor ?? 0.3,
      min_n: 30,
      q_status: options.qValue === undefined || options.qValue === null ? 'raw_p_only' : 'family_corrected',
    },
    pair: {
      src: { type: 'gene', id: geneId, label: `gene ${geneId}` },
      dst: { type: 'metabolite', id: METABOLITE, label: 'NUE metabolite' },
    },
    condition: 'ln',
    current_revision: {
      revision,
      claim: `claim ${id}`,
      decision_spec: {
        primary: {
          task_type: 'partial_correlation',
          condition: 'ln',
          ...(options.confounderType === undefined || options.confounderType === null
            ? {}
            : {
              confounder_type: options.confounderType,
              confounder_id: options.confounderId ?? 'TRAIT_RL',
            }),
          decision: { alpha: 0.05, direction: 'positive', min_effect: options.floor ?? 0.3, min_n: 30, n_eff_hint: options.nEff ?? 96 },
        },
        secondary: [],
      },
    },
    investigations: [
      {
        investigation_id: `inv-${id}`,
        revision,
        task_type: 'partial_correlation',
        primary: true,
        execution_status: 'done',
        latest_run: primaryRun,
        run_count: 1,
        runs: [primaryRun],
      },
      ...extraTasks,
    ],
  };
}

const identity: IdentityFacts = {
  entityType: 'metabolite',
  entityId: METABOLITE,
  label: 'NUE metabolite',
  classified: 'confirmed',
  ms2: 'confirmed',
  standard: 'confirmed',
  missing: [],
  blocked: false,
  annotations: [],
};

function inputOf(overrides: Partial<DraftInput> = {}): DraftInput {
  return {
    budget: '60',
    operator: 'postdoc',
    reason: 'B+C 名额：三个基因共享一个代谢物方法。',
    stoppingRule: '湿实验 CI 下界 <0.20 即停止该包。',
    method: 'targeted LC-MS/MS（根系）',
    selectionRule: 'condition=ln；p_adj<0.05；|rho|>=0.5；gene→metabolite only',
    consequenceText: '若湿实验可检测到该关联，则进入下一季独立线 panel 候选；不改写 registry status。',
    notValidated: true,
    identity,
    ...overrides,
  };
}

function selectionOf(genes: string[], metaboliteId: string = METABOLITE): PackageSelection {
  return {
    ...packageSelectionModel(genes),
    key: `pkg-${metaboliteId}`,
    metaboliteId,
    label: 'NUE metabolite',
  };
}

function sheetOf(details: Map<string, HypothesisDetail>, genes: string[], input: DraftInput): SheetPackage {
  const record = buildDraftRecord(selectionOf(genes), details, input, PINNED_AT);
  return {
    record,
    members: genes.map((gene) => {
      const detail = details.get(gene) as HypothesisDetail;
      return { detail, strip: evidenceStrip(detail), holdout: holdoutFacts(detail) };
    }),
  };
}

function threeGenePackage(): { sheet: SheetPackage; details: Map<string, HypothesisDetail>; genes: string[] } {
  const genes = ['Zm00001d050001', 'Zm00001d050002', 'Zm00001d050003'];
  const details = new Map<string, HypothesisDetail>([
    [genes[0], detailOf(genes[0], 'hyp-p1', {
      analysisN: 84,
      tasks: [{ taskType: 'holdout_replication', outcome: 'inconclusive' }],
    })],
    [genes[1], detailOf(genes[1], 'hyp-p2', { status: 'inconclusive', analysisN: 60, floor: 0.25, ciLow: 0.05 })],
    [genes[2], detailOf(genes[2], 'hyp-p3', { analysisN: 93, floor: 0.2 })],
  ]);
  return { sheet: sheetOf(details, genes, inputOf()), details, genes };
}

test('one A4 page per package and one block per selected gene', () => {
  const first = threeGenePackage();
  const secondDetails = new Map<string, HypothesisDetail>([
    ['Zm00001d060001', detailOf('Zm00001d060001', 'hyp-q1')],
  ]);
  const secondRecord = buildDraftRecord(
    selectionOf(['Zm00001d060001'], 'M600T600'),
    secondDetails,
    inputOf({ reason: '第二个包' }),
    PINNED_AT,
  );
  const second: SheetPackage = {
    record: secondRecord,
    members: [{
      detail: secondDetails.get('Zm00001d060001') as HypothesisDetail,
      strip: evidenceStrip(secondDetails.get('Zm00001d060001') as HypothesisDetail),
      holdout: holdoutFacts(secondDetails.get('Zm00001d060001') as HypothesisDetail),
    }],
  };
  const html = renderSheetHtml([first.sheet, second], { generatedAt: PINNED_AT });

  assert.equal((html.match(/class="sheet-page"/g) ?? []).length, 2, 'one sheet page per package');
  assert.equal((html.match(/data-sheet-page="/g) ?? []).length, 2);

  const pages = html.split('class="sheet-page"').slice(1);
  assert.equal((pages[0].match(/class="sheet-gene"/g) ?? []).length, 3, 'a three-gene package has three hypothesis blocks');
  assert.equal((pages[1].match(/class="sheet-gene"/g) ?? []).length, 1, 'a one-gene package has one hypothesis block');
  assert.ok(pages[0].includes('1 metabolite axis / 3 genes'));
  assert.ok(pages[0].includes('hyp-p1') && pages[0].includes('hyp-p2') && pages[0].includes('hyp-p3'));
});

test('four task rows per package, with not_run for a missing task', () => {
  const { sheet } = threeGenePackage();
  const html = renderSheetHtml([sheet], { generatedAt: PINNED_AT });
  const tasks = [...html.matchAll(/data-sheet-task="([a-z_]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tasks, ['partial_correlation', 'condition_specificity', 'holdout', 'negative_control']);
  assert.ok(html.includes('>holdout<'), 'the holdout row is labelled holdout, not holdout_replication');

  const row = (name: string) => {
    const start = html.indexOf(`data-sheet-task="${name}"`);
    return html.slice(start, html.indexOf('</tr>', start));
  };
  const condition = row('condition_specificity');
  assert.ok(/not_run/.test(condition), 'a missing task is the literal not_run');
  assert.ok(!/>0</.test(condition), 'a missing task is never 0');
  assert.ok(/not_recorded/.test(condition), 'a missing task carries no invented n or q');
  assert.ok(/partial_correlation/.test(row('partial_correlation')));
  assert.ok(/ln level/.test(row('partial_correlation')), 'every task row carries the condition caliber');
  assert.ok(/not_run/.test(row('negative_control')), 'a missing negative control is not_run');
});

test('the header pins the revision and the sheet carries the q limit, holdout label and identity', () => {
  const { sheet, details } = threeGenePackage();
  const html = renderSheetHtml([sheet], { generatedAt: PINNED_AT });

  assert.ok(html.includes('data-sheet-revision>r2<'), 'the header pins r2');
  assert.ok(html.includes('包 id'), 'the header names the package id');
  assert.ok(html.includes('pkg-M500T500'));
  assert.ok(html.includes('targeted LC-MS/MS（根系）'), 'the method is on the sheet');
  assert.ok(html.includes('ln level'), 'the condition is printed as ln level');
  assert.ok(html.includes('ds20261017.0'), 'the dataset version is printed');
  assert.ok(html.includes(PINNED_AT), 'generated_at is printed');

  const expectedBasis = basisHash(details.get('Zm00001d050001')?.current_revision?.decision_spec);
  assert.equal(sheet.record.consequence?.basisSha256, expectedBasis, 'the record is pinned at the revision it hashes');
  assert.equal(sheet.record.consequence?.revision, 2);
  assert.ok(html.includes(expectedBasis), 'the printed basis hash matches the pinned revision');
  assert.ok(html.includes('data-sheet-basis-source="local"'), 'a locally computed hash says so');

  assert.ok(html.includes('支持 (raw p, q not_recorded)'), 'the q limit is printed beside the status word');
  assert.ok(html.includes('证据不足'), 'the inconclusive member keeps its own word');
  assert.ok(html.includes('same-panel split（同批材料分半）'), 'the holdout label is the fixed same-panel label');
  assert.equal((html.match(/data-sheet-gene-holdout="same_panel"/g) ?? []).length, 1,
    'the member with a recorded split carries the same-panel label');
  assert.equal((html.match(/data-sheet-gene-holdout="not_recorded"/g) ?? []).length, 2,
    'a member without a holdout policy says not_recorded');
  assert.ok(html.includes('data-sheet-identity="confirmed"'), 'the identity status is printed');
  assert.ok(html.includes('data-sheet-consequence'), 'the human consequence is printed');
  assert.ok(html.includes('postdoc') && html.includes('budget') && html.includes('stopping rule'));
});

test('the footer carries the fixed copy and the sheet never carries a score or a path', () => {
  const { sheet } = threeGenePackage();
  const html = renderSheetHtml([sheet], { generatedAt: PINNED_AT });

  assert.ok(html.includes('screening decision, not experimental validation'));
  assert.ok(html.includes('local draft'));
  assert.ok(html.includes('save local draft'), 'the save label is the English token');
  assert.ok(html.includes('not greenhouse authorization'), 'the sheet is not an authorization');
  assert.ok(html.includes('温室授权 = 打印的 A4 + 温室签收 + 实验室笔记本签名，不是 localStorage'));

  assert.equal(/score|support rate|percentage|支持率|综合分|复合分|排名|radar|雷达/i.test(html), false,
    'no score, support rate, percentage, rank or radar');
  assert.equal(html.includes('%'), false, 'no percentage sign at all');
  assert.equal(/causal|discovery rate|externally validated|recommend|推荐/i.test(html), false,
    'no causal, discovery-rate, externally-validated or recommendation wording');
  assert.equal(/\/Users\/|\/home\/|[A-Za-z]:\\|file:\/\//.test(html), false, 'no filesystem path');
});

test('the sheet is deterministic for the same inputs and generatedAt', () => {
  const first = threeGenePackage();
  const second = threeGenePackage();
  const one = renderSheetHtml([first.sheet], { generatedAt: PINNED_AT });
  const two = renderSheetHtml([second.sheet], { generatedAt: PINNED_AT });
  assert.equal(one, two, 'the same inputs and generatedAt produce byte-identical HTML');

  const later = renderSheetHtml([second.sheet], { generatedAt: '2026-11-05T09:00:00Z' });
  assert.notEqual(one, later, 'generatedAt is the only clock in the sheet');
  assert.ok(later.includes('2026-11-05T09:00:00Z'));
});

test('markup is escaped so a human consequence cannot inject HTML', () => {
  const genes = ['Zm00001d050001'];
  const details = new Map([[genes[0], detailOf(genes[0], 'hyp-p1')]]);
  const sheet = sheetOf(details, genes, inputOf({
    consequenceText: '<script>alert(1)</script> 若可检测则进入下一季候选',
  }));
  const html = renderSheetHtml([sheet], { generatedAt: PINNED_AT });
  assert.equal(html.includes('<script>'), false);
  assert.ok(html.includes('&lt;script&gt;'));
});

test('the sheet carries the fixed candidate-mediator caveat when a third modality was controlled', () => {
  const genes = ['Zm00001d050001', 'Zm00001d050002'];
  const details = new Map<string, HypothesisDetail>([
    [genes[0], detailOf(genes[0], 'hyp-p1', { confounderType: 'root_trait', confounderId: 'TRAIT_RL' })],
    [genes[1], detailOf(genes[1], 'hyp-p2', { floor: 0.25 })],
  ]);
  const html = renderSheetHtml([sheetOf(details, genes, inputOf())], { generatedAt: PINNED_AT });

  assert.ok(html.includes('候选中介'), 'the fixed candidate-mediator caveat is printed');
  assert.ok(html.includes('控制了 root_trait TRAIT_RL'), 'the caveat names the controlled modality');
  assert.ok(html.includes('不能读作非中介'));
  assert.equal((html.match(/data-sheet-gene-mediator="candidate"/g) ?? []).length, 1,
    'only the member with a third modality carries the caveat');
  assert.equal((html.match(/data-sheet-gene-mediator="not_recorded"/g) ?? []).length, 1,
    'a member without a third modality says not_recorded');
  assert.equal(/causal|discovery rate|paper-comparable/i.test(html), false, 'the caveat adds no forbidden wording');
});

test('the sheet separates independent lines from the same-panel holdout', () => {
  const genes = ['Zm00001d050001'];
  const details = new Map([[genes[0], detailOf(genes[0], 'hyp-p1', {
    tasks: [{ taskType: 'holdout_replication', outcome: 'inconclusive' }],
  })]]);
  const html = renderSheetHtml([sheetOf(details, genes, inputOf())], { generatedAt: PINNED_AT });

  assert.ok(html.includes('data-sheet-stage1="independent lines"'), 'the Stage 1 block is its own section');
  assert.ok(html.includes('independent lines · 72 lines · not_run'), 'the compact Stage 1 line is printed');
  assert.ok(html.includes('本包不验证 independent lines'), 'the sheet says the package does not validate independent lines');
  assert.ok(html.includes('same-panel split（同批材料分半）'), 'the same-panel holdout keeps its own label');
  assert.equal(/independent validation/.test(html), false, 'nothing reads as independent validation');
  assert.equal((html.match(/data-sheet-stage1=/g) ?? []).length, 1, 'one Stage 1 block per package');
});

test('a package whose members sit on r2 and r3 prints both revisions and the highest as its basis', () => {
  const genes = ['Zm00001d050001', 'Zm00001d050002'];
  const details = new Map<string, HypothesisDetail>([
    [genes[0], detailOf(genes[0], 'hyp-p1', { revision: 2, floor: 0.3 })],
    [genes[1], detailOf(genes[1], 'hyp-p2', { revision: 3, floor: 0.25 })],
  ]);
  const sheet = sheetOf(details, genes, inputOf());
  assert.equal(sheet.record.consequence?.revision, 3);
  const html = renderSheetHtml([sheet], { generatedAt: PINNED_AT });

  assert.ok(html.includes('data-sheet-revision>r2 / r3<'), 'both pinned revisions are printed');
  assert.ok(html.includes('data-sheet-gene-revision>r2<'));
  assert.ok(html.includes('data-sheet-gene-revision>r3<'));
  assert.ok(
    html.includes(basisHash(details.get(genes[1])?.current_revision?.decision_spec)),
    'the printed basis hash is the highest revision spec',
  );
  assert.ok(html.includes('data-sheet-basis-source="local"'), 'the hash source is named');
  assert.ok(html.includes('data-sheet-consequence-revision>r3<'), 'the consequence pins the highest revision');
});
