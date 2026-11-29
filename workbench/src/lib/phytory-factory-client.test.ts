import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFactoryPipelineCanvasNode,
  detectDirectSoftwareFactoryCommand,
  isFactoryPipelineCanvasNode,
  linkFactoryToSourceProvenanceEdge,
  upsertFactoryPipelineCanvasNode,
} from './phytory-factory-client.ts';
import type { WorkbenchNode } from './model.ts';
import type { FactoryBlueprintCardState } from '../../../packages/workbench-protocols/src/phytory-factory-contract.mjs';

function makeFactoryState(overrides: Partial<FactoryBlueprintCardState> = {}): FactoryBlueprintCardState {
  const now = '2026-11-30T00:00:00.000Z';
  return {
    id: 'factory-sc-qc',
    slug: 'sc-qc',
    nodeId: 'factory-pipeline:ws-1:sc-qc',
    workspaceId: 'ws-1',
    relativePath: '.phytory/artifacts/factories/sc-qc.md',
    spec: {
      id: 'factory-sc-qc',
      slug: 'sc-qc',
      title: '单细胞质控批量工厂',
      status: 'draft',
      activation_stage: 'draft',
      executor_kind: 'local',
      local_slots: {
        tracker: '.phytory/work/',
        repository: 'local-git-or-sandbox',
        runner: 'dsh-fresh-sandbox',
        observability: '.phytory/runtime/runs/',
      },
      external_executors: [],
      five_questions: {
        trigger_source: '',
        read_write_boundary: '',
        downstream_outputs: '',
        human_reentry_point: '',
        idempotency_key: '',
      },
      entry_sources: [],
      three_brakes: {
        brake1: { enabled: false, profile: 'research', checks: [] },
        brake2: { enabled: false, dual_axis_review: true },
        brake3: { enabled: false, human_reentry_brief: true },
      },
      retry_limit: 2,
      created_at: now,
      updated_at: now,
    },
    body: '# 单细胞质控批量工厂',
    gate: {
      passed: false,
      canMarkValidated: false,
      canActivate: false,
      missingQuestions: ['trigger_source'],
      missingEntryDedup: ['entry_sources'],
      missingBrakes: ['brake1', 'brake2', 'brake3'],
      retryLimitViolation: false,
      userOnlyViolations: [],
      reasons: ['缺少五问答案'],
    },
    pipelineGraph: {
      isolatedFromWorkItemDag: true,
      nodes: [
        { id: 'trigger', label: 'Trigger 触发源', detail: '', status: 'blocked' },
        { id: 'stateless_run', label: '一次性无状态 Run', detail: '', status: 'idle' },
        { id: 'brake1', label: '刹车 1 · 确定性门禁', detail: '', status: 'missing' },
        { id: 'brake2', label: '刹车 2 · 冷眼独立复核', detail: '', status: 'missing' },
        { id: 'brake3', label: '刹车 3 · 人类重入决策简报', detail: '', status: 'missing' },
      ],
      edges: [
        { from: 'trigger', to: 'stateless_run', label: '幂等去重' },
        { from: 'stateless_run', to: 'brake1', label: '沙箱产物' },
        { from: 'brake1', to: 'brake2', label: '重试 ≤ 2' },
        { from: 'brake2', to: 'brake3', label: '决策简报' },
      ],
    },
    completedReadonlyRuns: 0,
    consecutiveFailures: 0,
    circuitBreakerOpen: false,
    lockHeld: false,
    lockPath: '.phytory/runtime/locks/factory-sc-qc.lock',
    pendingBrake3Run: null,
    latestRun: null,
    runs: [],
    exportedTemplates: [],
    updatedAt: now,
    ...overrides,
  };
}

test('detectDirectSoftwareFactoryCommand recognizes /software-factory commands cleanly', () => {
  assert.deepEqual(detectDirectSoftwareFactoryCommand('/software-factory'), {
    command: 'software-factory',
    arg: '',
  });
  assert.deepEqual(detectDirectSoftwareFactoryCommand('  /software-factory 单细胞批跑质控  '), {
    command: 'software-factory',
    arg: '单细胞批跑质控',
  });
  assert.equal(detectDirectSoftwareFactoryCommand('/loop-me 巡检'), null);
  assert.equal(detectDirectSoftwareFactoryCommand('普通讨论 /software-factory'), null);
});

test('buildFactoryPipelineCanvasNode creates independent region frame outside work-item DAG and connects via non-blocking provenance edge', () => {
  const sourceNode: WorkbenchNode = {
    id: 'periodic-loop:ws-1:raw-loop',
    position: { x: 100, y: 120 },
    data: {
      kind: 'thought',
      question: '写态周期循环',
      response: '',
      summary: '写态周期循环',
      topic: 'periodic-loop',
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
      createdAt: '',
      modifiedAt: '',
      highlights: [],
      highlightCount: 0,
      isRoot: true,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      dshPreset: 'standard',
      dshTurnState: 'completed',
    },
  };

  const factory = makeFactoryState();
  const node = buildFactoryPipelineCanvasNode(factory, [sourceNode]);
  assert.equal(isFactoryPipelineCanvasNode(node), true);
  assert.equal(node.id, factory.nodeId);
  assert.equal(node.data.workItemId, undefined);
  assert.equal(node.data.workItemProjection, undefined);
  assert.equal(node.data.factoryPipeline?.spec.status, 'draft');

  const upserted = upsertFactoryPipelineCanvasNode([sourceNode], factory);
  assert.equal(upserted.length, 2);

  const updatedState = makeFactoryState({
    spec: { ...factory.spec, status: 'validated' },
  });
  const upsertedAgain = upsertFactoryPipelineCanvasNode(upserted, updatedState);
  assert.equal(upsertedAgain.length, 2);
  assert.equal(
    upsertedAgain.find((n) => n.id === factory.nodeId)?.data.factoryPipeline?.spec.status,
    'validated',
  );

  const edges = linkFactoryToSourceProvenanceEdge([], upsertedAgain, factory, sourceNode.id);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].source, sourceNode.id);
  assert.equal(edges[0].target, factory.nodeId);
  assert.equal(edges[0].data?.edgeRole, 'provenance');
  assert.equal(edges[0].data?.isCrossLink, true);
});
