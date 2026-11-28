import { BRAND } from '../brand.ts';
// The hypothesis story: five fixed hops with the as-of the reader is looking
// at. Everything here is a projection of the ledger payload and one run's
// provenance — nothing is recomputed, and a hop nothing recorded stays
// `not_recorded` with the step that would have produced it.

import type { DefenseCard } from '../runs/defense.ts';
import type { HypothesisDetail } from './ledger.ts';
import { scientificReading, type ScientificReadingOptions } from './facts.ts';
import { absenceFor, type AbsenceCause } from '../evidence/absence.ts';

export interface StoryRead {
  cause: AbsenceCause | null;
  asOf: string | null;
}

/** Local reading context only; never added to a scientific or export envelope. */
export interface StoryReadingOptions extends ScientificReadingOptions {
  defenseRead?: StoryRead;
  defenseSource?: string;
}

export function defenseReadText(read: StoryRead, source: string): string {
  const access = read.cause === null ? null : absenceFor(read.cause, { subject: 'Defense 来源标签', owner: '宿主 defense 读取服务 / 运维' });
  return `${access ? `${access.word} · ${access.line} · 归属 ${access.owner}` : 'Defense 来源标签读取成功'} · 读取于 ${read.asOf ?? '读取中'} · ${source}`;
}

function incompleteReading(story: HypothesisStory, reading?: StoryReadingOptions): boolean {
  return story.broken || (reading?.defenseRead !== undefined && reading.defenseRead.cause !== null);
}

export type StoryHopId =
  | 'search_run'
  | 'search_selection'
  | 'hypothesis'
  | 'investigation_run'
  | 'evidence';

export interface StoryHop {
  id: StoryHopId;
  label: string;
  /** The record id this hop names, or null when nothing recorded it. */
  value: string | null;
  /** Which surface owns the hop, and where it would run when it is missing. */
  owner: string;
  /** `dataset version · revision` for the reading that produced this story. */
  asOf: string;
  /** Whether the run's provenance verified this hop. */
  verified: boolean;
  /** Resource failure is not an assertion that a scientific record never existed. */
  unavailable: boolean;
}

export interface HypothesisStory {
  hops: StoryHop[];
  datasetVersion: string | null;
  revision: number | null;
  /** True when at least one hop has no record. */
  broken: boolean;
  /** The run whose provenance fed hops 1–2 and 5, when one was matched. */
  runToken: string | null;
  read: StoryRead;
}

const SPECS: Array<{ id: StoryHopId; label: string; owner: string }> = [
  { id: 'search_run', label: 'search run', owner: '搜索运行 · pipeline.hypothesis_search' },
  { id: 'search_selection', label: 'search selection', owner: '搜索选中 · pipeline.hypothesis_search' },
  { id: 'hypothesis', label: 'hypothesis · revision', owner: '假设账本' },
  { id: 'investigation_run', label: 'investigation run', owner: '调查运行 · pipeline.hypotheses run' },
  { id: 'evidence', label: 'metrics · evidence', owner: '提交的证据 · dsh submit_answer' },
];

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value !== 'not_recorded' ? value : null;
}

