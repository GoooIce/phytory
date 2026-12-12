/** Display references and native action names. Scientific values stay in their owning records. */
import { validateGenerativeLayoutPayload } from './phytory-ui-contract.mjs'

export const COMPOSED_VIEW_BLOCK_KINDS = Object.freeze([
  'summary',
  'table',
  'chart',
  'checklist',
  'source',
  'delivery_brief',
  'kpi_strip',
  'ranked_candidates',
  'variable_dictionary',
  'generative_layout',
  'extension',
])

export const CANVAS_VIEW_PRESETS = Object.freeze([
  'ResearchScope', 'ResearchProgress', 'EvidenceLocator', 'ResearchFigure', 'ResearchQuestions',
  'EvidenceSpecimen', 'InvestigationPreview',
])
const actions = ['source', 'select_pair', 'quote', 'draft_verification']
const actionSchema = { type: 'array', items: { enum: actions }, maxItems: actions.length, uniqueItems: true }
const identifier = { type: 'string', minLength: 1, maxLength: 256, pattern: '^\\S+$' }
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required })
const sourceSchema = { oneOf: [
  object({ type: { const: 'node' }, node_id: identifier }),
  object({ type: { const: 'inline' } }),
  ...['publication', 'prediction'].map(type => object({ type: { const: type }, call_id: identifier })),
  ...['verification', 'request'].map(type => object({ type: { const: type } })),
] }
export const CANVAS_VIEW_SCHEMA = object({
  view_id: identifier, layout: { enum: ['row', 'column'] },
  components: { type: 'array', minItems: 1, maxItems: 64, items: { oneOf: [
    object({ id: identifier, kind: { enum: ['criterion', 'quote', 'reading', 'answer', 'source', 'figure'] }, source: sourceSchema, actions: actionSchema }, ['id', 'kind', 'source']),
    object({ id: identifier, kind: { const: 'status' }, source: sourceSchema, actions: actionSchema }, ['id', 'kind']),
    object({ id: identifier, kind: { const: 'preset' }, source: sourceSchema, preset: { enum: CANVAS_VIEW_PRESETS }, actions: actionSchema }, ['id', 'kind', 'source']),
    object({ id: identifier, kind: { enum: ['summary', 'table', 'chart', 'checklist', 'source', 'delivery_brief', 'kpi_strip', 'ranked_candidates', 'variable_dictionary', 'generative_layout'] }, source: sourceSchema, title: { type: 'string', minLength: 1, maxLength: 256 }, markdown: { type: 'string', maxLength: 16000 }, payload: { type: ['object', 'array'] }, actions: actionSchema }, ['id', 'kind']),
    object({ id: identifier, kind: { const: 'extension' }, source: sourceSchema, extension_type: identifier, title: { type: 'string', minLength: 1, maxLength: 256 }, markdown: { type: 'string', maxLength: 16000 }, payload: { type: ['object', 'array'] }, actions: actionSchema }, ['id', 'kind', 'extension_type']),
  ] } },
})
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const keys = (value, allowed, required = allowed) => record(value)
  && Object.keys(value).every(key => allowed.includes(key)) && required.every(key => Object.hasOwn(value, key))
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && /^\S+$/u.test(value)
function source(value) {
  if (!record(value)) return false
  if (value.type === 'node') return keys(value, ['type', 'node_id']) && id(value.node_id)
  if (value.type === 'inline') return keys(value, ['type'])
  if (['publication', 'prediction'].includes(value.type)) return keys(value, ['type', 'call_id']) && id(value.call_id)
  return ['verification', 'request'].includes(value.type) && keys(value, ['type'])
}

