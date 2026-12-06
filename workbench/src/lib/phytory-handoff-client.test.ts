import assert from 'node:assert/strict';
import test from 'node:test';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import {
  buildFreshHandoffCanvasAddition,
  createHandoffPacketApi,
  detectDirectHandoffOrWaitWhatCommand,
  requestWaitWhat,
} from './phytory-handoff-client.ts';
import type { HandoffPacket } from '../../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import type { WorkbenchNode } from './model.ts';

function makeSourceNode(id: string): WorkbenchNode {
  return {
    id,
    position: { x: 100, y: 120 },
    data: {
      kind: 'thought',
      question: '阶段一：调研认证协议',
      response: '已完成调研，准备交接。',
      summary: '认证调研收口',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 152_000,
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
      dshSessionId: 'sess-src-1',
      dshPreset: 'standard',
      dshTurnState: 'completed',
    },
  };
}

test('detectDirectHandoffOrWaitWhatCommand recognizes canonical commands and rejects the retired handoff alias', () => {
  assert.deepEqual(detectDirectHandoffOrWaitWhatCommand('/wait-what 什么是验证接缝'), {
    command: 'wait-what',
    arg: '什么是验证接缝',
  });
  assert.deepEqual(detectDirectHandoffOrWaitWhatCommand('/wait-what'), {
    command: 'wait-what',
    arg: '',
  });
  assert.deepEqual(detectDirectHandoffOrWaitWhatCommand('/handoff 准备进入规格冻结'), {
    command: 'handoff',
    arg: '准备进入规格冻结',
  });
  assert.equal(detectDirectHandoffOrWaitWhatCommand('/claude-handoff 导出给外部窗口'), null);
  assert.equal(detectDirectHandoffOrWaitWhatCommand('/to-spec 冻结规格'), null);
});

test('buildFreshHandoffCanvasAddition spawns a Fresh top-level session node linked via non-blocking provenance edge', () => {
  const source = makeSourceNode('thought-src-1');
  const packet: HandoffPacket = {
    id: 'ho-01',
    schemaVersion: 'phytory-handoff/1',
    title: '交接：进入规格定稿',
    createdAt: '2026-04-01T10:00:00.000Z',
    sourceNodeId: source.id,
    sourceSessionId: 'sess-src-1',
    workspaceId: 'ws-demo',
    storageTier: 'runtime',
    relativePath: '.phytory/runtime/handoffs/01-to-spec.md',
    exportPath: null,
    summary: '已完成前置调研，可在新窗口直接冻结规格。',
    currentState: ['决策票均已结案'],
    nextSteps: ['启动 /to-spec'],
    pointers: [{ label: '百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }],
    suggestedSkills: [{ skill: 'to-spec', reason: '冻结规格' }],
    redactionSummary: { totalRedacted: 1, categories: ['api-key'] },
  };

  const added = buildFreshHandoffCanvasAddition({
    sourceNode: source,
    packet,
    freshSessionId: 'fresh-sess-42',
    handoffPrompt: '请按交接包继续',
    newNodeId: 'handoff-fresh-1',
  });

  assert.equal(added.node.id, 'handoff-fresh-1');
  assert.equal(added.node.data.dshSessionId, 'fresh-sess-42');
  assert.equal(added.node.data.tokenCount, 0);
  assert.equal(added.node.data.isRoot, true);
  assert.equal(added.node.data.workItemId, undefined, 'Fresh handoff session must stay outside work-item DAG');
  assert.ok(added.node.position.x > source.position.x);

  assert.ok(added.provenanceEdge);
  assert.equal(added.provenanceEdge.source, source.id);
  assert.equal(added.provenanceEdge.target, 'handoff-fresh-1');
  assert.equal(added.provenanceEdge.data.edgeRole, 'provenance');
  assert.equal(added.provenanceEdge.data.isCrossLink, true);
});

test('handoff client routes through injected transport and throws HostApiError preserving status/code/details', async () => {
  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory-handoff/wait-what': {
      body: {
        zeroDiskWrite: true,
        zeroNewNode: true,
        matchedTerms: [],
        explanation: '隔离外部验收与内部实现的高层测试边界',
      },
    },
    'POST /thoughtdag/api/phytory-handoff/create': {
      status: 422,
      body: {
        error: '缺少交接摘要上下文',
        code: 'HANDOFF_CONTEXT_EMPTY',
        missingFields: ['summary'],
      },
    },
  });

  const explanation = await requestWaitWhat({ workspaceId: 'ws-1', query: '验证接缝' }, { transport });
  assert.equal(explanation.zeroDiskWrite, true);
  assert.equal(explanation.zeroNewNode, true);
  assert.equal(explanation.explanation, '隔离外部验收与内部实现的高层测试边界');
  assert.equal(transport.requests[0].pathname, '/thoughtdag/api/phytory-handoff/wait-what');

  await assert.rejects(
    () => createHandoffPacketApi({ workspaceId: 'ws-1' }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 422);
      assert.equal(error.code, 'HANDOFF_CONTEXT_EMPTY');
      assert.equal(error.message, '缺少交接摘要上下文');
      assert.deepEqual(error.details?.missingFields, ['summary']);
      return true;
    },
  );
});
