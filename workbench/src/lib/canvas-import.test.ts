import assert from 'node:assert/strict';
import test from 'node:test';
import { useWorkbench } from '../store.ts';
import { attachCanvasAnswer } from './canvas-answer.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { ExecutionObservation } from './execution-observation.ts';

const initial = useWorkbench.getState();
const execution: CanvasExecution = { version: 1, projectId: 'p', nodeId: 'request', attemptId: 'attempt',
  startedAt: '2026-11-01T00:00:00Z', delivery: 'accepted', observation: 'completed', sessionId: 's', requestId: 'rpc', userMessageId: 'u' };
function setup(failed: boolean) {
  const draft = prepareCanvasDraft({ projectId: 'p', requestId: 'request', intent: 'root', sourceNodeIds: [],
    nodes: [], edges: [], now: execution.startedAt, composition: { mode: 'entity', src: { type: 'gene', id: 'g' },
      condition: 'ln', direction: 'both', datasetVersion: 'fixture-ds' } });
  const decoded = decodeGraph({ nodes: [{ id: 'request', data: { question: draft.question, questionDraft: draft, canvasExecution: execution } }], edges: [] })!;
  const graph: WorkbenchGraph = { source: 'project', projectId: 'p', nodes: decoded.nodes, edges: [] };
  const observation: ExecutionObservation = { sessionId: 's', status: 'completed', userMessageId: 'u', approvals: [],
    turn: { index: 0, turn: 1, question: draft.question, response: 'Raw response', requestId: 'rpc', userMessageId: 'u', itemIds: ['u'],
      tools: failed ? [{ name: 'submit_answer', call: '{}', result: '{"ok":false,"errors":[{"code":"GROUNDING","message":"unvalidated"}]}' }] : [] } };
  useWorkbench.setState({ ...initial, ...graph, ready: true });
  return { graph, observation };
}

for (const failed of [false, true]) for (const order of ['import-first', 'observer-first']) {
  test(`${order}: ${failed ? 'failed validation' : 'raw text'} keeps one exact answer across reload and reordered reads`, () => {
    const { graph, observation } = setup(failed);
    if (order === 'observer-first') useWorkbench.setState(attachCanvasAnswer(graph, execution, observation)!);
    useWorkbench.getState().importSessionTurns('s', [observation.turn!]);
    if (order === 'import-first') {
      const imported = useWorkbench.getState();
      const saved = encodeGraph(imported, decodeGraph({ nodes: [], edges: [] })!);
      const restored = decodeGraph(saved)!;
      useWorkbench.setState({ nodes: restored.nodes, edges: restored.edges });
    }
    const current = useWorkbench.getState();
    const attached = attachCanvasAnswer({ ...graph, nodes: current.nodes, edges: current.edges }, execution, observation)!;
    assert.ok(attached);
    assert.equal(attached.nodes.length, 2, 'one request and one answer, regardless of arrival order');
    const id = attached.nodes[0].data.answeredByNodeId;
    const answer = attached.nodes.find(node => node.id === id)!;
    assert.equal(answer.data.record, null);
    assert.equal(answer.data.validationRecord?.state, failed ? 'failed' : undefined);
    const saved = encodeGraph(attached, decodeGraph({ nodes: [], edges: [] })!);
    const restored = decodeGraph(saved)!;
    useWorkbench.setState({ ...graph, nodes: restored.nodes, edges: restored.edges });
    useWorkbench.getState().importSessionTurns('s', [{ ...observation.turn!, index: 7 }]);
    assert.equal(useWorkbench.getState().nodes.length, 2);
    assert.equal(useWorkbench.getState().nodes.find(node => node.id === id)!.data.record, null);
    // Same index and question but another admission must never overwrite the answer.
    useWorkbench.getState().importSessionTurns('s', [{ ...observation.turn!, requestId: 'rpc-other', userMessageId: 'u-other', itemIds: ['u-other'], response: 'Different answer' }]);
    assert.equal(useWorkbench.getState().nodes.length, 3);
    assert.equal(useWorkbench.getState().nodes.find(node => node.id === id)!.data.response, 'Raw response');
  });
}
