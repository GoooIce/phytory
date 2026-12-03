import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CANVAS_TITLE,
  PROJECTS_KEY,
  decodeGraph,
  encodeGraph,
  isCompletedThoughtNode,
  mentionTitle,
  nodeDisplayTitle,
  nodeLabel,
  projectListFromMeta,
  type WorkbenchEdge,
  type WorkbenchGraph,
  type WorkbenchNode,
} from './model.ts';
import {
  createWorkbenchProject,
  encodeProjectMutation,
  readProjectCatalog,
  renameWorkbenchProject,
  updateWorkbenchProjectTitleMeta,
} from './graph-storage.ts';
import { mergeCanvasValues, SharedCanvasConflictError } from './shared-canvas-merge.ts';
import { computeNodePremiseDrift, computePremiseDriftMap } from './premise-drift.ts';
import { compileExecutionContext } from './execution-context.ts';
import { deriveNodeDisplayTitle } from './canvas-context-topology.ts';
import { buildTurnProvenanceSnapshot } from './turn-provenance.ts';
import { describeCanvasWire } from './canvas-wire-reading.ts';
import { collectCanvasMentionItems } from './canvas-mention-autocomplete.ts';
import { formatShortCodeLegendPrompt } from './inline-citations.ts';
import { useWorkbench } from '../store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const originalIndexedDB = globalThis.indexedDB;
const originalWindow = globalThis.window;

const database = new Map<unknown, unknown>();

function installMemoryIndexedDB(): void {
  const open = () => {
    const request: {
      result?: unknown;
      error?: unknown;
      onupgradeneeded?: () => void;
      onsuccess?: () => void;
      onerror?: () => void;
    } = {};
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({}),
      transaction: (_names: unknown, _mode?: IDBTransactionMode) => {
        const tx: {
          error?: unknown;
          oncomplete?: () => void;
          onabort?: () => void;
          onerror?: () => void;
          abort: () => void;
          objectStore: () => unknown;
        } = {
          abort() {
            queueMicrotask(() => tx.onabort?.());
          },
          objectStore() {
            let pending = 0;
            const settle = () => {
              if (pending === 0) queueMicrotask(() => tx.oncomplete?.());
            };
            return {
              transaction: tx,
              get(key: IDBValidKey) {
                pending += 1;
                const req: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
                queueMicrotask(() => {
                  req.result = structuredClone(database.get(key));
                  req.onsuccess?.();
                  pending -= 1;
                  settle();
                });
                return req;
              },
              put(value: unknown, key: IDBValidKey) {
                database.set(key, structuredClone(value));
                return {};
              },
              delete(key: IDBValidKey) {
                database.delete(key);
                return {};
              },
            };
          },
        };
        return tx;
      },
    };
    queueMicrotask(() => {
      request.result = db;
      request.onsuccess?.();
    });
    return request;
  };
  Object.defineProperty(globalThis, 'indexedDB', { value: { open }, configurable: true, writable: true });
}

beforeEach(() => {
  database.clear();
  installMemoryIndexedDB();
});

after(() => {
  Object.defineProperty(globalThis, 'indexedDB', { value: originalIndexedDB, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true, writable: true });
});

function buildNode(id: string, data: Record<string, unknown> = {}): WorkbenchNode {
  return decodeGraph({
    nodes: [{ id, position: { x: 40, y: 80 }, data }],
  })!.nodes[0];
}

