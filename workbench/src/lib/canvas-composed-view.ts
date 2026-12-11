import { readCanvasViewDeclaration, type CanvasViewDeclaration } from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import type {
  CanvasReplayContext,
  FocusedEntityRef,
  ReportFilterValue,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { ExecutionObservation } from './structured-research/index.ts';
import { canonicalJson } from './evidence/audit.ts';
import { decodeGraph, type WorkbenchGraph, type WorkbenchNode } from './model.ts';

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
function parse(value: unknown): unknown {
  try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; }
}

interface ViewAdmission {
  nodeId: string;
  attemptId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
  turn: number;
  turnSeq: number;
}
interface DisplayControlReceipt extends ViewAdmission {
  callId: string;
  callSeq: number;
  resultSeq: number;
}
export interface CanvasViewReceipt extends DisplayControlReceipt {
  declaration: CanvasViewDeclaration;
}
export interface SessionReportHandoffProvenance {
  kind: 'workspace-report-stage';
  reportId: string;
  reportKind: string;
  reportSource: string;
  workspaceId?: string;
  packId?: string;
  sessionId?: string;
  fingerprint?: string;
  dedupeKey: string;
  activeFilters?: Record<string, unknown>;
  sourcePath?: string;
  presetPath?: string;
  endpoint?: string;
  sentAt: string;
  /** ADR-0020: validated immutable stage exploration snapshot for one-click View Replay. */
  replayContext?: CanvasReplayContext;
  stageViewId?: string;
  analysisIndexFingerprint?: string;
  excludeSemanticMissing?: boolean;
  sharedFilters?: Record<string, ReportFilterValue | null>;
  focusedEntity?: FocusedEntityRef | null;
}

export interface SavedCanvasView {
  version: 1;
  mode?: 'static' | 'live';
  projectId: string;
  ownerNodeId: string;
  viewId: string;
  declarations: CanvasViewReceipt[];
  humanOrder?: string[];
  hidden?: boolean;
  comparisons?: unknown;
  sourceSessionId?: string;
  handoffProvenance?: SessionReportHandoffProvenance;
}

function admission(execution: CanvasExecution): ViewAdmission | null {
  const { nodeId, attemptId, sessionId, requestId, userMessageId, turn, turnSeq } = execution;
  if (execution.delivery !== 'accepted' || execution.observation === 'ambiguous' || !sessionId || !requestId || !userMessageId
    || turn === undefined || turnSeq === undefined || !Number.isSafeInteger(turn) || turn < 1
    || !Number.isSafeInteger(turnSeq) || turnSeq < 0) return null;
  return { nodeId, attemptId, sessionId, requestId, userMessageId, turn, turnSeq };
}
const matches = (receipt: ViewAdmission, run: ViewAdmission) => receipt.nodeId === run.nodeId && receipt.attemptId === run.attemptId
  && receipt.sessionId === run.sessionId && receipt.requestId === run.requestId && receipt.userMessageId === run.userMessageId
  && receipt.turn === run.turn && receipt.turnSeq === run.turnSeq;

/** Admit a declaration only when the native acknowledgement agrees with the
 * call, result, and admitted user turn in the durable session log. */
export function readCanvasViewReceipts(log: string, execution: CanvasExecution, observation: ExecutionObservation): CanvasViewReceipt[] {
  return readDisplayControl(log, execution, observation, 'declare_canvas_view', 'canvas-view.v1').flatMap(({ receipt, input, result }) => {
    const declaration = readCanvasViewDeclaration(input);
    return declaration && canonicalJson(result.declaration) === canonicalJson(declaration) ? [{ ...receipt, declaration }] : [];
  });
}

