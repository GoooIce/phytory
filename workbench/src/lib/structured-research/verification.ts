import { canWriteGraph, isRecordPresentationActive } from '../canvas-graph-transaction.ts';
import { canvasViewRequest } from '../canvas-composed-view.ts';
import type { ResearchComposition } from '../canvas-drafts.ts';
import type { CanvasExecution } from '../canvas-execution-state.ts';
import type { CanvasExecutionView } from '../canvas-turn/types.ts';
import { evidenceAnatomy } from '../evidence/anatomy.ts';
import { canonicalJson } from '../evidence/audit.ts';
import type { EvidencePair, EvidenceRecord } from '../evidence/types.ts';
import { compileExecutionContext } from '../execution-context.ts';
import type { ResearchTaskStatus } from '../host-bridge.ts';
import { savedResearchGoal } from '../hypothesis-goal-scope.ts';
import { edgeKind, isContextEdge, nodeLabel, type WorkbenchEdge, type WorkbenchNode } from '../model.ts';
import { identityForTurn } from '../session-turns.ts';
import { validateResearchGoal } from './draft-composition.ts';
import {
  canvasPredictionLocation,
  observeExecution,
  projectResearchInvestigationInternal,
  readCanvasPredictionsInternal,
  reconcileResearchTaskStatus,
  savedCanvasPredictions,
} from './execution-projection.ts';
import { buildResearchEvidenceLocator, resolveCurrentResearchLocator } from './navigation.ts';
import {
  CONDITION_LABEL,
  SAME_CONDITION_SEMANTIC_BADGE,
  VERIFICATION_GOAL,
  structuredExecutionViewKey,
  type ExecutionObservation,
  type RecoveryCanvasSlice,
  type ResearchCondition,
  type ResearchGoal,
  type ResearchRecordContext,
  type ResearchRevision,
  type ResearchRevisionEvaluation,
  type StructuredExecutionViews,
  type VerificationCanvasSlice,
  type VerificationComposerDraftInput,
  type VerificationCriterion,
  type VerificationCriterionSourceInput,
  type VerificationPickedRange,
  type VerificationPredictionRequest,
  type VerificationPredictionTarget,
  type VerificationQuotedMaterial,
  type VerificationScope,
  type VerificationScopeDisplay,
  type VerificationVisit,
} from './types.ts';

// ---------------------------------------------------------------------------
// 1. UTF-16 CRLF-to-LF Criterion Offset Normalization
// ---------------------------------------------------------------------------

/** A textarea exposes UTF-16 offsets after normalizing line endings. Map its
 * boundaries back to the exact native text before recording a citation. */
export function mapNormalizedOffsetToOriginal(rawText: string, normalizedOffset: number): number {
  let raw = 0;
  for (let i = 0; i < normalizedOffset && raw < rawText.length; i++) {
    raw += rawText.startsWith('\r\n', raw) ? 2 : 1;
  }
  return raw;
}

/** Validate a textarea selection against LF-normalized raw text and return the
 * exact UTF-16 [start, end) range in the original native string. */
export function resolveTextareaCriterionSelection(
  rawText: string,
  textareaValue: string,
  selectionStart: number,
  selectionEnd: number,
): { start: number; end: number; excerpt: string } | null {
  if (selectionEnd <= selectionStart || textareaValue !== rawText.replace(/\r\n?/g, '\n')) return null;
  const start = mapNormalizedOffsetToOriginal(rawText, selectionStart);
  const end = mapNormalizedOffsetToOriginal(rawText, selectionEnd);
  if (start < 0 || end <= start || end > rawText.length) return null;
  return { start, end, excerpt: rawText.slice(start, end) };
}

// ---------------------------------------------------------------------------
// 2. Research Revision, Scope, Condition & Verification Context
// ---------------------------------------------------------------------------

export function isVerificationCondition(value: unknown): value is ResearchCondition {
  return typeof value === 'string' && Object.hasOwn(CONDITION_LABEL, value);
}

export function createVerificationScope(
  sourceCondition: ResearchCondition,
  targetCondition: ResearchCondition,
  sameConditionConfirmed = false,
): VerificationScope | null {
  if (!isVerificationCondition(sourceCondition) || !isVerificationCondition(targetCondition)) return null;
  if (sourceCondition === targetCondition) {
    return sameConditionConfirmed === true
      ? { version: 1, sourceCondition, targetCondition, purpose: 'same-condition-recheck', sameConditionConfirmed: true }
      : null;
  }
  return { version: 1, sourceCondition, targetCondition, purpose: 'cross-condition' };
}

function verificationScopeShape(value: unknown): value is VerificationScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const scope = value as VerificationScope;
  if (scope.version !== 1 || !isVerificationCondition(scope.sourceCondition) || !isVerificationCondition(scope.targetCondition)) {
    return false;
  }
  return scope.sourceCondition === scope.targetCondition
    ? scope.purpose === 'same-condition-recheck' && scope.sameConditionConfirmed === true
    : scope.purpose === 'cross-condition' && scope.sameConditionConfirmed === undefined;
}

export function researchRevisionShape(value: unknown): value is ResearchRevision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return r.version === 1
    && ['projectId', 'nodeId', 'taskId', 'attemptId', 'sessionId', 'requestId', 'at'].every(
      key => typeof r[key] === 'string' && (r[key] as string).trim() !== '',
    )
    && (
      r.verification === undefined
      || (
        typeof r.verification === 'object'
        && r.verification !== null
        && ['sourceNodeId', 'gap', 'statement'].every(key => {
          const field = (r.verification as Record<string, unknown>)[key];
          return typeof field === 'string' && field.trim() !== '';
        })
        && (
          (r.verification as Record<string, unknown>).scope === undefined
          || verificationScopeShape((r.verification as Record<string, unknown>).scope)
        )
      )
    );
}

function researchRevisionIssueInternal(
  revision: ResearchRevision | undefined,
  source: CanvasExecution | undefined,
): string | null {
  if (revision === undefined) return null;
  if (!researchRevisionShape(revision)) return '修订来源记录无法识别；请保留原稿并核对。';
  if (
    !source
    || source.projectId !== revision.projectId
    || source.nodeId !== revision.nodeId
    || source.attemptId !== revision.attemptId
    || source.task?.taskId !== revision.taskId
    || source.sessionId !== revision.sessionId
    || source.requestId !== revision.requestId
  ) {
    return '原任务身份尚未核实；请读取原任务记录后再开始新修订。';
  }
  if (source.endSeq === undefined) {
    return '原任务尚未观察到停止回合；可先编辑新修订，读取原任务停止状态后再明确开始。';
  }
  return null;
}

/** 核验范围从已发表的有序配对读取。文字中的基因、条件和阈值都无需解析。 */
function verificationPairInternal(
  node: WorkbenchNode | undefined,
  origin: Pick<ResearchRevision, 'sessionId' | 'requestId' | 'taskId'>,
) {
  const record = node?.data.record;
  if (
    !record?.provenance
    || node?.data.archived
    || record.kind !== 'evidence_bundle'
    || record.fixture
    || record.provenance.fixture
    || !['validated', 'repaired'].includes(record.validation?.state ?? '')
    || !record.datasetVersion
    || !isVerificationCondition(record.condition)
    || record.provenance.sessionId !== origin.sessionId
    || record.provenance.research?.requestId !== origin.requestId
    || record.provenance.research.taskId !== origin.taskId
  ) {
    return null;
  }
  const pair = record.provenance.pair;
  if (!pair?.src?.type || !pair.src.id || !pair.dst?.type || !pair.dst.id) return null;
  return {
    src: { type: pair.src.type, id: pair.src.id },
    dst: { type: pair.dst.type, id: pair.dst.id },
    datasetVersion: record.datasetVersion,
    condition: record.condition,
  };
}

/** Compare both typed endpoints in the publication's original order. */
function matchesVerificationPairInternal(
  pair: NonNullable<ReturnType<typeof verificationPairInternal>>,
  candidate: EvidencePair | undefined,
): boolean {
  return pair.src.type === candidate?.src?.type
    && pair.src.id === candidate?.src?.id
    && pair.dst.type === candidate?.dst?.type
    && pair.dst.id === candidate?.dst?.id;
}

// ---------------------------------------------------------------------------
// 3. Verbatim Criterion Validation, Replay Guard & Labels
// ---------------------------------------------------------------------------

function criterionPublicationTextsInternal(
  node: WorkbenchNode,
  origin: Pick<ResearchRevision, 'sessionId' | 'requestId' | 'taskId'>,
) {
  const record = node.data.record;
  const research = record?.provenance?.research;
  if (
    !record?.provenance
    || !research
    || node.data.archived
    || record.fixture
    || record.provenance.fixture
    || record.provenance.sessionId !== origin.sessionId
    || research.requestId !== origin.requestId
    || research.taskId !== origin.taskId
    || !research.publicationCallId
  ) {
    return [];
  }
  const reading = evidenceAnatomy(record).acceptedReading;
  if (!reading) return [];
  const base = {
    nodeId: node.id,
    publicationCallId: research.publicationCallId,
    publicationLabel: record.kind === 'evidence_bundle'
      ? '配对证据'
      : record.kind === 'entity_relations'
        ? '候选关系'
        : '调查发表',
  };
  return [
    ...(reading.narration ? [{ ...base, field: 'narration' as const, text: reading.narration, label: '发表正文' }] : []),
    ...reading.caveats.map((text, caveatIndex) => ({
      ...base,
      field: 'caveat' as const,
      caveatIndex,
      text,
      label: `附注 ${caveatIndex + 1}`,
    })),
  ];
}

