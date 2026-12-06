import type { CanvasExecution } from './canvas-execution-state.ts';
import type { CanvasExecutionView } from './canvas-turn/index.ts';
import { evidenceForInvestigation, investigationArtifactId } from './canvas-investigation.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';
import { canonicalJson } from './evidence/audit.ts';
import { normalizeEvidenceRecord } from './evidence/record.ts';
import { forestRowsFromRecord } from './figures/forest.ts';
import type { EvidenceRecord } from './evidence/types.ts';
import type { WorkbenchNode } from './model.ts';
import type { InvestigationArtifactCandidate } from './research-investigation.ts';

export interface NativeBinding {
  taskId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
  turn: number;
  turnSeq: number;
  publicationCallId: string;
}

export type ResearchEvidenceRow = { kind: 'confounder' } | { kind: 'relation'; index: number; edgeId: string }
  | { kind: 'effect'; id: string };

type ResearchLocatorTarget =
  | { kind: 'publication'; datasetVersion: string | null }
  | { kind: 'evidence-row'; datasetVersion: string | null; row: ResearchEvidenceRow };

export interface ResearchLocatorOwner {
  projectId: string;
  requestNodeId: string;
  attemptId: string;
}

export interface ResearchEvidenceLocator extends ResearchLocatorOwner {
  id: string;
  binding: NativeBinding;
  target: ResearchLocatorTarget;
}

export interface ResearchLocatorNavigation {
  locator: ResearchEvidenceLocator;
  placement: string;
}

export function researchEvidenceLocator(owner: ResearchLocatorOwner, binding: NativeBinding, target: ResearchLocatorTarget): ResearchEvidenceLocator {
  const { taskId, sessionId, requestId, userMessageId, turn, turnSeq, publicationCallId } = binding;
  const address = target.kind === 'evidence-row' ? [target.row] : [];
  return {
    id: JSON.stringify([owner.projectId, owner.requestNodeId, owner.attemptId, taskId, sessionId, requestId, publicationCallId, target.kind, ...address]),
    ...owner, binding: { taskId, sessionId, requestId, userMessageId, turn, turnSeq, publicationCallId }, target,
  };
}

export function matchesResearchLocatorOwner(locator: ResearchLocatorOwner & { binding: NativeBinding }, execution: CanvasExecution | undefined): boolean {
  const binding = locator.binding;
  return execution?.projectId === locator.projectId && execution.nodeId === locator.requestNodeId
    && execution.attemptId === locator.attemptId && execution.task?.taskId === binding.taskId
    && execution.sessionId === binding.sessionId && execution.requestId === binding.requestId
    && execution.userMessageId === binding.userMessageId && execution.turn === binding.turn && execution.turnSeq === binding.turnSeq;
}

function matchesPublication(expected: NativeBinding, actual: NativeBinding): boolean {
  return expected.publicationCallId === actual.publicationCallId && expected.taskId === actual.taskId
    && expected.sessionId === actual.sessionId && expected.requestId === actual.requestId
    && expected.userMessageId === actual.userMessageId && expected.turn === actual.turn && expected.turnSeq === actual.turnSeq;
}

const ISSUES = {
  missing_target: '原记录或目标条目已不存在。',
  version_mismatch: '引用与当前数据版本不匹配。',
  scope_mismatch: '引用与当前画布、任务、请求或尝试不匹配。',
  unavailable: '当前原生记录无法核对。',
  record_mismatch: '保存的原记录与已核对的发表不一致。',
} as const;
type FailureReason = keyof typeof ISSUES;
type Failure = { ok: false; reason: FailureReason; message: string };
const invalid = (reason: FailureReason): Failure => ({ ok: false, reason, message: ISSUES[reason] });

export interface ResearchRecordContext {
  projectId: string | null;
  selectedId: string | null;
  nodes: readonly WorkbenchNode[];
}

