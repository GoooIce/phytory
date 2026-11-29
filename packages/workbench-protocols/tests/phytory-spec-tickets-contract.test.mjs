import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SLICE_PATTERNS,
  SPEC_ENTRY_MODES,
  SPEC_TICKETS_API_BASE,
  buildSliceMarkdownBody,
  buildSpecMarkdownBody,
  computeSliceTopologicalLayers,
  evaluateWayfinderSpecGate,
  isValidSlicePattern,
  normalizeHandedOffSpecs,
  validateSliceDraftPlan,
} from '../src/phytory-spec-tickets-contract.mjs'

test('exports canonical API base, slice patterns, and entry modes', () => {
  assert.equal(SPEC_TICKETS_API_BASE, '/thoughtdag/api/phytory/spec-tickets')
  assert.deepEqual([...SLICE_PATTERNS], ['vertical', 'expand', 'migrate', 'contract'])
  assert.deepEqual([...SPEC_ENTRY_MODES], ['session', 'map'])
  assert.equal(isValidSlicePattern('vertical'), true)
  assert.equal(isValidSlicePattern('expand'), true)
  assert.equal(isValidSlicePattern('migrate'), true)
  assert.equal(isValidSlicePattern('contract'), true)
  assert.equal(isValidSlicePattern('horizontal'), false)
})

test('evaluateWayfinderSpecGate blocks by default when open decision tickets remain and unlocks with Out of Scope deferral when confirmed', () => {
  const readiness = {
    effort: { id: 'eff-1', slug: 'batch-cal', title: '批次校准探索' },
    openTickets: [
      { id: 'dec-open1', title: '确认离线缓存上限', decisionType: 'grilling' },
    ],
    resolvedTickets: [
      { id: 'dec-done1', title: '确认误差口径', decisionType: 'grilling' },
    ],
    fogItems: [
      { id: 'fog-1', text: '是否支持多节点集群' },
    ],
  }

  const blocked = evaluateWayfinderSpecGate(readiness, { allowPartial: false })
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.code, 'OPEN_DECISIONS_REMAIN')
  assert.equal(blocked.openTickets.length, 1)
  assert.equal(blocked.openTickets[0].id, 'dec-open1')

  const partial = evaluateWayfinderSpecGate(readiness, { allowPartial: true })
  assert.equal(partial.blocked, false)
  assert.equal(partial.isPartialSpec, true)
  assert.equal(partial.deferredOutOfScope.length, 2)
  assert.ok(partial.deferredOutOfScope.some((line) => line.includes('dec-open1') && line.includes('确认离线缓存上限')))
  assert.ok(partial.deferredOutOfScope.some((line) => line.includes('是否支持多节点集群')))

  const clean = evaluateWayfinderSpecGate({ ...readiness, openTickets: [], fogItems: [] }, { allowPartial: false })
  assert.equal(clean.blocked, false)
  assert.equal(clean.isPartialSpec, false)
  assert.deepEqual(clean.deferredOutOfScope, [])
})

