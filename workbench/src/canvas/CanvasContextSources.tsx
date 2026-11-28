import { CanvasResearchSurface, type CanvasContextSourceReading, type CanvasResearchReading } from './CanvasResearchSurface.tsx';
import { canvasDraftSource, type ExecutionContextSource } from '../lib/execution-context.ts';
import { canonicalJson } from '../lib/evidence/audit.ts';
import { researchNodeIdentity, savedAnswerRequest } from '../lib/evidence/verification-reference.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import { beginSessionCopyVisit } from '../lib/session-copy-navigation.ts';
import { useWorkbench } from '../store.ts';

interface ContextSourcesInput {
  sources: readonly ExecutionContextSource[];
  directSourceNodeIds: readonly string[];
  nodes: WorkbenchNode[];
  projectId: string | null;
  draftId?: string;
  stage: 'preview' | 'saved' | 'authorization';
}

function sourceStatus(node: WorkbenchNode | undefined, projectId: string | null, hasRecord: boolean, hasReceipt: boolean) {
  if (!node) return '上下文快照 · 当前节点身份待核对';
  const { record, researchConsultation, researchOpportunity, canvasExecution, questionDraft } = node.data;
  if (researchConsultation || researchOpportunity) return '研究控制记录';
  if (record?.fixture || record?.provenance?.fixture || node.data.evidence?.fixture) return '离线样例';
  if ((record?.validation?.state ?? node.data.validationRecord?.state) === 'failed') return '校验未通过的历史记录';
  if (hasRecord) return hasReceipt ? '历史证据引用 · 已核对原生出处' : '历史证据引用 · 原生出处待核对';
  if (!canvasExecution && !questionDraft) return '历史材料';
  const bound = canvasExecution?.delivery === 'accepted' && canvasExecution.projectId === projectId && canvasExecution.nodeId === node.id
    && canvasExecution.sessionId && canvasExecution.requestId && canvasExecution.userMessageId && canvasExecution.observation !== 'ambiguous';
  if (!bound) return '历史研究请求 · 原生接收待核对';
  if (canvasExecution.endReason === 'error') return '历史研究请求 · 执行中断';
  return '历史研究请求 · 已接收';
}

/** Consume the compiler's exact array (or its saved snapshots), in order.
 * Labels may come from the same current node identity; contents are never
 * parsed, walked through again, changed or promoted into new evidence. */
export function canvasContextSourcesReading({ sources, directSourceNodeIds, nodes, projectId, stage }: ContextSourcesInput): Extract<CanvasResearchReading, { kind: 'contextSources' }> {
  const direct = new Set(directSourceNodeIds);
  const layer = { material: '材料', chain: '上下文链', reference: '引用', trail: '上游问题' };
  const items: CanvasContextSourceReading[] = sources.map(source => {
    const matches = nodes.filter(node => node.id === source.nodeId);
    const candidate = matches.length === 1 ? matches[0] : undefined;
    const node = candidate && canonicalJson(canvasDraftSource(candidate)) === canonicalJson(source.identity) ? candidate : undefined;
    const semantic = node ? researchNodeIdentity(node, nodes, projectId) : null;
    const receipt = node?.data.record ? savedAnswerRequest(nodes, projectId, node) : null;
    const status = sourceStatus(node, projectId, !!source.identity.recordId, !!receipt);
    const identity = [{ label: '节点', value: source.nodeId }];
    if (source.identity.recordId) identity.push({ label: '保存的证据记录', value: source.identity.recordId });
    if (source.identity.datasetVersion) identity.push({ label: '保存的数据版本', value: source.identity.datasetVersion });
    if (source.identity.condition) identity.push({ label: '保存的条件', value: source.identity.condition });
    if (source.identity.researchConsultationId) identity.push({ label: '保存的咨询记录', value: source.identity.researchConsultationId });
    if (source.identity.researchOpportunityId) identity.push({ label: '保存的来源研究记录', value: source.identity.researchOpportunityId });
    if (receipt) identity.push({ label: '原请求节点', value: receipt.requestNodeId });
    return { nodeId: source.nodeId, direct: direct.has(source.nodeId), layer: layer[source.layer], status, identity,
      label: semantic?.sourceLabel ?? (source.identity.recordId ? '证据引用快照' : '历史上下文快照') };
  });
  return { kind: 'contextSources', stage, directCount: direct.size,
    missingDirectCount: [...direct].filter(id => !sources.some(source => source.nodeId === id)).length, items };
}

export function CanvasContextSources({ owner, ...input }: ContextSourcesInput & { owner: string }) {
  if (!input.sources.length && !input.directSourceNodeIds.length) return null;
  const origins = input.sources.flatMap(source => {
    const node = input.nodes.find(item => item.id === source.nodeId);
    return node?.data.importSessionId ? [node] : [];
  });
  return <><CanvasResearchSurface owner={owner} value={canvasContextSourcesReading(input)} />
    {input.stage !== 'preview' && input.projectId ? origins.map(node => <button key={node.id} type="button"
      className="wb-toolbar-btn nodrag" data-session-copy-context-origin={node.id}
      onMouseDown={event => { if (input.draftId) event.preventDefault(); }} onClick={event => {
        event.stopPropagation();
        const sessionId = node.data.importSessionId;
        if (!sessionId || !input.projectId) return;
        const field = input.draftId ? event.currentTarget.closest('[data-canvas-draft-node]')?.querySelector<HTMLTextAreaElement>('[data-research-canvas-draft-input]') : null;
        beginSessionCopyVisit({ projectId: input.projectId, sessionId, turn: node.data.importTurn,
          ...(input.draftId && field ? { draftId: input.draftId, caret: { start: field.selectionStart, end: field.selectionEnd } } : {}) });
        const state = useWorkbench.getState();
        state.rememberReading({ sessions: { id: sessionId } });
        state.setRoute('sessions');
      }}>查看原会话 · 第 {node.data.importTurn ?? (node.data.importTurnIndex ?? 0) + 1} 轮</button>) : null}</>;
}