/** Return the original declaration unchanged, or null for any malformed input. */
export function readCanvasViewDeclaration(value) {
  try {
    if (!keys(value, ['view_id', 'layout', 'components']) || !id(value.view_id)
      || !['row', 'column'].includes(value.layout) || !Array.isArray(value.components)
      || value.components.length < 1 || value.components.length > 64) return null
    const ids = new Set()
    for (const item of value.components) {
      const allowedKinds = ['criterion', 'quote', 'reading', 'answer', 'source', 'figure', 'status', 'preset', ...COMPOSED_VIEW_BLOCK_KINDS]
      const isComposedKind = COMPOSED_VIEW_BLOCK_KINDS.includes(item.kind)
      if (!keys(item, ['id', 'kind', 'source', 'preset', 'extension_type', 'title', 'markdown', 'payload', 'actions'], ['id', 'kind']) || !id(item.id) || ids.has(item.id)
        || !allowedKinds.includes(item.kind)
        || (Object.hasOwn(item, 'source') ? !source(item.source) : (item.kind !== 'status' && !isComposedKind))
        || (Object.hasOwn(item, 'preset') && (item.kind !== 'preset' || !CANVAS_VIEW_PRESETS.includes(item.preset)))
        || (Object.hasOwn(item, 'extension_type') && (item.kind !== 'extension' || !id(item.extension_type)))
        || (Object.hasOwn(item, 'title') && (typeof item.title !== 'string' || item.title.length === 0 || item.title.length > 256))
        || (Object.hasOwn(item, 'markdown') && (typeof item.markdown !== 'string' || item.markdown.length > 16000))
        || (Object.hasOwn(item, 'payload') && (!isComposedKind || (!record(item.payload) && !Array.isArray(item.payload))))) return null
      if (item.kind === 'extension' && !Object.hasOwn(item, 'extension_type')) return null
      if (item.kind === 'generative_layout' && (!Object.hasOwn(item, 'payload') || !validateGenerativeLayoutPayload(item.payload, item.id).ok)) return null
      if (Object.hasOwn(item, 'actions') && (!Array.isArray(item.actions) || new Set(item.actions).size !== item.actions.length
        || !item.actions.every(action => actions.includes(action))
        || (item.actions.includes('draft_verification') && !item.actions.includes('quote')))) return null
      ids.add(item.id)
    }
    return value
  } catch { return null }
}

function buildPredictionSchema(conditions) {
  return object({
    prediction_id: identifier,
    text: { type: 'string', minLength: 1, maxLength: 16000 },
    target_condition: conditions.length > 0 ? { enum: [...conditions] } : identifier,
    supersedes_call_id: identifier,
  }, ['prediction_id', 'text', 'target_condition'])
}

export const CANVAS_PREDICTION_SCHEMA = buildPredictionSchema([])

/** Create a domain-scoped prediction policy without hardcoding domain conditions or tools in base. */
export function createPredictionPolicy({ conditions = [], readTools = [], pairedTools = [] } = {}) {
  const normalizedConditions = Object.freeze(Array.isArray(conditions) ? conditions.filter(c => id(c)) : [])
  const normalizedReadTools = Object.freeze(Array.isArray(readTools) ? readTools.filter(t => typeof t === 'string' && t.length > 0) : [])
  const normalizedPairedTools = Object.freeze(Array.isArray(pairedTools) ? pairedTools.filter(t => typeof t === 'string' && t.length > 0) : [])
  const schema = buildPredictionSchema(normalizedConditions)
  const policy = {
    conditions: normalizedConditions,
    readTools: normalizedReadTools,
    pairedTools: normalizedPairedTools,
    schema,
    readCanvasPrediction: value => readCanvasPrediction(value, policy),
    canvasPredictionReadsCondition: (name, args, condition) => canvasPredictionReadsCondition(name, args, condition, policy),
  }
  return policy
}

/** A missing/unknown read condition is conservative; paired tools expose all sides. */
export function canvasPredictionReadsCondition(name, args, condition, policy) {
  const readTools = Array.isArray(policy) ? policy : policy?.readTools
  if (!Array.isArray(readTools) || !readTools.includes(name)) return false
  const conditions = Array.isArray(policy?.conditions) && policy.conditions.length > 0 ? policy.conditions : null
  if (conditions ? !conditions.includes(condition) : !id(condition)) return false
  if (Array.isArray(policy?.pairedTools) && policy.pairedTools.includes(name)) return true
  if (conditions) return !conditions.includes(args?.condition) || args.condition === condition
  return !id(args?.condition) || args.condition === condition
}

/** Text is retained verbatim, including whitespace, line endings and Unicode. */
export function readCanvasPrediction(value, policy) {
  try {
    const conditions = Array.isArray(policy?.conditions) && policy.conditions.length > 0 ? policy.conditions : null
    return keys(value, ['prediction_id', 'text', 'target_condition', 'supersedes_call_id'],
      ['prediction_id', 'text', 'target_condition']) && id(value.prediction_id)
      && typeof value.text === 'string' && value.text.trim().length > 0 && value.text.length <= 16000
      && (conditions ? conditions.includes(value.target_condition) : id(value.target_condition))
      && (!Object.hasOwn(value, 'supersedes_call_id') || id(value.supersedes_call_id)) ? value : null
  } catch { return null }
}
