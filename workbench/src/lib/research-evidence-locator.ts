import { opportunityCitations, resolveOpportunityCitation, type Citation, type NativeBinding,
  type OpportunityCitationResolution, type OpportunityReceipt } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { CanvasExecutionView } from './canvas-execution.ts';
import { evidenceForInvestigation, investigationArtifactId } from './canvas-investigation.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';
import { canonicalJson } from './evidence/audit.ts';
import { normalizeEvidenceRecord } from './evidence/record.ts';
import { forestRowsFromRecord } from './figures/forest.ts';
import type { EvidenceRecord } from './evidence/types.ts';
import type { WorkbenchNode } from './model.ts';
import type { InvestigationArtifactCandidate } from './research-investigation.ts';
import { decodeResearchOpportunity, opportunityCaptureId, type ResearchOpportunityCapture } from './research-opportunity-record.ts';
import { OPPORTUNITY_CITATION_ISSUES, sameOpportunityValue } from './research-opportunity.ts';

export type ResearchEvidenceRow = { kind: 'confounder' } | { kind: 'relation'; index: number; edgeId: string }
  | { kind: 'effect'; id: string };

type ResearchLocatorTarget =
  | { kind: 'publication'; datasetVersion: string | null }
  | { kind: 'evidence-row'; datasetVersion: string | null; row: ResearchEvidenceRow }
  | { kind: 'source-text'; citation: Extract<Citation, { kind: 'source-text' }> }
  | { kind: 'dataset-profile'; citation: Extract<Citation, { kind: 'dataset-profile' }> };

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
  const address = target.kind === 'source-text' ? [target.citation.callId, target.citation.start, target.citation.end]
    : target.kind === 'dataset-profile' ? [target.citation.callId, target.citation.pointer]
      : target.kind === 'evidence-row' ? [target.row] : [];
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

/** 历史捕获可独立查看。只有同一次执行和发表凭据均匹配时，才显示已核对。 */
export function opportunityReadback(capture: ResearchOpportunityCapture, owner: { nodeId: string; projectId: string | null },
  view?: CanvasExecutionView): 'historical_copy' | 'unavailable' | 'pending' | 'verified' | 'mismatch' {
  const { identity, receipt } = capture;
  if (owner.nodeId !== identity.sourceId || owner.projectId !== identity.projectId) return 'historical_copy';
  if (view?.readError || view?.orphaned) return 'unavailable';
  if (!view?.log || !view.opportunity) return 'pending';
  if (view.execution.task?.protocol !== receipt.protocol
    || !matchesResearchLocatorOwner({ ...identity, binding: receipt.binding }, view.execution)) return 'mismatch';
  return view.opportunity.state !== 'unknown' && view.opportunity.receipts.some(saved => sameOpportunityValue(saved, receipt)) ? 'verified' : 'mismatch';
}

function matchesPublication(expected: NativeBinding, actual: NativeBinding): boolean {
  return expected.publicationCallId === actual.publicationCallId && expected.taskId === actual.taskId
    && expected.sessionId === actual.sessionId && expected.requestId === actual.requestId
    && expected.userMessageId === actual.userMessageId && expected.turn === actual.turn && expected.turnSeq === actual.turnSeq;
}

