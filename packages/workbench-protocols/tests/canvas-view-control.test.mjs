import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CANVAS_PREDICTION_SCHEMA,
  CANVAS_VIEW_PRESETS,
  COMPOSED_VIEW_BLOCK_KINDS,
  canvasPredictionReadsCondition,
  createPredictionPolicy,
  readCanvasPrediction,
  readCanvasViewDeclaration,
} from '../src/canvas-view-control.mjs'
import { buildCanvasPredictionTool } from '../src/canvas-prediction.mjs'
import { apply as applyCanvasView, name as canvasViewPluginName } from '../src/canvas-view.mjs'

test('readCanvasViewDeclaration preserves valid declarations and rejects malformed or scientific fields', () => {
  assert.ok(CANVAS_VIEW_PRESETS.includes('ResearchScope'))
  assert.equal(COMPOSED_VIEW_BLOCK_KINDS.length, 11)
  assert.ok(COMPOSED_VIEW_BLOCK_KINDS.includes('kpi_strip'))
  assert.ok(COMPOSED_VIEW_BLOCK_KINDS.includes('ranked_candidates'))
  assert.ok(COMPOSED_VIEW_BLOCK_KINDS.includes('variable_dictionary'))
  assert.ok(COMPOSED_VIEW_BLOCK_KINDS.includes('generative_layout'))
  const valid = {
    view_id: 'view-1',
    layout: 'row',
    components: [
      { id: 'criterion', kind: 'criterion', source: { type: 'request' } },
      { id: 'quote', kind: 'quote', source: { type: 'prediction', call_id: 'pred-1' }, actions: ['source', 'quote', 'draft_verification'] },
      { id: 'reading', kind: 'reading', source: { type: 'verification' }, actions: ['select_pair'] },
      { id: 'status', kind: 'status' },
      { id: 'preset', kind: 'preset', source: { type: 'node', node_id: 'n-1' }, preset: 'ResearchScope' },
      { id: 'b-summary', kind: 'summary', source: { type: 'inline' }, title: 'Summary Block', markdown: 'Hello summary' },
      { id: 'b-table', kind: 'table', source: { type: 'node', node_id: 'n-2' }, title: 'Table Block' },
      { id: 'b-chart', kind: 'chart', source: { type: 'inline' } },
      { id: 'b-checklist', kind: 'checklist', source: { type: 'inline' } },
      { id: 'b-source', kind: 'source', source: { type: 'inline' } },
      { id: 'b-brief', kind: 'delivery_brief', source: { type: 'inline' } },
      { id: 'b-kpi', kind: 'kpi_strip', source: { type: 'inline' }, title: '核心指标', payload: { items: [{ label: '样本量', value: 120 }] } },
      { id: 'b-ranked', kind: 'ranked_candidates', source: { type: 'inline' }, title: '候选排序', payload: { items: [{ id: 'E1', label: 'Entity 1', score: 0.92 }] } },
      { id: 'b-dict', kind: 'variable_dictionary', source: { type: 'inline' }, title: '变量字典', payload: { variables: [{ name: 'score', label: '评分' }] } },
      { id: 'b-gen', kind: 'generative_layout', source: { type: 'inline' }, title: '探索视图', payload: { code: 'm = Metric("样本", 42)\nroot = Stack([m])' } },
      { id: 'b-ext', kind: 'extension', source: { type: 'inline' }, extension_type: 'custom_widget', title: 'Custom Widget' },
    ],
  }
  assert.equal(readCanvasViewDeclaration(valid), valid)

  for (const bad of [
    null,
    {},
    { ...valid, layout: 'grid' },
    { ...valid, components: [] },
    { ...valid, text: 'scientific claim' },
    { ...valid, components: [{ id: 'a', kind: 'quote', source: { type: 'request' }, actions: ['draft_verification'] }] },
    { ...valid, components: [{ id: 'a', kind: 'preset', source: { type: 'request' }, preset: 'UnknownPreset' }] },
    { ...valid, components: [{ id: 'a', kind: 'extension', source: { type: 'inline' } }] }, // missing extension_type
    { ...valid, components: [{ id: 'a', kind: 'generative_layout', source: { type: 'inline' } }] }, // missing payload.code
    { ...valid, components: [{ id: 'a', kind: 'generative_layout', source: { type: 'inline' }, payload: { code: 'q = Query("sql")\nroot = Stack([q])' } }] }, // banned Query
    { ...valid, components: [{ id: 'a', kind: 'summary', source: { type: 'inline' }, title: '' }] }, // empty title
  ]) {
    assert.equal(readCanvasViewDeclaration(bad), null)
  }
})

