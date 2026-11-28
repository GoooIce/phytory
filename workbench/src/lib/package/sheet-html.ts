// Ticket 06: the A4 package sheet, rendered as deterministic HTML.
//
// The sheet is the artifact a human prints and takes to the greenhouse. It is
// still a `local draft`: greenhouse authorization is the printed sheet plus a
// greenhouse receipt plus a lab-notebook signature, never this page and never
// localStorage. Every package is one `.sheet-page` (one A4 page); every number
// comes from the record or from the read-only detail projections, and a
// missing task or run is the literal `not_run`, never a blank and never 0.
//
// No score, percentage, support rate, rank or radar exists here, and the
// renderer is pure: the same inputs and `generatedAt` produce the same bytes.

import type { PackageRecord } from './record.ts';
import { conditionLabel } from './record.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';
import {
  evidenceStrip,
  qStatusOfRun,
  type EvidenceStrip,
  type StripTask,
} from '../hypothesis/facts.ts';
import { STAGE1_FACTS, holdoutFacts, holdoutLabel, type HoldoutFacts } from '../hypothesis/holdout.ts';
import { fmtValue } from '../evidence/record.ts';
import { basisDetail, basisHash } from './draft.ts';

/** The three read-only projections one gene block needs. */
export interface SheetMemberFacts {
  detail: HypothesisDetail;
  strip: EvidenceStrip;
  holdout: HoldoutFacts;
}

/** One package plus its selected genes' facts, in record order. */
export interface SheetPackage {
  record: PackageRecord;
  members: SheetMemberFacts[];
}

export interface SheetOptions {
  generatedAt: string;
}

/** The four task rows every package carries, in this fixed order. */
const SHEET_TASKS: Array<{ key: string; taskType: string; label: string }> = [
  { key: 'partial_correlation', taskType: 'partial_correlation', label: 'partial_correlation' },
  { key: 'condition_specificity', taskType: 'condition_specificity', label: 'condition_specificity' },
  { key: 'holdout', taskType: 'holdout_replication', label: 'holdout' },
  { key: 'negative_control', taskType: 'negative_control', label: 'negative_control' },
];

/** A task that was never recorded and a task that never ran both read `not_run`. */
const TASK_STATE_TEXT: Record<StripTask['state'], string> = {
  supported: '支持',
  refuted: '反驳',
  inconclusive: '证据不足',
  not_estimable: '不可估计',
  not_run: 'not_run',
  missing: 'not_run',
};

const FOOTER_CLAIM = 'screening decision, not experimental validation';
const FOOTER_SAVE = '浏览器本地草稿 local draft · 保存本地草稿 save local draft（只写浏览器 localStorage；没有 pipeline 回执）';
const FOOTER_AUTH = '不构成温室授权 not greenhouse authorization';
const FOOTER_AUTH_RULE = '温室授权 = 打印的 A4 + 温室签收 + 实验室笔记本签名，不是 localStorage';

