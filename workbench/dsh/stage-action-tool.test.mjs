import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStageActionTool, registerStageActionTool } from './stage-action-tool.mjs'

const PACK_ACTION_DEF = {
  name: 'metrics-pack:highlight_cohort',
  description: '高亮对比队列',
  readOnly: true,
  parameters: {
    type: 'object',
    properties: {
      cohort: { type: 'string', enum: ['ctrl', 'treated'] },
      topK: { type: 'integer', minimum: 1, maximum: 50 },
    },
    required: ['cohort'],
    additionalProperties: false,
  },
}

test('emit_stage_action validates and emits all 4 base read-only actions', async () => {
  const tool = buildStageActionTool({ getRegisteredPackActions: () => [PACK_ACTION_DEF] })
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

test('emit_stage_action validates registered namespaced pack actions and rejects unknown/malformed/unsafe payloads', async () => {
  const tool = buildStageActionTool({ getRegisteredPackActions: () => [PACK_ACTION_DEF] })

  const packOut = await tool.execute({
    action: 'metrics-pack:highlight_cohort',
    reportId: 'cohort-overview',
    params: { cohort: 'treated', topK: 10 },
  })
  assert.equal(packOut.schema_version, 'stage-action/1')
  assert.equal(packOut.action, 'metrics-pack:highlight_cohort')
  assert.equal(packOut.packId, 'metrics-pack')
  assert.equal(packOut.actionName, 'highlight_cohort')
  assert.equal(packOut.read_only, true)
  assert.deepEqual(packOut.params, { cohort: 'treated', topK: 10 })

  // Unregistered action
  await assert.rejects(() => tool.execute({ action: 'metrics-pack:unregistered', params: {} }))
  await assert.rejects(() => tool.execute({ action: 'write_file', reportId: 'x' }))

  // Invalid params against pack schema
  await assert.rejects(() => tool.execute({
    action: 'metrics-pack:highlight_cohort',
    params: { cohort: 'invalid_group' },
  }))
  await assert.rejects(() => tool.execute({
    action: 'metrics-pack:highlight_cohort',
    params: { cohort: 'ctrl', extra: true },
  }))

  // readOnly: false rejected
  await assert.rejects(() => tool.execute({
    action: 'focus_report',
    reportId: 'cohort-overview',
    readOnly: false,
  }))

  // Raw HTML/script rejected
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
  registerStageActionTool(ctx, { getRegisteredPackActions: () => [PACK_ACTION_DEF] })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'emit_stage_action')
})
