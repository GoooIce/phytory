/** Public predictions are control records, separate from validated scientific answers. */
import { buildNativeCanvasTool } from './canvas-native-control.mjs'
import { isDeepStrictEqual as same } from 'node:util'
import {
  CANVAS_PREDICTION_SCHEMA,
  canvasPredictionReadsCondition,
  createPredictionPolicy,
  readCanvasPrediction,
} from './canvas-view-control.mjs'

const fail = reason => { throw new Error(`canvas-prediction: ${reason}`) }
function inputOf(call) {
  try { return typeof call.data.arguments === 'string' ? JSON.parse(call.data.arguments) : call.data.arguments }
  catch { return null }
}
function firstRead(events, binding, condition, readsCondition) {
  return events.find(event => event.seq > binding.turn_seq && event.seq < binding.call_seq
    && event.type === 'tool/call' && readsCondition(event.data?.name, inputOf(event), condition))?.seq ?? null
}
function resultValue(message) {
  try {
    const content = message.content
    return JSON.parse(typeof content === 'string' ? content : content.every(part => part?.type === 'text')
      ? content.map(part => part.text).join('\n') : '')
  } catch { return null }
}
function checkRevision(prediction, binding, events, readPrediction, readsCondition) {
  const previous = []
  for (const call of events.filter(event => event.seq > binding.turn_seq && event.seq < binding.call_seq
    && event.type === 'tool/call' && event.data?.name === 'publish_canvas_prediction')) {
    const input = readPrediction(inputOf(call))
    if (!input || input.prediction_id !== prediction.prediction_id) continue
    const results = events.filter(event => event.type === 'tool/result' && (event.data?.message?.source?.callId === call.data.callId
      || event.data?.message?.toolCallId === call.data.callId))
    if (results.length !== 1 || results[0].seq <= call.seq || results[0].seq >= binding.call_seq) fail('previous prediction receipt is pending or ambiguous')
    const result = results[0], message = result.data.message
    if (message.isError === true) continue
    const priorBinding = { ...binding, call_id: call.data.callId, call_seq: call.seq }
    const expected = { ok: true, protocol: 'canvas-prediction.v1', ...priorBinding, prediction: input,
      first_science_read_seq: firstRead(events, priorBinding, input.target_condition, readsCondition) }
    if (message.isError !== false || message.source?.kind !== 'tool' || message.source.callId !== message.toolCallId
      || result.sourceEventSeqs !== undefined && !same(result.sourceEventSeqs, [call.seq])
      || call.data.turn !== undefined && call.data.turn !== binding.turn || !same(resultValue(message), expected)) fail('previous prediction receipt identity mismatch')
    previous.push(expected)
  }
  const latest = previous.at(-1)
  if (prediction.supersedes_call_id !== undefined) {
    if (!latest || latest.call_id !== prediction.supersedes_call_id
      || latest.prediction.target_condition !== prediction.target_condition) fail('revision requires the latest matching prediction receipt and target')
  } else if (latest) fail('existing prediction requires supersedes_call_id')
}

export function buildCanvasPredictionTool(options = {}) {
  const rawPolicy = options?.policy ?? null
  const policy = rawPolicy && typeof rawPolicy.readCanvasPrediction !== 'function'
    ? createPredictionPolicy(rawPolicy)
    : rawPolicy
  const parameters = policy?.schema ?? CANVAS_PREDICTION_SCHEMA
  const readPrediction = policy?.readCanvasPrediction ?? (value => readCanvasPrediction(value, policy))
  const readsCondition = policy?.canvasPredictionReadsCondition
    ?? ((name, args, condition) => canvasPredictionReadsCondition(name, args, condition, policy))

  return buildNativeCanvasTool({
    name: 'publish_canvas_prediction',
    description: 'Publish exact original prediction text and target_condition as a CONTROL record. Does not authorize data reads or validate the prediction. Use supersedes_call_id for a separate revision of a prior prediction.',
    parameters,
    read: readPrediction,
    protocol: 'canvas-prediction.v1',
    key: 'prediction',
    extra(prediction, binding, events) {
      checkRevision(prediction, binding, events, readPrediction, readsCondition)
      return { first_science_read_seq: firstRead(events, binding, prediction.target_condition, readsCondition) }
    },
  })
}