test('projectListFromMeta decodes legacy catalogs losslessly and validates new title metadata fields', () => {
  const legacyCatalog = {
    activeId: 'p-legacy',
    projects: [
      { id: 'p-legacy', name: '历史画布', archived: false, updatedAt: 1700000000000 },
      {
        id: 'p-modern',
        name: 'Phytory 画布｜双层标题',
        archived: false,
        updatedAt: 1700000001000,
        titleSource: 'auto',
        titleLocked: false,
        titleAutoState: {
          evaluatedNodeCount: 4,
          lastFingerprint: 'fp-abc123',
          evaluatedAt: '2026-12-03T01:00:00.000Z',
          confirmationSkips: 2,
        },
      },
      {
        id: 'p-malformed',
        name: '容错画布',
        archived: false,
        updatedAt: 1700000002000,
        titleSource: 'invalid-source',
        titleLocked: 'yes',
        titleAutoState: { evaluatedNodeCount: -1, lastFingerprint: '   ', confirmationSkips: 1.5 },
      },
    ],
  };

  const list = projectListFromMeta(legacyCatalog);
  assert.equal(list.length, 3);

  assert.deepEqual(list[0], {
    id: 'p-legacy',
    name: '历史画布',
    archived: false,
    updatedAt: 1700000000000,
  });
  assert.equal('titleSource' in list[0], false);
  assert.equal('titleLocked' in list[0], false);
  assert.equal('titleAutoState' in list[0], false);

  assert.deepEqual(list[1], {
    id: 'p-modern',
    name: 'Phytory 画布｜双层标题',
    archived: false,
    updatedAt: 1700000001000,
    titleSource: 'auto',
    titleLocked: false,
    titleAutoState: {
      evaluatedNodeCount: 4,
      lastFingerprint: 'fp-abc123',
      evaluatedAt: '2026-12-03T01:00:00.000Z',
      confirmationSkips: 2,
    },
  });

  assert.deepEqual(list[2], {
    id: 'p-malformed',
    name: '容错画布',
    archived: false,
    updatedAt: 1700000002000,
  });
});

test('createWorkbenchProject, renameWorkbenchProject, and updateWorkbenchProjectTitleMeta enforce default non-lock, user Title Lock, and canvasLifecycle parity', async () => {
  // Default name '未命名画布' NEVER locks even if source: 'user' is passed
  const defaultId = await createWorkbenchProject();
  const explicitDefaultId = await createWorkbenchProject(DEFAULT_CANVAS_TITLE, { source: 'user' });
  const customUserId = await createWorkbenchProject('双层标题｜核心契约', { source: 'user' });
  const fallbackHintId = await createWorkbenchProject('会话初始线索', { source: 'fallback' });

  let catalog = await readProjectCatalog({ strict: true });
  const byId = () => new Map(catalog.projects.map(p => [p.id, p]));

  assert.equal(byId().get(defaultId)?.name, DEFAULT_CANVAS_TITLE);
  assert.notEqual(byId().get(defaultId)?.titleLocked, true);
  assert.equal(byId().get(explicitDefaultId)?.name, DEFAULT_CANVAS_TITLE);
  assert.notEqual(byId().get(explicitDefaultId)?.titleLocked, true);

  assert.equal(byId().get(customUserId)?.name, '双层标题｜核心契约');
  assert.equal(byId().get(customUserId)?.titleSource, 'user');
  assert.equal(byId().get(customUserId)?.titleLocked, true);

  assert.equal(byId().get(fallbackHintId)?.titleSource, 'fallback');
  assert.equal(byId().get(fallbackHintId)?.titleLocked, false);

  // Auto rename updates unlocked default canvas and persists titleAutoState + canvasLifecycle
  await renameWorkbenchProject(defaultId, '队列分析｜批次效应校正', {
    source: 'auto',
    locked: false,
    titleAutoState: {
      evaluatedNodeCount: 1,
      lastFingerprint: 'fp-1',
      evaluatedAt: '2026-12-03T02:00:00.000Z',
      confirmationSkips: 0,
    },
  });
  catalog = await readProjectCatalog({ strict: true });
  assert.equal(byId().get(defaultId)?.name, '队列分析｜批次效应校正');
  assert.equal(byId().get(defaultId)?.titleSource, 'auto');
  assert.equal(byId().get(defaultId)?.titleLocked, false);
  assert.equal(byId().get(defaultId)?.titleAutoState?.lastFingerprint, 'fp-1');
  assert.equal(
    catalog.lifecycleProjects.find(row => row.projectId === defaultId)?.projectName,
    '队列分析｜批次效应校正',
  );

  // Manual rename defaults to source='user' & locked=true
  await renameWorkbenchProject(defaultId, '人工命名｜核心主线');
  catalog = await readProjectCatalog({ strict: true });
  assert.equal(byId().get(defaultId)?.name, '人工命名｜核心主线');
  assert.equal(byId().get(defaultId)?.titleSource, 'user');
  assert.equal(byId().get(defaultId)?.titleLocked, true);
  assert.equal(byId().get(defaultId)?.titleAutoState?.lastFingerprint, 'fp-1');

  // Auto rename MUST NOT overwrite a locked canvas
  await renameWorkbenchProject(defaultId, '自动覆盖｜不应生效', { source: 'auto', locked: false });
  catalog = await readProjectCatalog({ strict: true });
  assert.equal(byId().get(defaultId)?.name, '人工命名｜核心主线');
  assert.equal(byId().get(defaultId)?.titleLocked, true);

  // Explicit unlock allows subsequent auto rename
  await updateWorkbenchProjectTitleMeta(defaultId, { titleLocked: false });
  await renameWorkbenchProject(defaultId, '自动命名｜解锁后生效', { source: 'auto', locked: false });
  catalog = await readProjectCatalog({ strict: true });
  assert.equal(byId().get(defaultId)?.name, '自动命名｜解锁后生效');
  assert.equal(byId().get(defaultId)?.titleSource, 'auto');
  assert.equal(byId().get(defaultId)?.titleLocked, false);
});

