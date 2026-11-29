import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChiefCanvasNode,
  isChiefCanvasNode,
  upsertChiefCanvasNode,
} from './phytory-chief-client.ts';
import { isWorkItemProjectionNode } from './phytory-projection.ts';
import type { ChiefOfStaffState } from '../../../packages/workbench-protocols/src/phytory-chief-contract.mjs';

function makeChiefState(overrides: Partial<ChiefOfStaffState> = {}): ChiefOfStaffState {
  return {
    chiefId: 'chief-workspace',
    nodeId: 'chief-of-staff:workspace:ws-demo',
    scope: 'workspace',
    workspaceId: 'ws-demo',
    effortSlug: null,
    title: '工作区主控台',
    sessionId: 'chief-sess-1',
    tokenCount: 155_000,
    wikiIndexPath: '.phytory/wiki/index.md',
    wikiIndexReadAt: '2026-04-01T10:00:00.000Z',
    wikiPageCount: 3,
    staleWikiCount: 1,
    completedSubagentCount: 4,
    briefs: [],
    proposals: [],
    sessionHistory: [],
    updatedAt: '2026-04-01T10:05:00.000Z',
    ...overrides,
  };
}

test('buildChiefCanvasNode creates a pinned top-level node outside the work-item blocking DAG', () => {
  const chief = makeChiefState();
  const node = buildChiefCanvasNode(chief, []);

  assert.equal(node.id, 'chief-of-staff:workspace:ws-demo');
  assert.equal(isChiefCanvasNode(node), true);
  assert.equal(isWorkItemProjectionNode(node), false, 'Chief node must NEVER enter blocking work-item DAG');
  assert.equal(node.data.workItemId, undefined);
  assert.equal(node.data.tokenCount, 155_000);
  assert.equal(node.data.chiefOfStaff?.scope, 'workspace');
});

test('upsertChiefCanvasNode maintains workspace singleton idempotently and allows per-map topic chief derivation', () => {
  const wsChief = makeChiefState();
  const afterFirst = upsertChiefCanvasNode([], wsChief);
  assert.equal(afterFirst.length, 1);

  // Upserting same workspace chief without rollover preserves live tokenCount and position
  const moved = [{ ...afterFirst[0]!, position: { x: 240, y: 80 } }];
  const afterWikiRead = upsertChiefCanvasNode(moved, { ...wsChief, tokenCount: 0, sessionId: null });
  assert.equal(afterWikiRead.length, 1);
  assert.deepEqual(afterWikiRead[0]!.position, { x: 240, y: 80 });
  assert.equal(afterWikiRead[0]!.data.tokenCount, 155_000, 'non-rollover update must preserve live tokenCount');

  // Upserting after rollover resets tokenCount to 0 and swaps in fresh sessionId
  const afterSecond = upsertChiefCanvasNode(afterWikiRead, {
    ...wsChief,
    tokenCount: 0,
    sessionId: 'chief-fresh-2',
    sessionHistory: [{
      sessionId: 'chief-sess-1',
      archivedAt: '2026-04-01T10:10:00.000Z',
      tokensAtRollover: 155_000,
      handoffPath: '.phytory/runtime/handoffs/01-chief.md',
      wikiAnchorPath: '.phytory/wiki/chief-consensus.md',
      summary: '阶段滚动接续',
    }],
  });
  assert.equal(afterSecond.length, 1);
  assert.deepEqual(afterSecond[0]!.position, { x: 240, y: 80 });
  assert.equal(afterSecond[0]!.data.tokenCount, 0);
  assert.equal(afterSecond[0]!.data.chiefOfStaff?.sessionId, 'chief-fresh-2');

  // Deriving a per-map topic chief adds a distinct node sharing `.phytory/wiki/`
  const mapChief = makeChiefState({
    chiefId: 'chief-map-drift',
    nodeId: 'chief-of-staff:map:ws-demo:drift',
    scope: 'map',
    effortSlug: 'drift',
    title: '课题主控 · 批次漂移',
    tokenCount: 18_000,
  });
  const afterMap = upsertChiefCanvasNode(afterSecond, mapChief);
  assert.equal(afterMap.length, 2);
  assert.equal(afterMap.filter(isChiefCanvasNode).length, 2);
  assert.equal(afterMap.filter(isWorkItemProjectionNode).length, 0);
});
