import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { isCompletedThoughtNode, isContextEdge, type WorkbenchNode } from './model.ts';
import { getDomainPresets } from './domain-extensions.ts';
import { DEFAULT_DSH_PRESET, sendDshTurn } from './dsh-canvas-session.ts';
import { collectWiredReferenceNodeIds } from './materials/reference-submission-gate.ts';
import { deliveryMessage, handOffQuestion, type DeliveryResult, type RequestTarget } from './request-handoff.ts';
import { researchQuestionIdentityIssues } from './research-identity.ts';
import { inspectorSelection } from './evidence/inspector.ts';
import { createDefaultTurnLifecyclePorts } from './thought-turn-adapters.ts';
import {
  isTurnContextWritable,
  isTurnTargetWritable,
  reconcileAndGateReferenceSources,
  type PrepareThoughtTurnInput,
  type TurnGraphContextSnapshot,
  type TurnLifecyclePorts,
} from './thought-turn-lifecycle.ts';

export interface InlineRetryResult {
  mode: 'inline-dsh' | 'legacy-direct';
  nodeId: string;
  sessionId: string | null;
  delivery?: DeliveryResult['delivery'];
  message: string;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Resolve the original dsh session associated with an existing or legacy node. */
export function resolveNodeOriginalSessionId(node: WorkbenchNode | undefined): string | null {
  if (!node) return null;
  return (
    nonEmpty(node.data.dshSessionId)
    ?? nonEmpty(node.data.canvasExecution?.sessionId)
    ?? nonEmpty(node.data.record?.provenance?.sessionId)
    ?? nonEmpty(node.data.researchSessionId)
    ?? nonEmpty(node.data.importSessionId)
  );
}

/** Pick the dsh preset to use when converging a legacy retry or evidence replay into `sendDshTurn`. */
export function resolveInlinePresetForNode(node: WorkbenchNode | undefined): string {
  const explicit = nonEmpty(node?.data.dshPreset);
  if (explicit) return explicit;
  if (node?.data.record || node?.data.questionDraft?.researchGoal) {
    const scientific = getDomainPresets().find(entry => entry.scientific)?.id;
    if (scientific) return scientific;
  }
  return DEFAULT_DSH_PRESET;
}

function canUseInlineDshTurn(ctx: TurnGraphContextSnapshot, ports: TurnLifecyclePorts): boolean {
  return Boolean(
    isTurnContextWritable(ctx)
    && (ports.host.isAvailable ? ports.host.isAvailable() : true),
  );
}

function legacyDirectTarget(preferredSessionId: string | null): RequestTarget {
  if (preferredSessionId) {
    return { kind: 'session', session: { id: preferredSessionId, title: null } };
  }
  const current = typeof window !== 'undefined' ? window.__dshThoughtDagHost?.currentSession?.() ?? null : null;
  if (current && nonEmpty(current.id)) {
    return { kind: 'session', session: { id: current.id.trim(), title: current.title } };
  }
  return { kind: 'manual' };
}

function resolveSourceIdsForNode(ctx: TurnGraphContextSnapshot, node: WorkbenchNode): string[] {
  return node.data.questionDraft?.sourceNodeIds
    ?? ctx.edges
      .filter(edge => edge.target === node.id && isContextEdge(edge))
      .map(edge => edge.source);
}

async function dispatchInlineOrLegacy(options: {
  targetNodeId: string;
  sourceNode: WorkbenchNode;
  sourceNodeIds?: string[];
  preReconciledReferences?: PrepareThoughtTurnInput['preReconciledReferences'];
  question: string;
  originalSessionId: string | null;
  formatInlineMessage: (sessionId: string | null) => string;
  ports?: TurnLifecyclePorts;
}): Promise<InlineRetryResult> {
  const { targetNodeId, sourceNode, question, originalSessionId, formatInlineMessage } = options;
  const ports = options.ports ?? createDefaultTurnLifecyclePorts();
  const initialCtx = ports.graph.getActiveContext();
  if (canUseInlineDshTurn(initialCtx, ports)) {
    const preset = resolveInlinePresetForNode(sourceNode);
    await sendDshTurn(targetNodeId, question, {
      preset,
      model: sourceNode.data.dshModel,
      ...(sourceNode.data.dshReasoningEffort ? { reasoningEffort: sourceNode.data.dshReasoningEffort } : {}),
      ...(originalSessionId ? { resumeSessionId: originalSessionId } : {}),
      ...(options.sourceNodeIds ? { sourceNodeIds: options.sourceNodeIds } : {}),
      ...(options.preReconciledReferences ? { preReconciledReferences: options.preReconciledReferences } : {}),
      ports,
    });
    const latestCtx = ports.graph.getActiveContext();
    const updated = latestCtx.nodes.find(item => item.id === targetNodeId);
    const sessionId = updated?.data.dshSessionId ?? originalSessionId;
    return {
      mode: 'inline-dsh',
      nodeId: targetNodeId,
      sessionId,
      message: formatInlineMessage(sessionId),
    };
  }

  if (!isTurnTargetWritable(initialCtx, initialCtx.projectId ?? '', targetNodeId)) {
    throw new Error('当前画布或节点不可编辑，无法发送请求');
  }
  const projectId = initialCtx.projectId!;
  if (!options.preReconciledReferences) {
    const sourceNodeIds = options.sourceNodeIds ?? resolveSourceIdsForNode(initialCtx, sourceNode);
    const workspaceId = sourceNode.data.questionDraft?.workspaceId
      ?? inheritedCanvasWorkspace(projectId, sourceNodeIds, initialCtx.nodes)
      ?? (initialCtx.phytoryWorkspaceId || undefined);
    await reconcileAndGateReferenceSources(
      {
        projectId,
        nodeId: sourceNode.id,
        sourceNodeIds,
        nodes: initialCtx.nodes,
        edges: initialCtx.edges,
        workspaceId,
      },
      ports,
    );
  }
  const beforeHandOffCtx = ports.graph.getActiveContext();
  if (
    beforeHandOffCtx.projectId !== projectId
    || !isTurnTargetWritable(beforeHandOffCtx, projectId, targetNodeId)
  ) {
    throw new Error('当前画布或节点状态已变更，未发送请求');
  }

  const target = legacyDirectTarget(originalSessionId);
  const pendingSessionId = target.kind === 'session' ? target.session.id : null;
  ports.graph.patchNodeDataLive(projectId, targetNodeId, {
    researchDelivery: 'pending',
    ...(pendingSessionId === null ? {} : { researchSessionId: pendingSessionId }),
  });
  const result = await handOffQuestion(question, target);
  const afterHandOffCtx = ports.graph.getActiveContext();
  if (
    afterHandOffCtx.projectId !== projectId
    || !isTurnTargetWritable(afterHandOffCtx, projectId, targetNodeId)
  ) {
    throw new Error('当前画布或节点状态已变更，未写入送达回执');
  }
  ports.graph.patchNodeDataLive(projectId, targetNodeId, {
    researchDelivery: result.delivery,
    ...(result.sessionId === null ? {} : { researchSessionId: result.sessionId }),
  });
  return {
    mode: 'legacy-direct',
    nodeId: targetNodeId,
    sessionId: result.sessionId,
    delivery: result.delivery,
    message: deliveryMessage(result),
  };
}

/**
 * M2: Converge ThoughtNode legacy request retry to inline `sendDshTurn`.
 * When the host does not expose `canvasExecution` (legacy compatibility),
 * prefill the node's original session for one-step direct handoff without
 * opening a blank session-selection dropdown.
 */
export async function retryThoughtNodeRequest(
  nodeId: string,
  options?: { ports?: TurnLifecyclePorts },
): Promise<InlineRetryResult> {
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) throw new Error('当前画布为只读模式，无法发送请求');
  const node = ctx.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived) throw new Error(node?.data.archived ? '已归档节点不可发送请求' : '目标节点已不存在');
  if (isCompletedThoughtNode(node)) {
    throw new Error('已完成思维节点不可原地重试，请使用「对照重跑」派生新节点');
  }
  if (node.data.researchDelivery === 'pending' || node.data.researchDelivery === 'unknown') {
    throw new Error('该请求仍在等待回执或送达状态未知，不能自动重试');
  }
  const question = node.data.question.trim();
  if (!question) throw new Error('问题内容为空，无法发送');
  const identityIssues = researchQuestionIdentityIssues(question);
  if (identityIssues.length > 0) throw new Error(identityIssues.join('\n'));

  return dispatchInlineOrLegacy({
    targetNodeId: nodeId,
    sourceNode: node,
    question,
    originalSessionId: resolveNodeOriginalSessionId(node),
    formatInlineMessage: sessionId => (sessionId
      ? `已通过内联会话（${sessionId}）直接重试发送。`
      : '已通过内联会话直接重试发送。'),
    ports,
  });
}

