/** Control-only shapes. A valid shape does not establish scientific correctness. */
export const CONSULTATION_PROTOCOL = 'research-consultation.v1'
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const invalid = error => ({ ok: false, error })
const valid = value => ({ ok: true, value })

export function buildConsultationPrompt({ goal, contextText = '' }) {
  return `Research goal (user-provided):\n${JSON.stringify(goal)}\nExplicit context (user-selected):\n${contextText}`
}

export function decodeConsultationAdmission(value) {
  if (!exact(value, ['protocol', 'taskId', 'sessionId', 'requestId', 'maxCalls', 'deadlineMs', 'promptText', 'goal'])
    || value.protocol !== CONSULTATION_PROTOCOL || !['taskId', 'sessionId', 'requestId'].every(key => id(value[key]))
    || !Number.isSafeInteger(value.maxCalls) || value.maxCalls < 1 || value.maxCalls > 100
    || !Number.isSafeInteger(value.deadlineMs) || value.deadlineMs < 1 || value.deadlineMs > 900000
    || !text(value.goal, 24000) || !text(value.promptText, 64000)
    || !value.promptText.startsWith(buildConsultationPrompt({ goal: value.goal }))) return invalid('INVALID_ADMISSION')
  return valid(value)
}

export function decodeConsultationResult(value) {
  if (!exact(value, ['summary', 'limitations', 'nextSteps']) || !text(value.summary, 12000)
    || !Array.isArray(value.limitations) || value.limitations.length < 1 || value.limitations.length > 8
    || !value.limitations.every(item => text(item, 1000))
    || !Array.isArray(value.nextSteps) || value.nextSteps.length > 3
    || !value.nextSteps.every(item => exact(item, ['kind', 'label', 'goal'])
      && ['consultation', 'local_evidence', 'public_source'].includes(item.kind)
      && text(item.label, 80) && text(item.goal, 24000))) return invalid('INVALID_RESULT')
  return valid(value)
}

export function decodeConsultationReceipt(value) {
  const binding = value?.binding
  if (!exact(value, ['ok', 'protocol', 'kind', 'binding', 'result', 'validation'])
    || value.ok !== true || value.protocol !== CONSULTATION_PROTOCOL || value.kind !== 'research-consultation-receipt.v1'
    || !exact(binding, ['taskId', 'sessionId', 'requestId', 'userMessageId', 'turn', 'turnSeq', 'publicationCallId'])
    || !['taskId', 'sessionId', 'requestId'].every(key => id(binding[key]))
    || !text(binding.userMessageId, 500) || !text(binding.publicationCallId, 500)
    || !Number.isSafeInteger(binding.turn) || binding.turn < 1
    || !Number.isSafeInteger(binding.turnSeq) || binding.turnSeq < 0
    || !decodeConsultationResult(value.result).ok
    || !exact(value.validation, ['schema', 'ok'])
    || value.validation.schema !== 'consultation-control-validation.v1' || value.validation.ok !== true) return invalid('INVALID_RECEIPT')
  return valid(value)
}

const stringSchema = maxLength => ({ type: 'string', minLength: 1, maxLength, pattern: '\\S' })
// No numeric-word filter: explicitly supplied facts may be explained with attribution.
export const CONSULTATION_RESULT_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false, required: ['summary', 'limitations', 'nextSteps'],
  properties: {
    summary: stringSchema(12000),
    limitations: { type: 'array', minItems: 1, maxItems: 8, items: stringSchema(1000) },
    nextSteps: { type: 'array', maxItems: 3, items: {
      type: 'object', additionalProperties: false, required: ['kind', 'label', 'goal'],
      properties: {
        kind: { type: 'string', enum: ['consultation', 'local_evidence', 'public_source'],
          description: 'local_evidence is only for an explicitly named domain entity in the user input. Regional or external field-source questions require public_source or consultation.' },
        label: stringSchema(80), goal: stringSchema(24000),
      },
    } },
  },
})
