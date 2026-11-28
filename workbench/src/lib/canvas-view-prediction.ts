import { createPredictionPolicy, type CanvasPrediction, type CanvasPredictionCondition } from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { canvasViewAdmissionMatches, canvasViewRequest, readDisplayControl, uniqueCanvasViewNode } from './canvas-composed-view.ts';
import { canonicalJson } from './evidence/audit.ts';
import type { ExecutionObservation } from './execution-observation.ts';
import type { WorkbenchGraph, WorkbenchNode } from './model.ts';
import { CONDITION_LABEL, type ResearchCondition } from './research.ts';
import { getDomainPredictionPolicy } from './domain-extensions.ts';

function activePredictionPolicy() {
  const descriptor = getDomainPredictionPolicy();
  if (!descriptor) return null;
  return {
    descriptor,
    policy: createPredictionPolicy({
      conditions: [...descriptor.conditions],
      readTools: [...descriptor.readTools],
      pairedTools: [...descriptor.pairedTools],
    }),
  };
}

type DisplayReceipt = ReturnType<typeof readDisplayControl>[number]['receipt'];
export type CanvasPredictionReceipt = DisplayReceipt & { prediction: CanvasPrediction; firstReadSeq: number | null };

export function readCanvasPredictions(log: string, execution: CanvasExecution, observation: ExecutionObservation): CanvasPredictionReceipt[] {
  const active = activePredictionPolicy();
  if (!active) return [];
  const { policy } = active;
  const toolName = 'publish_canvas_prediction';
  const paired = readDisplayControl(log, execution, observation, toolName, 'canvas-prediction.v1');
  if (!paired.length) return [];
  const conditions: readonly CanvasPredictionCondition[] = policy.conditions;
  const firstReads = new Map<CanvasPredictionCondition, number>();
  const turn = observation.turn!;
  for (const line of log.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event?.type !== 'tool/call' || !Number.isSafeInteger(event.seq) || event.seq <= execution.turnSeq!
        || (turn.endSeq !== undefined && event.seq >= turn.endSeq)) continue;
      let args = event.data?.arguments;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = undefined; } }
      for (const condition of conditions) {
        if (policy.canvasPredictionReadsCondition(event.data?.name, args, condition)
          && (!firstReads.has(condition) || event.seq < firstReads.get(condition)!)) firstReads.set(condition, event.seq);
      }
    } catch { /* An unreadable event supplies no read identity. */ }
  }
  const predictions: CanvasPredictionReceipt[] = [];
  for (const { receipt, input, result } of paired) {
    const prediction = policy.readCanvasPrediction(input);
    if (!prediction || canonicalJson(prediction) !== canonicalJson(result.prediction)) continue;
    const firstReadSeq = firstReads.get(prediction.target_condition) ?? null;
    // The publisher can attest only to reads known at its own dispatch.
    if (result.first_science_read_seq !== (firstReadSeq !== null && firstReadSeq < receipt.callSeq ? firstReadSeq : null)) continue;
    const previous = predictions.filter(item => item.prediction.prediction_id === prediction.prediction_id).at(-1);
    if (prediction.supersedes_call_id !== previous?.callId || (previous && (previous.resultSeq >= receipt.callSeq
      || previous.prediction.target_condition !== prediction.target_condition))) continue;
    predictions.push({ ...receipt, prediction, firstReadSeq });
  }
  return predictions;
}

export function savedCanvasPredictions(node: WorkbenchNode | undefined): CanvasPredictionReceipt[] {
  const active = activePredictionPolicy();
  if (!active) return [];
  const value = node?.data.canvasPublicPredictions;
  if (!Array.isArray(value)) return [];
  return value.filter((receipt): receipt is CanvasPredictionReceipt => receipt && active.policy.readCanvasPrediction(receipt.prediction)
    && ['nodeId', 'attemptId', 'sessionId', 'requestId', 'userMessageId', 'callId'].every(key => typeof receipt[key] === 'string' && receipt[key])
    && ['turn', 'turnSeq', 'callSeq', 'resultSeq'].every(key => Number.isSafeInteger(receipt[key]))
    && (receipt.firstReadSeq === null || Number.isSafeInteger(receipt.firstReadSeq))
    && receipt.turnSeq < receipt.callSeq && receipt.callSeq < receipt.resultSeq);
}

export function attachCanvasPredictions(graph: WorkbenchGraph, execution: CanvasExecution, receipts: CanvasPredictionReceipt[]): WorkbenchGraph {
  const anchor = uniqueCanvasViewNode(graph.nodes, execution.nodeId);
  if (!anchor || graph.source !== 'project' || graph.projectId !== execution.projectId || !receipts.length) return graph;
  const saved = savedCanvasPredictions(anchor);
  if (anchor.data.canvasPublicPredictions !== undefined && (!Array.isArray(anchor.data.canvasPublicPredictions)
    || saved.length !== anchor.data.canvasPublicPredictions.length)) return graph;
  const next = [...saved];
  for (const receipt of receipts) {
    if (!canvasViewAdmissionMatches(execution, receipt) || canvasViewRequest(graph.nodes, execution.projectId, receipt) !== anchor) continue;
    const index = next.findIndex(item => item.callId === receipt.callId);
    if (index !== -1) {
      const prior = next[index];
      if (prior.firstReadSeq === null && receipt.firstReadSeq !== null
        && canonicalJson({ ...prior, firstReadSeq: null }) === canonicalJson({ ...receipt, firstReadSeq: null })) next[index] = receipt;
      continue;
    }
    if (next.some(item => item.resultSeq >= receipt.resultSeq)) continue;
    next.push(receipt);
  }
  if (next.length === saved.length && next.every((item, index) => item === saved[index])) return graph;
  return { ...graph, nodes: graph.nodes.map(node => node === anchor
    ? { ...node, data: { ...node.data, canvasPublicPredictions: next } } : node) };
}

export function canvasPredictionLocation(receipt: CanvasPredictionReceipt): string {
  const condKey = String(receipt.prediction.target_condition);
  const condition = getDomainPredictionPolicy()?.conditionLabels?.[condKey]
    ?? CONDITION_LABEL[condKey as ResearchCondition]
    ?? condKey;
  const timing = receipt.firstReadSeq === null ? '本回合目标条件待核验'
    : receipt.resultSeq < receipt.firstReadSeq ? `先于本回合首次目标读取 ${receipt.firstReadSeq}` : `晚于本回合首次目标读取 ${receipt.firstReadSeq}`;
  return `公开预测 · ${condition}（${receipt.prediction.target_condition}） · 请求 ${receipt.requestId} · 第 ${receipt.turn} 回合 · 原生发表事件 ${receipt.resultSeq} · ${timing}`;
}