export function readDisplayControl(log: string, execution: CanvasExecution, observation: ExecutionObservation, toolName: string, protocol: string) {
  const run = admission(execution), turn = observation.turn;
  if (!run || !turn || observation.sessionId !== run.sessionId || turn.requestId !== run.requestId
    || turn.userMessageId !== run.userMessageId || turn.turn !== run.turn || turn.startSeq !== run.turnSeq
    || !turn.tools.some(tool => tool.name === toolName)) return [];
  const ids = new Set(turn.tools.filter(tool => tool.name === toolName && tool.callId).map(tool => tool.callId));
  const relevant = new Map<string, { call?: { seq: number; data: Record<string, unknown> };
    result?: { seq: number; data: Record<string, unknown>; turn?: unknown; step?: unknown; sources?: unknown }; conflict?: boolean }>();
  for (const line of log.split('\n')) {
    const event = object(parse(line)), data = object(event?.data), seq = event?.seq;
    if (!event || !data || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= run.turnSeq
      || (turn.endSeq !== undefined && seq >= turn.endSeq)) continue;
    const message = object(data.message), source = object(message?.source);
    const isCall = event.type === 'tool/call', isResult = event.type === 'tool/result';
    const id = isCall ? data.callId : isResult
      ? [source?.callId, message?.toolCallId].find(candidate => text(candidate) && ids.has(candidate)) : undefined;
    if (!text(id) || !ids.has(id)) continue;
    const pair = relevant.get(id) ?? {};
    relevant.set(id, pair);
    if (data.turn !== undefined && data.turn !== run.turn) pair.conflict = true;
    if (isCall) {
      if (pair.call || data.name !== toolName) pair.conflict = true;
      pair.call = { seq, data };
    } else if (isResult && message) {
      if (pair.result || source?.kind !== 'tool' || source.callId !== id
        || (message.toolCallId !== undefined && message.toolCallId !== id)
        || (message.role !== undefined && message.role !== 'tool') || message.isError === true || data.error) pair.conflict = true;
      pair.result = { seq, data: message, turn: data.turn, step: data.step, sources: event.sourceEventSeqs };
    }
  }
  const output: { receipt: DisplayControlReceipt; input: unknown; result: Record<string, unknown> }[] = [];
  for (const [id, { call, result, conflict }] of relevant) {
    if (conflict || !call || !result || call.seq >= result.seq) continue;
    if (result.step !== undefined && call.data.step !== undefined && result.step !== call.data.step) continue;
    if (result.sources !== undefined && (!Array.isArray(result.sources) || result.sources.length !== 1 || result.sources[0] !== call.seq)) continue;
    const body = result.data.content;
    const content = Array.isArray(body) && body.length === 1 && object(body[0])?.type === 'text' ? object(body[0])?.text : body;
    const receipt = object(parse(content));
    if (receipt?.ok !== true || receipt.protocol !== protocol || receipt.call_id !== id
      || receipt.call_seq !== call.seq || receipt.session_id !== run.sessionId || receipt.request_id !== run.requestId
      || receipt.user_message_id !== run.userMessageId || receipt.turn !== run.turn || receipt.turn_seq !== run.turnSeq) continue;
    output.push({ receipt: { ...run, callId: id, callSeq: call.seq, resultSeq: result.seq },
      input: parse(call.data.arguments), result: receipt });
  }
  return output.sort((a, b) => a.receipt.callSeq - b.receipt.callSeq);
}

export const canvasViewNodeId = (requestNodeId: string, viewId: string) =>
  `canvas-research-view:${encodeURIComponent(requestNodeId)}:${encodeURIComponent(viewId)}`;

export function savedCanvasView(value: unknown): SavedCanvasView | null {
  const view = object(value);
  if (view?.version !== 1 || !text(view.projectId) || !text(view.ownerNodeId) || !text(view.viewId)
    || !Array.isArray(view.declarations) || (view.mode !== undefined && view.mode !== 'static' && view.mode !== 'live')
    || (view.hidden !== undefined && typeof view.hidden !== 'boolean')
    || (view.humanOrder !== undefined && (!Array.isArray(view.humanOrder) || view.humanOrder.some(id => !text(id))
      || new Set(view.humanOrder).size !== view.humanOrder.length))) return null;
  if (view.declarations.length === 0 && view.mode !== 'static') return null;
  for (const entry of view.declarations) {
    const receipt = object(entry), declaration = readCanvasViewDeclaration(receipt?.declaration);
    if (!receipt || !declaration || declaration.view_id !== view.viewId
      || !['nodeId', 'attemptId', 'sessionId', 'requestId', 'userMessageId', 'callId'].every(key => text(receipt[key]))
      || !['turn', 'turnSeq', 'callSeq', 'resultSeq'].every(key => Number.isSafeInteger(receipt[key]))) return null;
  }
  return view as unknown as SavedCanvasView;
}

export function uniqueCanvasViewNode(nodes: readonly WorkbenchNode[], id: string): WorkbenchNode | undefined {
  const matches = nodes.filter(node => node.id === id);
  return matches.length === 1 && !matches[0].data.archived ? matches[0] : undefined;
}

export function canvasViewAdmissionMatches(execution: CanvasExecution, receipt: ViewAdmission): boolean {
  const binding = admission(execution);
  return binding !== null && matches(receipt, binding);
}

export function canvasViewRequest(nodes: readonly WorkbenchNode[], projectId: string, receipt: ViewAdmission): WorkbenchNode | null {
  const request = uniqueCanvasViewNode(nodes, receipt.nodeId);
  const run = request?.data.canvasExecution, draft = request?.data.questionDraft;
  if (!request || !run || !draft || run.projectId !== projectId || draft.projectId !== projectId || draft.requestId !== request.id) return null;
  return canvasViewAdmissionMatches(run, receipt) ? request : null;
}

/** Append only to the original project's view. The request retains deletion
 * identity so another read of the native log cannot recreate a deleted card. */