export function buildHypothesisStory(
  detail: HypothesisDetail,
  provenance: Record<string, any> | null,
  runToken: string | null = null,
  read: StoryRead = { cause: provenance === null ? 'no_record' : null, asOf: null },
): HypothesisStory {
  const revision = detail.current_revision?.revision ?? detail.hypothesis.current_revision ?? null;
  const datasetVersion = textOf(detail.hypothesis.dataset_version);
  const latestRun = detail.investigations?.find(entry => entry.revision === revision)?.latest_run ?? null;
  const latestRunId = textOf(latestRun?.run_id);
  // Only an explicit disagreement establishes a mismatch. Older records can
  // omit identity fields, but a recorded different identity must never join.
  if (provenance !== null && (
    (textOf(provenance.hypothesis_id) !== null && provenance.hypothesis_id !== detail.hypothesis.hypothesis_id)
    || (typeof provenance.revision === 'number' && provenance.revision !== revision)
    || (textOf(provenance.dataset_version) !== null && datasetVersion !== null && provenance.dataset_version !== datasetVersion)
    || (textOf(provenance.investigation_run_id) !== null && latestRunId !== null && provenance.investigation_run_id !== latestRunId)
  )) {
    provenance = null;
    runToken = null;
    read = { ...read, cause: 'identity_mismatch' };
  }
  const verified = Array.isArray(provenance?.verified_hops)
    ? new Set(provenance?.verified_hops.filter((entry: unknown) => typeof entry === 'string'))
    : new Set<string>();
  const asOf = `${datasetVersion ?? 'not_recorded'} · r${revision ?? 'not_recorded'}`;

  const values: Record<StoryHopId, string | null> = {
    search_run: textOf(provenance?.search_run_id),
    search_selection: textOf(provenance?.search_selection_id),
    hypothesis: `${detail.hypothesis.hypothesis_id}${revision === null ? '' : ` r${revision}`}`,
    investigation_run: textOf(provenance?.investigation_run_id) ?? latestRunId,
    evidence: textOf(provenance?.evidence_id),
  };

  const sourceUnavailable = read.cause !== null && read.cause !== 'no_record';
  const hops = SPECS.map((spec) => ({
    id: spec.id,
    label: spec.label,
    value: values[spec.id],
    owner: spec.owner,
    asOf,
    verified: spec.id === 'hypothesis' || (!sourceUnavailable && verified.has(spec.id)),
    unavailable: sourceUnavailable && values[spec.id] === null,
  }));

  return {
    hops,
    datasetVersion,
    revision,
    broken: sourceUnavailable || hops.some((hop) => hop.value === null),
    runToken,
    read,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cell(value: string | number | null): string {
  return value === null || value === '' ? 'not_recorded' : escapeHtml(String(value));
}

/**
 * One hypothesis rendered as an HTML fragment: claim, five-hop story and the
 * defense card. Both the single frozen page and the group pack use it, so the
 * two artifacts cannot drift.
 */
export function hypothesisSectionHtml(
  detail: HypothesisDetail,
  story: HypothesisStory,
  defense: DefenseCard | null,
  reading: StoryReadingOptions = { revision: story.revision, investigationsComplete: true },
): string {
  const id = detail.hypothesis.hypothesis_id;
  const incomplete = incompleteReading(story, reading);
  const access = story.read.cause === null ? null : absenceFor(story.read.cause, { subject: '运行来源', owner: '宿主运行目录 / 运维' });
  const hopRows = story.hops.map((hop) => `
      <tr data-hop="${hop.id}" data-hop-missing="${hop.value === null ? 'true' : 'false'}" data-hop-verified="${hop.verified ? 'true' : 'false'}">
        <th scope="row">${cell(hop.label)}</th>
        <td class="value">${hop.unavailable ? cell(access?.word ?? 'unavailable') : cell(hop.value)}</td>
        <td>${cell(hop.owner)}</td>
        <td>${cell(hop.asOf)}</td>
      </tr>`).join('');
  const taskRows = (defense?.tasks ?? []).map((task) => `
      <tr>
        <td>${cell(task.label)}<div class="muted">${cell(task.taskType)}</div></td>
        <td>${cell(task.status)}</td>
        <td>${cell(task.n)}</td>
        <td>${cell(task.condition)}</td>
        <td>${cell(task.q)}</td>
        <td>${cell(task.outcome)}</td>
        <td>${cell(task.failureMode)}</td>
      </tr>`).join('');
  const alternative = defense?.alternatives?.[0] ?? null;
  return `<section class="hypothesis" id="hyp-${escapeHtml(id.replace(/[^A-Za-z0-9_-]/g, ''))}" data-group-hypothesis="${cell(id)}" data-group-broken="${incomplete ? 'true' : 'false'}">
<h1>${cell(detail.hypothesis.claim ?? detail.hypothesis.title ?? id)}</h1>
<p class="muted">${cell(id)} · r${cell(story.revision)} · dataset ${cell(story.datasetVersion)}</p>
${access === null ? '' : `<div class="banner" data-story-availability="${cell(access.word)}">${cell(access.word)} · ${cell(access.line)} · 归属 ${cell(access.owner)} · 读取于 ${cell(story.read.asOf)}</div>`}
${incomplete ? '<div class="banner">来源尚不完整或不可读取：这一段不可引用；记录缺失与读取状态分别保留。</div>' : ''}
<section data-scientific-reading=""><h2>科学阅读范围</h2><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(scientificReading(detail, reading).text)}</pre></section>
<h2>五跳来源</h2>
<table>
  <thead><tr><th scope="col">hop</th><th scope="col">record</th><th scope="col">归属 / 会在哪产生</th><th scope="col">as of</th></tr></thead>
  <tbody>${hopRows}
  </tbody>
</table>
<h2>Defense card</h2>
${reading.defenseRead ? `<div class="banner" data-defense-availability="${cell(reading.defenseRead.cause ?? 'available')}">${cell(defenseReadText(reading.defenseRead, reading.defenseSource ?? '来源未提供'))}</div>` : ''}
<dl>
  <dt>status</dt><dd>${cell(defense?.status ?? detail.hypothesis.status ?? null)}</dd>
  <dt>claim_level</dt><dd>${cell(defense?.claimLevel ?? null)}</dd>
  <dt>claim_scope</dt><dd>${cell(defense?.claimScope ?? null)}</dd>
  <dt>evidence_level</dt><dd>${cell(defense?.evidenceLevel ?? null)}</dd>
  <dt>cross_condition_status</dt><dd>${cell(defense?.crossConditionStatus ?? null)}</dd>
  <dt>alternative</dt><dd>${alternative === null ? 'open · 没有记录可区分检验' : `${cell(alternative.alternative)} → ${cell(alternative.discriminatingTest)}（${cell(alternative.status)}）`}</dd>
</dl>
${taskRows === '' ? `<p class="muted">${reading.defenseRead?.cause ? 'Defense 内容不可用；不推断 typed task 记录是否存在。' : '这个 revision 没有 typed task 记录。'}</p>` : `<table>
  <thead><tr><th scope="col">task</th><th scope="col">run/not_run</th><th scope="col">effective n</th><th scope="col">condition</th><th scope="col">q</th><th scope="col">outcome</th><th scope="col">failure mode</th></tr></thead>
  <tbody>${taskRows}
  </tbody>
</table>`}
</section>`;
}

export interface GroupEntry {
  detail: HypothesisDetail;
  defense: DefenseCard | null;
  story: HypothesisStory;
  reading?: StoryReadingOptions;
}

export interface GroupPack {
  filename: string;
  html: string;
  /** Hypotheses whose chain is broken; a citable pack refuses on any of them. */
  blocked: string[];
  mode: 'citable' | 'internal';
}

/**
 * A group selection as one file: an index plus the same section the single
 * frozen page renders, in one of two modes. A citable pack is refused when any
 * chain is broken; the internal draft is allowed and says so on every page.
 */
export function buildGroupPack(
  entries: GroupEntry[],
  generatedAt: string,
  mode: 'citable' | 'internal',
): GroupPack {
  const blocked = entries.filter((entry) => incompleteReading(entry.story, entry.reading)).map((entry) => entry.detail.hypothesis.hypothesis_id);
  // A citable pack is refused on any broken chain; the caller decides what to
  // do with `blocked`, so the builder returns it either way.
  const filename = `${BRAND.filePrefix}-group-${mode === 'citable' ? 'citable' : 'internal-draft'}-${generatedAt.slice(0, 10)}.html`;
  if (mode === 'citable' && blocked.length > 0) return { filename, html: '', blocked, mode };
  const indexRows = entries.map((entry) => {
    const id = entry.detail.hypothesis.hypothesis_id;
    const anchorId = `hyp-${id.replace(/[^A-Za-z0-9_-]/g, '')}`;
    return `
      <tr data-group-index-row="${cell(id)}" data-group-index-broken="${incompleteReading(entry.story, entry.reading) ? 'true' : 'false'}">
        <td><a href="#${anchorId}">${cell(id)}</a></td>
        <td>${cell(entry.detail.hypothesis.claim ?? entry.detail.hypothesis.title ?? null)}</td>
        <td>${cell(entry.defense?.status ?? entry.detail.hypothesis.status ?? null)}</td>
        <td>${cell(entry.story.revision)}</td>
        <td>${incompleteReading(entry.story, entry.reading) ? '不完整 / 不可读' : '齐全'}</td>
      </tr>`;
  }).join('');
  const sections = entries.map((entry) => hypothesisSectionHtml(entry.detail, entry.story, entry.defense, entry.reading)).join('\n');
  const banner = mode === 'internal'
    ? `<div class="banner" data-group-banner="internal-draft">INTERNAL-DRAFT · 内部审阅草稿：${blocked.length === 0 ? '所选假设的链条齐全' : `其中 ${blocked.length} 条来源不完整或不可读（${blocked.map(escapeHtml).join('、')}），保留各自读取状态，不得作为可引用证据`}。本文件不生成引用串。</div>`
    : '';
  const html = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>${BRAND.displayName} 组审阅包 · ${mode === 'citable' ? 'citable' : 'internal-draft'}</title>
<meta name="genieyumi-pack-mode" content="${mode}">
<meta name="genieyumi-pack-count" content="${entries.length}">
<meta name="genieyumi-pack-blocked" content="${blocked.length}">
<style>
${PAGE_STYLE}
  .index { margin: 0 0 24px; }
  section.hypothesis { page-break-before: always; }
  section.hypothesis:first-of-type { page-break-before: auto; }
</style>
</head>
<body>
<h1 style="font-size:17px">假设组审阅包（${entries.length} 条）</h1>
<p class="muted">生成于 ${cell(generatedAt)} · ${mode === 'citable' ? '可引用' : '内部草稿'} · 内容来自 registry 与 run provenance，不重算任何统计。</p>
${banner}
<table class="index">
  <caption>索引</caption>
  <thead><tr><th scope="col">hypothesis</th><th scope="col">claim</th><th scope="col">status</th><th scope="col">revision</th><th scope="col">链条</th></tr></thead>
  <tbody>${indexRows}
  </tbody>
</table>
${sections}
<footer>
  由 ${BRAND.displayName} Workbench 生成；${mode === 'citable' ? '所有链条齐全，可作为可引用材料' : '内部审阅草稿，含缺环时不可引用'}。
  生成时间 ${cell(generatedAt)}。
</footer>
</body>
</html>`;
  return { filename, html, blocked, mode };
}

const PAGE_STYLE = `  body { margin: 32px auto; max-width: 820px; font: 13px/1.7 -apple-system, "Segoe UI", system-ui, sans-serif; color: #1a1a1a; }
  h1 { margin: 0 0 4px; font-size: 19px; }
  h2 { margin: 26px 0 8px; font-size: 14px; }
  .muted { color: #6b6b6b; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; margin: 6px 0 0; }
  th, td { padding: 5px 7px; border-bottom: 1px solid #e5e5e5; text-align: left; vertical-align: top; }
  th[scope="row"] { color: #6b6b6b; font-weight: 500; white-space: nowrap; }
  td.value { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .banner { margin: 10px 0; padding: 8px 10px; border: 1px solid #fde68a; border-radius: 6px; background: #fffbeb; color: #92400e; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 14px; margin: 6px 0; }
  dt { color: #6b6b6b; }
  dd { margin: 0; }
  footer { margin-top: 26px; color: #6b6b6b; font-size: 11px; border-top: 1px solid #e5e5e5; padding-top: 10px; }
  @media print { body { margin: 0; max-width: none; } }`;

/**
 * One hypothesis, one file: the claim, the five-hop story and the defense card,
 * with inline styles so it opens from `file://` with no network and no path.
 */
export function frozenPageHtml(
  detail: HypothesisDetail,
  story: HypothesisStory,
  defense: DefenseCard | null,
  generatedAt: string,
  reading?: StoryReadingOptions,
): { filename: string; html: string } {
  const id = detail.hypothesis.hypothesis_id;
  const revision = story.revision;
  const filename = `${BRAND.filePrefix}-${id.replace(/[^A-Za-z0-9_-]/g, '')}${revision === null ? '' : `-r${revision}`}.html`;
  const html = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>${cell(id)} · r${cell(revision)}</title>
<meta name="genieyumi-hypothesis" content="${cell(id)}">
<meta name="genieyumi-revision" content="${cell(revision)}">
<meta name="genieyumi-story-broken" content="${story.broken ? 'true' : 'false'}">
<style>
${PAGE_STYLE}
</style>
</head>
<body>
<p class="muted">生成于 ${cell(generatedAt)}</p>
${hypothesisSectionHtml(detail, story, defense, reading)}
<footer>
  由 ${BRAND.displayName} Workbench 生成；单条假设的冻结页，内容全部来自 registry 与 run provenance，不重算任何统计。
  dataset ${cell(story.datasetVersion)} · revision ${cell(revision)} · ${incompleteReading(story, reading) ? '来源不完整或不可读：该页不可引用' : '五跳齐全'}。
</footer>
</body>
</html>`;
  return { filename, html };
}
