import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DECISION_EXECUTION_MODES,
  DECISION_TYPES,
  MAX_NON_RESEARCH_TICKETS_PER_SESSION,
  WAYFINDER_API_BASE,
  canDispatchDecisionViaSubagent,
  defaultExecutionModeForDecisionType,
  isValidDecisionType,
  normalizeDecisionsSoFar,
  requiresFreshTopLevelSession,
  syncWayfinderMapBodySections,
} from '../src/phytory-wayfinder-contract.mjs'

test('routes the four decision ticket types strictly between Fresh top-level session and queued Fresh subagent', () => {
  assert.deepEqual(DECISION_TYPES, ['grilling', 'research', 'prototype', 'task'])
  assert.deepEqual(DECISION_EXECUTION_MODES, ['hitl', 'afk'])
  assert.equal(MAX_NON_RESEARCH_TICKETS_PER_SESSION, 1)
  assert.equal(WAYFINDER_API_BASE, '/thoughtdag/api/phytory/wayfinder')

  assert.equal(isValidDecisionType('grilling'), true)
  assert.equal(isValidDecisionType('research'), true)
  assert.equal(isValidDecisionType('prototype'), true)
  assert.equal(isValidDecisionType('task'), true)
  assert.equal(isValidDecisionType('slice'), false)

  assert.equal(defaultExecutionModeForDecisionType('grilling'), 'hitl')
  assert.equal(defaultExecutionModeForDecisionType('prototype'), 'hitl')
  assert.equal(defaultExecutionModeForDecisionType('task'), 'hitl')
  assert.equal(defaultExecutionModeForDecisionType('research'), 'afk')

  // HITL tickets require Fresh top-level session and cannot be silently dispatched as subagents
  assert.equal(requiresFreshTopLevelSession('grilling', 'hitl'), true)
  assert.equal(requiresFreshTopLevelSession('prototype', 'hitl'), true)
  assert.equal(requiresFreshTopLevelSession('task', 'hitl'), true)
  assert.equal(canDispatchDecisionViaSubagent('grilling', 'hitl'), false)
  assert.equal(canDispatchDecisionViaSubagent('prototype', 'hitl'), false)
  assert.equal(canDispatchDecisionViaSubagent('task', 'hitl'), false)

  // Research and AFK task tickets are eligible for concurrent Fresh subagent dispatch
  assert.equal(canDispatchDecisionViaSubagent('research', 'afk'), true)
  assert.equal(canDispatchDecisionViaSubagent('research'), true)
  assert.equal(canDispatchDecisionViaSubagent('task', 'afk'), true)
  assert.equal(requiresFreshTopLevelSession('research', 'afk'), false)
  assert.equal(requiresFreshTopLevelSession('task', 'afk'), false)
})

test('syncs Wayfinder map.md sections (Decisions so far, Not yet specified, Out of scope) losslessly', () => {
  const initialBody = `# 课题探索地图

补充说明：面向单细胞批次校准方案。

## Decisions so far

- （暂无已决指针）

## Not yet specified

- 候选归一化方法的内存上限
- 离线缓存格式

## Out of scope

- 多节点集群调度
`
  const decisionsSoFar = normalizeDecisionsSoFar([
    {
      workItemId: 'dec-a1b2c3d4',
      title: '调研 Harmony 与 Scanorama 批校正口径',
      decisionType: 'research',
      summary: '在 50 万细胞基线上 Harmony 峰值内存低 42%，选为默认方案。',
      researchPath: '.phytory/work/efforts/batch-cal/research/harmony-benchmark.md',
      resolvedAt: '2026-11-30T03:00:00Z',
    },
  ])
  const synced = syncWayfinderMapBodySections(initialBody, {
    destination: '确定单机百万细胞批次校正最小可行规格',
    decisionsSoFar,
    fogItems: [{ id: 'fog-2', text: '离线缓存格式' }],
    outOfScopeItems: [
      { id: 'oos-1', text: '多节点集群调度' },
      { id: 'oos-2', text: 'GPU 分布式训练' },
    ],
  })

  assert.match(synced, /补充说明：面向单细胞批次校准方案。/)
  assert.match(synced, /## Decisions so far/)
  assert.match(synced, /dec-a1b2c3d4/)
  assert.match(synced, /harmony-benchmark\.md/)
  assert.match(synced, /## Not yet specified/)
  assert.match(synced, /- 离线缓存格式/)
  assert.doesNotMatch(synced, /候选归一化方法的内存上限/)
  assert.match(synced, /## Out of scope/)
  assert.match(synced, /- GPU 分布式训练/)
})
