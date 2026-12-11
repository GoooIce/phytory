import type { CanvasExecution } from '../canvas-execution-state.ts';
import type { CanvasExecutionView } from '../canvas-turn/types.ts';
import { readHypothesisScope } from '../hypothesis-goal-scope.ts';
import type { WorkbenchNode } from '../model.ts';
import { entityText } from './draft-composition.ts';
import {
  investigationForObservationInternal,
  previewInvestigationInternal,
  researchLookupsInternal,
} from './execution-projection.ts';
import {
  buildInvestigationRecordTarget,
  matchesResearchLocatorOwner,
  resolveResearchRecord,
  resolveResearchRecordRequestInternal,
} from './navigation.ts';
import {
  CONDITION_LABEL,
  structuredExecutionViewKey,
  type ResearchInvestigationProjection,
  type ResearchLocatorNavigation,
  type ResearchLookup,
  type ResearchPreviewProjection,
  type ResearchRevision,
  type SavedResearchRecord,
  type StructuredExecutionViews,
} from './types.ts';
import {
  evaluateResearchRevision,
  researchNodeIdentity,
  verificationCriterionIssue,
  verificationCriterionLabel,
  type ResearchNodeIdentity,
} from './verification.ts';

export interface InspectStructuredResearchNodeInput {
  node: WorkbenchNode;
  nodes: readonly WorkbenchNode[];
  projectId: string;
  selectedId: string | null;
  views: StructuredExecutionViews;
  reconciliationIssuesCount: number;
  locatorRestore?: ResearchLocatorNavigation;
}

export interface StructuredResearchNodeInspection {
  identity: ResearchNodeIdentity;
  view: CanvasExecutionView | undefined;
  execution: CanvasExecution | undefined;
  lookups: ResearchLookup[];
  investigation: ResearchInvestigationProjection | undefined;
  requestAvailable: boolean;
  previewOwner: string | null;
  preview: ResearchPreviewProjection | undefined;
  recordTargets: ReadonlyMap<string, SavedResearchRecord>;
  locatorIssues: string[];
  matchedLocatorRestore: ResearchLocatorNavigation | undefined;
  revision: ResearchRevision | undefined;
  revisionIssue: string | null;
  replayIssue: string | null;
  criterionIssue: string | null;
  criterionAttribution: string | null;
  criterionCard:
    | {
        owner: string;
        value: { kind: 'criterion'; statement: string; gap: string; source: string; attribution: string };
      }
    | undefined;
  verificationInterrupted: boolean;
  investigationStoppedBeforeRead: boolean;
  hasLedgerScope: boolean;
  scopeLabel: string;
  canCancel: boolean;
}

/** Pre-reconcile all structured research inspection state for a selected request node:
 * node identity, native lookups, observation-adjusted investigation, preview + record targets,
 * revision/replay/criterion status, interruption classification, and locator restore guard. */
