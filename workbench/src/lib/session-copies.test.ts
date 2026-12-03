import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionCopyCoordinator } from './session-copies.ts';
import { decodeGraph, type WorkbenchGraph } from './model.ts';
import type { SessionTurn } from './session-turns.ts';

const turn = (index: number): SessionTurn => ({ index, turn: index + 1, question: `问题${index + 1}`, response: `回答${index + 1}`, itemIds: [], tools: [], requestId: `r${index}`, userMessageId: `u${index}` });
const graph = (id: string): WorkbenchGraph => ({ source: 'project', projectId: id, nodes: decodeGraph({ nodes: [], edges: [] })!.nodes, edges: [] });

test('一会话读取一次，两个画布各复制一份；停用后延迟读取不能写入', async () => {
  const projects = new Map([['a', graph('a')], ['b', graph('b')]]);
  const enabled = new Set(['a', 'b']);
  let resolve!: (turns: SessionTurn[]) => void;
  let reads = 0;
  const coordinator = createSessionCopyCoordinator({
    targets: () => [...enabled].map(projectId => ({ projectId, sessionId: 's' })),
    read: async () => { reads++; return new Promise<SessionTurn[]>(done => { resolve = done; }); },
    write: async (projectId, transform) => { const current = projects.get(projectId)!; const next = transform(current); if (next) projects.set(projectId, next); },
  });
  const pending = coordinator.refresh();
  const concurrent = coordinator.refresh();
  enabled.delete('a');
  resolve([turn(0)]);
  await Promise.all([pending, concurrent]);
  assert.equal(reads, 1);
  assert.equal(projects.get('a')!.nodes.length, 0);
  assert.equal(projects.get('b')!.nodes.length, 1);
});

test('移除副本保留分支上下文并可撤销，自动复制不会复活，手动加入可恢复', async () => {
  const { useWorkbench } = await import('../store.ts');
  const { removeSessionCopyTurn } = await import('./session-copy-runtime.ts');
  const { copySessionTurns } = await import('./session-copies.ts');
  const initial = useWorkbench.getState();
  const copied = copySessionTurns(graph('a'), 's', [turn(1)])!;
  const source = copied.nodes[0];
  const branch = decodeGraph({ nodes: [{ id: 'branch', data: { question: '追问' } }] })!.nodes[0];
  useWorkbench.setState({ ...initial, ...copied, ready: true, readOnly: false,
    nodes: [source, branch], edges: [{ id: 'edge', source: source.id, target: branch.id, data: {} }] });
  removeSessionCopyTurn(source.id);
  let state = useWorkbench.getState();
  assert.equal(state.nodes.find(node => node.id === source.id)?.data.sessionCopyRemoved, true);
  assert.equal(state.edges.length, 1);
  assert.equal(copySessionTurns({ ...copied, nodes: state.nodes, edges: state.edges }, 's', [turn(1)]), null);
  state.undo();
  state = useWorkbench.getState();
  assert.notEqual(state.nodes.find(node => node.id === source.id)?.data.sessionCopyRemoved, true);
  assert.equal(state.edges.length, 1);
  state.redo();
  state = useWorkbench.getState();
  const restored = copySessionTurns({ ...copied, nodes: state.nodes, edges: state.edges }, 's', [turn(1)], { restore: true });
  assert.notEqual(restored!.nodes.find(node => node.id === source.id)?.data.sessionCopyRemoved, true);
});

test('停用后重新开启不会接收旧一代的延迟日志', async () => {
  let generation = '1';
  let resolve!: (turns: SessionTurn[]) => void;
  let current = graph('a');
  const coordinator = createSessionCopyCoordinator({
    targets: () => [{ projectId: 'a', sessionId: 's', generation }],
    read: () => new Promise<SessionTurn[]>(done => { resolve = done; }),
    write: async (_id, transform) => { current = transform(current) ?? current; },
  });
  const pending = coordinator.refresh();
  generation = '2';
  resolve([turn(0)]);
  await pending;
  assert.equal(current.nodes.length, 0);
});

test('自动复制设置按画布和会话分别保存，默认关闭', async () => {
  const { readSessionCopyTargets, setSessionCopyTarget } = await import('./session-copies.ts');
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  assert.deepEqual(readSessionCopyTargets(storage), []);
  setSessionCopyTarget(storage, 'a', 's', true);
  setSessionCopyTarget(storage, 'b', 's', true);
  setSessionCopyTarget(storage, 'a', 's', false);
  assert.deepEqual(readSessionCopyTargets(storage).map(({ projectId, sessionId }) => [projectId, sessionId]), [['b', 's']]);
});

test('移除标记经过画布保存和重新打开仍有效', async () => {
  const { encodeGraph } = await import('./model.ts');
  const { copySessionTurns } = await import('./session-copies.ts');
  const original = decodeGraph({ nodes: [], edges: [] })!;
  const copied = copySessionTurns(graph('a'), 's', [turn(1)])!;
  copied.nodes[0].data.sessionCopyRemoved = true;
  const reopened = decodeGraph(encodeGraph(copied, original))!;
  assert.equal(reopened.nodes[0].data.sessionCopyRemoved, true);
  assert.equal(copySessionTurns({ ...copied, nodes: reopened.nodes }, 's', [turn(1)]), null);
});