test('shared-canvas-merge merges legacy catalogs and concurrent node title metadata losslessly', () => {
  const base = {
    [PROJECTS_KEY]: {
      activeId: 'p1',
      projects: [{ id: 'p1', name: '旧画布', archived: false, updatedAt: 100 }],
      canvasLifecycle: {
        version: 1,
        projects: [{ projectId: 'p1', projectName: '旧画布', lifecycle: 'active' }],
      },
    },
    'thoughtdag:project:p1': {
      version: 1,
      state: {
        nodes: [
          {
            id: 'n1',
            position: { x: 10, y: 20 },
            data: {
              question: '原始完整提问',
              response: '原始完整回答',
              isCollapsed: false,
              modifiedAt: '2026-12-03T01:00:00.000Z',
            },
          },
        ],
        edges: [],
      },
    },
  };

  // Local updates canvas title metadata + node semantic title
  const local = structuredClone(base);
  Object.assign(local[PROJECTS_KEY].projects[0], {
    name: '科研主线｜双层标题',
    titleSource: 'auto',
    titleLocked: false,
    titleAutoState: { evaluatedNodeCount: 3, lastFingerprint: 'fp-3', confirmationSkips: 1 },
    updatedAt: 200,
  });
  local[PROJECTS_KEY].canvasLifecycle.projects[0].projectName = '科研主线｜双层标题';
  Object.assign(local['thoughtdag:project:p1'].state.nodes[0].data, {
    displayTitle: '分析：队列批次效应',
    titleSource: 'auto',
    titleLocked: false,
    modifiedAt: '2026-12-03T02:00:00.000Z',
  });

  // Remote concurrently archives project and drags/collapses the same node
  const remote = structuredClone(base);
  remote[PROJECTS_KEY].projects[0].archived = true;
  remote[PROJECTS_KEY].projects[0].updatedAt = 250;
  remote[PROJECTS_KEY].canvasLifecycle.projects[0].lifecycle = 'archived';
  remote['thoughtdag:project:p1'].state.nodes[0].position.x = 180;
  remote['thoughtdag:project:p1'].state.nodes[0].data.isCollapsed = true;
  remote['thoughtdag:project:p1'].state.nodes[0].data.modifiedAt = '2026-12-03T01:30:00.000Z';

  const merged = mergeCanvasValues(base, local, remote);
  const mergedProjects = projectListFromMeta(merged[PROJECTS_KEY]);
  assert.equal(mergedProjects[0].name, '科研主线｜双层标题');
  assert.equal(mergedProjects[0].archived, true);
  assert.equal(mergedProjects[0].updatedAt, 250);
  assert.equal(mergedProjects[0].titleSource, 'auto');
  assert.equal(mergedProjects[0].titleLocked, false);
  assert.deepEqual(mergedProjects[0].titleAutoState, {
    evaluatedNodeCount: 3,
    lastFingerprint: 'fp-3',
    confirmationSkips: 1,
  });

  const decodedMerged = decodeGraph(merged['thoughtdag:project:p1'])!;
  assert.equal(decodedMerged.nodes[0].position.x, 180);
  assert.equal(decodedMerged.nodes[0].data.isCollapsed, true);
  assert.equal(decodedMerged.nodes[0].data.displayTitle, '分析：队列批次效应');
  assert.equal(decodedMerged.nodes[0].data.titleSource, 'auto');
  assert.equal(decodedMerged.nodes[0].data.titleLocked, false);
  assert.equal(decodedMerged.nodes[0].data.question, '原始完整提问');
  assert.equal(decodedMerged.nodes[0].data.response, '原始完整回答');

  // Divergent concurrent displayTitle edits conflict cleanly with precise JSON Pointer path
  const conflictingRemote = structuredClone(base);
  Object.assign(conflictingRemote['thoughtdag:project:p1'].state.nodes[0].data, {
    displayTitle: '复核：另一标题',
  });
  assert.throws(
    () => mergeCanvasValues(base, local, conflictingRemote),
    (err: unknown) => err instanceof SharedCanvasConflictError
      && err.paths.includes('/thoughtdag:project:p1/state/nodes/n1/data/displayTitle'),
  );
});