test('default readCanvasPrediction accepts any safe identifier condition and default canvasPredictionReadsCondition returns false', () => {
  assert.ok(CANVAS_PREDICTION_SCHEMA)
  const generic = {
    prediction_id: 'pred-alpha',
    target_condition: 'treated_group',
    text: '  Effect stays positive.\r\nUnverified.  ',
  }
  assert.equal(readCanvasPrediction(generic), generic)
  assert.equal(readCanvasPrediction({ ...generic, target_condition: 'bad space' }), null)
  assert.equal(readCanvasPrediction({ ...generic, target_condition: '' }), null)
  assert.equal(readCanvasPrediction({ ...generic, text: '   ' }), null)
  assert.equal(readCanvasPrediction({ ...generic, text: 'x'.repeat(16001) }), null)

  assert.equal(canvasPredictionReadsCondition('some_tool', { condition: 'treated_group' }, 'treated_group'), false)
  assert.equal(canvasPredictionReadsCondition('some_tool', {}, 'treated_group'), false)
})

test('createPredictionPolicy constrains conditions, readTools, and pairedTools cleanly', () => {
  const policy = createPredictionPolicy({
    conditions: ['cond_a', 'cond_b', 'paired'],
    readTools: ['read_matrix', 'read_paired'],
    pairedTools: ['read_paired'],
  })
  assert.deepEqual(policy.conditions, ['cond_a', 'cond_b', 'paired'])
  assert.deepEqual(policy.readTools, ['read_matrix', 'read_paired'])
  assert.deepEqual(policy.pairedTools, ['read_paired'])
  assert.deepEqual(policy.schema.properties.target_condition, { enum: ['cond_a', 'cond_b', 'paired'] })

  assert.ok(policy.readCanvasPrediction({ prediction_id: 'p1', target_condition: 'cond_a', text: 'hello' }))
  assert.equal(policy.readCanvasPrediction({ prediction_id: 'p1', target_condition: 'cond_c', text: 'hello' }), null)
  assert.equal(readCanvasPrediction({ prediction_id: 'p1', target_condition: 'cond_c', text: 'hello' }, policy), null)

  assert.equal(policy.canvasPredictionReadsCondition('read_matrix', { condition: 'cond_a' }, 'cond_b'), false)
  assert.equal(policy.canvasPredictionReadsCondition('read_matrix', { condition: 'cond_b' }, 'cond_b'), true)
  assert.equal(policy.canvasPredictionReadsCondition('read_matrix', {}, 'cond_b'), true)
  assert.equal(policy.canvasPredictionReadsCondition('read_paired', {}, 'cond_a'), true)
  assert.equal(policy.canvasPredictionReadsCondition('other_tool', { condition: 'cond_b' }, 'cond_b'), false)
  assert.equal(canvasPredictionReadsCondition('read_matrix', { condition: 'cond_a' }, 'cond_b', policy), false)
  assert.equal(canvasPredictionReadsCondition('read_matrix', { condition: 'cond_b' }, 'cond_b', policy), true)

  const openPolicy = createPredictionPolicy({ readTools: ['read_matrix'] })
  assert.equal(openPolicy.canvasPredictionReadsCondition('read_matrix', { condition: 'cond_a' }, 'cond_b'), false)
  assert.equal(openPolicy.canvasPredictionReadsCondition('read_matrix', { condition: 'cond_b' }, 'cond_b'), true)
  assert.equal(openPolicy.canvasPredictionReadsCondition('read_matrix', {}, 'cond_b'), true)
})