export function attachCanvasViews(graph: WorkbenchGraph, execution: CanvasExecution, receipts: CanvasViewReceipt[]): WorkbenchGraph {
  const run = admission(execution);
  if (!run || graph.source !== 'project' || graph.projectId !== execution.projectId || !receipts.length) return graph;
  const anchor = uniqueCanvasViewNode(graph.nodes, execution.nodeId);
  const known = anchor?.data.canvasResearchViewIds;
  if (!anchor || (known !== undefined && (!Array.isArray(known) || known.some(id => !text(id))))) return graph;
  const ids = new Set<string>(known as string[] | undefined);
  const nodes = [...graph.nodes];
  let changed = false;
  for (const receipt of receipts) {
    if (!matches(receipt, run) || canvasViewRequest(graph.nodes, execution.projectId, receipt) !== anchor) continue;
    const id = canvasViewNodeId(anchor.id, receipt.declaration.view_id);
    const candidates = nodes.filter(node => node.id === id);
    if (candidates.length > 1) continue;
    const existing = candidates[0], current = savedCanvasView(existing?.data.canvasResearchView);
    if (existing && (!current || current.projectId !== graph.projectId || current.ownerNodeId !== anchor.id
      || current.viewId !== receipt.declaration.view_id || !ids.has(id)
      || current.declarations.some(item => !matches(item, run) || item.callId === receipt.callId || item.callSeq >= receipt.callSeq))) continue;
    if (!existing && ids.has(id)) continue;
    const view: SavedCanvasView = { ...current, version: 1, projectId: execution.projectId, ownerNodeId: anchor.id,
      viewId: receipt.declaration.view_id, declarations: [...(current?.declarations ?? []), receipt] };
    if (existing) {
      nodes[nodes.indexOf(existing)] = { ...existing, data: { ...existing.data, canvasResearchView: view } };
    } else {
      const place = { x: anchor.position.x + (anchor.width ?? 520) + 72, y: anchor.position.y + 480 * ids.size };
      const created = decodeGraph({ nodes: [{ id, position: place,
        data: { kind: 'note', summary: '组合视图', isBranch: true, createdAt: execution.startedAt } }] })!.nodes[0];
      created.data.canvasResearchView = view;
      nodes.push(created);
      ids.add(id);
    }
    changed = true;
  }
  if (!changed) return graph;
  nodes[nodes.indexOf(anchor)] = { ...anchor, data: { ...anchor.data, canvasResearchViewIds: [...ids] } };
  return { ...graph, nodes };
}

export function canvasViewOrder(view: SavedCanvasView, receipt = view.declarations.at(-1)!) {
  const components = receipt.declaration.components;
  if (!view.humanOrder || receipt.callId !== view.declarations.at(-1)?.callId) return components;
  const byId = new Map(components.map(item => [item.id, item]));
  const arranged = view.humanOrder.flatMap(id => {
    const item = byId.get(id);
    if (!item) return [];
    byId.delete(id);
    return [item];
  });
  return [...arranged, ...byId.values()];
}

/** A reorder is bound to the declaration and human order actually read.
 * Hiding survives append-only updates of that very view and native attempt. */
export function canvasViewEditMatches(current: SavedCanvasView, expected: SavedCanvasView, reorder: boolean) {
  if (canonicalJson([current.projectId, current.ownerNodeId, current.viewId, current.declarations[0]])
    !== canonicalJson([expected.projectId, expected.ownerNodeId, expected.viewId, expected.declarations[0]])) return false;
  return !reorder || canonicalJson([current.declarations.at(-1), current.humanOrder])
    === canonicalJson([expected.declarations.at(-1), expected.humanOrder]);
}

/** Recheck the captured binding inside the durable write transaction. */
export function editCanvasView(graph: WorkbenchGraph, nodeId: string,
  change: { order?: string[]; hidden?: boolean }, expected?: SavedCanvasView): WorkbenchGraph | null {
  const node = uniqueCanvasViewNode(graph.nodes, nodeId);
  const view = savedCanvasView(node?.data.canvasResearchView);
  if (!node || !view || view.projectId !== graph.projectId || graph.source !== 'project'
    || nodeId !== canvasViewNodeId(view.ownerNodeId, view.viewId)
    || expected && !canvasViewEditMatches(view, expected, Boolean(change.order))) return null;
  const components = canvasViewOrder(view);
  if (change.order && (new Set(change.order).size !== components.length || change.order.length !== components.length
    || components.some(item => !change.order!.includes(item.id)))) return null;
  const next = { ...view, ...(change.order && { humanOrder: change.order }),
    ...(change.hidden !== undefined && { hidden: change.hidden }) };
  if (canonicalJson(next) === canonicalJson(view)) return null;
  const nodes = graph.nodes.map(item => item === node ? { ...item, data: { ...item.data, canvasResearchView: next } } : item);
  return { ...graph, nodes };
}