test('encodeNode & encodeProjectMutation strip local title overrides for Work-Item Projections and phytoryRegion frames, and cleanly clear title fields on normal nodes', () => {
  const raw = {
    version: 1,
    state: {
      nodes: [
        {
          id: 'thought-1',
          position: { x: 0, y: 0 },
          data: {
            question: '原始问题文本',
            response: '原始回答文本',
            displayTitle: '分析：初始标题',
            titleSource: 'auto',
            titleLocked: false,
            unknownKeep: 'stay',
          },
        },
        {
          id: 'work-item-1',
          position: { x: 200, y: 0 },
          data: {
            stepKind: 'thought',
            workItemId: 'ticket-127',
            displayTitle: '不应落盘的本地覆盖',
            titleSource: 'user',
            titleLocked: true,
          },
        },
        {
          id: 'region-1',
          position: { x: 400, y: 0 },
          data: {
            stepKind: 'frame',
            phytoryRegionId: 'region-spec-126',
            displayTitle: '不应落盘的区域覆盖',
            titleSource: 'user',
            titleLocked: true,
          },
        },
      ],
      edges: [],
    },
  };

  const decoded = decodeGraph(raw)!;
  const workNode = decoded.nodes.find(n => n.id === 'work-item-1')!;
  const regionNode = decoded.nodes.find(n => n.id === 'region-1')!;
  assert.equal(workNode.data.displayTitle, undefined);
  assert.equal(workNode.data.titleSource, undefined);
  assert.equal(workNode.data.titleLocked, undefined);
  assert.equal(regionNode.data.displayTitle, undefined);
  assert.equal(regionNode.data.titleSource, undefined);
  assert.equal(regionNode.data.titleLocked, undefined);

  // Even if in-memory mutations attempt to attach displayTitle on work-item / phytoryRegion, encodeGraph strictly omits them
  const mutatedNodes: WorkbenchNode[] = decoded.nodes.map(node => {
    if (node.id === 'thought-1') {
      const nextData = { ...node.data };
      delete nextData.displayTitle;
      delete nextData.titleSource;
      delete nextData.titleLocked;
      return { ...node, data: nextData };
    }
    return {
      ...node,
      data: {
        ...node.data,
        displayTitle: '强行注入本地标题',
        titleSource: 'user',
        titleLocked: true,
      },
    };
  });

  const encoded = encodeGraph({ nodes: mutatedNodes, edges: [] }, decoded);
  const encodedNodes = (encoded.state as { nodes: Array<{ id: string; data: Record<string, unknown> }> }).nodes;
  for (const id of ['work-item-1', 'region-1']) {
    const row = encodedNodes.find(n => n.id === id)!;
    assert.equal('displayTitle' in row.data, false, `${id} must never persist displayTitle`);
    assert.equal('titleSource' in row.data, false, `${id} must never persist titleSource`);
    assert.equal('titleLocked' in row.data, false, `${id} must never persist titleLocked`);
  }

  // encodeProjectMutation must also cleanly delete cleared displayTitle/titleSource/titleLocked without dropping unknownKeep
  const graphCleared: WorkbenchGraph = { source: 'project', projectId: 'p1', nodes: mutatedNodes, edges: [] };
  const patched = encodeProjectMutation(graphCleared, decoded);
  const patchedThought = (patched.state as { nodes: Array<{ id: string; data: Record<string, unknown> }> }).nodes
    .find(n => n.id === 'thought-1')!;
  assert.equal('displayTitle' in patchedThought.data, false);
  assert.equal('titleSource' in patchedThought.data, false);
  assert.equal('titleLocked' in patchedThought.data, false);
  assert.equal(patchedThought.data.question, '原始问题文本');
  assert.equal(patchedThought.data.response, '原始回答文本');
  assert.equal(patchedThought.data.unknownKeep, 'stay');
});

