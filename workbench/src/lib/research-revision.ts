import type { ResearchComposition } from './canvas-drafts.ts';
import type { WorkbenchNode } from './model.ts';
import { CONDITION_LABEL, type ResearchCondition } from './research.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { EvidencePair } from './evidence/types.ts';
import { verificationCriterionIssue, verificationCriterionLabel, type VerificationCriterion } from './verification-criterion.ts';
/** A new local delegation derived from an immutable sent request. */
export interface ResearchRevision {
  version: 1; projectId: string; nodeId: string; taskId: string; attemptId: string;
  sessionId: string; requestId: string; at: string;
  verification?: { sourceNodeId: string; gap: string; statement: string; scope?: VerificationScope; criterion?: VerificationCriterion };
}
/** Local intent only. It neither closes the original gap nor changes evidence. */
export interface VerificationScope {
  version: 1;
  sourceCondition: ResearchCondition;
  targetCondition: ResearchCondition;
  purpose: 'cross-condition' | 'same-condition-recheck';
  sameConditionConfirmed?: true;
}
export function isVerificationCondition(value: unknown): value is ResearchCondition {
  return typeof value === 'string' && Object.hasOwn(CONDITION_LABEL, value);
}
export function createVerificationScope(sourceCondition: ResearchCondition, targetCondition: ResearchCondition,
  sameConditionConfirmed = false): VerificationScope | null {
  if (!isVerificationCondition(sourceCondition) || !isVerificationCondition(targetCondition)) return null;
  if (sourceCondition === targetCondition) return sameConditionConfirmed === true
    ? { version: 1, sourceCondition, targetCondition, purpose: 'same-condition-recheck', sameConditionConfirmed: true } : null;
  return { version: 1, sourceCondition, targetCondition, purpose: 'cross-condition' };
}
function verificationScopeShape(value: unknown): value is VerificationScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const scope = value as VerificationScope;
  if (scope.version !== 1 || !isVerificationCondition(scope.sourceCondition) || !isVerificationCondition(scope.targetCondition)) return false;
  return scope.sourceCondition === scope.targetCondition
    ? scope.purpose === 'same-condition-recheck' && scope.sameConditionConfirmed === true
    : scope.purpose === 'cross-condition' && scope.sameConditionConfirmed === undefined;
}
export function researchRevisionShape(value: unknown): value is ResearchRevision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return r.version === 1 && ['projectId', 'nodeId', 'taskId', 'attemptId', 'sessionId', 'requestId', 'at']
    .every(key => typeof r[key] === 'string' && (r[key] as string).trim() !== '')
    && (r.verification === undefined || (typeof r.verification === 'object' && r.verification !== null
      && ['sourceNodeId', 'gap', 'statement'].every(key => {
        const field = (r.verification as Record<string, unknown>)[key];
        return typeof field === 'string' && field.trim() !== '';
      }) && ((r.verification as Record<string, unknown>).scope === undefined
        || verificationScopeShape((r.verification as Record<string, unknown>).scope))));
}
export function researchRevisionIssue(revision: ResearchRevision | undefined, source: CanvasExecution | undefined): string | null {
  if (revision === undefined) return null;
  if (!researchRevisionShape(revision)) return '修订来源记录无法识别；请保留原稿并核对。';
  if (!source || source.projectId !== revision.projectId || source.nodeId !== revision.nodeId || source.attemptId !== revision.attemptId
    || source.task?.taskId !== revision.taskId || source.sessionId !== revision.sessionId || source.requestId !== revision.requestId) {
    return '原任务身份尚未核实；请读取原任务记录后再开始新修订。';
  }
  if (source.endSeq === undefined) return '原任务尚未观察到停止回合；可先编辑新修订，读取原任务停止状态后再明确开始。';
  return null;
}

/** 核验范围从已发表的有序配对读取。文字中的基因、条件和阈值都无需解析。 */
export function verificationPair(node: WorkbenchNode | undefined, origin: Pick<ResearchRevision, 'sessionId' | 'requestId' | 'taskId'>) {
  const record = node?.data.record;
  if (!record?.provenance || node?.data.archived || record.kind !== 'evidence_bundle' || record.fixture || record.provenance.fixture
    || !['validated', 'repaired'].includes(record.validation?.state ?? '') || !record.datasetVersion
    || !isVerificationCondition(record.condition)
    || record.provenance.sessionId !== origin.sessionId || record.provenance.research?.requestId !== origin.requestId
    || record.provenance.research.taskId !== origin.taskId) return null;
  const pair = record.provenance.pair;
  if (!pair?.src?.type || !pair.src.id || !pair.dst?.type || !pair.dst.id) return null;
  return { src: { type: pair.src.type, id: pair.src.id }, dst: { type: pair.dst.type, id: pair.dst.id },
    datasetVersion: record.datasetVersion, condition: record.condition };
}

/** Compare both typed endpoints in the publication's original order. */
export function matchesVerificationPair(pair: NonNullable<ReturnType<typeof verificationPair>>, candidate: EvidencePair | undefined) {
  return pair.src.type === candidate?.src?.type && pair.src.id === candidate?.src?.id
    && pair.dst.type === candidate?.dst?.type && pair.dst.id === candidate?.dst?.id;
}