test('buildSpecMarkdownBody preserves all resolved decision full bodies, research excerpts, prototype excerpts, seam, and Out of Scope', () => {
  const md = buildSpecMarkdownBody({
    title: '单细胞批次校准规格',
    sourceMode: 'map',
    sourceSummary: '来自探索地图 batch-cal',
    problemStatement: '建立单机可复现的批次校准规格。',
    resolvedDecisions: [
      {
        id: 'dec-a1',
        title: '确认校准误差口径',
        decisionType: 'grilling',
        body: '完整决策正文：LISI 指标必须不低于 0.85，且不允许改变原始计数矩阵。',
      },
    ],
    researchExcerpts: [
      {
        relativePath: '.phytory/work/efforts/batch-cal/research/harmony-mem.md',
        title: 'Harmony 内存基线',
        content: '50 万细胞峰值内存 11.4 GB，单机 32 GB 安全运行。',
      },
    ],
    prototypeExcerpts: [
      {
        title: '原型校验：增量进度条',
        summary: '验证了按批次流式上报进度的交互模型。',
      },
    ],
    outOfScopeItems: ['云端多租户计费'],
    deferredOutOfScope: ['[dec-open1] 确认离线缓存上限（待后续局部规格收口）'],
    verificationSeam: '通过宿主 HTTP 路由与真实临时工作区端到端验证批次校准输出和校验和。',
    isPartialSpec: true,
  })

  assert.match(md, /## Problem Statement/)
  assert.match(md, /LISI 指标必须不低于 0\.85/)
  assert.match(md, /50 万细胞峰值内存 11\.4 GB/)
  assert.match(md, /按批次流式上报进度/)
  assert.match(md, /## Verification Seam/)
  assert.match(md, /宿主 HTTP 路由与真实临时工作区/)
  assert.match(md, /## Out of Scope/)
  assert.match(md, /云端多租户计费/)
  assert.match(md, /dec-open1/)
})

test('validateSliceDraftPlan orders vertical slices topologically, rejects cycles, and rejects triage labels', () => {
  const valid = validateSliceDraftPlan([
    {
      draftKey: 's2',
      title: '前端投影与前沿高亮',
      delivery: '在规格区域框按拓扑层展示切片与前沿按钮',
      slicePattern: 'vertical',
      blockedByDraftKeys: ['s1'],
    },
    {
      draftKey: 's1',
      title: '宿主协议与原子落盘',
      delivery: '完成锁稿与两阶段写盘 HTTP 路由',
      slicePattern: 'vertical',
      blockedByDraftKeys: [],
    },
  ], { planMode: 'vertical' })

  assert.equal(valid.ok, true)
  assert.deepEqual(valid.orderedSlices.map((s) => s.draftKey), ['s1', 's2'])
  assert.equal(valid.layerByDraftKey.s1, 0)
  assert.equal(valid.layerByDraftKey.s2, 1)

  const cyclic = validateSliceDraftPlan([
    { draftKey: 'a', title: 'A', delivery: 'dA', slicePattern: 'vertical', blockedByDraftKeys: ['b'] },
    { draftKey: 'b', title: 'B', delivery: 'dB', slicePattern: 'vertical', blockedByDraftKeys: ['a'] },
  ], { planMode: 'vertical' })
  assert.equal(cyclic.ok, false)
  assert.equal(cyclic.code, 'DEPENDENCY_CYCLE')

  const triageLeak = validateSliceDraftPlan([
    {
      draftKey: 's1',
      title: '非法带接诊标签',
      delivery: 'delivery',
      slicePattern: 'vertical',
      blockedByDraftKeys: [],
      labels: ['ready-for-agent'],
    },
  ], { planMode: 'vertical' })
  assert.equal(triageLeak.ok, false)
  assert.equal(triageLeak.code, 'TRIAGE_LABEL_FORBIDDEN')
})

test('validateSliceDraftPlan supports wide-refactor expand -> parallel migrate -> contract and enforces phase order', () => {
  const validRefactor = validateSliceDraftPlan([
    {
      draftKey: 'c1',
      title: '收缩旧接口并移除兼容层',
      delivery: '删除旧字段并确认全量测试通过',
      slicePattern: 'contract',
      blockedByDraftKeys: ['m1', 'm2'],
    },
    {
      draftKey: 'm1',
      title: '迁移宿主存储调用方',
      delivery: '宿主层切换至新契约字段',
      slicePattern: 'migrate',
      blockedByDraftKeys: ['e1'],
    },
    {
      draftKey: 'm2',
      title: '迁移画布渲染调用方',
      delivery: '前端组件切换至新契约字段',
      slicePattern: 'migrate',
      blockedByDraftKeys: ['e1'],
    },
    {
      draftKey: 'e1',
      title: '扩展双读双写共享契约',
      delivery: '新增兼容契约并通过现有全量测试',
      slicePattern: 'expand',
      blockedByDraftKeys: [],
    },
  ], { planMode: 'wide-refactor' })

  assert.equal(validRefactor.ok, true)
  assert.equal(validRefactor.orderedSlices[0].draftKey, 'e1')
  assert.equal(validRefactor.orderedSlices[3].draftKey, 'c1')
  assert.equal(validRefactor.layerByDraftKey.e1, 0)
  assert.equal(validRefactor.layerByDraftKey.m1, 1)
  assert.equal(validRefactor.layerByDraftKey.m2, 1)
  assert.equal(validRefactor.layerByDraftKey.c1, 2)

  // Invalid: contract does not depend on migrate / expand
  const brokenRefactor = validateSliceDraftPlan([
    { draftKey: 'e1', title: '扩展', delivery: 'd', slicePattern: 'expand', blockedByDraftKeys: [] },
    { draftKey: 'c1', title: '收缩', delivery: 'd', slicePattern: 'contract', blockedByDraftKeys: [] },
  ], { planMode: 'wide-refactor' })
  assert.equal(brokenRefactor.ok, false)
  assert.equal(brokenRefactor.code, 'INVALID_WIDE_REFACTOR_ORDER')
})

test('computeSliceTopologicalLayers computes left-to-right columns on persisted work items and detects cycles', () => {
  const result = computeSliceTopologicalLayers([
    { id: 'slc-1', blockedBy: [], relativePath: '.phytory/work/specs/demo/issues/01-expand.md' },
    { id: 'slc-2', blockedBy: ['slc-1'], relativePath: '.phytory/work/specs/demo/issues/02-migrate-a.md' },
    { id: 'slc-3', blockedBy: ['slc-1'], relativePath: '.phytory/work/specs/demo/issues/03-migrate-b.md' },
    { id: 'slc-4', blockedBy: ['slc-2', 'slc-3'], relativePath: '.phytory/work/specs/demo/issues/04-contract.md' },
  ])
  assert.equal(result.hasCycle, false)
  assert.deepEqual(result.layerById, { 'slc-1': 0, 'slc-2': 1, 'slc-3': 1, 'slc-4': 2 })
  assert.equal(result.maxLayer, 2)

  const cyclic = computeSliceTopologicalLayers([
    { id: 'slc-a', blockedBy: ['slc-b'] },
    { id: 'slc-b', blockedBy: ['slc-a'] },
  ])
  assert.equal(cyclic.hasCycle, true)
})

test('normalizeHandedOffSpecs deduplicates pointers and buildSliceMarkdownBody formats clean execution slice body', () => {
  const normalized = normalizeHandedOffSpecs([
    { spec_id: 'spc-1', spec_slug: 'batch-cal', title: '批次校准规格', relative_path: '.phytory/work/specs/batch-cal/spec.md', state: 'draft' },
    { specId: 'spc-1', specSlug: 'batch-cal', title: '批次校准规格', relativePath: '.phytory/work/specs/batch-cal/spec.md', state: 'locked' },
  ])
  assert.equal(normalized.length, 1)
  assert.equal(normalized[0].state, 'locked')

  const body = buildSliceMarkdownBody(
    {
      title: '扩展双读契约',
      delivery: '兼容新旧字段并保持回归测试通过',
      slicePattern: 'expand',
      acceptanceCriteria: ['旧调用方零回归', '新字段校验通过'],
    },
    {
      specId: 'spc-1',
      specSlug: 'batch-cal',
      specTitle: '批次校准规格',
      verificationSeam: '通过宿主 HTTP 路由验证落盘',
    },
  )
  assert.match(body, /spc-1/)
  assert.match(body, /slice_pattern.*expand/)
  assert.match(body, /旧调用方零回归/)
  assert.match(body, /通过宿主 HTTP 路由验证落盘/)
})