function recordOf(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOr(value: unknown, fallback = 'not_recorded'): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

/** Display formatting is the evidence layer's own `fmtValue`, so paper and screen agree. */
function numberText(value: number | null): string {
  return fmtValue(value);
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function investigationsOf(detail: HypothesisDetail): Array<Record<string, any>> {
  const list = Array.isArray(detail.investigations) ? detail.investigations : [];
  return list.filter((entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry));
}

function latestRunOf(investigation: Record<string, any> | null): Record<string, any> | null {
  if (investigation === null) return null;
  const latest = recordOf(investigation.latest_run);
  if (Object.keys(latest).length > 0) return latest;
  const runs = Array.isArray(investigation.runs) ? investigation.runs : [];
  const first = runs.find((run: unknown) => run !== null && typeof run === 'object');
  return first === undefined ? null : first as Record<string, any>;
}

/** The current revision's run for one task; an older revision is never mixed in. */
function taskRunOf(detail: HypothesisDetail, taskType: string): Record<string, any> | null {
  const current = finite(detail.current_revision?.revision) ?? finite(detail.hypothesis?.current_revision);
  const list = investigationsOf(detail);
  const pool = current === null ? list : list.filter((entry) => finite(entry.revision) === current);
  const matches = pool.filter((entry) => entry.task_type === taskType);
  const chosen = matches.find((entry) => entry.primary === true) ?? matches[0];
  return latestRunOf(chosen ?? null);
}

function taskStateOf(member: SheetMemberFacts, taskType: string): StripTask['state'] {
  const task = member.strip.tasks.find((entry) => entry.taskType === taskType);
  return task === undefined ? 'missing' : task.state;
}

function runN(run: Record<string, any> | null): number | null {
  if (run === null) return null;
  return finite(recordOf(run.metrics).n) ?? finite(run.n);
}

/** The package's task n is the minimum member n; an absent value is not zero. */
function effectiveN(members: SheetMemberFacts[], taskType: string): number | null {
  let lowest: number | null = null;
  for (const member of members) {
    const n = runN(taskRunOf(member.detail, taskType));
    if (n === null) continue;
    if (lowest === null || n < lowest) lowest = n;
  }
  return lowest;
}

/** One conservative q word for the row: any unreadable member makes it not_recorded. */
function effectiveQ(members: SheetMemberFacts[], taskType: string): string {
  const statuses = members.map((member) => qStatusOfRun(taskRunOf(member.detail, taskType)));
  if (statuses.includes('not_recorded')) return 'not_recorded';
  if (statuses.includes('raw_p_only')) return 'raw_p_only';
  return 'family_corrected';
}

function pinnedRevisions(record: PackageRecord): string {
  const revisions = [...new Set(record.genes.map((member) => member.revision))]
    .filter((revision) => typeof revision === 'number' && Number.isFinite(revision))
    .sort((left, right) => left - right);
  if (revisions.length === 0) return 'not_recorded';
  return revisions.map((revision) => `r${revision}`).join(' / ');
}

function datasetVersions(members: SheetMemberFacts[]): string {
  const versions = [...new Set(members.map((member) => textOr(member.detail.dataset_version)))]
    .filter((version) => version !== 'not_recorded')
    .sort();
  return versions.length === 0 ? 'not_recorded' : versions.join(' / ');
}

/**
 * Where the printed basis hash comes from: the registry's own consequence block
 * when it was written against the basis member's current revision, otherwise
 * the locally computed hash, and `not_recorded` when neither matches. The basis
 * member is the one the draft pins (`basisDetail`: highest revision), so a
 * mixed-revision package prints the revision and the hash of the same member.
 */
function basisSource(sheet: SheetPackage): 'registry' | 'local' | 'not_recorded' {
  const sha = typeof sheet.record.consequence?.basisSha256 === 'string' ? sheet.record.consequence.basisSha256 : null;
  if (sha === null) return 'not_recorded';
  const basis = basisDetail(sheet.members.map((member) => member.detail));
  if (basis === null) return 'not_recorded';
  const revision = finite(basis.current_revision?.revision) ?? finite(basis.hypothesis?.current_revision);
  const spec = recordOf(basis.current_revision?.decision_spec);
  const consequence = recordOf(spec.consequence);
  if (textOr(consequence.basis_spec_sha256) === sha && revision !== null && finite(consequence.basis_revision) === revision) {
    return 'registry';
  }
  return basisHash(spec) === sha ? 'local' : 'not_recorded';
}

function geneBlock(member: SheetMemberFacts, record: PackageRecord, index: number): string {
  const detail = member.detail;
  const hypothesis = detail.hypothesis ?? {};
  const id = textOr(hypothesis.hypothesis_id);
  const recorded = record.genes.find((entry) => entry.hypothesisId === id) ?? record.genes[index];
  const revision = recorded?.revision ?? finite(detail.current_revision?.revision);
  const strip = member.strip;
  return [
    `<article class="sheet-gene" data-sheet-gene="${esc(id)}">`,
    '<header class="sheet-gene-head">',
    `<span class="sheet-gene-id" data-sheet-gene-id>${esc(id)}</span>`,
    `<span class="sheet-gene-rev" data-sheet-gene-revision>r${esc(revision ?? 'not_recorded')}</span>`,
    `<span class="sheet-gene-floor" data-sheet-gene-floor>floor ${esc(numberText(recorded?.floor ?? null))}</span>`,
    `<span class="sheet-gene-status" data-sheet-gene-status="${esc(strip.status.value)}">${esc(strip.status.text)}</span>`,
    '</header>',
    '<dl class="sheet-gene-meta">',
    '<dt>analysis n</dt>',
    `<dd data-sheet-gene-n>${esc(numberText(strip.n.analysisN))}</dd>`,
    '<dt>n_eff</dt>',
    `<dd data-sheet-gene-neff>${esc(numberText(strip.n.nEff))}</dd>`,
    '<dt>CI 下界</dt>',
    `<dd data-sheet-gene-ci-low>${esc(numberText(strip.ci.low))}</dd>`,
    '<dt>条件</dt>',
    `<dd data-sheet-gene-condition>${esc(conditionLabel(record.condition))}</dd>`,
    '<dt>holdout</dt>',
    `<dd data-sheet-gene-holdout="${esc(member.holdout.kind)}">${esc(holdoutLabel(member.holdout))}</dd>`,
    '<dt>候选中介</dt>',
    `<dd data-sheet-gene-mediator="${strip.mediator === null ? 'not_recorded' : 'candidate'}">`
      + `${esc(strip.mediator ?? 'not_recorded')}</dd>`,
    '</dl>',
    '</article>',
  ].join('');
}

function taskRow(
  task: { key: string; taskType: string; label: string },
  sheet: SheetPackage,
): string {
  const outcomes = sheet.members.map((member) => {
    const state = taskStateOf(member, task.taskType);
    const id = textOr(member.detail.hypothesis?.hypothesis_id, 'not_recorded');
    return `<span class="sheet-task-outcome" data-sheet-task-outcome="${esc(state)}">${esc(id)} ${esc(TASK_STATE_TEXT[state])}</span>`;
  });
  return [
    `<tr data-sheet-task="${esc(task.key)}" data-sheet-task-type="${esc(task.taskType)}">`,
    `<th scope="row">${esc(task.label)}</th>`,
    `<td data-sheet-task-n>${esc(numberText(effectiveN(sheet.members, task.taskType)))}</td>`,
    `<td data-sheet-task-condition>${esc(conditionLabel(sheet.record.condition))}</td>`,
    `<td data-sheet-task-q="${esc(effectiveQ(sheet.members, task.taskType))}">${esc(effectiveQ(sheet.members, task.taskType))}</td>`,
    `<td data-sheet-task-outcomes>${outcomes.join(' · ')}</td>`,
    '</tr>',
  ].join('');
}

function identityLine(record: PackageRecord): string {
  const missing = Array.isArray(record.identity.missing) ? record.identity.missing : [];
  const missingText = missing.length === 0 ? '无' : missing.join('、');
  return `identity ${record.identity.status} · 缺失：${missingText}`;
}

/**
 * One package as one A4 page. The caller renders the result inside the
 * print-only `.wb-package-sheet` container; the stylesheet gives each
 * `.sheet-page` a page break of its own.
 */
function pageOf(sheet: SheetPackage, options: SheetOptions): string {
  const record = sheet.record;
  const metabolite = record.metabolite;
  const consequence = record.consequence;
  const source = basisSource(sheet);
  const basis = consequence === null ? 'not_recorded' : consequence.basisSha256;
  const geneCount = record.genes.length;
  const geneBlocks = sheet.members.map((member, index) => geneBlock(member, record, index)).join('');
  const taskRows = SHEET_TASKS.map((task) => taskRow(task, sheet)).join('');
  return [
    `<section class="sheet-page" data-sheet-page="${esc(record.packageId)}" data-sheet-page-genes="${geneCount}">`,
    '<header class="sheet-head">',
    '<p class="sheet-kicker">关系智能体 · 浏览器本地包表草稿</p>',
    '<div class="sheet-stamps">',
    '<span class="sheet-stamp" data-sheet-stamp="local draft">local draft · 浏览器草稿 · 没有 pipeline 回执</span>',
    `<span class="sheet-stamp is-claim" data-sheet-stamp="screening">${esc(FOOTER_CLAIM)}</span>`,
    '</div>',
    '<dl class="sheet-meta">',
    '<dt>包 id</dt>',
    `<dd data-sheet-package-id>${esc(record.packageId)}</dd>`,
    '<dt>代谢物 / 方法</dt>',
    `<dd data-sheet-metabolite>${esc(textOr(metabolite.id))} · ${esc(textOr(metabolite.method))}</dd>`,
    '<dt>轴 / 基因</dt>',
    `<dd data-sheet-axis>1 metabolite axis / ${geneCount} gene${geneCount === 1 ? '' : 's'}</dd>`,
    '<dt>条件</dt>',
    `<dd data-sheet-condition>${esc(conditionLabel(record.condition))}</dd>`,
    '<dt>dataset</dt>',
    `<dd data-sheet-dataset>${esc(datasetVersions(sheet.members))}</dd>`,
    '<dt>pinned revision</dt>',
    `<dd data-sheet-revision>${esc(pinnedRevisions(record))}</dd>`,
    '<dt>basis sha256</dt>',
    `<dd data-sheet-basis data-sheet-basis-source="${esc(source)}">${esc(basis)}（${esc(source)}）</dd>`,
    '<dt>generated_at</dt>',
    `<dd data-sheet-generated-at>${esc(options.generatedAt)}</dd>`,
    '</dl>',
    '</header>',

    `<section class="sheet-genes" data-sheet-genes="${geneCount}">`,
    '<h3 class="sheet-section-title">假设（每个基因一块）</h3>',
    geneBlocks,
    '</section>',

    '<section class="sheet-tasks" data-sheet-tasks="4">',
    '<h3 class="sheet-section-title">四个任务（not_run = 未执行或未记录）</h3>',
    '<table class="sheet-task-table">',
    '<thead><tr><th scope="col">task</th><th scope="col">effective n</th><th scope="col">condition</th><th scope="col">q</th><th scope="col">outcome</th></tr></thead>',
    `<tbody>${taskRows}</tbody>`,
    '</table>',
    '</section>',

    `<section class="sheet-identity" data-sheet-identity="${esc(record.identity.status)}">${esc(identityLine(record))}</section>`,

    // Ticket 14: the sheet carries the same-panel/independent-line distinction,
    // not only the same-panel label. The Stage 1 design is a separate block and
    // the note says out loud that this package does not validate independent
    // lines; it is never merged into the task table or the evidence.
    `<section class="sheet-stage1" data-sheet-stage1="${esc(STAGE1_FACTS.label)}">`,
    '<h3 class="sheet-section-title">independent lines</h3>',
    `<p class="sheet-stage1-line" data-sheet-stage1-line>${esc(
      `${STAGE1_FACTS.label} · ${String(STAGE1_FACTS.lines)} lines · ${STAGE1_FACTS.status}`,
    )}</p>`,
    `<p class="sheet-stage1-note" data-sheet-stage1-note>${esc(`${STAGE1_FACTS.cycleNote}本包不验证 independent lines。`)}</p>`,
    '</section>',

    '<section class="sheet-consequence" data-sheet-consequence-block>',
    '<h3 class="sheet-section-title">human consequence</h3>',
    `<p class="sheet-consequence-text" data-sheet-consequence>${esc(consequence === null ? 'not_recorded' : consequence.text)}</p>`,
    `<p class="sheet-consequence-basis"><span data-sheet-consequence-revision>r${esc(consequence === null ? 'not_recorded' : consequence.revision)}</span>`
      + ` · basis sha256 <span data-sheet-consequence-basis>${esc(basis)}</span></p>`,
    '</section>',

    '<dl class="sheet-decision">',
    '<dt>budget</dt>',
    `<dd data-sheet-budget>${esc(numberText(record.budget))}</dd>`,
    '<dt>operator</dt>',
    `<dd data-sheet-operator>${esc(textOr(record.operator))}</dd>`,
    '<dt>reason</dt>',
    `<dd data-sheet-reason>${esc(textOr(record.reason))}</dd>`,
    '<dt>stopping rule</dt>',
    `<dd data-sheet-stopping-rule>${esc(textOr(record.stoppingRule))}</dd>`,
    '</dl>',

    '<footer class="sheet-foot" data-sheet-foot>',
    `<p data-sheet-claim>${esc(FOOTER_CLAIM)}</p>`,
    `<p data-sheet-save>${esc(FOOTER_SAVE)}</p>`,
    `<p data-sheet-authorization>${esc(FOOTER_AUTH)}</p>`,
    `<p data-sheet-authorization-rule>${esc(FOOTER_AUTH_RULE)}</p>`,
    '</footer>',
    '</section>',
  ].join('');
}

/** The HTML of every package as one page each; deterministic for a fixed input. */
export function renderSheetHtml(packages: SheetPackage[], options: SheetOptions): string {
  const list = Array.isArray(packages) ? packages : [];
  return list
    .map((sheet) => pageOf(sheet, { generatedAt: textOr(options?.generatedAt) }))
    .join('');
}

/** The three projections a caller needs for one gene; the form builds them. */
export function sheetMemberOf(detail: HypothesisDetail): SheetMemberFacts {
  return { detail, strip: evidenceStrip(detail), holdout: holdoutFacts(detail) };
}
