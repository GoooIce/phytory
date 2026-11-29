import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPeriodicLoopCanvasNode,
  detectDirectLoopMeCommand,
  isPeriodicLoopCanvasNode,
  linkLoopToChiefProvenanceEdge,
  upsertPeriodicLoopCanvasNode,
} from './phytory-loops-client.ts';
import type { PeriodicLoopCardState } from '../../../packages/workbench-protocols/src/phytory-loops-contract.mjs';
import type { WorkbenchNode } from './model.ts';

function makeLoopState(overrides: Partial<PeriodicLoopCardState> = {}): PeriodicLoopCardState {
  return {
    id: 'loop-wiki-lint',
    slug: 'wiki-lint',
    nodeId: 'periodic-loop:ws-1:wiki-lint',
    workspaceId: 'ws-1',
    relativePath: '.phytory/artifacts/loops/wiki-lint.md',
    spec: {
      id: 'loop-wiki-lint',
      slug: 'wiki-lint',
      title: '工作区百科只读巡检',
      trigger_type: 'event',
      event_source: 'wiki-updated',
      debounce_ms: 1500,
      max_runs_per_hour: 6,
      checkpoint_policy: 'push-right-brief',
      status: 'draft',
      read_only: true,
      check_kind: 'wiki-lint',
      pre_steps: ['读取 .phytory/wiki/index.md', '检查锚点漂移'],
      created_at: '2026-11-29T00:00:00.000Z',
      updated_at: '2026-11-29T00:00:00.000Z',
    },
    body: '# 工作区百科只读巡检',
    lastRunAt: null,
    lastRunStatus: 'idle',
    consecutiveFailures: 0,
    circuitBreakerOpen: false,
    lockHeld: false,
    lockPath: '.phytory/runtime/locks/loop-wiki-lint.lock',
    missedDigest: null,
    latestBrief: null,
    briefs: [],
    updatedAt: '2026-11-29T00:00:00.000Z',
    ...overrides,
  };
}

describe('phytory-loops-client (/loop-me canvas projection & non-blocking chief edge)', () => {
  it('detects direct /loop-me commands accurately', () => {
    assert.deepEqual(detectDirectLoopMeCommand('/loop-me 每周巡检工作区百科'), {
      command: 'loop-me',
      arg: '每周巡检工作区百科',
    });
    assert.deepEqual(detectDirectLoopMeCommand('/loop-me'), {
      command: 'loop-me',
      arg: '',
    });
    assert.equal(detectDirectLoopMeCommand('/software-factory 批量流水线'), null);
    assert.equal(detectDirectLoopMeCommand('普通提问'), null);
  });

  it('projects periodic loop as a non-blocking canvas node outside work-item DAG and links to Chief via provenance edge', () => {
    const chiefNode: WorkbenchNode = {
      id: 'chief-of-staff:workspace:ws-1',
      position: { x: 40, y: 40 },
      data: {
        kind: 'thought',
        question: '工作区主控台',
        response: '',
        summary: '工作区主控台',
        topic: 'chief-of-staff',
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
        createdAt: '2026-11-29T00:00:00.000Z',
        modifiedAt: '2026-11-29T00:00:00.000Z',
        highlights: [],
        highlightCount: 0,
        isRoot: true,
        isBranch: false,
        isEvaluator: false,
        importSource: false,
      },
    };

    const loop = makeLoopState();
    const node = buildPeriodicLoopCanvasNode(loop, [chiefNode]);
    assert.equal(isPeriodicLoopCanvasNode(node), true);
    assert.equal(node.data.workItemId, undefined);
    assert.equal(node.data.periodicLoop?.spec.status, 'draft');

    const upserted = upsertPeriodicLoopCanvasNode([chiefNode], loop);
    assert.equal(upserted.length, 2);
    // Upserting again updates in place without duplicating
    const upsertedAgain = upsertPeriodicLoopCanvasNode(
      upserted,
      makeLoopState({ spec: { ...loop.spec, status: 'active' } }),
    );
    assert.equal(upsertedAgain.length, 2);
    assert.equal(
      upsertedAgain.find((n) => n.id === loop.nodeId)?.data.periodicLoop?.spec.status,
      'active',
    );

    const edges = linkLoopToChiefProvenanceEdge([], upserted, loop);
    assert.equal(edges.length, 1);
    assert.equal(edges[0].source, chiefNode.id);
    assert.equal(edges[0].target, loop.nodeId);
    assert.equal(edges[0].data?.edgeRole, 'provenance');
    // Idempotent when called again
    assert.equal(linkLoopToChiefProvenanceEdge(edges, upserted, loop).length, 1);
  });
});
