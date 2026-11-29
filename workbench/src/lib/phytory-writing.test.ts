import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionProblem } from './graph.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import { isWorkItemProjectionNode } from './phytory-projection.ts';
import {
  applyCandidateBeatConvergence,
  collectNearbyThoughtNodes,
  createWritingPoolReferenceEdge,
  createWritingToPaperDraftFanInEdge,
  evaluateCanvasPaperDraftIsolation,
  isWritingTrilogyNode,
  projectCandidateBeatBranches,
} from './phytory-writing.ts';

function makeNode(id: string, x: number, y: number, overrides: Partial<WorkbenchNode['data']> = {}): WorkbenchNode {
  return {
    id,
    position: { x, y },
    width: 408,
    height: 220,
    data: {
      kind: 'thought',
      question: '',
      response: '',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      ...overrides,
    },
  };
}

test('writing-trilogy nodes stay outside work-item blocking DAG and gather nearby thought nodes cleanly', () => {
  const fragNode = makeNode('n-frag', 400, 200, {
    question: '/writing-fragments 长文素材池',
    writingTrilogy: {
      skill: 'writing-fragments',
      slug: 'essay-1',
      title: '实验叙事素材池',
      documentPath: 'docs/writing/essay-1/fragments.md',
      fragmentsPath: 'docs/writing/essay-1/fragments.md',
      fragmentCount: 0,
      leadingWord: '',
      gatheredSourceNodeIds: ['n-old-thought'],
    },
  });
  const nearbyThoughtA = makeNode('n-near-a', 120, 180, {
    question: '为什么样本批次会飘移？',
    response: '温室夜间降温 2℃ 会先改变对照组基线。',
  });
  const alreadyGathered = makeNode('n-old-thought', 140, 340, {
    question: '已收集过的想法',
    response: '不需要重复写入。',
  });
  const farThought = makeNode('n-far', 2800, 1800, {
    question: '很远的无关想法',
    response: '不应被空间邻近收集误抓。',
  });
  const workItem = makeNode('work-item:slc-1', 350, 220, {
    workItemId: 'slc-1',
    workItemProjection: {
      item: {
        id: 'slc-1',
        kind: 'slice',
        title: '执行切片',
        slug: '01-slice',
        relativePath: '.phytory/work/specs/demo/issues/01-slice.md',
        domain: 'execution',
        state: 'open',
        parentId: null,
        parentSlug: 'demo',
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        etag: 'etag-1',
        body: '',
        schemaVersion: 1,
        extensions: {},
        mtimeMs: 0,
      },
      blockers: [],
      isBlocked: false,
      isFrontier: true,
      isAttention: false,
      activeLease: null,
      isRecoverable: false,
      linkedArtifacts: [],
    },
  });

  assert.equal(isWritingTrilogyNode(fragNode), true);
  assert.equal(isWorkItemProjectionNode(fragNode), false);

  // Writing node cannot be wired into work-item dependency DAG
  const dagProblem = connectionProblem(
    { source: fragNode.id, target: workItem.id },
    [fragNode, workItem],
    [],
  );
  assert.ok(dagProblem, 'writing node must not connect to work-item dependency DAG');

  // Gather nearby thought nodes skips work items, far nodes, and already gathered nodes
  const gathered = collectNearbyThoughtNodes({
    anchorNodeId: fragNode.id,
    nodes: [fragNode, nearbyThoughtA, alreadyGathered, farThought, workItem],
    edges: [],
  });
  assert.equal(gathered.length, 1);
  assert.equal(gathered[0].sourceNodeId, 'n-near-a');
  assert.match(gathered[0].text, /温室夜间降温/);
});