test('自动复制只加入开启之后的回合，未选的旧回合不补入', async () => {
  let current = graph('a');
  const coordinator = createSessionCopyCoordinator({
    targets: () => [{ projectId: 'a', sessionId: 's', afterIndex: 2 }],
    read: async () => [turn(0), turn(1), turn(2), turn(3)],
    write: async (_id, transform) => { current = transform(current) ?? current; },
  });
  await coordinator.refresh();
  assert.deepEqual(current.nodes.map(node => node.data.importTurnIndex), [3]);
});

test('只复制第三轮时，追问上下文不携带原会话其他轮次', async () => {
  const { copySessionTurns } = await import('./session-copies.ts');
  const { compileExecutionContext } = await import('./execution-context.ts');
  const copied = copySessionTurns(graph('a'), 's', [turn(2)])!;
  const context = compileExecutionContext({ nodes: copied.nodes, edges: copied.edges, projectId: 'a', requestId: 'next',
    question: '继续说明', intent: 'branch', sourceNodeIds: [copied.nodes[0].id] });
  assert.match(context.text, /问题3/);
  assert.match(context.text, /回答3/);
  assert.doesNotMatch(context.text, /问题1|问题2|回答1|回答2/);
});

test('同一来源消息对应不同请求身份时拒绝覆盖已有回合', async () => {
  const { copySessionTurns } = await import('./session-copies.ts');
  const copied = copySessionTurns(graph('a'), 's', [turn(0)])!;
  assert.throws(() => copySessionTurns(copied, 's', [{ ...turn(0), requestId: 'different-request' }]), /身份/);
});

test('无序列号的宿主结束事件仍标记完成，未结束回答不算完成', async () => {
  const { parseSessionJsonl } = await import('./session-turns.ts');
  const jsonl = [
    { type: 'user/message', data: { id: 'u1', content: '甲' } },
    { type: 'assistant/message', data: { message: { content: '答甲' } } },
    { type: 'turn/end', data: {} },
    { type: 'user/message', data: { id: 'u2', content: '乙' } },
    { type: 'assistant/message', data: { message: { content: '答乙' } } },
  ].map(value => JSON.stringify(value)).join('\n');
  const turns = parseSessionJsonl(jsonl).turns;
  assert.equal(turns[0].finished, true);
  assert.notEqual(turns[1].finished, true);
});

test('移除后分支仍携带当时问答，其他画布不受影响，新轮继续加入', async () => {
  const { removeSessionCopyTurn } = await import('./session-copy-runtime.ts');
  const { useWorkbench } = await import('../store.ts');
  const { copySessionTurns } = await import('./session-copies.ts');
  const { compileExecutionContext } = await import('./execution-context.ts');
  const a = copySessionTurns(graph('a'), 's', [turn(1)])!;
  const b = copySessionTurns(graph('b'), 's', [turn(1)])!;
  useWorkbench.setState({ ...a, ready: true, readOnly: false, switchingProject: false });
  removeSessionCopyTurn(a.nodes[0].id);
  const removed = useWorkbench.getState();
  const context = compileExecutionContext({ nodes: removed.nodes, edges: removed.edges, projectId: 'a', requestId: 'draft',
    question: '追问', intent: 'branch', sourceNodeIds: [a.nodes[0].id] });
  assert.match(context.text, /问题2/);
  assert.match(context.text, /回答2/);
  assert.notEqual(b.nodes[0].data.sessionCopyRemoved, true);
  const after = copySessionTurns({ ...a, nodes: removed.nodes, edges: removed.edges }, 's', [turn(1), turn(2), turn(3)])!;
  assert.equal(after.nodes.find(node => node.data.importTurnIndex === 1)?.data.sessionCopyRemoved, true);
  assert.deepEqual(after.nodes.map(node => node.data.importTurnIndex), [1, 2, 3]);
});

test('卡内草稿查原会话往返保留画布、草稿身份和选区', async () => {
  const {
    beginSessionCopyVisit,
    returnFromSessionCopyVisit,
    takeSessionCopyReturn,
    queueCardDraftReturn,
    takeCardDraftReturn,
  } = await import('./session-copies.ts');
  beginSessionCopyVisit({
    projectId: '画布甲',
    sessionId: '会话',
    turn: 2,
    draftId: '草稿甲',
    caret: { start: 3, end: 7 },
  });
  returnFromSessionCopyVisit();
  assert.deepEqual(takeSessionCopyReturn(), {
    projectId: '画布甲',
    sessionId: '会话',
    turn: 2,
    draftId: '草稿甲',
    caret: { start: 3, end: 7 },
  });
  assert.equal(takeSessionCopyReturn(), null);
  queueCardDraftReturn({ projectId: '画布甲', draftId: '草稿甲', caret: { start: 3, end: 7 } });
  assert.equal(takeCardDraftReturn('画布乙', '草稿甲'), null);
  assert.equal(takeCardDraftReturn('画布甲', '草稿乙'), null);
  assert.deepEqual(takeCardDraftReturn('画布甲', '草稿甲'), { start: 3, end: 7 });
});