function sameExecution(expected: CanvasExecution, actual: CanvasExecution | undefined): boolean {
  return actual !== undefined && expected.projectId === actual.projectId && expected.nodeId === actual.nodeId
    && expected.attemptId === actual.attemptId && expected.sessionId === actual.sessionId && expected.requestId === actual.requestId
    && expected.task?.taskId === actual.task?.taskId && expected.task?.protocol === actual.task?.protocol
    && expected.userMessageId === actual.userMessageId && expected.turn === actual.turn && expected.turnSeq === actual.turnSeq;
}

/** 核对归属所用的身份已经保存在画布。原生日志暂不可读时，仍可打开历史卡。 */
function resolveRecordOwner(owner: CanvasExecution | undefined, view: CanvasExecutionView | undefined, context: ResearchRecordContext) {
  if (!owner || context.projectId !== owner.projectId) return invalid('scope_mismatch');
  const anchors = context.nodes.filter(node => node.id === owner.nodeId);
  const anchor = anchors.length === 1 ? anchors[0] : undefined;
  const draft = anchor?.data.questionDraft;
  if (!draft || draft.projectId !== owner.projectId || draft.requestId !== owner.nodeId
    || !sameExecution(owner, anchor?.data.canvasExecution) || (view && !sameExecution(owner, view.execution))) return invalid('scope_mismatch');
  if (view?.orphaned) return invalid('unavailable');
  return { ok: true as const, nodeId: owner.nodeId };
}

export function resolveResearchRecordRequest(owner: CanvasExecution | undefined, view: CanvasExecutionView | undefined, context: ResearchRecordContext) {
  if (context.selectedId !== owner?.nodeId) return invalid('scope_mismatch');
  return resolveRecordOwner(owner, view, context);
}

export type SavedResearchRecord = {
  kind: 'scientific';
  nodeId: string;
  identity: InvestigationArtifactCandidate['identity'] & ResearchLocatorOwner & { sourceId: string };
};

export function investigationRecordTarget(owner: ResearchLocatorOwner, artifact: InvestigationArtifactCandidate): SavedResearchRecord {
  const nodeId = investigationArtifactId(artifact);
  const { projectId, requestNodeId, attemptId } = owner;
  return { kind: 'scientific', nodeId, identity: { ...artifact.identity, projectId, requestNodeId, attemptId, sourceId: nodeId } };
}

function resolveSavedRecord(target: SavedResearchRecord, nodes: readonly WorkbenchNode[]) {
  const matches = nodes.filter(node => node.id === target.nodeId);
  if (!matches.length) return invalid('missing_target');
  if (matches.length !== 1) return invalid('record_mismatch');
  const node = matches[0];
  if (!node.data.record || canonicalJson(node.data.researchArtifact) !== canonicalJson(target.identity)) return invalid('record_mismatch');
  return { ok: true as const, nodeId: node.id, node };
}

/** 整卡导航核对归属与保存的身份。定位到行或摘录时还需核对原始内容。 */
export function resolveResearchRecord(target: SavedResearchRecord | undefined, owner: CanvasExecution | undefined,
  view: CanvasExecutionView | undefined, context: ResearchRecordContext) {
  if (!owner) return invalid('scope_mismatch');
  const current = resolveResearchRecordRequest(owner, view, context);
  if (!current.ok) return current;
  if (!target) return invalid('missing_target');
  const identity = target.identity;
  if (identity.projectId !== owner.projectId || identity.requestNodeId !== owner.nodeId) return invalid('scope_mismatch');
  if (owner.task?.protocol !== identity.protocol || !matchesResearchLocatorOwner({ ...identity, binding: identity }, owner)) return invalid('scope_mismatch');
  const saved = resolveSavedRecord(target, context.nodes);
  if (!saved.ok && saved.reason === 'missing_target') {
    return { ...saved, message: '产物节点已删除或尚未写回。可查看原生执行轨迹。' };
  }
  return saved;
}

/** 核对原请求的归属后即可返回，即使引用的内容已不可读。 */
export function resolveResearchLocatorOrigin(locator: ResearchEvidenceLocator, view: CanvasExecutionView | undefined,
  context: ResearchRecordContext) {
  if (!view || !matchesResearchLocatorOwner(locator, view.execution)) return invalid('scope_mismatch');
  return resolveRecordOwner(view.execution, view, context);
}

