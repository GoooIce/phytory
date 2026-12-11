import type { CanvasQuestionDraft, ResearchComposition } from './canvas-drafts.ts';
import { CONDITION_LABEL, type ResearchCondition, type ResearchEntity } from './structured-research/index.ts';

export interface HypothesisScopeQueryResponse {
  scope: 'current' | 'all' | string;
  dataset_version: string;
  filter: {
    pair: string | null;
    condition: string;
    dataset_version: string | null;
  };
  total?: number;
  items?: unknown[];
  dataset_versions?: string[];
  limit?: number;
  offset?: number;
}

export interface HypothesisGoalFilters {
  pair: string | null;
  condition: string;
  dataset: string;
  scope: 'current' | 'all';
  statuses: string[];
}
export interface HypothesisGoalScope {
  version: 1;
  src: ResearchEntity;
  dst: ResearchEntity;
  condition: ResearchCondition;
  datasetVersion: string;
  filters: HypothesisGoalFilters;
}
const scopeMarker = '[沿用假设账本已应用范围；本地研究草稿]';
const invalidScopeIssue = '账本沿用范围无法恢复，请保留原稿并核对。';
const entityTypes = ['gene', 'metabolite', 'microbe', 'root_trait', 'variant'];
export function hypothesisQueryKey(filters: HypothesisGoalFilters): string {
  return JSON.stringify([filters.pair, filters.condition, filters.dataset, filters.scope]);
}
export function hypothesisFilterKey(filters: HypothesisGoalFilters): string {
  return JSON.stringify([filters.pair, filters.condition, filters.dataset, filters.scope, [...new Set(filters.statuses)].sort()]);
}

/** Bind to the response for this exact applied query, including empty registries.
 * Input boxes and the selected detail never establish an applied scope. */
export function resolveHypothesisGoalScope(filters: HypothesisGoalFilters, read: {
  queryKey: string | null; result: HypothesisScopeQueryResponse | null; pending: boolean; error: string | null; unappliedPair?: boolean;
}): { scope: HypothesisGoalScope | null; reason: string } {
  if (read.unappliedPair) return { scope: null, reason: '配对输入尚未应用，请先点击“应用配对”或还原输入。' };
  const match = /^([^:|\s]+):([^|\s]+)\|([^:|\s]+):([^|\s]+)$/.exec(filters.pair ?? '');
  if (!match || !entityTypes.includes(match[1]) || !entityTypes.includes(match[3])) {
    return { scope: null, reason: '请先填写完整的有序配对并点击“应用配对”。' };
  }
  if (!Object.hasOwn(CONDITION_LABEL, filters.condition)) return { scope: null, reason: '请明确选择一个条件；“全部”不会自动缩小为单一条件。' };
  if (filters.scope !== 'current') return { scope: null, reason: '请明确选择一个数据版本；“全部版本”不会自动缩小为当前版本。' };
  const result = read.result;
  if (read.pending || read.error || !result || read.queryKey !== hypothesisQueryKey(filters)) {
    return { scope: null, reason: '正在核对已应用筛选；读取成功后才能沿用，原输入保留。' };
  }
  const frozen = result.filter.dataset_version;
  if (result.scope !== filters.scope || result.filter.pair !== filters.pair || result.filter.condition !== filters.condition
    || typeof frozen !== 'string' || !frozen.trim() || frozen === 'not_recorded' || frozen !== (filters.dataset || result.dataset_version)) {
    return { scope: null, reason: '筛选回读的配对、条件或数据版本不一致，请刷新账本后重试。' };
  }
  return { scope: { version: 1, src: { type: match[1], id: match[2] }, dst: { type: match[3], id: match[4] },
    condition: filters.condition as ResearchCondition, datasetVersion: frozen,
    filters: { ...filters, statuses: [...new Set(filters.statuses)].sort() } }, reason: '' };
}
export function hypothesisScopeKey(scope: HypothesisGoalScope): string[] {
  return [hypothesisFilterKey(scope.filters), scope.datasetVersion];
}
export function hypothesisScopeHeader(scope: HypothesisGoalScope): string {
  return `${scopeMarker}\n有序配对：${scope.src.type}:${scope.src.id} → ${scope.dst.type}:${scope.dst.id}\n条件：${CONDITION_LABEL[scope.condition]}（${scope.condition}）\n冻结 dataset：${scope.datasetVersion}\n仅核验以上配对、条件与版本；版本失配或无可比记录时明确报告，不能自动改用其他范围。未登记假设不代表不存在关系；本次不写正式账本。`;
}
export function hypothesisScopedGoal(scope: HypothesisGoalScope, goal: string): string {
  return `${hypothesisScopeHeader(scope)}\n\n${goal}`;
}
export function hypothesisGoalBody(scope: HypothesisGoalScope, goal: string): string {
  const prefix = `${hypothesisScopeHeader(scope)}\n\n`;
  return goal.startsWith(prefix) ? goal.slice(prefix.length) : goal;
}
export function hypothesisScopeComposition(scope: HypothesisGoalScope): ResearchComposition & { hypothesisScope: HypothesisGoalScope } {
  return { mode: 'pair', src: scope.src, dst: scope.dst, condition: scope.condition, direction: 'both',
    datasetVersion: scope.datasetVersion, hypothesisScope: structuredClone(scope) };
}
/** Composition extensions survive the existing graph codec and draft writer. */
function savedHypothesisScope(composition: ResearchComposition | undefined): HypothesisGoalScope | undefined {
  const value = (composition as { hypothesisScope?: HypothesisGoalScope } | undefined)?.hypothesisScope;
  if (value === undefined) return undefined;
  if (!value || value.version !== 1 || !value.filters || typeof value.filters.condition !== 'string'
    || typeof value.filters.dataset !== 'string' || !Array.isArray(value.filters.statuses)
    || value.filters.statuses.some(status => typeof status !== 'string')
    || !value.src || !value.dst) throw new Error(invalidScopeIssue);
  const resolved = resolveHypothesisGoalScope(value.filters, { queryKey: hypothesisQueryKey(value.filters), pending: false, error: null,
    result: { scope: value.filters.scope, dataset_version: value.datasetVersion,
      filter: { pair: value.filters.pair, condition: value.filters.condition, dataset_version: value.datasetVersion },
      total: 0, items: [], dataset_versions: [], limit: 50, offset: 0 } });
  if (!resolved.scope || resolved.scope.src.type !== value.src.type || resolved.scope.src.id !== value.src.id
    || resolved.scope.dst.type !== value.dst.type || resolved.scope.dst.id !== value.dst.id || resolved.scope.condition !== value.condition
    || composition?.mode !== 'pair' || composition.src?.type !== value.src.type || composition.src.id !== value.src.id
    || composition.dst?.type !== value.dst.type || composition.dst.id !== value.dst.id
    || composition.condition !== value.condition || composition.datasetVersion !== value.datasetVersion) {
    throw new Error(invalidScopeIssue);
  }
  return value;
}

