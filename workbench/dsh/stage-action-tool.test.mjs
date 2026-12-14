import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStageActionTool, registerStageActionTool } from './stage-action-tool.mjs'

test('emit_stage_action validates and emits all 4 initial base read-only actions', async () => {
  const tool = buildStageActionTool()
  assert.equal(tool.name, 'emit_stage_action')

  const focused = await tool.execute({
    action: 'focus_report',
    reportId: 'cohort-overview',
    reason: '查看队列主指标',
  })
  assert.equal(focused.schema_version, 'stage-action/1')
  assert.equal(focused.action, 'focus_report')
  assert.equal(focused.read_only, true)
  assert.equal(focused.reportId, 'cohort-overview')

  const filtered = await tool.execute({
    action: 'set_report_filters',
    reportId: 'cohort-overview',
    filters: { cohort: 'treated', min_score: 0.8, qc_pass: true },
  })
  assert.equal(filtered.schema_version, 'stage-action/1')
  assert.equal(filtered.action, 'set_report_filters')
  assert.equal(filtered.read_only, true)
  assert.deepEqual(filtered.filters, { cohort: 'treated', min_score: 0.8, qc_pass: true })

  const pinned = await tool.execute({
    action: 'pin_report',
    reportId: 'cohort-overview',
    pinned: true,
  })
  assert.equal(pinned.schema_version, 'stage-action/1')
  assert.equal(pinned.action, 'pin_report')
  assert.equal(pinned.pinned, true)
  assert.equal(pinned.read_only, true)

  const composed = await tool.execute({
    action: 'emit_composed_report',
    report: {
      id: 'composed-1',
      title: '敏感性分析对照',
      blocks: [
        { id: 'sum-1', kind: 'summary', title: '结论', markdown: '效应量稳定（p < 0.01）。' },
        { id: 'src-1', kind: 'source', title: '数据来源', payload: { path: 'data/metrics.sqlite' } },
      ],
      table: {
        columns: ['group', 'mean'],
        rows: [{ group: 'ctrl', mean: 1.2 }, { group: 'treated', mean: 2.4 }],
      },
    },
  })
  assert.equal(composed.schema_version, 'stage-action/1')
  assert.equal(composed.action, 'emit_composed_report')
  assert.equal(composed.read_only, true)
  assert.equal(composed.report.title, '敏感性分析对照')
  assert.equal(composed.report.blocks.length, 2)
})

test('emit_stage_action rejects unknown, namespaced, mutating, and unsafe HTML payloads', async () => {
  const tool = buildStageActionTool()

  await assert.rejects(() => tool.execute({ action: 'legacy-pack:highlight_cohort', reportId: 'x' }))
  await assert.rejects(() => tool.execute({ action: 'write_file', reportId: 'x' }))

  await assert.rejects(() => tool.execute({
    action: 'focus_report',
    reportId: 'cohort-overview',
    readOnly: false,
  }))

  await assert.rejects(() => tool.execute({
    action: 'emit_composed_report',
    report: {
      title: 'Unsafe',
      blocks: [{ id: 'b1', kind: 'summary', markdown: '<script>alert(1)</script>' }],
    },
  }))
})

test('registerStageActionTool mounts emit_stage_action onto ctx.tools', () => {
  const registered = []
  const ctx = {
    tools: {
      register(def) {
        registered.push(def)
        return () => {}
      },
    },
    effect: (fn) => fn(),
  }
  registerStageActionTool(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'emit_stage_action')
})

test('emit_stage_action exposes schema and validates 3 ADR-0020 base read-only actions (set_shared_filters, switch_stage_view, focus_entity)', async () => {
  const tool = buildStageActionTool()
  assert.equal(tool.parameters.additionalProperties, false)
  for (const prop of ['sharedFilters', 'excludeSemanticMissing', 'replace', 'stageViewId', 'entity', 'clear']) {
    assert.ok(Object.hasOwn(tool.parameters.properties, prop), `expected parameter property "${prop}"`)
  }

  const shared = await tool.execute({
    action: 'set_shared_filters',
    sharedFilters: { cohort: ['ctrl', 'treated'], age: { min: 45, max: 75 } },
    excludeSemanticMissing: true,
    reason: '统一队列口径并排除缺失码',
  })
  assert.equal(shared.schema_version, 'stage-action/1')
  assert.equal(shared.action, 'set_shared_filters')
  assert.equal(shared.read_only, true)
  assert.deepEqual(shared.filters, { cohort: ['ctrl', 'treated'], age: { min: 45, max: 75 } })
  assert.equal(shared.excludeSemanticMissing, true)

  const switched = await tool.execute({
    action: 'switch_stage_view',
    stageViewId: 'cohort-overview',
  })
  assert.equal(switched.schema_version, 'stage-action/1')
  assert.equal(switched.action, 'switch_stage_view')
  assert.equal(switched.stageViewId, 'cohort-overview')
  assert.equal(switched.read_only, true)

  const focusedEntity = await tool.execute({
    action: 'focus_entity',
    entity: { key: 'subject_id', value: 'SUBJ-007', label: 'SUBJ-007' },
  })
  assert.equal(focusedEntity.schema_version, 'stage-action/1')
  assert.equal(focusedEntity.action, 'focus_entity')
  assert.deepEqual(focusedEntity.entity, { key: 'subject_id', value: 'SUBJ-007', label: 'SUBJ-007' })
  assert.equal(focusedEntity.read_only, true)

  const clearedEntity = await tool.execute({ action: 'focus_entity', clear: true })
  assert.equal(clearedEntity.entity, null)
  assert.equal(clearedEntity.read_only, true)

  await assert.rejects(() => tool.execute({
    action: 'set_shared_filters',
    filters: { cohort: 'ctrl' },
    writesLedger: true,
  }))
  await assert.rejects(() => tool.execute({
    action: 'switch_stage_view',
    stageViewId: 'cohort-overview',
    writesTruth: true,
  }))
  await assert.rejects(() => tool.execute({
    action: 'focus_entity',
    entity: { key: 'subject_id', value: '<script>alert(1)</script>' },
  }))
})
