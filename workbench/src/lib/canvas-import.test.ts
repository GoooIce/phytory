import assert from 'node:assert/strict';
import test from 'node:test';
import { useWorkbench } from '../store.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { dispatchCanvasRequest, refreshCanvasExecution } from './canvas-turn/index.ts';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import { parseSessionJsonl } from './session-turns.ts';
import { createInMemoryTurnLifecycleEnv } from './thought-turn-test-adapters.ts';

const initial = useWorkbench.getState();
const startedAt = '2026-11-01T00:00:00Z';

function buildSessionLog(sessionId: string, requestId: string, userMessageId: string, failed: boolean): string {
  const events: Array<Record<string, unknown>> = [
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: userMessageId, source: { kind: 'user', rpcId: requestId }, content: 'Q' } },
    { type: 'assistant/message', seq: 4, data: { message: { id: 'a1', content: 'Raw response' } } },
  ];
  if (failed) {
    events.push(
      { type: 'tool/call', seq: 5, data: { callId: 'c1', name: 'submit_answer', arguments: {} } },
      {
        type: 'tool/result',
        seq: 6,
        data: {
          message: {
            source: { kind: 'tool', callId: 'c1' },
            content: JSON.stringify({ ok: false, errors: [{ code: 'GROUNDING', message: 'unvalidated' }] }),
          },
        },
      },
    );
  }
  events.push({ type: 'turn/end', seq: 7, data: { turn: 1, reason: { kind: 'completed' } } });
  return events.map(event => JSON.stringify(event)).join('\n');
}

for (const failed of [false, true]) for (const order of ['import-first', 'observer-first']) {
  test(`${order}: ${failed ? 'failed validation' : 'raw text'} keeps one exact answer across reload and reordered reads`, async () => {
    const projectId = `p-import-${order}-${failed ? 'fail' : 'raw'}`;
    const sessionId = `s-${order}-${failed ? 'fail' : 'raw'}`;
    const requestId = `rpc-${order}-${failed ? 'fail' : 'raw'}`;
    const userMessageId = `u-${order}-${failed ? 'fail' : 'raw'}`;
    const log = buildSessionLog(sessionId, requestId, userMessageId, failed);
    const parsedTurn = parseSessionJsonl(log).turns[0]!;

    const draft = prepareCanvasDraft({
      projectId,
      requestId: 'request',
      intent: 'root',
      sourceNodeIds: [],
      nodes: [],
      edges: [],
      now: startedAt,
      composition: { mode: 'entity', src: { type: 'gene', id: 'g' }, condition: 'ln', direction: 'both', datasetVersion: 'fixture-ds' },
    });
    const decoded = decodeGraph({ nodes: [{ id: 'request', data: { question: draft.question, questionDraft: draft } }], edges: [] })!;
    const baseGraph: WorkbenchGraph = { source: 'project', projectId, nodes: decoded.nodes, edges: [] };

    const env = createInMemoryTurnLifecycleEnv({
      host: {
        onCreateSession: async () => sessionId,
        resolveRpcId: () => requestId,
        sessionLogs: { [sessionId]: order === 'observer-first' ? log : '' },
      },
      graph: { projectId, nodes: baseGraph.nodes, edges: baseGraph.edges },
    });

    await dispatchCanvasRequest('request', draft.contextText, draft, undefined, { ports: env.ports });
    if (order === 'observer-first') {
      await refreshCanvasExecution(projectId, 'request');
      const projected = env.graph.getProjectGraph(projectId)!;
      useWorkbench.setState({ ...initial, ...projected, ready: true });
      useWorkbench.getState().importSessionTurns(sessionId, [parsedTurn]);
      env.graph.setProjectGraph(projectId, {
        source: 'project',
        projectId,
        nodes: useWorkbench.getState().nodes,
        edges: useWorkbench.getState().edges,
      });
    } else {
      const current = env.graph.getProjectGraph(projectId)!;
      useWorkbench.setState({ ...initial, ...current, ready: true });
      useWorkbench.getState().importSessionTurns(sessionId, [parsedTurn]);
      const imported = useWorkbench.getState();
      const saved = encodeGraph(imported, decodeGraph({ nodes: [], edges: [] })!);
      const restored = decodeGraph(saved)!;
      env.graph.setProjectGraph(projectId, {
        source: 'project',
        projectId,
        nodes: restored.nodes,
        edges: restored.edges,
      });
      env.host.setSessionLog(sessionId, log);
    }

    await refreshCanvasExecution(projectId, 'request');
    const attached = env.graph.getProjectGraph(projectId)!;
    assert.equal(attached.nodes.length, 2, 'one request and one answer, regardless of arrival order');
    const id = attached.nodes.find(node => node.id === 'request')!.data.answeredByNodeId;
    assert.ok(id);
    const answer = attached.nodes.find(node => node.id === id)!;
    assert.equal(answer.data.record, null);
    assert.equal(answer.data.validationRecord?.state, failed ? 'failed' : undefined);

    const saved = encodeGraph(attached, decodeGraph({ nodes: [], edges: [] })!);
    const restored = decodeGraph(saved)!;
    useWorkbench.setState({ ...initial, ...baseGraph, nodes: restored.nodes, edges: restored.edges, ready: true });
    useWorkbench.getState().importSessionTurns(sessionId, [{ ...parsedTurn, index: 7 }]);
    assert.equal(useWorkbench.getState().nodes.length, 2);
    assert.equal(useWorkbench.getState().nodes.find(node => node.id === id)!.data.record, null);
    // Same index and question but another admission must never overwrite the answer.
    useWorkbench.getState().importSessionTurns(sessionId, [{
      ...parsedTurn,
      requestId: 'rpc-other',
      userMessageId: 'u-other',
      itemIds: ['u-other'],
      response: 'Different answer',
    }]);
    assert.equal(useWorkbench.getState().nodes.length, 3);
    assert.equal(useWorkbench.getState().nodes.find(node => node.id === id)!.data.response, 'Raw response');
  });
}