export function verificationCriterionIssue(
  revision: ResearchRevision,
  nodes: readonly WorkbenchNode[],
  options: { requireSelection?: boolean } = {},
): string | null {
  const reference = revision.verification;
  const citation = reference?.criterion;
  if (!citation) {
    return '旧草稿未记录判据的明确出处，可能来自自动拼接附注。原稿保留；请返回原调查选定公开陈述或逐字引用后重新准备。';
  }
  if (
    citation.version !== 1
    || typeof citation.text !== 'string'
    || !Number.isSafeInteger(citation.start)
    || !Number.isSafeInteger(citation.end)
    || citation.start < 0
    || citation.end <= citation.start
    || citation.end > citation.text.length
    || reference!.statement !== citation.text.slice(citation.start, citation.end)
    || !reference!.statement.trim()
  ) {
    return '判据引用必须是所选来源中连续、未经改写的逐字原文；请返回原调查重新选择。';
  }
  const origins = nodes.filter(node => node.id === revision.nodeId);
  const execution = origins.length === 1 ? origins[0].data.canvasExecution : undefined;
  if (
    !execution
    || execution.projectId !== revision.projectId
    || execution.nodeId !== revision.nodeId
    || execution.attemptId !== revision.attemptId
    || execution.sessionId !== revision.sessionId
    || execution.requestId !== revision.requestId
    || execution.task?.taskId !== revision.taskId
  ) {
    return '判据的原调查身份无法核对；请返回原调查读取原记录。';
  }
  if (citation.kind === 'public-statement') {
    if (citation.selectedByResearcher !== true && options.requireSelection !== false) {
      return '公开陈述尚未经研究者逐字选引并确认含预测与判据；原文保留，请返回原调查明确选定。';
    }
    return (citation.turn === undefined || (Number.isSafeInteger(citation.turn) && citation.turn > 0 && citation.turn === execution.turn))
      && Number.isSafeInteger(citation.turnSeq)
      && Number.isSafeInteger(citation.endSeq)
      && citation.turnSeq === execution.turnSeq
      && citation.endSeq === execution.endSeq
      ? null
      : '公开陈述的原生回合已变化；请重新读取原调查。';
  }
  if (citation.kind === 'canvas-prediction') {
    const prediction = savedCanvasPredictions(origins[0]).filter(item => item.callId === citation.callId);
    const value = prediction.length === 1 ? prediction[0] : undefined;
    return value
      && canvasViewRequest(nodes, revision.projectId, value) === origins[0]
      && citation.selectedByResearcher === true
      && value.resultSeq === citation.resultSeq
      && value.prediction.text === citation.text
      && value.prediction.target_condition === citation.targetCondition
      && reference.scope?.targetCondition === citation.targetCondition
      ? null
      : '公开预测的原文、目标条件或发表事件无法核对。';
  }
  if (citation.kind !== 'publication' || citation.selectedByResearcher !== true) {
    return '请明确选定一项成功发表中的逐字预测与判据。';
  }
  const sources = nodes.filter(node => node.id === citation.nodeId);
  const text = sources.length === 1
    ? criterionPublicationTextsInternal(sources[0], revision).find(
        item => item.publicationCallId === citation.publicationCallId
          && item.field === citation.field
          && (item.field !== 'caveat' || item.caveatIndex === citation.caveatIndex),
      )
    : undefined;
  return text?.text === citation.text ? null : '选定的成功发表原文或出处无法核对；请返回原调查重新选择。';
}

/** An available native replay is authoritative over the saved public-text
 * snapshot. The saved citation remains readable across offline restores. */
function publicCriterionReplayIssueInternal(
  revision: ResearchRevision | undefined,
  view?: CanvasExecutionView,
): string | null {
  const citation = revision?.verification?.criterion;
  const turn = view?.observation?.turn;
  if (!revision || !citation || !turn || !view?.observation || view.readError || view.orphaned) return null;
  if (citation.kind === 'canvas-prediction') {
    if (!view.log) return null;
    const source = readCanvasPredictionsInternal(view.log, view.execution, view.observation)
      .find(item => item.callId === citation.callId);
    return source
      && view.execution.projectId === revision.projectId
      && source.nodeId === revision.nodeId
      && source.requestId === revision.requestId
      && source.sessionId === revision.sessionId
      && source.attemptId === revision.attemptId
      && source.resultSeq === citation.resultSeq
      && source.prediction.text === citation.text
      && source.prediction.target_condition === citation.targetCondition
      ? null
      : '判据与原生预测发表记录不一致，请返回原调查重新选定。';
  }
  if (citation.kind !== 'public-statement') return null;
  const execution = view.execution;
  return execution.projectId === revision.projectId
    && execution.nodeId === revision.nodeId
    && execution.attemptId === revision.attemptId
    && execution.task?.taskId === revision.taskId
    && turn.userMessageId === execution.userMessageId
    && view.observation?.sessionId === revision.sessionId
    && turn.requestId === revision.requestId
    && (citation.turn === undefined || (citation.turn === execution.turn && (turn.turn === null || citation.turn === turn.turn)))
    && turn.startSeq === citation.turnSeq
    && turn.endSeq === citation.endSeq
    && turn.response === citation.text
    ? null
    : '判据与原调查的公开回合记录不一致。请回到原调查，重新选定逐字原文。';
}

/** Reconcile source-task stop identity and authoritative public-criterion replay in one check. */
export function evaluateResearchRevision(
  revision: ResearchRevision | undefined,
  options: {
    priorExecution?: CanvasExecution;
    priorView?: CanvasExecutionView;
    skipReplayCheck?: boolean;
  } = {},
): ResearchRevisionEvaluation {
  const revisionIssue = researchRevisionIssueInternal(revision, options.priorExecution);
  const replayIssue = options.skipReplayCheck ? null : publicCriterionReplayIssueInternal(revision, options.priorView);
  return {
    issue: revisionIssue ?? replayIssue,
    revisionIssue,
    replayIssue,
  };
}

function publicStatementLocationInternal(requestId: string, citation: { turn?: number; turnSeq: number; endSeq: number }): string {
  const turn = citation.turn === undefined ? '' : `第 ${citation.turn} 回合 · `;
  return `原调查公开陈述 · 请求 ${requestId} · ${turn}原生事件 ${citation.turnSeq}–${citation.endSeq}`;
}

export function verificationCriterionLabel(
  revision: ResearchRevision,
  nodes: readonly WorkbenchNode[] = [],
  options: { historicalInput?: boolean; forStoredInput?: boolean } = {},
): string {
  const reference = revision.verification;
  const citation = reference?.criterion;
  if (citation?.kind === 'public-statement') {
    // Old frozen prompts used the event range as their “回合” label. Their
    // compiled bytes are also used to bind a received answer to its request.
    const source = options.forStoredInput && citation.turn === undefined
      ? `原调查公开陈述 · 请求 ${revision.requestId} · 回合 ${citation.turnSeq}–${citation.endSeq}`
      : publicStatementLocationInternal(revision.requestId, citation);
    if (citation.selectedByResearcher === true) return `研究者逐字选引 · ${source} · UTF-16 [${citation.start}, ${citation.end})`;
    return options.historicalInput ? source : `历史公开陈述引用 · 未记录研究者判据确认 · ${source}`;
  }
  if (citation?.kind === 'canvas-prediction') {
    const item = savedCanvasPredictions(nodes.find(node => node.id === revision.nodeId))
      .find(value => value.callId === citation.callId);
    return `研究者逐字选引 · ${item && !options.forStoredInput ? canvasPredictionLocation(item) : `公开预测 ${citation.callId} · 事件 ${citation.resultSeq}`} · UTF-16 [${citation.start}, ${citation.end})`;
  }
  if (citation?.kind === 'publication') {
    return `研究者逐字选引 · 成功发表 ${citation.publicationCallId} · ${citation.field === 'narration' ? '正文' : `附注 ${(citation.caveatIndex ?? 0) + 1}`} · UTF-16 [${citation.start}, ${citation.end})`;
  }
  // Recognize the old generator only by exact successful-publication text,
  // never by keywords purporting to identify a prediction or its direction.
  const old = nodes.flatMap(node => {
    const texts = criterionPublicationTextsInternal(node, revision).filter(item => item.field === 'caveat');
    return texts.length ? [`[${texts[0].publicationCallId}]\n${texts.map(item => item.text).join('\n')}`] : [];
  }).join('\n\n');
  return old && old === reference?.statement
    ? '历史引用原文 · 自动拼接的发表附注，未确认含预测与判据'
    : '历史引用原文 · 判据出处未记录，未重新认定为公开预测';
}

const CROSS_CONDITION_NOTE = '沿用原调查判据；是否填补原缺口须由本次核验结果判断。';

/** Shared condition-first labels for cards, timeline, composer and confirmation.
 * Legacy drafts derive condition comparison only from the structured source;
 * their prose is never interpreted as an intent or a condition. */
export function verificationSummary(
  revision: ResearchRevision | undefined,
  composition: ResearchComposition,
  nodes: readonly WorkbenchNode[] = [],
) {
  if (!researchRevisionShape(revision) || !revision.verification) return null;
  const reference = revision.verification;
  const source = verificationPairInternal(nodes.find(node => node.id === reference.sourceNodeId), revision);
  const scope = reference.scope;
  const sourceCondition = source?.condition ?? scope?.sourceCondition;
  const sameCondition = sourceCondition === undefined ? undefined : sourceCondition === composition.condition;
  const confirmed = sameCondition === true
    && scope?.sameConditionConfirmed === true
    && scope.sourceCondition === sourceCondition
    && scope.targetCondition === composition.condition;
  const purpose = sameCondition === undefined
    ? '核验用途待核对'
    : sameCondition
      ? `同条件复查${confirmed ? '' : '（待明确确认）'}`
      : '跨条件核验';
  const condition = `${CONDITION_LABEL[composition.condition]}（${composition.condition}）`;
  const pair = `${composition.src?.type ?? '?'}:${composition.src?.id ?? '?'} → ${composition.dst?.type ?? '?'}:${composition.dst?.id ?? '?'}`;
  const note = sameCondition === undefined
    ? '来源条件尚未核实；请恢复来源证据卡并重新准备核验。'
    : sameCondition
      ? '原跨条件缺口仍待核验；本次同条件复查不能填补该缺口。'
      : reference.criterion?.selectedByResearcher
        ? CROSS_CONDITION_NOTE
        : '原稿保留了当时引用的文字，判据出处待核对。';
  return {
    condition,
    sourceCondition,
    pair,
    purpose,
    confirmed,
    sameCondition,
    note,
    label: `${condition} · ${purpose} · ${pair}`,
  };
}

