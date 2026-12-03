import { decodeCanvasExecution, type CanvasExecution } from './canvas-execution-state.ts';

const JOURNAL_KEY = 'phytory.canvas-executions.v1';
const listeners = new Set<() => void>();
export function subscribeCanvasExecutionReceipts(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === JOURNAL_KEY || event.key === null) listener(); };
  globalThis.addEventListener?.('storage', onStorage);
  return () => { listeners.delete(listener); globalThis.removeEventListener?.('storage', onStorage); };
}

/** Receipt identity only. Free-text errors/reasons can contain prompts or secrets. */
function receipt(execution: CanvasExecution): CanvasExecution {
  const { version, projectId, nodeId, attemptId, startedAt, delivery, observation,
    sessionId, requestId, userMessageId, turn, turnSeq, endSeq, task, questionReply, questionReplies, associationIntent } = execution;
  const sanitizedReplies = Array.isArray(questionReplies) && questionReplies.length > 0
    ? questionReplies.map(item => ({ ...item, answers: [], error: undefined }))
    : undefined;
  return { version, projectId, nodeId, attemptId, startedAt, delivery, observation,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(userMessageId === undefined ? {} : { userMessageId }),
    ...(turn === undefined ? {} : { turn }),
    ...(turnSeq === undefined ? {} : { turnSeq }),
    ...(endSeq === undefined ? {} : { endSeq }),
    ...(task ? { task: { taskId: task.taskId, maxCalls: task.maxCalls, deadlineMs: task.deadlineMs,
      ...(task.protocol ? { protocol: task.protocol } : {}), ...(task.datasetVersion ? { datasetVersion: task.datasetVersion } : {}),
      ...(task.compareExplanations === undefined ? {} : { compareExplanations: task.compareExplanations }) } } : {}),
    ...(associationIntent ? { associationIntent: { version: associationIntent.version,
      projectName: associationIntent.projectName, state: associationIntent.state } } : {}),
    ...(questionReply ? { questionReply: { ...questionReply, answers: [], error: undefined } } : {}),
    ...(sanitizedReplies ? { questionReplies: sanitizedReplies } : {}) };
}

/** In-flight delivery decodes as unknown; reading this index never resubmits. */
export function listCanvasExecutions(): CanvasExecution[] {
  const raw = globalThis.localStorage.getItem(JOURNAL_KEY);
  if (raw === null) return [];
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) throw new Error('本地执行回执索引无法读取');
  return entries.map(entry => {
    const decoded = decodeCanvasExecution(entry);
    if (decoded === undefined) throw new Error('本地执行回执索引包含无效记录');
    return receipt(decoded);
  });
}

/** Synchronous durable boundary: storage errors must stop prompt admission. */
export function journalCanvasExecution(execution: CanvasExecution): void {
  if (decodeCanvasExecution(execution) === undefined) throw new Error('执行回执无效');
  const entries = listCanvasExecutions();
  const index = entries.findIndex(entry => entry.projectId === execution.projectId
    && entry.nodeId === execution.nodeId && entry.attemptId === execution.attemptId);
  if (index < 0) entries.push(receipt(execution));
  else entries[index] = receipt(execution);
  globalThis.localStorage.setItem(JOURNAL_KEY, JSON.stringify(entries));
  for (const listener of listeners) { try { listener(); } catch { /* readers own their errors */ } }
}

/** The journal survives deletion of the original local project or request. */
export async function persistCanvasExecution(execution: CanvasExecution): Promise<boolean> {
  const owned = { ...receipt(execution),
    ...(execution.questionReply ? { questionReply: execution.questionReply } : {}),
    ...(Array.isArray(execution.questionReplies) && execution.questionReplies.length > 0
      ? { questionReplies: execution.questionReplies }
      : {}),
    ...(execution.taskStatus ? { taskStatus: execution.taskStatus } : {}),
    ...(execution.error === undefined ? {} : { error: execution.error }),
    ...(execution.endReason === undefined ? {} : { endReason: execution.endReason }) };
  journalCanvasExecution(owned);
  const { updateCanvasProject } = await import('../store.ts');
  return updateCanvasProject(owned.projectId, graph => {
    const anchor = graph.nodes.find(node => node.id === owned.nodeId);
    if (!anchor || anchor.data.archived) return null;
    if (owned.task) {
      const draft = anchor.data.questionDraft;
      const prior = anchor.data.canvasExecution;
      if (!draft || draft.projectId !== owned.projectId || draft.requestId !== anchor.id
        || (prior && prior.attemptId !== owned.attemptId)
        || ((owned.sessionId || owned.requestId) && !prior)) {
        return null;
      }
    }
    return { ...graph, nodes: graph.nodes.map(node => {
      if (node.id !== owned.nodeId) return node;
      const previous = node.data.canvasExecution?.questionReply;
      const previousReplies = node.data.canvasExecution?.questionReplies ?? (previous ? [previous] : []);
      const reply = owned.questionReply;
      const incomingReplies = owned.questionReplies ?? (reply ? [reply] : []);
      const restoredReplies = incomingReplies.map(item => {
        if (item.answers.length > 0) return item;
        const match = previousReplies.find(prev => prev.key === item.key
          && prev.sessionId === item.sessionId && prev.requestId === item.requestId && prev.callId === item.callId);
        return match ? { ...item, answers: match.answers } : item;
      });
      // The identity journal intentionally omits reply text. Recovering an
      // off-screen project must never erase its durable answer batch.
      const completeReply = reply && reply.answers.length === 0 && previous?.key === reply.key
        && previous.sessionId === reply.sessionId && previous.requestId === reply.requestId
        ? { ...reply, answers: previous.answers }
        : reply;
      const complete = {
        ...owned,
        ...(completeReply ? { questionReply: completeReply } : {}),
        ...(restoredReplies.length > 0 ? { questionReplies: restoredReplies } : {}),
      };
      return { ...node, data: { ...node.data, canvasExecution: complete } };
    }) };
  });
}