test('writing-beats projects 2-3 candidate branch cards and converges selection by dimming & folding unselected branches', () => {
  const fragNode = makeNode('n-frag', 60, 200, {
    writingTrilogy: {
      skill: 'writing-fragments',
      slug: 'essay-1',
      title: '素材池',
      documentPath: 'docs/writing/essay-1/fragments.md',
      fragmentCount: 3,
      leadingWord: '起点',
    },
  });
  const beatsNode = makeNode('n-beats', 560, 200, {
    question: '/writing-beats 节拍编排',
    writingTrilogy: {
      skill: 'writing-beats',
      slug: 'essay-1',
      title: '节拍主线',
      documentPath: 'docs/writing/essay-1/draft.md',
      fragmentsPath: 'docs/writing/essay-1/fragments.md',
      etag: 'etag-v1',
      conceptGrounding: {
        prerequisites: ['对照组', '基线漂移'],
        introduced: [],
      },
    },
  });

  const poolRefEdge = createWritingPoolReferenceEdge(fragNode.id, beatsNode.id);
  assert.equal(poolRefEdge.data.edgeRole, 'provenance');
  assert.equal(poolRefEdge.data.isCrossLink, true);

  const round = {
    roundId: 'round-1',
    selectedBeatId: null,
    candidates: [
      {
        id: 'beat-1',
        title: '从对照组切入基线漂移',
        summary: '建立校正窗概念。',
        requiredConcepts: ['对照组', '基线漂移'],
        introducesConcepts: ['校正窗'],
        unlocksDirections: ['进入算法对比'],
        markdownAppend: '先通过对照组展示基线漂移，再引出校正窗。',
        status: 'candidate' as const,
        collapsed: false,
      },
      {
        id: 'beat-2',
        title: '用异常批次做反例',
        summary: '建立批次效应概念。',
        requiredConcepts: ['对照组'],
        introducesConcepts: ['批次效应'],
        unlocksDirections: ['展开复核步骤'],
        markdownAppend: '直接拿异常批次与对照组对照，可以更快看见批次效应。',
        status: 'candidate' as const,
        collapsed: false,
      },
    ],
  };

  const projected = projectCandidateBeatBranches({
    beatsNode,
    round,
    existingNodes: [fragNode, beatsNode],
    existingEdges: [poolRefEdge],
  });
  assert.equal(projected.nodes.length, 4); // frag + beats + 2 temp candidate cards
  const candidateNodes = projected.nodes.filter((n) => Boolean(n.data.writingTrilogy?.candidateBeat));
  assert.equal(candidateNodes.length, 2);
  assert.equal(candidateNodes.every((n) => !isWorkItemProjectionNode(n)), true);

  // User selects beat-1 -> mainline updates, unselected beat-2 dims & collapses, selected temp card converges into mainline
  const converged = applyCandidateBeatConvergence({
    beatsNodeId: beatsNode.id,
    round: {
      ...round,
      selectedBeatId: 'beat-1',
      candidates: [
        { ...round.candidates[0], status: 'selected', collapsed: false },
        { ...round.candidates[1], status: 'dimmed', collapsed: true },
      ],
    },
    selectedBeatId: 'beat-1',
    nextEtag: 'etag-v2',
    nextConceptGrounding: {
      prerequisites: ['对照组', '基线漂移'],
      introduced: ['校正窗'],
    },
    nodes: projected.nodes,
    edges: projected.edges,
  });

  const updatedBeats = converged.nodes.find((n) => n.id === beatsNode.id);
  assert.equal(updatedBeats?.data.writingTrilogy?.etag, 'etag-v2');
  assert.deepEqual(updatedBeats?.data.writingTrilogy?.conceptGrounding?.introduced, ['校正窗']);

  // Selected branch is absorbed into mainline (not left as a stray fragment node)
  const remainingCandidates = converged.nodes.filter((n) => Boolean(n.data.writingTrilogy?.candidateBeat));
  assert.equal(remainingCandidates.length, 1);
  assert.equal(remainingCandidates[0].data.writingTrilogy?.candidateBeat?.beatId, 'beat-2');
  assert.equal(remainingCandidates[0].data.writingTrilogy?.candidateBeat?.status, 'dimmed');
  assert.equal(remainingCandidates[0].data.isCollapsed, true);
});

test('one-way fan-in from writing trilogy to /paper-draft keeps academic gate strictly blocked without authoritative evidence', () => {
  const shapeNode = makeNode('n-shape', 100, 100, {
    question: '/writing-shape 长文成稿',
    writingTrilogy: {
      skill: 'writing-shape',
      slug: 'essay-1',
      title: '长文草稿',
      documentPath: 'docs/writing/essay-1/draft.md',
    },
  });
  const paperDraftNode = makeNode('n-paper-draft', 600, 100, {
    question: '/paper-draft 起草 Results 章节',
  });
  const fanInEdge: WorkbenchEdge = createWritingToPaperDraftFanInEdge(shapeNode.id, paperDraftNode.id);
  assert.equal(fanInEdge.data.edgeRole, 'provenance');
  assert.equal(fanInEdge.data.isCrossLink, true);

  // Without frozen EvidenceRecord or paper audit -> BLOCKED
  const blocked = evaluateCanvasPaperDraftIsolation({
    paperDraftNodeId: paperDraftNode.id,
    nodes: [shapeNode, paperDraftNode],
    edges: [fanInEdge],
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'MISSING_AUTHORITATIVE_EVIDENCE');
  assert.equal(blocked.writingBackgroundSources.length, 1);
  assert.equal(blocked.writingBackgroundSources[0].countsAsAuthoritativeEvidence, false);

  // Adding a frozen EvidenceRecord node via reference edge -> ALLOWED while keeping all 4 academic gates
  const evidenceNode = makeNode('n-ev-1', 100, 380, {
    record: {
      id: 'ev-frozen-100',
      kind: 'association',
      datasetVersion: 'v2026',
      fixture: false,
      validation: { status: 'validated' },
    } as unknown as WorkbenchNode['data']['record'],
  });
  const evEdge: WorkbenchEdge = {
    id: 'ref:n-ev-1->n-paper-draft',
    source: evidenceNode.id,
    target: paperDraftNode.id,
    data: { isCrossLink: true, edgeRole: 'thought' },
  };
  const allowed = evaluateCanvasPaperDraftIsolation({
    paperDraftNodeId: paperDraftNode.id,
    nodes: [shapeNode, evidenceNode, paperDraftNode],
    edges: [fanInEdge, evEdge],
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.authoritativeEvidenceSources.length, 1);
  assert.equal(allowed.writingBackgroundSources.length, 1);
});
