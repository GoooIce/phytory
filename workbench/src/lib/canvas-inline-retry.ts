import { useWorkbench } from '../store.ts';
import { isCompletedThoughtNode, type WorkbenchNode } from './model.ts';
import { getDomainPresets } from './domain-extensions.ts';
import { DEFAULT_DSH_PRESET, sendDshTurn } from './dsh-canvas-session.ts';
import { deliveryMessage, handOffQuestion, type DeliveryResult, type RequestTarget } from './request-handoff.ts';
import { researchQuestionIdentityIssues } from './research-identity.ts';
import { inspectorSelection } from './evidence/inspector.ts';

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

function canUseInlineDshTurn(): boolean {
  const state = useWorkbench.getState();
  return Boolean(
    state.source === 'project'
    && state.projectId
    && !state.readOnly
    && !state.presentation
    && !state.switchingProject
    && typeof window !== 'undefined'
    && window.__dshThoughtDagHost?.canvasExecution,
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

async function dispatchInlineOrLegacy(options: {
  targetNodeId: string;
  sourceNode: WorkbenchNode;
  question: string;
  originalSessionId: string | null;
  formatInlineMessage: (sessionId: string | null) => string;
}): Promise<InlineRetryResult> {
  const { targetNodeId, sourceNode, question, originalSessionId, formatInlineMessage } = options;
  if (canUseInlineDshTurn()) {
    const preset = resolveInlinePresetForNode(sourceNode);
    await sendDshTurn(targetNodeId, question, {
      preset,
      model: sourceNode.data.dshModel,
      ...(sourceNode.data.dshReasoningEffort ? { reasoningEffort: sourceNode.data.dshReasoningEffort } : {}),
      ...(originalSessionId ? { resumeSessionId: originalSessionId } : {}),
    });
    const updated = useWorkbench.getState().nodes.find(item => item.id === targetNodeId);
    const sessionId = updated?.data.dshSessionId ?? originalSessionId;
    return {
      mode: 'inline-dsh',
      nodeId: targetNodeId,
      sessionId,
      message: formatInlineMessage(sessionId),
    };
  }

  const target = legacyDirectTarget(originalSessionId);
  useWorkbench.getState().markRequestDelivery(targetNodeId, 'pending', target.kind === 'session' ? target.session.id : null);
  const result = await handOffQuestion(question, target);
  useWorkbench.getState().markRequestDelivery(targetNodeId, result.delivery, result.sessionId);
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
export async function retryThoughtNodeRequest(nodeId: string): Promise<InlineRetryResult> {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject) throw new Error('当前画布为只读模式，无法发送请求');
  const node = state.nodes.find(item => item.id === nodeId);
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
  });
}

/**
 * M3: Converge Inspector evidence replay to inline `sendDshTurn`.
 * Always creates a new replay node (`replayOf: sourceNodeId`) so the original
 * evidence node stays immutable and read-only. Falls back to one-step direct
 * handoff prefilled with the original session on hosts without `canvasExecution`.
 */
export async function replayEvidenceNode(sourceNodeId: string): Promise<InlineRetryResult> {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject) throw new Error('当前画布为只读模式，无法发起重跑');
  const node = state.nodes.find(item => item.id === sourceNodeId);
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

  const originalSessionId = resolveNodeOriginalSessionId(node);
  const newId = state.createRequestNode(question, { fromNodeId: node.id, replayOf: node.id });
  useWorkbench.getState().focusNode(node.id);

  return dispatchInlineOrLegacy({
    targetNodeId: newId,
    sourceNode: node,
    question,
    originalSessionId,
    formatInlineMessage: sessionId => (sessionId
      ? `已新建重跑节点并通过内联会话（${sessionId}）直达发送；旧证据保持不变。`
      : '已新建重跑节点并通过内联会话直达发送；旧证据保持不变。'),
  });
}