/** 点击入口和查看目标期间都以当前已加载的数据核对定位。 */
export function resolveCurrentResearchLocator(locator: ResearchEvidenceLocator, view: CanvasExecutionView | undefined,
  context: ResearchRecordContext, from: 'request' | 'record' = 'request'): ResearchLocatorResult {
  const owner = resolveResearchLocatorOrigin(locator, view, context);
  if (!owner.ok) return owner;
  const result = resolveResearchLocator(locator, view, context.nodes);
  if (context.selectedId !== (from === 'request' ? locator.requestNodeId : result.ok ? result.nodeId : null)) return invalid('scope_mismatch');
  return result;
}

export interface LoadedEvidenceReference {
  owner: string;
  rowId: string;
}

/** A host readback can resolve a row only within the record that supplied it. */
export function locateLoadedEvidence<Row>(reference: LoadedEvidenceReference, owner: string, find: (id: string) => Row | undefined) {
  if (reference.owner !== owner) return invalid('scope_mismatch');
  const row = find(reference.rowId);
  return row === undefined ? invalid('missing_target') : { ok: true as const, row };
}

export type ResearchLocatorResult = Failure | {
  ok: true;
  nodeId: string;
  kind: 'scientific';
  evidence: EvidenceRecord;
  artifact: InvestigationArtifactCandidate;
};

/** Resolve against the current observed publication and require its exact saved child. */
export function resolveResearchLocator(locator: ResearchEvidenceLocator, view: CanvasExecutionView | undefined,
  nodes: readonly WorkbenchNode[]): ResearchLocatorResult {
  if (!view || !matchesResearchLocatorOwner(locator, view.execution)) return invalid('scope_mismatch');
  if (view.readError || view.orphaned) return invalid('unavailable');
  const { target, binding } = locator;
  if (view.execution.task?.protocol !== 'investigation.v1' || view.investigation?.state === 'unknown') return invalid('unavailable');
  const artifact = view.investigation?.artifacts.find(item => matchesPublication(binding, item.identity));
  if (!artifact) return invalid('missing_target');
  const evidence = evidenceForInvestigation(artifact);
  if (!evidence) return invalid('record_mismatch');
  if ((evidence.datasetVersion ?? null) !== target.datasetVersion
    || (view.execution.task.datasetVersion && evidence.datasetVersion !== view.execution.task.datasetVersion)) return invalid('version_mismatch');
  if (target.kind === 'evidence-row') {
    const { row } = target;
    if (row.kind === 'confounder') {
      if (evidence.kind !== 'evidence_bundle' || !evidence.payload.confounder) return invalid('missing_target');
    } else if (row.kind === 'relation') {
      const readback = locateLoadedEvidence({ owner: binding.publicationCallId, rowId: row.edgeId }, artifact.identity.publicationCallId,
        id => evidenceAnatomy(evidence).relations.find(item => item.index === row.index && item.edgeId === id));
      if (!readback.ok) return readback;
    } else {
      const readback = locateLoadedEvidence({ owner: binding.publicationCallId, rowId: row.id }, artifact.identity.publicationCallId,
        id => forestRowsFromRecord(evidence).rows.find(item => item.recordedId === id));
      if (!readback.ok) return readback;
    }
  }
  const child = resolveSavedRecord(investigationRecordTarget(locator, artifact), nodes);
  if (!child.ok) return child;
  const { nodeId, node } = child;
  const saved = node.data.record;
  if (!saved
    || canonicalJson(normalizeEvidenceRecord(saved)) !== canonicalJson(normalizeEvidenceRecord(evidence))
    || canonicalJson(node.data.validationRecord ?? saved.validation) !== canonicalJson(evidence.validation)) return invalid('record_mismatch');
  return { ok: true, kind: 'scientific', nodeId, evidence, artifact };
}