test('updating title metadata in place on a completed Thought Node does not mutate question/response, trigger Comparative Replay, or cause downstream Premise Drift', () => {
  const upstream = buildNode('up-completed', {
    kind: 'thought',
    question: '请详细分析各处理组的批次效应及校正前后方差变化',
    response: '校正后批次解释方差从 28.4% 降至 1.9%，生物主效应保持显著。',
    dshTurnState: 'completed',
  });
  const downCarry = buildNode('down-carry', {
    kind: 'thought',
    question: '基于上一步结果检查离群样本',
    response: '未发现显著离群样本。',
    dshTurnState: 'completed',
    turnProvenance: {
      version: 1,
      capturedAt: '2026-12-03T01:00:00.000Z',
      carryParentNodeId: 'up-completed',
      strategyKind: 'continue',
      nodes: [{ nodeId: 'up-completed', passMode: 'session-carry', title: '请详细分析各处理组的批次效应及校正前后方差变化' }],
      materials: [],
      inlineWorkspaceMentions: [],
    },
  });
  const downCite = buildNode('down-cite', {
    kind: 'thought',
    question: '汇总批次校正结论',
    response: '结论一致。',
    dshTurnState: 'completed',
    turnProvenance: {
      version: 1,
      capturedAt: '2026-12-03T01:05:00.000Z',
      strategyKind: 'fresh',
      nodes: [{ nodeId: 'up-completed', passMode: 'output-citation', title: '请详细分析各处理组的批次效应及校正前后方差变化' }],
      materials: [],
      inlineWorkspaceMentions: [],
    },
  });
  const workItem = buildNode('wi-1', {
    kind: 'thought',
    workItemId: 'ticket-127',
    question: '真源标题',
  });
  const edges: WorkbenchEdge[] = [
    { id: 'e-carry', source: 'up-completed', target: 'down-carry', data: { contextPassMode: 'session-carry' } },
    { id: 'e-cite', source: 'up-completed', target: 'down-cite', data: { contextPassMode: 'output-citation' } },
  ];

  assert.equal(isCompletedThoughtNode(upstream), true);

  useWorkbench.setState({
    nodes: [upstream, downCarry, downCite, workItem],
    edges,
    readOnly: false,
    presentation: false,
    switchingProject: false,
  });

  // 1. Auto-title completed Thought Node in place
  useWorkbench.getState().setNodeDisplayTitle('up-completed', '分析：批次效应方差校正', {
    source: 'auto',
    locked: false,
  });
  let after = useWorkbench.getState();
  assert.equal(after.nodes.length, 4, 'must NOT spawn any Comparative Replay sibling');
  const updatedUp = after.nodes.find(n => n.id === 'up-completed')!;
  assert.equal(updatedUp.data.displayTitle, '分析：批次效应方差校正');
  assert.equal(updatedUp.data.titleSource, 'auto');
  assert.equal(updatedUp.data.titleLocked, false);
  assert.equal(updatedUp.data.question, upstream.data.question);
  assert.equal(updatedUp.data.response, upstream.data.response);
  assert.equal(updatedUp.data.replayOf, undefined);

  // 2. Manual rename locks title; subsequent auto-title is blocked; unlock allows auto again
  useWorkbench.getState().setNodeDisplayTitle('up-completed', '复核：人工定稿方差校正');
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === 'up-completed')?.data.titleLocked, true);
  useWorkbench.getState().setNodeDisplayTitle('up-completed', '分析：不应覆盖锁定标题', { source: 'auto', locked: false });
  assert.equal(
    useWorkbench.getState().nodes.find(n => n.id === 'up-completed')?.data.displayTitle,
    '复核：人工定稿方差校正',
  );
  useWorkbench.getState().setNodeTitleLocked('up-completed', false);
  useWorkbench.getState().setNodeDisplayTitle('up-completed', '分析：解锁后重新生成', { source: 'auto', locked: false });
  assert.equal(
    useWorkbench.getState().nodes.find(n => n.id === 'up-completed')?.data.displayTitle,
    '分析：解锁后重新生成',
  );

  // 3. Truth-projected Work-Item node ignores local title mutation via both setNodeDisplayTitle and updateNodeData
  useWorkbench.getState().setNodeDisplayTitle('wi-1', '非法覆盖');
  useWorkbench.getState().updateNodeData('wi-1', { displayTitle: '非法覆盖', titleSource: 'user', titleLocked: true });
  const untouchedWork = useWorkbench.getState().nodes.find(n => n.id === 'wi-1')!;
  assert.equal(untouchedWork.data.displayTitle, undefined);
  assert.equal(untouchedWork.data.titleLocked, undefined);

  // 4. Premise Drift MUST stay completely clean across both session-carry and output-citation downstream nodes
  after = useWorkbench.getState();
  const driftMap = computePremiseDriftMap(after.nodes, after.edges);
  assert.equal(driftMap.get('down-carry')?.drifted, false);
  assert.deepEqual(driftMap.get('down-carry')?.sources, []);
  assert.equal(driftMap.get('down-cite')?.drifted, false);
  assert.deepEqual(driftMap.get('down-cite')?.sources, []);
  assert.equal(computeNodePremiseDrift('down-cite', after.nodes, after.edges).drifted, false);
});

