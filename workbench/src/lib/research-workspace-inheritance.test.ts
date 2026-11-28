import assert from 'node:assert/strict';
import { test } from 'node:test';
import { corpusGraph } from './corpus.ts';
import { emptyHistory } from './history.ts';
import { useWorkbench } from '../store.ts';
import { openBranchDraft } from './canvas-branch-references.ts';
import { rememberCanvasWorkspace } from './canvas-workspace-selection.ts';

test('从已有回答新建分支时继承来源工作区，其他新分支继承画布已选工作区', () => {
  const entries = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  } });
  try {
    const graph = corpusGraph('three-node');
    const source = graph.nodes[0];
    source.data.response = '已有回答';
    source.data.questionDraft = { version: 1, projectId: 'workspace-canvas', requestId: source.id,
      composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'frozen' },
      question: '问题', intent: 'root', sourceNodeIds: [], sourceSnapshots: [], contextText: '问题',
      createdAt: 'today', updatedAt: 'today', workspaceId: 'source-workspace' };
    useWorkbench.setState({ ...graph, source: 'project', projectId: 'workspace-canvas', ready: true, readOnly: false,
      presentation: false, projectRecovery: null, switchingProject: false, history: emptyHistory() });
    rememberCanvasWorkspace('workspace-canvas', 'canvas-workspace');
    const branch = openBranchDraft(source.id);
    assert.equal(useWorkbench.getState().nodes.find(node => node.id === branch)?.data.questionDraft?.workspaceId, 'source-workspace');
    const another = graph.nodes[1]; another.data.response = '另一条回答';
    const second = openBranchDraft(another.id);
    assert.equal(useWorkbench.getState().nodes.find(node => node.id === second)?.data.questionDraft?.workspaceId, 'canvas-workspace');
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old); else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