export function inspectStructuredResearchNode(
  input: InspectStructuredResearchNodeInput,
): StructuredResearchNodeInspection | null {
  const { node, nodes, projectId, selectedId, views, reconciliationIssuesCount, locatorRestore } = input;
  const draft = node.data.questionDraft;
  if (!draft) return null;

  const identity = researchNodeIdentity(node, nodes, projectId);
  const view = views[structuredExecutionViewKey(projectId, node.id)];
  const execution = view?.execution ?? node.data.canvasExecution;
  const lookups = draft.researchGoal ? researchLookupsInternal(view) : [];
  const investigation = view?.investigation ? investigationForObservationInternal(view.investigation, view) : undefined;
  const owner = view?.execution;
  const context = { projectId, selectedId, nodes };
  const requestAvailable = resolveResearchRecordRequestInternal(owner, view, context).ok;
  const previewOwner = requestAvailable && owner?.task && owner.sessionId && owner.requestId
    ? JSON.stringify([projectId, node.id, owner.attemptId, owner.task.taskId, owner.sessionId, owner.requestId])
    : null;
  const recordOwner = { projectId, requestNodeId: node.id, attemptId: execution?.attemptId ?? '' };

  const revision = draft.researchRevision;
  const previousView = revision ? views[structuredExecutionViewKey(revision.projectId, revision.nodeId)] : undefined;
  const previous = revision
    ? previousView?.execution ?? nodes.find(item => item.id === revision.nodeId)?.data.canvasExecution
    : undefined;
  const evaluatedRevision = evaluateResearchRevision(revision, {
    priorExecution: previous,
    priorView: previousView,
    skipReplayCheck: Boolean(execution),
  });
  const revisionIssue = evaluatedRevision.issue;
  const replayIssue = evaluatedRevision.replayIssue;

  const verification = identity.verification;
  const verificationInterrupted = Boolean(
    revision?.verification
    && execution?.endReason === 'error'
    && execution.endSeq !== undefined
    && execution.delivery === 'accepted'
    && execution.observation === 'ended'
    && execution.taskStatus?.status === 'no_result'
    && !node.data.answeredByNodeId,
  );

  const nativeTurn = view?.observation?.turn;
  const artifactIds = node.data.researchArtifactIds;
  // A missing investigation end control is not a scientific empty result.
  // Only an attributed native error plus two explicit zero-call readings can
  // establish that this investigation stopped before reading any data.
  const investigationStoppedBeforeRead = Boolean(
    requestAvailable
    && !view?.readError
    && !view?.orphaned
    && draft.researchGoal?.protocol === 'investigation.v1'
    && !revision?.verification
    && execution?.task?.protocol === 'investigation.v1'
    && execution.delivery === 'accepted'
    && execution.observation === 'ended'
    && execution.endReason === 'error'
    && execution.endSeq !== undefined
    && execution.sessionId
    && execution.requestId
    && execution.userMessageId
    && execution.taskStatus?.status === 'no_result'
    && execution.taskStatus.calls === 0
    && execution.taskStatus.taskId === execution.task.taskId
    && execution.taskStatus.sessionId === execution.sessionId
    && execution.taskStatus.requestId === execution.requestId
    && view?.observation?.status === 'ended'
    && view.observation.sessionId === execution.sessionId
    && nativeTurn?.requestId === execution.requestId
    && nativeTurn.userMessageId === execution.userMessageId
    && nativeTurn.turn === execution.turn
    && nativeTurn.startSeq === execution.turnSeq
    && nativeTurn.endSeq === execution.endSeq
    && nativeTurn.endReason === 'error'
    && Array.isArray(nativeTurn.tools)
    && nativeTurn.tools.length === 0
    && !node.data.answeredByNodeId
    && !investigation?.artifacts.length
    && (artifactIds === undefined || (Array.isArray(artifactIds) && artifactIds.length === 0))
    && !nodes.some(item => {
      const record = item.data.record;
      if (!record || !['validated', 'repaired'].includes(record.validation?.state ?? '')) return false;
      return item.id === node.id
        || (
          record.provenance.sessionId === execution.sessionId
          && (
            record.provenance.research?.requestId === execution.requestId
            || record.provenance.itemIds?.includes(execution.userMessageId!)
          )
        );
    }),
  );

  const criterionIssue = revision?.verification ? verificationCriterionIssue(revision, nodes) : null;
  const criterionAttribution = revision?.verification ? verificationCriterionLabel(revision, nodes) : null;
  const criterionCard = revision?.verification && !revisionIssue && !reconciliationIssuesCount && criterionAttribution
    ? {
        owner: JSON.stringify([projectId, node.id, revision.attemptId, revision.requestId, revision.verification.sourceNodeId]),
        value: {
          kind: 'criterion' as const,
          statement: revision.verification.statement,
          gap: revision.verification.gap,
          source: revision.requestId,
          attribution: criterionAttribution,
        },
      }
    : undefined;

  const ledgerScope = readHypothesisScope(draft.composition).scope;
  const { src, dst, mode, condition } = draft.composition;
  const target = (ledgerScope || !draft.researchGoal) && src
    ? [entityText(src), ...(mode === 'pair' && dst ? [entityText(dst)] : [])].join(' → ')
    : '';
  const scopeLabel = verification?.label ?? (target ? `${CONDITION_LABEL[condition]}（${condition}） · ${target}` : '');

  const selection = previewOwner && owner?.task && owner.requestId
    ? {
        owner: { projectId, requestNodeId: node.id },
        task: { taskId: owner.task.taskId, attemptId: owner.attemptId, requestId: owner.requestId },
        datasetVersion: owner.task.datasetVersion,
        revision: revisionIssue === null ? revision?.taskId : undefined,
        readFailed: Boolean(view?.readError),
      }
    : undefined;
  const preview = selection && investigation ? previewInvestigationInternal(investigation, selection) : undefined;

  const recordTargets = new Map<string, SavedResearchRecord>();
  if (preview) {
    for (const artifact of investigation?.artifacts ?? []) {
      const recordTarget = buildInvestigationRecordTarget(recordOwner, artifact);
      if (resolveResearchRecord(recordTarget, owner, view, context).ok) {
        recordTargets.set(artifact.identity.publicationCallId, recordTarget);
      }
    }
  }

  const locatorIssues: string[] = [];
  const uncertain = investigation?.state === 'unknown' ? investigation : null;
  if (uncertain) locatorIssues.push(...(uncertain.issues.length ? uncertain.issues : ['当前原生记录无法核对。']));
  else if (view?.readError) locatorIssues.push('当前原生记录无法核对。');
  if (preview?.data.scope.absences.some(item => item.cause === 'version_mismatch')) {
    locatorIssues.push('引用与当前数据版本不匹配。');
  }

  const matchedLocatorRestore = locatorRestore
    && preview?.locators?.some(locator => locator.id === locatorRestore.locator.id)
    && matchesResearchLocatorOwner(locatorRestore.locator, owner)
    ? locatorRestore
    : undefined;

  const canCancel = execution?.taskStatus?.status === 'active' && execution.endSeq === undefined;

  return {
    identity,
    view,
    execution,
    lookups,
    investigation,
    requestAvailable,
    previewOwner,
    preview,
    recordTargets,
    locatorIssues: [...new Set(locatorIssues)],
    matchedLocatorRestore,
    revision,
    revisionIssue,
    replayIssue,
    criterionIssue,
    criterionAttribution,
    criterionCard,
    verificationInterrupted,
    investigationStoppedBeforeRead,
    hasLedgerScope: Boolean(ledgerScope),
    scopeLabel,
    canCancel,
  };
}