test('Human-AI shared anchor projections prefer displayTitle and fall back identically when absent', async () => {
  const titledThought = buildNode('t-titled', {
    kind: 'thought',
    question: '# 很长的原始研究提问\n请对比 A/B 两种模型在多队列上的泛化表现并给出置信区间',
    response: '模型 B 在外部队列 AUC 提升 0.042。',
    summary: '旧摘要不应压过节点语义标题',
    displayTitle: '对比：多队列泛化 AUC',
    titleSource: 'auto',
    titleLocked: false,
    dshTurnState: 'completed',
  });
  const plainThought = buildNode('t-plain', {
    kind: 'thought',
    question: '原始提问无语义标题\n第二行指令',
    response: '普通回答文本',
    dshTurnState: 'completed',
  });
  const aliasedNote = buildNode('note-alias', {
    kind: 'note',
    question: '便签正文第一行\n便签正文第二行',
    displayTitle: '梳理：实验约束备忘',
    titleSource: 'user',
    titleLocked: true,
  });
  const aliasedLink = buildNode('link-alias', {
    kind: 'link',
    linkTitle: 'Original Web Page Title',
    linkUrl: 'https://example.org/benchmark',
    displayTitle: '文献：基准评测文档',
    titleSource: 'user',
    titleLocked: true,
  });
  const aliasedFile = buildNode('file-alias', {
    kind: 'file',
    question: 'cohort_raw.csv',
    workspacePath: 'data/cohort_raw.csv',
    sourceOrigin: 'workspace-ref',
    workspacePathStatus: 'matched',
    attachmentNames: ['cohort_raw.csv'],
    displayTitle: '基线样本总表',
    titleSource: 'user',
    titleLocked: true,
  });
  const truthWorkItem = buildNode('wi-truth', {
    kind: 'thought',
    workItemId: 'ticket-127',
    question: '磁盘真源标题',
  });
  // Force in-memory displayTitle onto truthWorkItem to verify projection defense-in-depth
  truthWorkItem.data.displayTitle = '非法画布别名';

  // 1. nodeDisplayTitle, nodeLabel, mentionTitle
  assert.equal(nodeDisplayTitle(titledThought.data), '对比：多队列泛化 AUC');
  assert.equal(nodeDisplayTitle(plainThought.data), null);
  assert.equal(nodeDisplayTitle(truthWorkItem.data), null);

  assert.equal(nodeLabel(titledThought.data), '对比：多队列泛化 AUC');
  assert.equal(nodeLabel(plainThought.data), '原始提问无语义标题 第二行指令');
  assert.equal(nodeLabel(aliasedNote.data), '梳理：实验约束备忘');
  assert.equal(nodeLabel(aliasedLink.data), '文献：基准评测文档');
  assert.equal(nodeLabel(truthWorkItem.data), '磁盘真源标题');

  assert.equal(mentionTitle(titledThought), '对比：多队列泛化 AUC');
  assert.equal(mentionTitle(plainThought), '原始提问无语义标题 第二行指令');
  assert.equal(mentionTitle(aliasedFile), '基线样本总表');

  // Mention autocomplete prefers displayTitle while remaining searchable by original question
  const mentionBySemantic = collectCanvasMentionItems([titledThought, plainThought], '多队列泛化');
  assert.equal(mentionBySemantic[0]?.nodeId, 't-titled');
  assert.equal(mentionBySemantic[0]?.title, '对比：多队列泛化 AUC');
  assert.equal(mentionBySemantic[0]?.insertText, '@「对比：多队列泛化 AUC」');
  const mentionByQuestion = collectCanvasMentionItems([titledThought, plainThought], '置信区间');
  assert.equal(mentionByQuestion[0]?.nodeId, 't-titled');

  // 2. CanvasQuickSearch node item projection
  const harness = await loadTsxHarness<{
    buildCanvasQuickSearchNodeItems: (
      nodes: readonly WorkbenchNode[],
      onSelectNode: (nodeId: string) => void,
    ) => Array<{ id: string; label: string; meta: string; haystack: string }>;
  }>({
    resolveDir: LIB_DIR,
    contents: `export { buildCanvasQuickSearchNodeItems } from '../canvas/CanvasQuickSearch.tsx';`,
  });
  try {
    const quickItems = harness.exports.buildCanvasQuickSearchNodeItems(
      [titledThought, plainThought, aliasedNote],
      () => {},
    );
    assert.equal(quickItems.find(i => i.id === 'node:t-titled')?.label, '对比：多队列泛化 AUC');
    assert.ok(
      quickItems.find(i => i.id === 'node:t-titled')?.haystack.includes('置信区间'),
      'QuickSearch haystack must retain original full question for keyword search',
    );
    assert.equal(quickItems.find(i => i.id === 'node:t-plain')?.label, '原始提问无语义标题');
    assert.equal(quickItems.find(i => i.id === 'node:note-alias')?.label, '梳理：实验约束备忘');
  } finally {
    await harness.dispose();
  }

  // 3. Output Citation compilation (execution-context.ts)
  const compiledTitled = compileExecutionContext({
    projectId: 'p1',
    requestId: 'consumer',
    question: '继续归纳模型选型建议',
    intent: 'fan-in',
    sourceNodeIds: ['t-titled', 't-plain', 'note-alias', 'link-alias'],
    nodes: [titledThought, plainThought, aliasedNote, aliasedLink],
    edges: [],
  });
  assert.match(compiledTitled.text, /Q: 对比：多队列泛化 AUC/);
  assert.doesNotMatch(compiledTitled.text, /很长的原始研究提问/);
  assert.match(compiledTitled.text, /Q: 原始提问无语义标题/);
  assert.match(compiledTitled.text, /标题: 梳理：实验约束备忘\nQ: 便签正文第一行\n便签正文第二行/);
  assert.match(compiledTitled.text, /文献：基准评测文档 https:\/\/example\.org\/benchmark/);
  // Original full question on the node remains untouched
  assert.equal(
    titledThought.data.question,
    '# 很长的原始研究提问\n请对比 A/B 两种模型在多队列上的泛化表现并给出置信区间',
  );

  // 4. deriveNodeDisplayTitle, turn-provenance, inline-citations legend, and canvas-wire-reading
  assert.equal(deriveNodeDisplayTitle(titledThought), '对比：多队列泛化 AUC');
  assert.equal(deriveNodeDisplayTitle(plainThought), '原始提问无语义标题');
  assert.equal(deriveNodeDisplayTitle(aliasedFile), '基线样本总表');

  const provenance = buildTurnProvenanceSnapshot({
    requestNodeId: 'consumer',
    question: '继续归纳模型选型建议',
    strategy: { kind: 'create', preset: 'standard', compileContext: true, passMode: 'output-citation' },
    sourceNodeIds: ['t-titled', 'file-alias'],
    nodes: [titledThought, aliasedFile],
  });
  assert.equal(provenance.nodes.find(n => n.nodeId === 't-titled')?.title, '对比：多队列泛化 AUC');
  assert.equal(provenance.nodes.find(n => n.nodeId === 'file-alias')?.title, '基线样本总表');
  const legend = formatShortCodeLegendPrompt(provenance.shortCodeIndex, provenance.nodes);
  assert.match(legend, /\[N1\] 上游节点（输出引用）：对比：多队列泛化 AUC/);
  assert.match(legend, /\[S1\] 引用资料：基线样本总表/);

  const wire = describeCanvasWire(
    { id: 'e-1', source: 't-titled', target: 't-plain', data: { contextPassMode: 'output-citation' } },
    [titledThought, plainThought],
  );
  assert.equal(wire.sourceLabel, '对比：多队列泛化 AUC');
  assert.equal(wire.targetLabel, '原始提问无语义标题');
});
