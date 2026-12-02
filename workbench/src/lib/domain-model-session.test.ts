import assert from 'node:assert/strict';
import test from 'node:test';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type { WorkbenchNode } from './model.ts';
import {
  WORK_ITEM_VERTICAL_STEP,
  mergeWorkItemProjection,
  workItemNodeId,
} from './phytory-projection.ts';
import {
  collectAdoptedDomainProposals,
  extractDomainReceiptsFromLog,
  markDomainReceiptUndone,
  mergeDomainReceipts,
} from './domain-model-session.ts';
import { createSessionLogDecoder } from './session-turns.ts';

test('collects domain proposals attached to a Q&A round and honors option-scoped proposals', () => {
  const roundQuestions = [
    {
      id: 'q1',
      question: '是否引入「破雾快照」术语来区分迷雾清单与草稿节点？',
      options: [
        { label: '采纳新术语并写入 GLOSSARY.md', recommended: true },
        { label: '暂不新增术语' },
      ],
      domainProposals: [
        {
          id: 'p-glossary-1',
          target: 'glossary' as const,
          action: 'add' as const,
          term: '破雾快照（Fog Snapshot）',
          definition: '记录探索地图尚未明确条目与超出范围边界的结构化快照。',
          avoid: ['虚线草稿卡', '待办堆'],
          whenSelectedOption: '采纳新术语并写入 GLOSSARY.md',
        },
      ],
    },
  ];

  const adopted = collectAdoptedDomainProposals(roundQuestions, [
    { id: 'q1', selected: ['采纳新术语并写入 GLOSSARY.md'] },
  ]);
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0].term, '破雾快照（Fog Snapshot）');

  const skipped = collectAdoptedDomainProposals(roundQuestions, [
    { id: 'q1', selected: ['暂不新增术语'] },
  ]);
  assert.equal(skipped.length, 0);
});

test('extracts applied domain receipts from session JSONL logs, deduplicates, and marks undo cleanly', () => {
  const receiptPayload = {
    receipt: {
      schema_version: 'domain-doc-receipt/1',
      receiptId: 'rcpt-abc123',
      appliedAt: '2026-11-30T03:10:00Z',
      target: 'glossary',
      action: 'add',
      summary: '新增术语「破雾快照」（GLOSSARY.md）',
      relativePath: 'GLOSSARY.md',
      diff: { addedCount: 3, removedCount: 0, lines: [{ kind: 'added', text: '**破雾快照**:' }] },
      undone: false,
    },
  };
  const log = JSON.stringify({
    type: 'tool/result',
    data: {
      name: 'apply_domain_doc_update',
      message: {
        isError: false,
        content: [{ type: 'text', text: JSON.stringify(receiptPayload) }],
      },
    },
  });

  const extracted = extractDomainReceiptsFromLog(log);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].receiptId, 'rcpt-abc123');

  const decoder = createSessionLogDecoder();
  decoder.appendChunk(log);
  const parsed = decoder.finish();
  assert.deepEqual(extractDomainReceiptsFromLog(parsed), extracted);

  const merged = mergeDomainReceipts(extracted, extracted);
  assert.equal(merged.length, 1);

  const afterUndo = markDomainReceiptUndone(merged, 'rcpt-abc123');
  assert.equal(afterUndo[0].undone, true);
});

test('keeps free Thought Nodes inside or outside a Wayfinder map out of blocked/frontier projection and preserves >= 370px vertical step', () => {
  const freeThought: WorkbenchNode = {
    id: 'n-free-thought-inside-map',
    position: { x: 180, y: 180 },
    data: {
      kind: 'thought',
      question: '自由旁路思考：要不要顺便看看 GPU 加速？',
      response: '仅用于发散，不应混入探索地图前沿。',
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
      isRoot: true,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
    },
  };

  const snapshot: PhytoryWorkspaceSnapshot = {
    schemaVersion: 1,
    workspaceId: 'ws-wf',
    workspacePath: '/tmp/ws-wf',
    initialized: true,
    isGitRepo: true,
    gitHead: 'abc1234',
    hasGlossary: true,
    hasAdrDir: true,
    revision: 2,
    workItems: [
      {
        id: 'eff-1111aaaa',
        schemaVersion: 1,
        kind: 'effort',
        domain: 'planning',
        title: '探索地图：批校正',
        state: 'open',
        relativePath: '.phytory/work/efforts/batch-cal/map.md',
        slug: 'batch-cal',
        parentSlug: null,
        parentId: null,
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        destination: '定稿单机批校正规格',
        decisionsSoFar: [],
        fogItems: [{ id: 'fog-1', text: '确定离线缓存大小上限' }],
        outOfScopeItems: [],
        extensions: {},
        body: '',
        etag: 'e1',
        mtimeMs: 1,
      },
      {
        id: 'dec-1111aaaa',
        schemaVersion: 1,
        kind: 'decision',
        domain: 'planning',
        title: '决策 1：主干算法',
        state: 'open',
        relativePath: '.phytory/work/efforts/batch-cal/issues/01-algo.md',
        slug: '01-algo',
        parentSlug: 'batch-cal',
        parentId: 'eff-1111aaaa',
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        decisionType: 'grilling',
        executionMode: 'hitl',
        extensions: {},
        body: '',
        etag: 'e2',
        mtimeMs: 2,
      },
      {
        id: 'dec-2222bbbb',
        schemaVersion: 1,
        kind: 'decision',
        domain: 'planning',
        title: '决策 2：内存基线调研',
        state: 'open',
        relativePath: '.phytory/work/efforts/batch-cal/issues/02-memory.md',
        slug: '02-memory',
        parentSlug: 'batch-cal',
        parentId: 'eff-1111aaaa',
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        decisionType: 'research',
        executionMode: 'afk',
        extensions: {},
        body: '',
        etag: 'e3',
        mtimeMs: 3,
      },
    ],
    dependencyEdges: [],
    blockedMap: {},
    frontierIds: ['dec-1111aaaa', 'dec-2222bbbb'],
    attentionIds: [],
    wikiPages: [],
    artifacts: [],
    outOfScope: [],
    parseErrors: [],
    activeLeases: {},
    recoverableIds: [],
  };

  const merged = mergeWorkItemProjection([freeThought], [], snapshot);
  const keptThought = merged.nodes.find((n) => n.id === freeThought.id);
  assert.ok(keptThought);
  assert.equal(keptThought.data.workItemProjection, undefined);

  const dec1 = merged.nodes.find((n) => n.id === workItemNodeId('dec-1111aaaa'));
  const dec2 = merged.nodes.find((n) => n.id === workItemNodeId('dec-2222bbbb'));
  assert.ok(dec1 && dec2);
  assert.ok(
    Math.abs(dec2.position.y - dec1.position.y) >= 370,
    `same-column decision tickets must maintain >= 370px vertical spacing (got ${Math.abs(dec2.position.y - dec1.position.y)})`,
  );
  assert.ok(WORK_ITEM_VERTICAL_STEP >= 370);
});