/** Safe for execution details and confirmation UI. A missing extension is an
 * ordinary independent draft; a present but damaged extension is an issue. */
export function readHypothesisScope(composition: unknown): { scope: HypothesisGoalScope | null; issue: string | null } {
  try {
    if (!composition || typeof composition !== 'object' || !Object.hasOwn(composition, 'hypothesisScope')) {
      return { scope: null, issue: null };
    }
    const scope = savedHypothesisScope(composition as ResearchComposition);
    return scope ? { scope, issue: null } : { scope: null, issue: invalidScopeIssue };
  } catch { return { scope: null, issue: invalidScopeIssue }; }
}

/** Persisted scope is a local authorization boundary. Recompiling a damaged
 * draft must surface reconciliation rather than invent or repair its scope. */
export function hypothesisScopeReconciliation(draft: Pick<CanvasQuestionDraft, 'composition' | 'researchGoal'>): string[] {
  const { scope, issue } = readHypothesisScope(draft.composition);
  if (issue) return [issue];
  const text = draft.researchGoal?.text;
  if (!scope) return typeof text === 'string' && text.startsWith(scopeMarker)
    ? ['账本沿用范围缺失；请保留原稿并重新核对配对、条件与版本。'] : [];
  if (draft.researchGoal?.protocol || typeof text !== 'string' || !text.startsWith(`${hypothesisScopeHeader(scope)}\n\n`)
    || !hypothesisGoalBody(scope, text).trim()) {
    return ['账本沿用范围与研究目标文本不一致；请核对有序配对、条件、冻结版本及完整预览。'];
  }
  return [];
}

/** Display-only projection. Strip only the exact prefix emitted by
 * hypothesisScopedGoal for this validated persisted scope. Legacy or damaged
 * drafts retain their original title; neither prompt nor storage is rewritten. */
export function readHypothesisDraftGoal(draft: CanvasQuestionDraft | undefined): { goal: string; scope: HypothesisGoalScope } | null {
  if (!draft) return null;
  const { scope, issue } = readHypothesisScope(draft.composition);
  const text = draft.researchGoal?.text;
  if (!scope || issue || draft.researchGoal?.protocol || typeof text !== 'string' || draft.question !== text) return null;
  const goal = hypothesisGoalBody(scope, text);
  return goal !== text && goal.trim() ? { goal, scope } : null;
}

/** Present the author's goal, including on older drafts that have no ledger scope. */
export function savedResearchGoal(draft: CanvasQuestionDraft | undefined) {
  const ledger = readHypothesisDraftGoal(draft);
  const text = draft?.researchGoal?.text;
  const expectsLedger = draft && (Object.hasOwn(draft.composition, 'hypothesisScope')
    || text?.trimStart().startsWith(scopeMarker) || draft.question.trimStart().startsWith(scopeMarker));
  const issue = expectsLedger && !ledger ? '研究目标待核对' : null;
  return { ledger, issue, goal: issue ? null : ledger?.goal ?? (text?.trim() ? text : null) };
}