const ISSUES = {
  ...OPPORTUNITY_CITATION_ISSUES,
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

export type SavedResearchRecord =
  | { kind: 'scientific'; nodeId: string; identity: InvestigationArtifactCandidate['identity'] & ResearchLocatorOwner & { sourceId: string } }
  | { kind: 'opportunity' | 'opportunity-history'; nodeId: string; capture: ResearchOpportunityCapture };

export function investigationRecordTarget(owner: ResearchLocatorOwner, artifact: InvestigationArtifactCandidate): SavedResearchRecord {
  const nodeId = investigationArtifactId(artifact);
  const { projectId, requestNodeId, attemptId } = owner;
  return { kind: 'scientific', nodeId, identity: { ...artifact.identity, projectId, requestNodeId, attemptId, sourceId: nodeId } };
}

export function opportunityRecordTarget(owner: ResearchLocatorOwner, receipt: OpportunityReceipt): SavedResearchRecord {
  const nodeId = opportunityCaptureId(receipt);
  const { projectId, requestNodeId, attemptId } = owner;
  return { kind: 'opportunity', nodeId, capture: { version: 1, identity: { projectId, requestNodeId, attemptId, sourceId: nodeId }, receipt } };
}

/** 请求可以列出此前尝试留下的原卡，卡片须与请求和原节点身份一致。 */
export function historicalOpportunityTarget(owner: CanvasExecution, nodeId: string, nodes: readonly WorkbenchNode[]): SavedResearchRecord | undefined {
  const capture = decodeResearchOpportunity(nodes.find(node => node.id === nodeId)?.data.researchOpportunity);
  if (!capture || capture.identity.sourceId !== nodeId || capture.identity.projectId !== owner.projectId
    || capture.identity.requestNodeId !== owner.nodeId) return;
  return { kind: 'opportunity-history', nodeId, capture };
}

function resolveSavedRecord(target: SavedResearchRecord, nodes: readonly WorkbenchNode[]) {
  const matches = nodes.filter(node => node.id === target.nodeId);
  if (!matches.length) return invalid('missing_target');
  if (matches.length !== 1) return invalid('record_mismatch');
  const node = matches[0];
  if (target.kind === 'scientific'
    ? !node.data.record || canonicalJson(node.data.researchArtifact) !== canonicalJson(target.identity)
    : !decodeResearchOpportunity(node.data.researchOpportunity) || !sameOpportunityValue(node.data.researchOpportunity, target.capture)) return invalid('record_mismatch');
  return { ok: true as const, nodeId: node.id, node };
}

/** 整卡导航核对归属与保存的身份。定位到行或摘录时还需核对原始内容。 */
export function resolveResearchRecord(target: SavedResearchRecord | undefined, owner: CanvasExecution | undefined,
  view: CanvasExecutionView | undefined, context: ResearchRecordContext) {
  if (!owner) return invalid('scope_mismatch');
  const current = resolveResearchRecordRequest(owner, view, context);
  if (!current.ok) return current;
  if (!target) return invalid('missing_target');
  const identity = target.kind === 'scientific' ? target.identity : target.capture.identity;
  if (identity.projectId !== owner.projectId || identity.requestNodeId !== owner.nodeId) return invalid('scope_mismatch');
  if (target.kind !== 'opportunity-history') {
    const binding = target.kind === 'scientific' ? target.identity : target.capture.receipt.binding;
    const protocol = target.kind === 'scientific' ? target.identity.protocol : target.capture.receipt.protocol;
    if (owner.task?.protocol !== protocol || !matchesResearchLocatorOwner({ ...identity, binding }, owner)) return invalid('scope_mismatch');
  }
  const saved = resolveSavedRecord(target, context.nodes);
  if (!saved.ok && saved.reason === 'missing_target' && target.kind === 'scientific') {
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

export type ResearchLocatorResult = Failure | ({ ok: true; nodeId: string } & (
  { kind: 'scientific'; evidence: EvidenceRecord; artifact: InvestigationArtifactCandidate }
  | { kind: 'opportunity'; receipt: OpportunityReceipt; cited: Extract<OpportunityCitationResolution, { ok: true }> }
));

/** Resolve against the current observed publication and require its exact saved child. */
export function resolveResearchLocator(locator: ResearchEvidenceLocator, view: CanvasExecutionView | undefined,
  nodes: readonly WorkbenchNode[]): ResearchLocatorResult {
  if (!view || !matchesResearchLocatorOwner(locator, view.execution)) return invalid('scope_mismatch');
  if (view.readError || view.orphaned) return invalid('unavailable');
  const { target, binding } = locator;
  if (target.kind === 'publication' || target.kind === 'evidence-row') {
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

  if (view.execution.task?.protocol !== 'research-opportunity.v1' || view.opportunity?.state === 'unknown') return invalid('unavailable');
  const receipt = view.opportunity?.receipts.find(value => matchesPublication(binding, value.binding));
  if (!receipt) return invalid('missing_target');
  if (target.kind === 'dataset-profile' && view.execution.task.datasetVersion
    && target.citation.datasetVersion !== view.execution.task.datasetVersion) return invalid('version_mismatch');
  const cited = resolveOpportunityCitation(target.citation, receipt);
  if (!cited.ok) return invalid(cited.reason);
  if (!opportunityCitations(receipt.product).some(ref => sameOpportunityValue(ref, target.citation))) return invalid('missing_target');
  const child = resolveSavedRecord(opportunityRecordTarget(locator, receipt), nodes);
  if (!child.ok) return child;
  return { ok: true, kind: 'opportunity', nodeId: child.nodeId, receipt, cited };
}