test('canvas-view plugin and buildCanvasPredictionTool wire policy and neutral plugin name', async () => {
  assert.equal(canvasViewPluginName, 'workbench-canvas-view')
  const policy = createPredictionPolicy({
    conditions: ['baseline', 'treatment'],
    readTools: ['fetch_metrics'],
    pairedTools: [],
  })
  const registered = []
  applyCanvasView({ tools: { register(tool) { registered.push(tool) } } }, { predictionPolicy: policy })
  assert.deepEqual(registered.map(t => t.name), ['declare_canvas_view', 'publish_canvas_prediction'])

  const predictionTool = registered[1]
  const args = { prediction_id: 'p-1', target_condition: 'treatment', text: 'Expected increase' }
  const events = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'r1' } } },
    { type: 'tool/call', seq: 3, data: { callId: 'c-read', name: 'fetch_metrics', arguments: JSON.stringify({ condition: 'baseline' }) } },
    { type: 'tool/call', seq: 4, data: { turn: 1, callId: 'c-pred-1', name: 'publish_canvas_prediction', arguments: structuredClone(args) } },
  ]
  const exec = {
    agent: { id: 'sess-1', session: { snapshotEvents: () => structuredClone(events) } },
    name: 'publish_canvas_prediction',
    callId: 'c-pred-1',
    rootCallId: 'c-pred-1',
    arguments: structuredClone(args),
    signal: new AbortController().signal,
  }
  const receipt1 = await predictionTool.execute(exec.arguments, exec)
  assert.equal(receipt1.ok, true)
  assert.equal(receipt1.first_science_read_seq, null)

  events.push({
    type: 'tool/result',
    seq: 5,
    sourceEventSeqs: [4],
    data: { message: { source: { kind: 'tool', callId: 'c-pred-1' }, toolCallId: 'c-pred-1', isError: false, content: JSON.stringify(receipt1) } },
  })
  events.push({ type: 'tool/call', seq: 6, data: { callId: 'c-read-2', name: 'fetch_metrics', arguments: { condition: 'treatment' } } })
  const revisedArgs = { ...args, text: 'Revised expectation', supersedes_call_id: 'c-pred-1' }
  events.push({ type: 'tool/call', seq: 7, data: { turn: 1, callId: 'c-pred-2', name: 'publish_canvas_prediction', arguments: revisedArgs } })
  const receipt2 = await buildCanvasPredictionTool({ policy }).execute(revisedArgs, {
    ...exec,
    callId: 'c-pred-2',
    rootCallId: 'c-pred-2',
    arguments: revisedArgs,
  })
  assert.equal(receipt2.first_science_read_seq, 6)
  assert.deepEqual(receipt2.prediction, revisedArgs)

  // Plain JSON object passed from overlay config is normalized via createPredictionPolicy
  const plainRegistered = []
  applyCanvasView(
    { tools: { register(tool) { plainRegistered.push(tool) } } },
    { predictionPolicy: { conditions: ['baseline', 'treatment'], readTools: ['fetch_metrics'], pairedTools: [] } },
  )
  const plainPredTool = plainRegistered[1]
  assert.deepEqual(plainPredTool.parameters.properties.target_condition, { enum: ['baseline', 'treatment'] })
  await assert.rejects(() => plainPredTool.execute({ ...args, target_condition: 'invalid_cond' }, exec), /invalid declaration/)
})

test('readCanvasViewDeclaration accepts domain-neutral blocks with optional source and structured payload, rejecting malformed payload', () => {
  const valid = {
    view_id: 'view-neutral-1',
    layout: 'column',
    components: [
      { id: 'c1', kind: 'summary', title: '概览', markdown: '核心结论' },
      { id: 'c2', kind: 'table', title: '指标表', payload: { columns: ['项', '值'], rows: [['A', '1']] } },
      { id: 'c3', kind: 'checklist', payload: { items: [{ label: '核验', checked: true }] } },
      { id: 'c4', kind: 'extension', extension_type: 'custom.block', payload: { metric: 42 }, markdown: '兜底正文' },
    ],
  }
  assert.deepEqual(readCanvasViewDeclaration(valid), valid)

  const invalidPayload = {
    view_id: 'view-neutral-bad',
    layout: 'column',
    components: [
      { id: 'c1', kind: 'table', payload: 'not-an-object-or-array' },
    ],
  }
  assert.equal(readCanvasViewDeclaration(invalidPayload), null)
})
