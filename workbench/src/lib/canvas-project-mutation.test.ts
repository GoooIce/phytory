import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, type WorkbenchGraph } from './model.ts';
import { encodeProjectMutation } from './graph-storage.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';

test('an execution receipt patch preserves other receipts and unknown saved content byte-for-byte in value', () => {
  const pending: CanvasExecution = { version: 1, projectId: 'owner', nodeId: 'question', attemptId: 'attempt',
    startedAt: '2026-11-01T00:00:00Z', delivery: 'submitting', observation: 'unobserved' };
  const raw = { version: 8, unknownEnvelope: { eventLog: [7, 8] }, state: { futureState: 'retain',
    nodes: [
      { id: 'question', type: 'thought', position: { x: 10, y: 20 }, selected: true,
        futureNode: 'retain', data: { question: 'Keep question', canvasExecution: pending, scientificPayload: { unknown: 17 } } },
      { id: 'unrelated', type: 'thought', position: { x: 50, y: 60 }, data: { question: 'Other question',
        canvasExecution: { ...pending, nodeId: 'unrelated', attemptId: 'other-attempt' } } },
    ], edges: [{ id: 'edge', source: 'question', target: 'unrelated', futureEdge: [1], data: { futureData: true } }],
  } };
  const decoded = decodeGraph(raw)!;
  const accepted: CanvasExecution = { ...pending, delivery: 'accepted', sessionId: 'session', requestId: 'request', userMessageId: 'message' };
  const graph: WorkbenchGraph = { source: 'project', projectId: 'owner', nodes: decoded.nodes.map(node => node.id === 'question'
    ? { ...node, data: { ...node.data, canvasExecution: accepted } } : node), edges: decoded.edges };
  const expected = structuredClone(raw);
  expected.state.nodes[0]!.data.canvasExecution = accepted;
  assert.deepEqual(encodeProjectMutation(graph, decoded), expected);
});