/** Shared condition-first labels for cards, timeline, composer and confirmation.
 * Legacy drafts derive condition comparison only from the structured source;
 * their prose is never interpreted as an intent or a condition. */
const CROSS_CONDITION_NOTE = '沿用原调查判据；是否填补原缺口须由本次核验结果判断。';

export function verificationSummary(revision: ResearchRevision | undefined, composition: ResearchComposition,
  nodes: readonly WorkbenchNode[] = []) {
  if (!researchRevisionShape(revision) || !revision.verification) return null;
  const reference = revision.verification;
  const source = verificationPair(nodes.find(node => node.id === reference.sourceNodeId), revision);
  const scope = reference.scope;
  const sourceCondition = source?.condition ?? scope?.sourceCondition;
  const sameCondition = sourceCondition === undefined ? undefined : sourceCondition === composition.condition;
  const confirmed = sameCondition === true && scope?.sameConditionConfirmed === true
    && scope.sourceCondition === sourceCondition && scope.targetCondition === composition.condition;
  const purpose = sameCondition === undefined ? '核验用途待核对'
    : sameCondition ? `同条件复查${confirmed ? '' : '（待明确确认）'}` : '跨条件核验';
  const condition = `${CONDITION_LABEL[composition.condition]}（${composition.condition}）`;
  const pair = `${composition.src?.type ?? '?'}:${composition.src?.id ?? '?'} → ${composition.dst?.type ?? '?'}:${composition.dst?.id ?? '?'}`;
  const note = sameCondition === undefined ? '来源条件尚未核实；请恢复来源证据卡并重新准备核验。'
    : sameCondition ? '原跨条件缺口仍待核验；本次同条件复查不能填补该缺口。'
    : reference.criterion?.selectedByResearcher ? CROSS_CONDITION_NOTE : '原稿保留了当时引用的文字，判据出处待核对。';
  return { condition, sourceCondition, pair, purpose, confirmed, sameCondition, note,
    label: `${condition} · ${purpose} · ${pair}` };
}

export function verificationContext(revision: ResearchRevision, composition: ResearchComposition,
  nodes: readonly WorkbenchNode[], sourceNodeIds: string[], options: { requireCriterion?: boolean } = {}) {
  const reference = revision.verification!;
  const pair = verificationPair(nodes.find(node => node.id === reference.sourceNodeId), revision);
  if (!pair || sourceNodeIds.length !== 1 || sourceNodeIds[0] !== reference.sourceNodeId
    || composition.mode !== 'pair' || pair.datasetVersion !== composition.datasetVersion
    || !matchesVerificationPair(pair, composition)) {
    return { issue: '核验来源、配对或数据版本已变化，请返回原调查重新核对。' };
  }
  const scope = reference.scope;
  if (scope && (!verificationScopeShape(scope) || scope.sourceCondition !== pair.condition || scope.targetCondition !== composition.condition)) {
    return { issue: '核验条件或用途已变化，请重新准备核验并明确确认同条件复查意图。' };
  }
  if (pair.condition === composition.condition && !scope?.sameConditionConfirmed) {
    return { issue: '尚未明确确认“同条件复查”意图；原跨条件缺口仍待核验。旧草稿已保留，请重新准备核验。' };
  }
  if (reference.criterion || options.requireCriterion) {
    const issue = verificationCriterionIssue(revision, nodes, { requireSelection: options.requireCriterion === true });
    if (issue) return { issue };
  }
  const summary = verificationSummary(revision, composition, nodes)!;
  const inputNote = scope?.purpose === 'cross-condition' && !reference.criterion?.selectedByResearcher
    ? CROSS_CONDITION_NOTE : summary.note;
  return { text: [
    `${reference.criterion?.kind === 'publication' ? `[研究者选定的成功发表逐字引用 · ${reference.criterion.publicationCallId}]`
      : reference.criterion?.kind === 'canvas-prediction' ? `[原调查公开预测 · 发表 ${reference.criterion.callId}]`
      : reference.criterion?.kind === 'public-statement' ? `[原调查公开陈述 · 来自请求 ${revision.requestId}]`
        : `[原调查陈述与判据 · 历史原文，来自请求 ${revision.requestId}]`}\n${reference.statement}`,
    ...(reference.criterion ? [`[判据的真实出处]\n${verificationCriterionLabel(revision, nodes, { historicalInput: !options.requireCriterion, forStoredInput: true })}\n此引用由研究者选定；出处与逐字一致性不等于科学判据已获验证。`] : []),
    `[选定的原调查缺口]\n${reference.gap}`,
    `[本次核验范围]\n${pair.src.type}:${pair.src.id} → ${pair.dst.type}:${pair.dst.id} · ${CONDITION_LABEL[composition.condition]}（${composition.condition}）· ${pair.datasetVersion}`,
    // Preserve old cross-condition input byte-for-byte until explicitly saved
    // again; adding metadata must not reinterpret its original prose.
    ...(scope ? [`[结构化核验用途]\n${summary.label}\n来源条件：${CONDITION_LABEL[pair.condition]}（${pair.condition}）\n${inputNote}\n本次引用原判据，使用独立预算；保存草稿不执行核验。`] : []),
  ].join('\n\n') };
}