export function verificationContext(
  revision: ResearchRevision,
  composition: ResearchComposition,
  nodes: readonly WorkbenchNode[],
  sourceNodeIds: string[],
  options: { requireCriterion?: boolean } = {},
) {
  const reference = revision.verification!;
  const pair = verificationPairInternal(nodes.find(node => node.id === reference.sourceNodeId), revision);
  if (
    !pair
    || sourceNodeIds.length !== 1
    || sourceNodeIds[0] !== reference.sourceNodeId
    || composition.mode !== 'pair'
    || pair.datasetVersion !== composition.datasetVersion
    || !matchesVerificationPairInternal(pair, composition)
  ) {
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
    ? CROSS_CONDITION_NOTE
    : summary.note;
  return {
    text: [
      `${reference.criterion?.kind === 'publication'
        ? `[研究者选定的成功发表逐字引用 · ${reference.criterion.publicationCallId}]`
        : reference.criterion?.kind === 'canvas-prediction'
          ? `[原调查公开预测 · 发表 ${reference.criterion.callId}]`
          : reference.criterion?.kind === 'public-statement'
            ? `[原调查公开陈述 · 来自请求 ${revision.requestId}]`
            : `[原调查陈述与判据 · 历史原文，来自请求 ${revision.requestId}]`}\n${reference.statement}`,
      ...(reference.criterion
        ? [`[判据的真实出处]\n${verificationCriterionLabel(revision, nodes, { historicalInput: !options.requireCriterion, forStoredInput: true })}\n此引用由研究者选定；出处与逐字一致性不等于科学判据已获验证。`]
        : []),
      `[选定的原调查缺口]\n${reference.gap}`,
      `[本次核验范围]\n${pair.src.type}:${pair.src.id} → ${pair.dst.type}:${pair.dst.id} · ${CONDITION_LABEL[composition.condition]}（${composition.condition}）· ${pair.datasetVersion}`,
      // Preserve old cross-condition input byte-for-byte until explicitly saved
      // again; adding metadata must not reinterpret its original prose.
      ...(scope
        ? [`[结构化核验用途]\n${summary.label}\n来源条件：${CONDITION_LABEL[pair.condition]}（${pair.condition}）\n${inputNote}\n本次引用原判据，使用独立预算；保存草稿不执行核验。`]
        : []),
    ].join('\n\n'),
  };
}

// ---------------------------------------------------------------------------
// 4. Implicit Criterion Selection & Scope Display
// ---------------------------------------------------------------------------

function locateCriterionExcerptRangeInternal(
  readableText: string | undefined,
  excerpt: string,
  pickedRange: VerificationPickedRange | null,
  sourceKey: string,
): { start: number; repeated: boolean } {
  const first = readableText && excerpt ? readableText.indexOf(excerpt) : -1;
  const repeated = first >= 0 && readableText!.indexOf(excerpt, first + 1) >= 0;
  const exactRange = pickedRange?.sourceKey === sourceKey
    && pickedRange.text === readableText
    && readableText?.slice(pickedRange.start, pickedRange.start + excerpt.length) === excerpt;
  const start = pickedRange ? (exactRange ? pickedRange.start : -1) : (repeated ? -1 : first);
  return { start, repeated };
}

/** G2: Clicking "引用这段全文" or manually selecting a verbatim passage implicitly
 * confirms the criterion without requiring a secondary confirmation checkbox. */
export function buildImplicitVerificationCriterion(
  source: VerificationCriterionSourceInput | null,
  excerpt: string,
  pickedRange: VerificationPickedRange | null,
  sourceKey: string,
): VerificationCriterion | null {
  if (!source || !excerpt.trim()) return null;
  const { start } = locateCriterionExcerptRangeInternal(source.text, excerpt, pickedRange, sourceKey);
  if (start < 0) return null;
  const end = start + excerpt.length;
  if (source.kind === 'public-statement') {
    return {
      version: 1,
      kind: 'public-statement',
      text: source.text,
      turn: source.turn,
      turnSeq: source.turnSeq,
      endSeq: source.endSeq,
      start,
      end,
      selectedByResearcher: true,
    };
  }
  if (source.kind === 'canvas-prediction') {
    return {
      version: 1,
      kind: 'canvas-prediction',
      text: source.text,
      callId: source.callId,
      resultSeq: source.resultSeq,
      targetCondition: source.targetCondition,
      start,
      end,
      selectedByResearcher: true,
    };
  }
  return {
    version: 1,
    kind: 'publication',
    nodeId: source.nodeId,
    publicationCallId: source.publicationCallId,
    field: source.field,
    ...(source.field === 'caveat' ? { caveatIndex: source.caveatIndex } : {}),
    text: source.text,
    start,
    end,
    selectedByResearcher: true,
  };
}

/** G1: Single semantic badge for same-condition rechecks without duplicate
 * checkboxes or punitive reset on prose tweaks. */
export function resolveVerificationScopeDisplay(
  revision: ResearchRevision | undefined,
  composition: ResearchComposition,
  nodes: readonly WorkbenchNode[],
): VerificationScopeDisplay | null {
  const summary = verificationSummary(revision, composition, nodes);
  const reference = revision?.verification;
  if (!summary || !reference) return null;
  const pair = verificationPairInternal(nodes.find(node => node.id === reference.sourceNodeId), revision);
  const pairVerified = pair !== null;
  const scope = pair ? createVerificationScope(pair.condition, composition.condition, true) : null;
  const semanticBadge = pairVerified && summary.sameCondition ? SAME_CONDITION_SEMANTIC_BADGE : null;
  return {
    label: summary.label,
    note: summary.note,
    sameCondition: summary.sameCondition,
    pairVerified,
    semanticBadge,
    scope,
  };
}

// ---------------------------------------------------------------------------
// 5. Investigation Verification Sources, Branch Evaluation & Prediction Revision
// ---------------------------------------------------------------------------

export function investigationVerification(
  view: CanvasExecutionView | undefined,
  context: ResearchRecordContext,
) {
  const execution = view?.execution;
  const task = execution?.task;
  const projection = view?.investigation;
  const turn = view?.observation?.turn;
  if (
    !view
    || view.readError
    || view.orphaned
    || !execution
    || task?.protocol !== 'investigation.v1'
    || !execution.sessionId
    || !execution.requestId
    || execution.endSeq === undefined
    || !turn
    || view.observation?.sessionId !== execution.sessionId
    || turn.requestId !== execution.requestId
    || turn.userMessageId !== execution.userMessageId
    || turn.startSeq !== execution.turnSeq
    || turn.endSeq !== execution.endSeq
    || (projection?.state !== 'partial' && projection?.state !== 'completed')
    || projection.end?.outcome !== projection.state
    || !projection.end.remainingGaps.length
  ) {
    return null;
  }
  const origin = {
    projectId: execution.projectId,
    nodeId: execution.nodeId,
    attemptId: execution.attemptId,
    taskId: task.taskId,
    sessionId: execution.sessionId,
    requestId: execution.requestId,
  };
  const pairs = projection.artifacts.flatMap(artifact => {
    if (artifact.answer.answer_type !== 'evidence_bundle') return [];
    const locator = buildResearchEvidenceLocator(
      { projectId: origin.projectId, requestNodeId: origin.nodeId, attemptId: origin.attemptId },
      artifact.identity,
      { kind: 'publication', datasetVersion: task.datasetVersion ?? null },
    );
    const resolved = resolveCurrentResearchLocator(locator, view, context);
    if (!resolved.ok || resolved.kind !== 'scientific') return [];
    const pair = verificationPairInternal(context.nodes.find(node => node.id === resolved.nodeId), origin);
    return pair
      ? [{
          nodeId: resolved.nodeId,
          ...pair,
          source: {
            nodeId: resolved.nodeId,
            recordId: resolved.evidence.id,
            stepId: resolved.artifact.identity.stepId,
            locator,
          },
        }]
      : [];
  });
  const publications = projection.artifacts.flatMap(artifact => {
    const locator = buildResearchEvidenceLocator(
      { projectId: origin.projectId, requestNodeId: origin.nodeId, attemptId: origin.attemptId },
      artifact.identity,
      { kind: 'publication', datasetVersion: task.datasetVersion ?? null },
    );
    const resolved = resolveCurrentResearchLocator(locator, view, context);
    const node = resolved.ok ? context.nodes.find(item => item.id === resolved.nodeId) : undefined;
    return node ? criterionPublicationTextsInternal(node, origin) : [];
  });
  // Tool-only turns have no public assistant statement. Successful publication
  // text is available to read/select, but caveats are never promoted to one.
  const statement = turn.response.trim() ? turn.response : '';
  const publicStatement = statement
    && typeof execution.turn === 'number'
    && Number.isSafeInteger(execution.turn)
    && execution.turn > 0
    && (turn.turn === null || turn.turn === execution.turn)
    && Number.isSafeInteger(turn.startSeq)
    && Number.isSafeInteger(turn.endSeq)
    ? { text: statement, turn: execution.turn, turnSeq: turn.startSeq!, endSeq: turn.endSeq! }
    : null;
  const owner = context.nodes.find(node => node.id === origin.nodeId);
  const predictions = savedCanvasPredictions(owner)
    .filter(receipt => canvasViewRequest(context.nodes, origin.projectId, receipt) === owner);
  return pairs.length
    ? { origin, pairs, gaps: projection.end.remainingGaps, statement, publicStatement, publications, predictions }
    : null;
}

export type InvestigationVerificationSource = NonNullable<ReturnType<typeof investigationVerification>>;

function verificationPredictionGoalInternal(target: VerificationPredictionTarget, gap?: string): string {
  const pair = `${target.src.type}:${target.src.id} → ${target.dst.type}:${target.dst.id}`;
  const from = `${CONDITION_LABEL[target.sourceCondition]}（${target.sourceCondition}）`;
  const to = `${CONDITION_LABEL[target.condition]}（${target.condition}）`;
  if (target.condition === target.sourceCondition) {
    return [
      `请为同条件复查写下公开判据。已有来源是 ${target.datasetVersion} 的 ${from} 配对 ${pair}。说明这是查阅原证据后约定的复查，列出将要核对的统计量、可比性和缺失处理。实际复查留给单独授权的分支。`,
      ...(gap ? [`本次选定的原调查缺口（原文）：\n${gap}\n本次仅补写同条件复查判据；原跨条件缺口仍待独立核验。`] : []),
    ].join('\n\n');
  }
  return [
    `请仅根据 ${target.datasetVersion} 的 ${from} 来源证据，为有序配对 ${pair} 写下在 ${to} 的关联方向预测。`,
    '在读取目标条件之前，把预测和判据写在一段可逐字选引的公开陈述中。逐项说明什么结果支持、反驳或不足以判定，包括缺失记录、不可比和分析未运行的情况。若来源不足以提出预测，请公开说明仍缺什么。',
    `请在已确认的 ${from} 范围内读取并发表该有序配对的 evidence_bundle，使本次补写留下可追溯的配对来源。在结束记录中写明待核验的缺口或未能发表的原因。${to} 的读取留给单独授权的核验分支。`,
    ...(gap ? [`本次选定的原调查缺口（原文）：\n${gap}\n请围绕该缺口补写公开预测；不得把缺口本身当作预测或已经获得的结论。`] : []),
  ].join('\n\n');
}

function resolveVerificationPredictionSourceInternal(
  request: VerificationPredictionRequest,
  view: CanvasExecutionView | undefined,
  context: ResearchRecordContext,
  edges: WorkbenchEdge[],
) {
  const investigation = investigationVerification(view, context);
  const pair = investigation?.pairs.find(item => item.nodeId === request.source.nodeId);
  if (
    !view?.investigation
    || !investigation
    || !pair
    || canonicalJson(pair.source) !== canonicalJson(request.source)
    || !investigation.gaps.includes(request.gap)
    || !isVerificationCondition(request.condition)
    || pair.datasetVersion !== request.datasetVersion
    || pair.condition !== request.sourceCondition
    || pair.src.type !== request.src.type
    || pair.src.id !== request.src.id
    || pair.dst.type !== request.dst.type
    || pair.dst.id !== request.dst.id
    || view?.execution.task?.datasetVersion !== request.datasetVersion
  ) {
    return { ok: false as const, issue: '已选配对发表、来源任务、条件、版本或缺口已变化；请重新选择补写来源。' };
  }
  const steps = view.investigation.steps.filter(step => step.id === request.source.stepId);
  const artifacts = view.investigation.artifacts.filter(
    item => item.identity.publicationCallId === request.source.locator.binding.publicationCallId,
  );
  if (
    steps.length !== 1
    || artifacts.length !== 1
    || steps[0].status !== 'published'
    || steps[0].startCallId !== artifacts[0].identity.startCallId
    || artifacts[0].identity.stepId !== steps[0].id
  ) {
    return { ok: false as const, issue: '所选配对的成功发表步骤无法核对；请读取原调查后重新选择。' };
  }
  const hasOriginEdge = edges.some(
    edge => isContextEdge(edge) && edge.source === investigation.origin.nodeId && edge.target === pair.nodeId,
  );
  const compilation = compileExecutionContext({
    projectId: investigation.origin.projectId,
    requestId: `supplement-preview:${request.source.locator.id}`,
    question: verificationPredictionGoalInternal(request, request.gap),
    datasetVersion: request.datasetVersion,
    intent: 'fan-in',
    sourceNodeIds: [investigation.origin.nodeId, pair.nodeId],
    nodes: [...context.nodes],
    edges,
  });
  const evidence = compilation.sources.find(source => source.nodeId === pair.nodeId);
  const origin = compilation.sources.find(source => source.nodeId === investigation.origin.nodeId);
  if (
    !hasOriginEdge
    || compilation.issues.length
    || !evidence?.text.trim()
    || evidence.identity.recordId !== request.source.recordId
    || !origin?.text.trim()
  ) {
    return { ok: false as const, issue: '选定发表的画布上下文未同时包含原调查与配对证据；请保留并核对原来源连线后再准备。' };
  }
  return { ok: true as const, sourceNodeId: pair.nodeId, origin: investigation.origin };
}

export type VerificationPredictionRevisionResult =
  | { ok: false; issue: string }
  | {
      ok: true;
      sourceNodeId: string;
      origin: InvestigationVerificationSource['origin'];
      composerInput?: VerificationComposerDraftInput;
    };

/** Validate the chosen prediction-supplement publication and optionally build the
 * composer payload for a new revision draft. */
export function prepareVerificationPredictionRevision(input: {
  request: VerificationPredictionRequest;
  view: CanvasExecutionView | undefined;
  context: ResearchRecordContext;
  edges: WorkbenchEdge[];
  originalGoal?: ResearchGoal;
  expectedOriginNodeId?: string;
  now?: string;
}): VerificationPredictionRevisionResult {
  const resolved = resolveVerificationPredictionSourceInternal(input.request, input.view, input.context, input.edges);
  if (!resolved.ok) return resolved;
  if (input.expectedOriginNodeId !== undefined) {
    if (!input.originalGoal || resolved.origin.nodeId !== input.expectedOriginNodeId) {
      return { ok: false, issue: '原调查目标或预算无法核对，请重新读取来源。' };
    }
    const { request } = input;
    return {
      ok: true,
      sourceNodeId: resolved.sourceNodeId,
      origin: resolved.origin,
      composerInput: {
        intent: 'branch',
        researchMode: 'evidence',
        sourceNodeIds: [resolved.sourceNodeId],
        initialGoal: verificationPredictionGoalInternal(request, request.gap),
        initialComposition: {
          mode: 'pair',
          src: request.src,
          dst: request.dst,
          condition: request.sourceCondition,
          direction: 'out',
          datasetVersion: request.datasetVersion,
        },
        initialLimits: { maxCalls: input.originalGoal.maxCalls, deadlineMs: input.originalGoal.deadlineMs },
        researchRevision: { version: 1, ...resolved.origin, at: input.now ?? new Date().toISOString() },
      },
    };
  }
  return resolved;
}

const predictionSourceKey = (callId: string) => `prediction:${callId}`;
const publicationSourceKey = (item: { nodeId: string; publicationCallId: string; field: string; caveatIndex?: number }) =>
  JSON.stringify([item.nodeId, item.publicationCallId, item.field, item.caveatIndex ?? null]);

/** Resolve a prefilled quote from an embedded Composed View Node into branch form selections. */
export function resolveVerificationPrefill(
  source: InvestigationVerificationSource,
  prefill: VerificationQuotedMaterial,
): {
  sourceKey: string;
  excerpt: string;
  pickedRange: VerificationPickedRange;
  condition?: string;
  pairNodeId?: string;
} | null {
  const prediction = source.predictions.find(item => item.callId === prefill.predictionCallId);
  const publication = source.publications.find(
    item => item.publicationCallId === prefill.publicationCallId && item.text === prefill.text,
  );
  const key = prediction && prediction.prediction.text === prefill.text
    ? predictionSourceKey(prediction.callId)
    : publication
      ? publicationSourceKey(publication)
      : !prefill.predictionCallId && !prefill.publicationCallId && source.publicStatement?.text === prefill.text
        ? 'public'
        : null;
  if (!key || prefill.start < 0 || prefill.end <= prefill.start || prefill.end > prefill.text.length) return null;
  return {
    sourceKey: key,
    excerpt: prefill.text.slice(prefill.start, prefill.end),
    pickedRange: { sourceKey: key, text: prefill.text, start: prefill.start },
    ...(prediction ? { condition: prediction.prediction.target_condition } : {}),
    ...(prefill.pairNodeId && source.pairs.some(pair => pair.nodeId === prefill.pairNodeId)
      ? { pairNodeId: prefill.pairNodeId }
      : {}),
  };
}

export interface VerificationCriterionSourceOption {
  key: string;
  label: string;
}

export interface VerificationBranchEvaluation {
  source: InvestigationVerificationSource;
  selectedPair: InvestigationVerificationSource['pairs'][number];
  gap: string;
  sameCondition: boolean;
  sameConditionBadge: string | null;
  sourceOptions: VerificationCriterionSourceOption[];
  readableText: string | undefined;
  selectedSourceLocation: string | null;
  predictionTargetCondition: string | null;
  excerptRange: { start: number; repeated: boolean };
  criterion: VerificationCriterion | null;
  statement: string;
  criterionAttribution: string | null;
  canSubmit: boolean;
}

/** Pre-reconcile all verification branch options, criterion offsets, labels, and submit eligibility. */
export function evaluateVerificationBranch(input: {
  source: InvestigationVerificationSource;
  pairNodeId: string;
  condition: string;
  gapValue: string;
  sourceKey: string;
  excerpt: string;
  pickedRange: VerificationPickedRange | null;
  canMutate: boolean;
  recoveryBlocked: boolean;
}): VerificationBranchEvaluation {
  const { source, pairNodeId, condition, gapValue, sourceKey, excerpt, pickedRange, canMutate, recoveryBlocked } = input;
  const { origin } = source;
  const selectedPair = source.pairs.find(pair => pair.nodeId === pairNodeId) ?? source.pairs[0];
  const gap = source.gaps.includes(gapValue) ? gapValue : source.gaps[0];
  const publication = source.publications.find(item => publicationSourceKey(item) === sourceKey);
  const prediction = source.predictions.find(item => predictionSourceKey(item.callId) === sourceKey);
  const publicStatement = sourceKey === 'public' ? source.publicStatement : null;
  const readableText = publicStatement?.text ?? prediction?.prediction.text ?? publication?.text;
  const selectedSourceLocation = publicStatement
    ? publicStatementLocationInternal(origin.requestId, publicStatement)
    : prediction
      ? canvasPredictionLocation(prediction)
      : publication
        ? `成功发表 ${publication.publicationCallId} · ${publication.label}`
        : null;
  const excerptRange = locateCriterionExcerptRangeInternal(readableText, excerpt, pickedRange, sourceKey);
  const criterionSourceInput: VerificationCriterionSourceInput | null = publicStatement
    ? {
        kind: 'public-statement',
        text: publicStatement.text,
        turn: publicStatement.turn,
        turnSeq: publicStatement.turnSeq,
        endSeq: publicStatement.endSeq,
      }
    : prediction
      ? {
          kind: 'canvas-prediction',
          text: prediction.prediction.text,
          callId: prediction.callId,
          resultSeq: prediction.resultSeq,
          targetCondition: prediction.prediction.target_condition,
        }
      : publication
        ? {
            kind: 'publication',
            nodeId: publication.nodeId,
            publicationCallId: publication.publicationCallId,
            field: publication.field,
            ...(publication.field === 'caveat' ? { caveatIndex: publication.caveatIndex } : {}),
            text: publication.text,
          }
        : null;
  const criterion = buildImplicitVerificationCriterion(criterionSourceInput, excerpt, pickedRange, sourceKey);
  const statement = criterion ? criterion.text.slice(criterion.start, criterion.end) : '';
  const selectedRevision: ResearchRevision = {
    version: 1,
    ...origin,
    at: 'preview',
    verification: { sourceNodeId: selectedPair.nodeId, gap, statement, ...(criterion ? { criterion } : {}) },
  };
  const sameCondition = selectedPair.condition === condition;
  const sourceOptions: VerificationCriterionSourceOption[] = [
    ...(source.publicStatement ? [{ key: 'public', label: '禾络在原调查中的公开陈述' }] : []),
    ...source.predictions.map(item => ({
      key: predictionSourceKey(item.callId),
      label: `公开预测 · ${item.prediction.target_condition} · 事件 ${item.resultSeq}`,
    })),
    ...source.publications.map(item => ({
      key: publicationSourceKey(item),
      label: `${item.publicationLabel} · ${item.label} · ${item.publicationCallId}`,
    })),
  ];
  const predictionTargetCondition = prediction ? String(prediction.prediction.target_condition) : null;
  const canSubmit = canMutate
    && !recoveryBlocked
    && Boolean(criterion)
    && isVerificationCondition(condition)
    && (!predictionTargetCondition || predictionTargetCondition === condition);
  return {
    source,
    selectedPair,
    gap,
    sameCondition,
    sameConditionBadge: sameCondition ? SAME_CONDITION_SEMANTIC_BADGE : null,
    sourceOptions,
    readableText,
    selectedSourceLocation,
    predictionTargetCondition,
    excerptRange,
    criterion,
    statement,
    criterionAttribution: criterion ? verificationCriterionLabel(selectedRevision) : null,
    canSubmit,
  };
}

export type VerificationBranchSubmissionResult =
  | { ok: false; error: string }
  | { ok: true; composerInput: VerificationComposerDraftInput };

/** Revalidate fresh canvas/execution state (honoring embedded Composed View Node origin override),
 * verify recovery and verbatim criterion consistency, and produce the verification branch draft. */
export function buildVerificationBranchSubmission(input: {
  state: RecoveryCanvasSlice & {
    recordPresentation?: boolean;
    /** @deprecated Use `recordPresentation` (Q17=A). */
    presentation?: boolean;
    selectedId: string | null;
    focusRequest?: { nonce: number } | null;
  };
  views: StructuredExecutionViews;
  origin: InvestigationVerificationSource['origin'];
  selectedPair: InvestigationVerificationSource['pairs'][number];
  formValues: { pairNodeId: string; condition: string; gap: string };
  criterion: VerificationCriterion | null;
  statement: string;
  embeddedInComposedView: boolean;
  recoveryRequested: boolean;
  visit?: VerificationVisit;
  expectedFocusNonce?: number;
  now?: string;
}): VerificationBranchSubmissionResult {
  const {
    state,
    views,
    origin,
    selectedPair,
    formValues: { pairNodeId, condition, gap },
    criterion,
    statement,
    embeddedInComposedView,
    recoveryRequested,
    visit,
    expectedFocusNonce,
    now,
  } = input;
  const current = views[structuredExecutionViewKey(origin.projectId, origin.nodeId)];
  // An embedded form is attached to its exact original request while the
  // composed view itself owns canvas selection.
  const fresh = investigationVerification(
    current,
    embeddedInComposedView
      ? { projectId: state.projectId, selectedId: origin.nodeId, nodes: state.nodes }
      : { projectId: state.projectId, selectedId: state.selectedId, nodes: state.nodes },
  );
  const pair = fresh?.pairs.find(item => item.nodeId === pairNodeId);
  const retry = recoveryRequested && visit
    ? resolveVerificationRecovery(state, views, visit.branchId, { visit })
    : null;
  if (
    recoveryRequested
    && (
      !visit
      || !retry
      || state.focusRequest?.nonce !== expectedFocusNonce
      || pair?.nodeId !== retry.pair.nodeId
      || condition !== retry.condition
      || gap !== retry.gap
    )
  ) {
    return {
      ok: false,
      error: '恢复请求或保存的配对、目标条件、缺口已变化。请返回中断请求重新定位；更换范围请从原调查另行准备。',
    };
  }
  if (
    !canWriteGraph(
      {
        readOnly: Boolean(state.readOnly),
        recordPresentation: isRecordPresentationActive(state),
        switchingProject: Boolean(state.switchingProject),
      },
      'graph-edit',
    ).ok
    || Boolean(state.nodes.find(item => item.id === origin.nodeId)?.data.archived)
    || !fresh
    || JSON.stringify(fresh.origin) !== JSON.stringify(origin)
    || !criterion
    || !fresh.gaps.includes(gap)
    || !pair
    || JSON.stringify(pair) !== JSON.stringify(selectedPair)
    || !isVerificationCondition(condition)
  ) {
    return { ok: false, error: '调查记录或画布已变化，请重新选择核验范围。' };
  }
  const currentPrediction = criterion.kind === 'canvas-prediction'
    ? fresh.predictions.find(item => item.callId === criterion.callId)
    : undefined;
  const currentText = criterion.kind === 'public-statement'
    ? fresh.publicStatement?.text
    : criterion.kind === 'canvas-prediction'
      ? currentPrediction?.prediction.text
      : fresh.publications.find(
          item => item.nodeId === criterion.nodeId
            && item.publicationCallId === criterion.publicationCallId
            && item.field === criterion.field
            && (item.field !== 'caveat' || item.caveatIndex === criterion.caveatIndex),
        )?.text;
  if (
    !currentText
    || currentText !== criterion.text
    || statement !== currentText.slice(criterion.start, criterion.end)
    || (
      criterion.kind === 'public-statement'
      && (
        criterion.turn !== fresh.publicStatement?.turn
        || criterion.turnSeq !== fresh.publicStatement?.turnSeq
        || criterion.endSeq !== fresh.publicStatement?.endSeq
      )
    )
    || (
      criterion.kind === 'canvas-prediction'
      && (
        currentPrediction?.resultSeq !== criterion.resultSeq
        || currentPrediction.prediction.target_condition !== condition
        || criterion.targetCondition !== condition
      )
    )
  ) {
    return { ok: false, error: '选定的原文或成功发表来源已变化，请重新读取并逐字选择。' };
  }
  const scope = createVerificationScope(pair.condition, condition, pair.condition === condition);
  if (!scope) {
    return { ok: false, error: '核验条件无效，请重新选择本次核验条件。' };
  }
  return {
    ok: true,
    composerInput: {
      intent: 'branch',
      researchMode: 'evidence',
      sourceNodeIds: [pair.nodeId],
      initialGoal: retry?.goal ?? VERIFICATION_GOAL,
      ...(retry ? { initialLimits: retry.limits, verificationRecoveryScope: retry.bufferScope } : {}),
      initialComposition: {
        mode: 'pair',
        src: pair.src,
        dst: pair.dst,
        direction: 'out',
        condition,
        datasetVersion: pair.datasetVersion,
      },
      researchRevision: {
        version: 1,
        ...fresh.origin,
        at: now ?? new Date().toISOString(),
        verification: { sourceNodeId: pair.nodeId, gap, statement, scope, criterion },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Verification Source Navigation & Path Highlighting
// ---------------------------------------------------------------------------

export function verificationSources(canvas: VerificationCanvasSlice, branchId: string) {
  const { nodes, projectId } = canvas;
  if (canvas.source !== 'project' || !projectId || canvas.switchingProject) return null;
  const unique = (id: string) => {
    const matches = nodes.filter(node => node.id === id);
    return matches.length === 1 && !matches[0].data.archived ? matches[0] : undefined;
  };
  const branch = unique(branchId);
  const draft = branch?.data.questionDraft;
  const revision = draft?.researchRevision;
  if (
    draft?.intent !== 'branch'
    || draft.projectId !== projectId
    || draft.requestId !== branchId
    || !researchRevisionShape(revision)
    || revision.projectId !== projectId
    || !revision.verification
  ) {
    return null;
  }

  const reference = revision.verification;
  const key = JSON.stringify([draft.createdAt, draft.updatedAt, revision, draft.source, draft.sourceNodeIds, draft.composition]);
  const origin = unique(revision.nodeId);
  const originDraft = origin?.data.questionDraft;
  const execution = origin?.data.canvasExecution;
  const originGoal = savedResearchGoal(originDraft);
  const investigation = origin
    && origin.id !== branchId
    && originDraft?.projectId === projectId
    && originDraft.requestId === origin.id
    && execution?.task?.protocol === 'investigation.v1'
    && execution.delivery === 'accepted'
    && execution.observation !== 'ambiguous'
    && !researchRevisionIssueInternal(revision, execution)
    ? { id: origin.id, label: originGoal.issue ?? originGoal.goal ?? (originDraft.question || '原调查请求') }
    : null;

  const node = unique(reference.sourceNodeId);
  const pair = verificationPairInternal(node, revision);
  const { composition, source } = draft;
  const record = node?.data.record;
  const published = record?.payload?.pair;
  let evidence: { id: string; label: string } | null = null;
  if (
    investigation
    && node?.data.researchArtifact
    && pair
    && record
    && source?.nodeId === node.id
    && source.recordId === record.id
    && draft.sourceNodeIds.length === 1
    && draft.sourceNodeIds[0] === node.id
    && composition.mode === 'pair'
    && (!source.condition || source.condition === pair.condition)
    && (!source.datasetVersion || source.datasetVersion === pair.datasetVersion)
    && (!reference.scope || (reference.scope.sourceCondition === pair.condition && reference.scope.targetCondition === composition.condition))
    && matchesVerificationPairInternal(pair, published)
    && matchesVerificationPairInternal(pair, composition)
    && pair.datasetVersion === composition.datasetVersion
    && pair.datasetVersion === execution?.task?.datasetVersion
    && savedAnswerRequest(nodes, projectId, node)?.requestNodeId === investigation.id
  ) {
    evidence = {
      id: node.id,
      label: `${CONDITION_LABEL[pair.condition]}（${pair.condition}） · ${pair.src.type}:${pair.src.id} → ${pair.dst.type}:${pair.dst.id}`,
    };
  }
  return {
    projectId,
    key,
    investigation,
    evidence,
    sent: Boolean(branch?.data.canvasExecution || branch?.data.researchDelivery),
  };
}

export function matchesVerificationVisit(
  visit: VerificationVisit,
  sources: ReturnType<typeof verificationSources>,
): boolean {
  return sources?.projectId === visit.projectId
    && sources.key === visit.key
    && sources[visit.source]?.id === visit.targetId;
}

/** Only the two existing wires created for this saved publication and draft
 * may carry the selection highlight. Rewiring never manufactures provenance. */
export function verificationPathEdges(
  canvas: VerificationCanvasSlice,
  edges: WorkbenchEdge[],
  selectedId: string,
  visit?: VerificationVisit,
): string[] {
  const branchId = visit?.targetId === selectedId ? visit.branchId : selectedId;
  const sources = verificationSources(canvas, branchId);
  if (!sources?.investigation || !sources.evidence || (visit && !matchesVerificationVisit(visit, sources))) return [];
  const origin = sources.investigation.id;
  const evidence = sources.evidence.id;
  return edges.filter(edge =>
    edgeKind(edge) === 'structural'
    && isContextEdge(edge)
    && (
      (edge.id === `${evidence}:request` && edge.source === origin && edge.target === evidence)
      || (edge.id === `${branchId}:context:${evidence}` && edge.source === evidence && edge.target === branchId)
    ),
  ).map(edge => edge.id);
}

// ---------------------------------------------------------------------------
// 7. Interrupted Verification Branch Recovery
// ---------------------------------------------------------------------------

const nativeQuestions = new WeakMap<ExecutionObservation, { log: string; owner: string; question: string | null }>();

/** parseSessionJsonl trims display questions. Recovery instead compares the
 * exact native user message belonging to this admitted RPC/user-message pair. */
function nativeQuestionInternal(run: CanvasExecution, view: CanvasExecutionView): string | null {
  if (!view.observation || typeof view.log !== 'string') return null;
  const owner = JSON.stringify([run.sessionId, run.requestId, run.userMessageId, run.turnSeq, run.endSeq]);
  const cached = nativeQuestions.get(view.observation);
  if (cached?.log === view.log && cached.owner === owner) return cached.question;
  const matches: string[] = [];
  for (const line of view.log.split('\n')) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const data = event?.data;
    if (
      event?.type !== 'user/message'
      || data?.id !== run.userMessageId
      || data.source?.kind !== 'user'
      || data.source.rpcId !== run.requestId
      || !Number.isSafeInteger(event.seq)
      || event.seq <= (run.turnSeq ?? -1)
      || event.seq >= (run.endSeq ?? -1)
    ) {
      continue;
    }
    const content = data.content;
    if (typeof content === 'string') {
      matches.push(content);
    } else if (Array.isArray(content) && content.every(item => item?.type === 'text' && typeof item.text === 'string')) {
      matches.push(content.map(item => item.text).join('\n'));
    }
  }
  const question = matches.length === 1 ? matches[0] : null;
  nativeQuestions.set(view.observation, { log: view.log, owner, question });
  return question;
}

function receiptIdentity(run: CanvasExecution) {
  return [
    run.projectId,
    run.nodeId,
    run.attemptId,
    run.sessionId,
    run.requestId,
    run.userMessageId,
    run.turn,
    run.turnSeq,
    run.endSeq,
    run.delivery,
    run.observation,
    run.task?.taskId,
    run.task?.protocol,
    run.task?.maxCalls,
    run.task?.deadlineMs,
  ];
}

function matchesAcceptedTurn(run: CanvasExecution, view: CanvasExecutionView | undefined, question: string): boolean {
  const observation = view?.observation;
  const turn = observation?.turn;
  return !!view
    && !view.readError
    && !view.orphaned
    && !!turn
    && JSON.stringify(receiptIdentity(view.execution)) === JSON.stringify(receiptIdentity(run))
    && observation?.sessionId === run.sessionId
    && turn.requestId === run.requestId
    && turn.userMessageId === run.userMessageId
    && turn.turn === run.turn
    && turn.startSeq === run.turnSeq
    && turn.endSeq === run.endSeq
    && (run.endReason === undefined || turn.endReason === run.endReason)
    && observation.status === run.observation
    && nativeQuestionInternal(run, view) === question;
}

/** Resolve only the saved addresses before any I/O. There is no search by
 * similar goal, nearby node, session title or latest task. */
export function inspectVerificationRecoveryTarget(canvas: RecoveryCanvasSlice, branchId: string) {
  const { projectId, nodes } = canvas;
  if (canvas.source !== 'project' || !projectId || canvas.readOnly || canvas.switchingProject) return null;
  const matches = nodes.filter(node => node.id === branchId && !node.data.archived);
  const branch = matches.length === 1 ? matches[0] : undefined;
  const draft = branch?.data.questionDraft;
  const revision = draft?.researchRevision;
  const goal = draft?.researchGoal;
  if (
    !branch
    || !draft
    || !goal
    || !researchRevisionShape(revision)
    || !revision.verification
    || draft.requestId !== branchId
    || draft.projectId !== projectId
    || revision.projectId !== projectId
    || goal.protocol
    || !isVerificationCondition(draft.composition.condition)
  ) {
    return null;
  }
  try {
    validateResearchGoal(goal);
  } catch {
    return null;
  }
  const saved = branch.data.canvasExecution;
  if (
    !saved
    || saved.projectId !== projectId
    || saved.nodeId !== branchId
    || !saved.sessionId
    || !saved.requestId
    || !saved.userMessageId
    || saved.delivery !== 'accepted'
    || saved.observation !== 'ended'
    || saved.endReason !== 'error'
    || saved.endSeq === undefined
    || saved.taskStatus?.status !== 'no_result'
    || branch.data.answeredByNodeId
    || !saved.task
    || saved.task.protocol !== goal.protocol
    || saved.task.maxCalls !== goal.maxCalls
    || saved.task.deadlineMs !== goal.deadlineMs
    || (saved.task.goal !== undefined && saved.task.goal !== goal.text)
    || (saved.task.datasetVersion !== undefined && saved.task.datasetVersion !== draft.composition.datasetVersion)
    || saved.taskStatus.taskId !== saved.task.taskId
    || saved.taskStatus.sessionId !== saved.sessionId
    || (saved.taskStatus.requestId !== undefined && saved.taskStatus.requestId !== saved.requestId)
  ) {
    return null;
  }
  const sources = verificationSources(canvas, branchId);
  if (!sources?.investigation || !sources.evidence) return null;
  const origins = nodes.filter(node => node.id === revision.nodeId && !node.data.archived);
  const originNode = origins.length === 1 ? origins[0] : undefined;
  const originRun = originNode?.data.canvasExecution;
  if (!originRun?.sessionId || !originRun.requestId || !originRun.task || !originNode?.data.questionDraft) return null;
  const ownerKey = JSON.stringify([
    projectId,
    branchId,
    draft,
    receiptIdentity(saved),
    receiptIdentity(originRun),
    originNode.data.questionDraft,
    sources.key,
  ]);
  return {
    ownerKey,
    projectId,
    branchId,
    branch,
    draft,
    revision,
    goal,
    saved,
    sources,
    originNode,
    originRun,
    verification: revision.verification,
    evidence: sources.evidence,
  };
}

export type VerificationRecoveryTarget = NonNullable<ReturnType<typeof inspectVerificationRecoveryTarget>>;

/** Read-only recovery of one failed native attempt, optionally verified against an
 * active visit return address and expected origin attempt identity. */
export function resolveVerificationRecovery(
  canvas: RecoveryCanvasSlice,
  views: StructuredExecutionViews,
  branchId: string,
  match?: { visit?: VerificationVisit; originAttemptId?: string },
) {
  const target = inspectVerificationRecoveryTarget(canvas, branchId);
  if (!target) return null;
  const { projectId, draft, revision, goal, saved, sources, verification, evidence } = target;
  const nodes = canvas.nodes;
  const live = views[structuredExecutionViewKey(projectId, branchId)];
  if (
    !matchesAcceptedTurn(saved, live, draft.contextText)
    || !live?.execution.task
    || live.execution.taskStatus?.status !== 'no_result'
    || (live.execution.task.datasetVersion !== undefined && live.execution.task.datasetVersion !== draft.composition.datasetVersion)
    || (live.execution.task.goal !== undefined && live.execution.task.goal !== goal.text)
  ) {
    return null;
  }
  // The real legacy scientific admission stored only task/session/RPC
  // and budget. Missing version metadata is accepted solely when the exact
  // native user input is the saved prompt with this frozen compiler header.
  if (saved.task?.datasetVersion === undefined || live.execution.task.datasetVersion === undefined) {
    const prefix = `[调查修订：来源任务 ${revision.taskId}；原请求 ${revision.requestId}；本次仅使用下方明示来源]\n\n`
      + `[dataset ${draft.composition.datasetVersion}；若当前数据集不匹配，须明确报告，不能静默替换]\n\n`;
    if (!draft.composition.datasetVersion || !draft.contextText.startsWith(prefix)) return null;
  }
  const originView = views[structuredExecutionViewKey(projectId, revision.nodeId)];
  if (!matchesAcceptedTurn(target.originRun, originView, target.originNode.data.questionDraft!.contextText)) return null;
  const origin = investigationVerification(originView, { projectId, selectedId: revision.nodeId, nodes });
  if (
    !origin
    || JSON.stringify(origin.origin) !== JSON.stringify({
      projectId: revision.projectId,
      nodeId: revision.nodeId,
      attemptId: revision.attemptId,
      taskId: revision.taskId,
      sessionId: revision.sessionId,
      requestId: revision.requestId,
    })
  ) {
    return null;
  }
  const pair = origin.pairs.find(item => item.nodeId === verification.sourceNodeId);
  const gap = verification.gap;
  if (
    !pair
    || pair.nodeId !== evidence.id
    || !origin.gaps.includes(gap)
    || !matchesVerificationPairInternal(pair, draft.composition)
    || pair.datasetVersion !== draft.composition.datasetVersion
  ) {
    return null;
  }
  const sourceNode = nodes.find(node => node.id === pair.nodeId);
  const key = JSON.stringify([
    projectId,
    branchId,
    receiptIdentity(saved),
    sources.key,
    goal,
    origin.origin,
    pair,
    gap,
    sourceNode?.data.record?.id,
    sourceNode?.data.record?.provenance,
    sourceNode?.data.researchArtifact,
    origin.publicStatement,
    origin.publications,
  ]);
  const visit: VerificationVisit = {
    projectId,
    branchId,
    targetId: revision.nodeId,
    source: 'investigation',
    key: sources.key,
    recoveryKey: key,
  };
  const bufferScope = JSON.stringify([
    'verification-recovery',
    projectId,
    branchId,
    saved.attemptId,
    revision.attemptId,
    pair.nodeId,
    draft.composition.condition,
    gap,
    goal,
  ]);
  const recovery = {
    key,
    visit,
    branchId,
    origin: origin.origin,
    pair,
    condition: draft.composition.condition,
    gap,
    goal: goal.text,
    limits: { maxCalls: goal.maxCalls, deadlineMs: goal.deadlineMs },
    revision,
    bufferScope,
  };
  if (match?.visit) {
    const v = match.visit;
    const visitMatches = v.recoveryKey === recovery.key
      && v.projectId === recovery.visit.projectId
      && v.branchId === recovery.branchId
      && v.targetId === recovery.visit.targetId
      && v.source === 'investigation'
      && v.key === recovery.visit.key;
    if (!visitMatches) return null;
  }
  if (match?.originAttemptId !== undefined && recovery.origin.attemptId !== match.originAttemptId) {
    return null;
  }
  return recovery;
}

export type VerificationRecoveryResult = NonNullable<ReturnType<typeof resolveVerificationRecovery>>;

/** Only GETs and deterministic native-log projection. This deliberately does
 * not call refreshCanvasExecution: that path may repair associations or attach
 * artifacts. No observer, admission, submit, model call or canvas write here. */
export async function loadVerificationRecovery(
  target: VerificationRecoveryTarget,
  options: {
    signal: AbortSignal;
    isCurrent: () => boolean;
    onProgress: (message: string) => void;
    fetchFn?: typeof fetch;
  },
): Promise<Record<string, CanvasExecutionView>> {
  const fetchImpl = options.fetchFn ?? fetch;
  const current = () => {
    options.signal.throwIfAborted();
    if (!options.isCurrent()) throw new DOMException('恢复来源已切换', 'AbortError');
  };
  const get = async (path: string) => {
    current();
    let response: Response;
    try {
      response = await fetchImpl(path, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(12000)]),
      });
    } catch {
      current();
      throw new Error('绑定的原生记录读取超时或连接不可用；可在同一恢复入口重试，未重新发送。');
    }
    current();
    return response;
  };
  const read = async (run: CanvasExecution, question: string, label: string): Promise<CanvasExecutionView> => {
    if (!run.sessionId || !run.requestId || !run.task) throw new Error(`${label}缺少已保存的原生接收身份。`);
    let log: string | undefined;
    for (const namespace of ['sessions', 'disksessions']) {
      const response = await get(`/thoughtdag/api/${namespace}/${encodeURIComponent(run.sessionId)}/log`);
      if (response.ok) {
        log = await response.text();
        break;
      }
      if (response.status !== 404) throw new Error(`${label}读取失败：HTTP ${response.status}。可在同一入口重试。`);
    }
    current();
    if (log === undefined) throw new Error(`${label}的绑定会话已不存在或不可读；未查找替代会话。`);
    const observation = observeExecution(log, run.requestId);
    const view: CanvasExecutionView = { execution: { ...run }, log, observation };
    if (!matchesAcceptedTurn(run, view, question)) {
      throw new Error(`${label}的会话、请求、原生回合或实际接收输入与保存记录不符。`);
    }
    const response = await get(
      `/thoughtdag/api/research-tasks/${encodeURIComponent(run.task.taskId)}?sessionId=${encodeURIComponent(run.sessionId)}`,
    );
    if (!response.ok) throw new Error(`${label}的任务回执读取失败：HTTP ${response.status}。`);
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`${label}的原生任务回执无法解析；保存记录保持不变。`);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error(`${label}的原生任务回执格式无效。`);
    }
    const status = payload as ResearchTaskStatus;
    current();
    if (
      !['active', 'finished', 'partial', 'no_result', 'cancelled', 'exhausted', 'disposed', 'unknown'].includes(status.status)
      || status.taskId !== run.task.taskId
      || status.sessionId !== run.sessionId
      || (status.requestId !== undefined && status.requestId !== run.requestId)
      || (status.maxCalls !== undefined && status.maxCalls !== run.task.maxCalls)
      || (status.deadlineMs !== undefined && status.deadlineMs !== run.task.deadlineMs)
    ) {
      throw new Error(`${label}的任务身份或已接收预算与保存记录不符。`);
    }
    // A restarted host can return unknown. Keep only an already acknowledged
    // closed status for this exact task, corroborated by its native end event.
    view.execution.taskStatus = reconcileResearchTaskStatus(run.taskStatus, status);
    if (run.task.protocol === 'investigation.v1') {
      view.investigation = await projectResearchInvestigationInternal(view);
    }
    current();
    options.onProgress(`${label}已读回；正在核对另一份绑定记录与恢复范围。`);
    return view;
  };
  options.onProgress('正在只读加载中断记录与绑定的原调查；不会重新发送请求。');
  const [branch, origin] = await Promise.all([
    read(target.saved, target.draft.contextText, '中断请求'),
    read(target.originRun, target.originNode.data.questionDraft!.contextText, '原调查'),
  ]);
  current();
  return {
    [structuredExecutionViewKey(target.projectId, target.branchId)]: branch,
    [structuredExecutionViewKey(target.projectId, target.revision.nodeId)]: origin,
  };
}