/**
 * M3: Converge Inspector evidence replay to inline `sendDshTurn`.
 * Always creates a new replay node (`replayOf: sourceNodeId`) so the original
 * evidence node stays immutable and read-only. Falls back to one-step direct
 * handoff prefilled with the original session on hosts without `canvasExecution`.
 */
export async function replayEvidenceNode(
  sourceNodeId: string,
  options?: { ports?: TurnLifecyclePorts },
): Promise<InlineRetryResult> {
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) throw new Error('当前画布为只读模式，无法发起重跑');
  const node = ctx.nodes.find(item => item.id === sourceNodeId);
  if (!node || node.data.archived || !node.data.record) throw new Error(node?.data.archived ? '已归档节点不可发起重跑' : '未找到可重跑的证据节点');
  const selection = inspectorSelection({
    id: node.id,
    data: {
      question: node.data.question,
      evidence: node.data.record,
      validation: node.data.validationRecord ?? node.data.record.validation,
    },
  });
  if (!selection || !selection.actions.canReplay) {
    throw new Error('fixture 或失败回合不能重跑');
  }
  const question = node.data.question.trim() !== '' ? node.data.question.trim() : selection.finding.trim();
  if (!question) throw new Error('原证据缺少可重跑的问题文本');
  const identityIssues = researchQuestionIdentityIssues(question);
  if (identityIssues.length > 0) throw new Error(identityIssues.join('\n'));

  const sourceIds = resolveSourceIdsForNode(ctx, node);
  const wiredSourceIds = [
    ...new Set([
      ...sourceIds,
      ...collectWiredReferenceNodeIds(ctx.nodes, sourceIds, ctx.edges, node.id),
    ]),
  ];
  const workspaceId = node.data.questionDraft?.workspaceId
    ?? inheritedCanvasWorkspace(ctx.projectId!, sourceIds, ctx.nodes)
    ?? (ctx.phytoryWorkspaceId || undefined);
  const preReconciled = await reconcileAndGateReferenceSources(
    {
      projectId: ctx.projectId!,
      nodeId: node.id,
      sourceNodeIds: sourceIds,
      nodes: ctx.nodes,
      edges: ctx.edges,
      workspaceId,
    },
    ports,
  );
  const afterGateCtx = ports.graph.getActiveContext();
  const afterNode = afterGateCtx.nodes.find(item => item.id === sourceNodeId);
  if (
    afterGateCtx.projectId !== ctx.projectId
    || !isTurnTargetWritable(afterGateCtx, ctx.projectId!, sourceNodeId)
    || !afterNode?.data.record
  ) {
    throw new Error('当前画布或证据节点状态已变更，未发起重跑');
  }

  const originalSessionId = resolveNodeOriginalSessionId(afterNode);
  const newId = ports.graph.createRequestNode(question, { fromNodeId: afterNode.id, replayOf: afterNode.id });
  if (!newId) throw new Error('当前画布为只读模式，无法发起重跑');
  ports.graph.focusNode(afterNode.id);

  return dispatchInlineOrLegacy({
    targetNodeId: newId,
    sourceNode: afterNode,
    sourceNodeIds: wiredSourceIds,
    preReconciledReferences: preReconciled,
    question,
    originalSessionId,
    formatInlineMessage: sessionId => (sessionId
      ? `已新建重跑节点并通过内联会话（${sessionId}）直达发送；旧证据保持不变。`
      : '已新建重跑节点并通过内联会话直达发送；旧证据保持不变。'),
    ports,
  });
}