export type ComposedViewResearchPreviewResult =
  | { ok: false; status: string }
  | {
      ok: true;
      run: CanvasExecution;
      preview: ResearchPreviewProjection;
      recordTargets: ReadonlyMap<string, SavedResearchRecord>;
    };

/** Project a read-only investigation preview for an embedded Composed View Node block,
 * binding ownership to the underlying request node rather than the currently selected card. */
export function projectComposedViewResearchPreview(input: {
  projectId: string;
  view: CanvasExecutionView | undefined;
  nodes: readonly WorkbenchNode[];
  allowSourceLinks: boolean;
}): ComposedViewResearchPreviewResult {
  const { projectId, view, nodes, allowSourceLinks } = input;
  const originContext = { projectId, selectedId: view?.execution.nodeId ?? null, nodes };
  if (!view || !resolveResearchRecordRequestInternal(view.execution, view, originContext).ok) {
    return { ok: false, status: '无法核对此预设对应的原请求与执行尝试。' };
  }
  const run = view.execution;
  if (!run.task || !run.requestId) {
    return { ok: false, status: '此预设所需的研究任务尚未记录。' };
  }
  const selection = {
    owner: { projectId, requestNodeId: run.nodeId },
    task: { taskId: run.task.taskId, attemptId: run.attemptId, requestId: run.requestId },
    datasetVersion: run.task.datasetVersion,
    readFailed: Boolean(view.readError),
  };
  const investigation = view.investigation ? investigationForObservationInternal(view.investigation, view) : undefined;
  const preview = investigation ? previewInvestigationInternal(investigation, selection) : null;
  if (!preview) {
    return { ok: false, status: '此预设所需的研究记录尚未接收。' };
  }
  const recordTargets = new Map<string, SavedResearchRecord>();
  if (allowSourceLinks) {
    const recordOwner = { projectId, requestNodeId: run.nodeId, attemptId: run.attemptId };
    for (const artifact of investigation?.artifacts ?? []) {
      const target = buildInvestigationRecordTarget(recordOwner, artifact);
      if (resolveResearchRecord(target, run, view, originContext).ok) {
        recordTargets.set(artifact.identity.publicationCallId, target);
      }
    }
  }
  return { ok: true, run, preview, recordTargets };
}