/** Check whether a verified interrupted branch still requires the researcher to
 * re-select a verbatim criterion on the original investigation before composing. */
export function verificationRecoveryNeedsCriterion(
  target: VerificationRecoveryTarget,
  nodes: readonly WorkbenchNode[],
  originView: CanvasExecutionView | undefined,
): boolean {
  const { draft: saved, revision: origin } = target;
  const { issue } = verificationContext(origin, saved.composition, nodes, saved.sourceNodeIds, { requireCriterion: true });
  return Boolean(issue || publicCriterionReplayIssueInternal(origin, originView));
}

// ---------------------------------------------------------------------------
// 8. Evidence Reading Identity & Verification Reference Resolution
// ---------------------------------------------------------------------------

function uniqueNode(nodes: readonly WorkbenchNode[], id: string): WorkbenchNode | undefined {
  const matches = nodes.filter(node => node.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Reading identity comes from the accepted record, never a question, a
 * relation status or an adjacent node's narration. Historical inputs remain
 * historical even when their wording resembles a structured verification. */
export function acceptedAnswerReading(node: WorkbenchNode) {
  const record = node.data.record;
  if (!record?.provenance || node.data.evidence?.fixture || node.data.questionDraft) return null;
  const anatomy = evidenceAnatomy(record);
  const narration = anatomy.acceptedReading?.narration;
  if (!narration) return null;
  return {
    recordId: record.id,
    narration,
    condition: anatomy.header.conditionText,
    pair: anatomy.header.pairText,
    datasetVersion: anatomy.header.datasetVersion,
    owner: JSON.stringify([
      node.id,
      record.id,
      record.provenance.sessionId ?? null,
      record.provenance.research?.publicationCallId ?? null,
      node.data.canvasAnswer ?? node.data.importIdentity ?? null,
    ]),
  };
}

/** An accepted publication may have no narration. Its canvas origin is still
 * addressable through the saved native receipt. */
export function savedAnswerRequest(
  nodes: readonly WorkbenchNode[],
  projectId: string | null,
  answer: WorkbenchNode,
) {
  const record = answer.data.record;
  if (
    !projectId
    || answer.data.questionDraft
    || !record?.provenance
    || record.fixture
    || record.provenance.fixture
    || answer.data.evidence?.fixture
    || !['validated', 'repaired'].includes(record.validation?.state ?? '')
  ) {
    return null;
  }
  const identity = answer.data.canvasAnswer ?? answer.data.importIdentity;
  const artifactValue = answer.data.researchArtifact;
  const artifact = artifactValue && typeof artifactValue === 'object' && !Array.isArray(artifactValue)
    ? (artifactValue as Record<string, unknown>)
    : null;
  if (artifactValue !== undefined && !artifact) return null;
  if (identity) {
    if (
      identityForTurn(identity, identity.sessionId)?.sourceId !== identity.sourceId
      || identity.sessionId !== record.provenance.sessionId
      || !record.provenance.itemIds?.includes(identity.userMessageId)
      || nodes.filter(
        node => node.data.canvasAnswer?.sourceId === identity.sourceId
          || node.data.importIdentity?.sourceId === identity.sourceId,
      ).length !== 1
    ) {
      return null;
    }
    const imported = answer.data.importIdentity;
    if (
      imported
      && (imported.sourceId !== identity.sourceId
        || imported.requestId !== identity.requestId
        || imported.sessionId !== identity.sessionId
        || imported.userMessageId !== identity.userMessageId)
    ) {
      return null;
    }
  }
  const research = record.provenance.research;
  if (
    artifact
    && (
      !research
      || artifact.projectId !== projectId
      || artifact.sourceId !== answer.id
      || artifact.sourceId !== `research-artifact:${encodeURIComponent(record.provenance.sessionId ?? '')}:${encodeURIComponent(research.publicationCallId)}`
      || artifact.sessionId !== record.provenance.sessionId
      || artifact.requestId !== research.requestId
      || artifact.taskId !== research.taskId
      || artifact.userMessageId !== research.userMessageId
      || artifact.publicationCallId !== research.publicationCallId
      || artifact.stepId !== research.stepId
      || artifact.turnSeq !== research.turnSeq
      || artifact.publicationCallSeq !== research.publicationCallSeq
      || artifact.publicationResultSeq !== research.publicationResultSeq
      || nodes.some(
        other => other !== answer
          && (other.data.researchArtifact as Record<string, unknown> | undefined)?.sourceId === artifact.sourceId,
      )
    )
  ) {
    return null;
  }

  const candidates = nodes.filter(request => {
    const run = request.data.canvasExecution;
    const draft = request.data.questionDraft;
    if (
      !run
      || request.id === answer.id
      || run.projectId !== projectId
      || run.nodeId !== request.id
      || run.delivery !== 'accepted'
      || run.observation === 'ambiguous'
      || !run.sessionId
      || !run.requestId
      || !run.userMessageId
      || run.sessionId !== record.provenance.sessionId
      || !record.provenance.itemIds?.includes(run.userMessageId)
      || (draft && (draft.projectId !== projectId || draft.requestId !== request.id))
    ) {
      return false;
    }
    if (
      identity
      && (run.sessionId !== identity.sessionId || run.requestId !== identity.requestId || run.userMessageId !== identity.userMessageId)
    ) {
      return false;
    }
    if (answer.data.canvasAnswer && answer.data.canvasAnswer.requestNodeId !== request.id) return false;
    if (artifact) {
      return !!research
        && artifact.requestNodeId === request.id
        && artifact.attemptId === run.attemptId
        && research.taskId === run.task?.taskId
        && research.requestId === run.requestId
        && research.userMessageId === run.userMessageId
        && artifact.turn === run.turn
        && artifact.turnSeq === run.turnSeq
        && Array.isArray(request.data.researchArtifactIds)
        && request.data.researchArtifactIds.includes(answer.id);
    }
    // Also covers old, explicitly linked captures which retained the native
    // session/user-message provenance but predate canvasAnswer metadata.
    return request.data.answeredByNodeId === answer.id;
  });
  if (candidates.length !== 1 || uniqueNode(nodes, candidates[0].id) !== candidates[0]) return null;
  const request = candidates[0];
  const run = request.data.canvasExecution!;
  return {
    answerNodeId: answer.id,
    requestNodeId: request.id,
    recordId: record.id,
    question: !artifact && answer.data.question.trim()
      ? answer.data.question
      : request.data.questionDraft?.contextText || request.data.question,
    owner: JSON.stringify([projectId, answer.id, record.id, request.id, run.attemptId, run.sessionId, run.requestId, run.userMessageId]),
  };
}

/** This is a citation to the branch input, separate from the accepted answer.
 * A saved manual question has no such citation. */
export function verificationReference(
  nodes: readonly WorkbenchNode[],
  projectId: string | null,
  answerNodeId: string,
  record: EvidenceRecord,
): ResearchRevision | null {
  const answer = uniqueNode(nodes, answerNodeId);
  const identity = answer?.data.canvasAnswer;
  if (
    !projectId
    || !identity
    || identityForTurn(identity, identity.sessionId)?.sourceId !== identity.sourceId
    || answer.data.record?.id !== record.id
    || answer.data.record.raw !== record.raw
    || identity.sessionId !== record.provenance?.sessionId
    || !record.provenance.itemIds?.includes(identity.userMessageId)
    || record.kind !== 'evidence_bundle'
    || record.fixture
    || record.provenance.fixture
    || !['validated', 'repaired'].includes(record.validation?.state ?? '')
  ) {
    return null;
  }

  const request = uniqueNode(nodes, identity.requestNodeId);
  const draft = request?.data.questionDraft;
  const run = request?.data.canvasExecution;
  if (
    !draft
    || draft.intent !== 'branch'
    || draft.requestId !== request.id
    || draft.projectId !== projectId
    || request.data.answeredByNodeId !== answerNodeId
    || run?.projectId !== projectId
    || run.nodeId !== request.id
    || run.requestId !== identity.requestId
    || run.sessionId !== identity.sessionId
    || run.userMessageId !== identity.userMessageId
  ) {
    return null;
  }

  const revision = draft.researchRevision;
  if (
    !researchRevisionShape(revision)
    || !revision.verification
    || revision.projectId !== projectId
    || researchRevisionIssueInternal(revision, uniqueNode(nodes, revision.nodeId)?.data.canvasExecution)
  ) {
    return null;
  }
  const { composition } = draft;
  const pair = record.payload.pair;
  if (
    !pair?.src?.id
    || !pair.dst?.id
    || composition.src?.id !== pair.src.id
    || composition.src?.type !== pair.src.type
    || composition.dst?.id !== pair.dst.id
    || composition.dst?.type !== pair.dst.type
    || composition.condition !== record.condition
    || composition.datasetVersion !== record.datasetVersion
  ) {
    return null;
  }

  const source = uniqueNode(nodes, revision.verification.sourceNodeId);
  if (
    !source?.data.record?.provenance?.research
    || source.data.record.fixture
    || draft.source?.nodeId !== source.id
    || draft.source.recordId !== source.data.record.id
  ) {
    return null;
  }
  const quote = verificationContext(revision, composition, nodes, draft.sourceNodeIds);
  if (!quote.text || !draft.contextText.endsWith('\n\n' + quote.text)) return null;
  return revision;
}

/** Request/answer labels share one projection, including accessible names.
 * An answer gets a branch label only after its actual request is resolved. */
export function verificationNodeSummary(
  node: WorkbenchNode,
  nodes: readonly WorkbenchNode[],
  projectId: string | null,
) {
  const draft = node.data.questionDraft;
  if (draft && draft.projectId === projectId) return verificationSummary(draft.researchRevision, draft.composition, nodes);
  if (!node.data.record) return null;
  const revision = verificationReference(nodes, projectId, node.id, node.data.record);
  const request = node.data.canvasAnswer ? uniqueNode(nodes, node.data.canvasAnswer.requestNodeId) : undefined;
  return revision && request?.data.questionDraft
    ? verificationSummary(revision, request.data.questionDraft.composition, nodes)
    : null;
}

/** A publication is identified by its accepted native receipt, never by age,
 * prose, a pending gap, or proximity to an investigation node. Missing links
 * leave the original readable without promoting it to a current publication. */
function investigationPublicationReference(
  node: WorkbenchNode,
  nodes: readonly WorkbenchNode[],
  reference: ReturnType<typeof savedAnswerRequest>,
) {
  if (!reference) return null;
  const record = node.data.record;
  const research = record?.provenance.research;
  const value = node.data.researchArtifact;
  if (
    !record
    || !research
    || !value
    || typeof value !== 'object'
    || Array.isArray(value)
    || !['evidence_bundle', 'entity_relations'].includes(record.kind)
  ) {
    return null;
  }
  const artifact = value as Record<string, unknown>;
  const request = uniqueNode(nodes, reference.requestNodeId);
  const run = request?.data.canvasExecution;
  if (
    !run?.task
    || run.task.protocol !== 'investigation.v1'
    || research.protocol !== 'investigation.v1'
    || artifact.protocol !== 'investigation.v1'
    || run.task.taskId !== research.taskId
    || ![research.taskId, research.requestId, research.userMessageId, research.stepId, research.publicationCallId, research.scopeDigest]
      .every(entry => typeof entry === 'string' && entry.trim().length > 0)
    || !Number.isSafeInteger(run.turn)
    || Number(run.turn) < 0
    || record.provenance.turn !== run.turn
    || run.task.datasetVersion !== record.datasetVersion
    || record.id !== `research-evidence:${encodeURIComponent(run.sessionId ?? '')}:${encodeURIComponent(research.publicationCallId)}`
    || typeof artifact.startCallId !== 'string'
    || !artifact.startCallId
    || research.stepId !== `step:${artifact.startCallId}`
    || !Array.isArray(research.inputCallIds)
    || !research.inputCallIds.length
    || research.inputCallIds.some(id => typeof id !== 'string' || !id || !record.provenance.itemIds?.includes(id))
    || new Set(research.inputCallIds).size !== research.inputCallIds.length
    || canonicalJson(artifact.inputCallIds) !== canonicalJson(research.inputCallIds)
    || !record.provenance.itemIds?.includes(research.publicationCallId)
    || ![research.turnSeq, research.publicationCallSeq, research.publicationResultSeq].every(n => Number.isSafeInteger(n) && n >= 0)
    || research.turnSeq >= research.publicationCallSeq
    || research.publicationCallSeq >= research.publicationResultSeq
  ) {
    return null;
  }
  const attempts = Array.isArray(record.validation?.attempts)
    ? record.validation.attempts.filter(attempt => attempt.ok === true && (record.raw == null || attempt.raw === record.raw))
    : [];
  if (attempts.length !== 1 || !attempts[0].raw) return null;
  try {
    const result = JSON.parse(attempts[0].raw);
    const published = result?.artifact;
    const answer = published?.answer;
    if (
      result?.ok !== true
      || published?.validation?.ok !== true
      || published.protocol !== 'investigation.v1'
      || published.task_id !== research.taskId
      || published.session_id !== run.sessionId
      || published.request_id !== run.requestId
      || published.user_message_id !== run.userMessageId
      || published.turn !== run.turn
      || published.turn_seq !== run.turnSeq
      || published.step_id !== research.stepId
      || published.publication_call_id !== research.publicationCallId
      || published.scope_digest !== research.scopeDigest
      || canonicalJson(published.input_call_ids) !== canonicalJson(research.inputCallIds)
      || answer?.answer_type !== record.kind
      || answer.dataset_version !== record.datasetVersion
    ) {
      return null;
    }
    const keys = record.kind === 'evidence_bundle' ? ['pair', 'direct', 'confounder', 'family'] : ['entity', 'relations'];
    if (
      keys.some(key => canonicalJson(answer[key]) !== canonicalJson(record.payload[key]))
      || (record.kind === 'evidence_bundle' && answer.condition !== record.condition)
    ) {
      return null;
    }
    return reference;
  } catch {
    return null;
  }
}

/** The collection owns coverage, not the estimate of its default/selected row.
 * Match the existing generated-summary ownership rule; a distinct authored
 * title is retained rather than reinterpreted from its wording. */
function relationCollectionIdentity(node: WorkbenchNode) {
  const record = node.data.record;
  if (node.data.questionDraft || record?.kind !== 'entity_relations') return null;
  const published = Array.isArray(record.payload.relations) ? record.payload.relations.length : null;
  if (node.data.summary?.trim() && node.data.summary !== record.summary) {
    return { label: nodeLabel(node.data), published, custom: true };
  }
  const entity = record.payload.entity;
  const source = typeof entity?.type === 'string' && entity.type && typeof entity.id === 'string' && entity.id
    ? `${entity.type}:${entity.id}`
    : '起点未记录';
  const condition = record.condition && Object.hasOwn(CONDITION_LABEL, record.condition)
    ? `${CONDITION_LABEL[record.condition as ResearchCondition]}（${record.condition}）`
    : '条件未记录';
  return {
    label: `候选关系集合 · ${source} · ${condition} · ${published === null ? '本卡选登数量未记录' : `本卡选登 ${published} 条关系`}`,
    published,
    custom: false,
  };
}

/** One selected object's display identity, shared by the header, timeline and
 * request panel. Display text grants no authority and makes no scientific
 * inference; accepted prose and verification provenance retain their readers. */
export function researchNodeIdentity(
  node: WorkbenchNode,
  nodes: readonly WorkbenchNode[],
  projectId: string | null,
) {
  const { goal, issue: draftIssue } = savedResearchGoal(node.data.questionDraft);
  const collection = relationCollectionIdentity(node);
  const verification = verificationNodeSummary(node, nodes, projectId);
  const reading = acceptedAnswerReading(node);
  const publicationHint = !node.data.questionDraft
    && ['evidence_bundle', 'entity_relations'].includes(node.data.record?.kind ?? '')
    && (node.data.researchArtifact !== undefined || node.data.record?.provenance.research !== undefined);
  const reference = (reading || publicationHint) && uniqueNode(nodes, node.id) === node
    ? savedAnswerRequest(nodes, projectId, node)
    : null;
  const request = reference ? uniqueNode(nodes, reference.requestNodeId) : undefined;
  const publication = investigationPublicationReference(node, nodes, reference);
  const verifiedAnswer = reading && reference ? verification : null;
  const fixture = node.data.record?.fixture || node.data.record?.provenance?.fixture || node.data.evidence?.fixture;
  const failed = !reading && (node.data.record?.validation?.state ?? node.data.validationRecord?.state ?? node.data.validation) === 'failed';
  const identityLabel = fixture
    ? '离线样例'
    : failed
      ? '校验未通过'
      : publication
        ? '调查产物'
        : reading
          ? (verifiedAnswer
              ? '核验回答'
              : verification || request?.data.questionDraft?.researchRevision?.verification
                ? '核验回答 · 来源待核对'
                : publicationHint || !reference
                  ? '已接收回答 · 来源待核对'
                  : '历史回答')
          : publicationHint
            ? '调查来源待核对'
            : verification
              ? (node.data.canvasExecution || node.data.researchDelivery ? '核验请求' : '核验草稿')
              : undefined;
  const originLabel = publication ? '此调查产物' : verifiedAnswer ? '此核验回答' : '此回答';
  const requestLabel = publication ? '返回本次调查请求' : verifiedAnswer ? '返回本次核验请求' : '返回该回答的原请求';
  const goalLabel = goal?.trim().replace(/\s+/g, ' ').slice(0, 120);
  const label = draftIssue ?? (
    goalLabel
      ? [goalLabel, verification?.label].filter(Boolean).join(' · ')
      : collection?.label
        ?? verification?.label
        ?? (reading ? `${reading.condition} · 判读原文 · ${reading.pair}` : nodeLabel(node.data))
  );
  const displayName = identityLabel ? `${identityLabel} · ${label}` : label;
  // Pickers retain the authored title/statistical summary, while identifying
  // a pair only from this record. No narration or neighbouring node is needed.
  const record = node.data.record;
  const header = !node.data.questionDraft && record?.kind === 'evidence_bundle' ? evidenceAnatomy(record).header : null;
  const sourceLabel = header
    ? [identityLabel, nodeLabel(node.data), header.conditionText, header.pairText].filter(Boolean).join(' · ')
    : displayName;
  return {
    label,
    identityLabel,
    displayName,
    sourceLabel,
    goal,
    draftIssue,
    verification,
    reading,
    reference,
    publication,
    originLabel,
    requestLabel,
    collection,
  };
}

export type ResearchNodeIdentity = ReturnType<typeof researchNodeIdentity>;
