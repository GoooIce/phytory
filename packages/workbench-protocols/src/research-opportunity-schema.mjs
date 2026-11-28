/** Shared, side-effect-free control protocol shapes. Provenance requires native log verification. */
export const OPPORTUNITY_PROTOCOL = 'research-opportunity.v1'
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const text = (value, max = 24000) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const invalid = code => ({ ok: false, errors: [{ path: '$', code }] })
const valid = value => ({ ok: true, value })

export function buildOpportunityPrompt({ goal, sourceUrl }) {
  return `Research goal (user-provided):\n${JSON.stringify(goal)}\nSource URL (user-provided):\n${JSON.stringify(sourceUrl)}`
}
export function decodeOpportunityAdmission(value) {
  const fields = ['protocol', 'taskId', 'sessionId', 'requestId', 'maxCalls', 'deadlineMs', 'promptText', 'goal', 'sourceUrl']
  if (!exact(value, fields) || value.protocol !== OPPORTUNITY_PROTOCOL || !['taskId', 'sessionId', 'requestId'].every(key => id(value[key]))
    || !Number.isSafeInteger(value.maxCalls) || value.maxCalls < 1 || value.maxCalls > 100
    || !Number.isSafeInteger(value.deadlineMs) || value.deadlineMs < 1 || value.deadlineMs > 900000
    || !text(value.goal) || !text(value.sourceUrl, 2048) || value.promptText !== buildOpportunityPrompt(value)) return invalid('INVALID_ADMISSION')
  try {
    const url = new URL(value.sourceUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443') return invalid('INVALID_SOURCE_URL')
  } catch { return invalid('INVALID_SOURCE_URL') }
  return valid(value)
}

export const OPPORTUNITY_DIMENSIONS = Object.freeze(['goal', 'species', 'modality', 'identifiers', 'sample_unit', 'evaluation_evidence', 'resources'])
const list = (value, item, max = 32) => Array.isArray(value) && value.length <= max && value.every(item)
const strings = value => list(value, item => text(item, 1000))
const callId = value => text(value, 500)
const uniqueIds = value => list(value, callId) && new Set(value).size === value.length
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const citation = value => {
  if (value?.kind === 'source-text') return exact(value, ['kind', 'callId', 'textSha256', 'start', 'end', 'quote'])
    && callId(value.callId) && hash(value.textSha256) && Number.isSafeInteger(value.start) && value.start >= 0
    && Number.isSafeInteger(value.end) && value.end > value.start && text(value.quote, 24000)
  if (value?.kind === 'dataset-profile') return exact(value, ['kind', 'callId', 'datasetVersion', 'pointer'])
    && callId(value.callId) && text(value.datasetVersion, 256) && typeof value.pointer === 'string' && value.pointer.startsWith('/') && value.pointer.length <= 1000
  return false
}
const statement = value => exact(value, ['text', 'citations']) && text(value.text, 4000) && list(value.citations, citation)
const check = value => exact(value, ['dimension', 'status', 'reasoning', 'missing'])
  && OPPORTUNITY_DIMENSIONS.includes(value.dimension) && ['supported', 'conditional', 'incompatible', 'unknown', 'conflict'].includes(value.status)
  && statement(value.reasoning) && strings(value.missing)
const proposal = value => exact(value, ['question', 'rationale', 'tradeoff', 'prerequisites', 'baselineOrControl', 'independentUnit', 'failureOrStopCondition', 'unknowns'])
  && text(value.question, 4000) && statement(value.rationale) && text(value.tradeoff, 4000) && strings(value.prerequisites)
  && text(value.baselineOrControl, 4000) && text(value.independentUnit, 4000) && text(value.failureOrStopCondition, 4000) && strings(value.unknowns)
export function decodeOpportunityProduct(value) {
  const fields = ['kind', 'sourceKind', 'disposition', 'goalRelevance', 'applicability', 'gaps', 'sourceClaims', 'proposal', 'sourceCallIds', 'profileCallIds']
  if (!exact(value, fields) || value.kind !== 'research-opportunity-product.v1'
    || !['agronomic_finding', 'computational_method', 'mixed', 'unknown'].includes(value.sourceKind)
    || !['investigate', 'conditional', 'not_applicable', 'unknown'].includes(value.disposition)
    || !statement(value.goalRelevance) || !list(value.applicability, check, 7) || value.applicability.length !== 7
    || new Set(value.applicability.map(item => item.dimension)).size !== 7
    || !strings(value.gaps) || !list(value.sourceClaims, claim => exact(claim, ['text', 'citation', 'attribution'])
      && text(claim.text, 24000) && citation(claim.citation) && claim.citation.kind === 'source-text'
      && claim.text === claim.citation.quote && claim.attribution === 'source_claim_unverified')
    || !proposal(value.proposal) || !uniqueIds(value.sourceCallIds) || value.sourceCallIds.length === 0 || !uniqueIds(value.profileCallIds)) return invalid('INVALID_PRODUCT')
  const allText = [value.goalRelevance.text, ...value.applicability.flatMap(item => [item.reasoning.text, ...item.missing]),
    ...value.gaps, value.proposal.question, value.proposal.rationale.text, value.proposal.tradeoff,
    ...value.proposal.prerequisites, value.proposal.baselineOrControl, value.proposal.independentUnit,
    value.proposal.failureOrStopCondition, ...value.proposal.unknowns]
  if (allText.some(item => /\p{N}/u.test(item))) return invalid('UNQUOTED_NUMBER')
  if (![...value.goalRelevance.citations, ...value.proposal.rationale.citations].some(ref => ref.kind === 'source-text')) return invalid('SOURCE_CITATION_REQUIRED')
  // The v1 overview exposes modality names, but has no typed species, sample
  // unit, identifier or compute-resource facts. A version or sample count
  // cannot establish those properties, even when the pointer exists.
  if (value.applicability.some(item => item.status === 'supported'
    && ['species','identifiers','sample_unit','resources'].includes(item.dimension))) return invalid('LOCAL_PROFILE_FACT_UNAVAILABLE')
  if (value.applicability.some(item => item.status === 'supported' && item.dimension === 'modality'
    && (!item.reasoning.citations.some(ref => ref.kind === 'dataset-profile' && value.profileCallIds.includes(ref.callId)
      && /^\/modalities\/(?:0|[1-9][0-9]*)\/modality$/.test(ref.pointer))
      || !item.reasoning.citations.some(ref => ref.kind === 'source-text' && value.sourceCallIds.includes(ref.callId))))) return invalid('LOCAL_SUPPORT_REQUIRES_PROFILE')
  if (value.disposition === 'investigate' && (!value.profileCallIds.length
    || ['species', 'sample_unit'].some(dimension => value.applicability.find(item => item.dimension === dimension).status !== 'supported')
    || !value.applicability.filter(item => ['species', 'sample_unit'].includes(item.dimension)).every(item => item.reasoning.citations.some(ref => ref.kind === 'dataset-profile')))) return invalid('PROFILE_COMPATIBILITY_UNKNOWN')
  if (!value.profileCallIds.length && !value.gaps.some(item => /数据概况|数据集概况|dataset profile|profile/iu.test(item))) return invalid('PROFILE_GAP_REQUIRED')
  return valid(value)
}

const nullableText = (value, max = 4000) => value === null || text(value, max)
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value))
const redirect = value => exact(value, ['from', 'to', 'status']) && text(value.from, 2048) && text(value.to, 2048)
  && Number.isInteger(value.status) && value.status >= 300 && value.status <= 399
export function decodeSourceToolResult(value) {
  if (value?.ok === false) {
    const f = value.failure
    return exact(value, ['ok', 'protocol', 'callId', 'failure']) && value.protocol === OPPORTUNITY_PROTOCOL && callId(value.callId)
      && exact(f, ['code', 'message', 'httpStatus', 'retryable']) && text(f.code, 128) && text(f.message, 1000)
      && (f.httpStatus === null || Number.isInteger(f.httpStatus) && f.httpStatus >= 100 && f.httpStatus <= 599)
      && typeof f.retryable === 'boolean' ? valid(value) : invalid('INVALID_SOURCE_RESULT')
  }
  const s = value?.snapshot, c = s?.capture
  if (!exact(value, ['ok', 'protocol', 'callId', 'snapshot', 'citationSpans']) || value.ok !== true || value.protocol !== OPPORTUNITY_PROTOCOL || !callId(value.callId)
    || !exact(s, ['kind', 'requestedUrl', 'resolvedUrl', 'fetchedAt', 'httpStatus', 'contentType', 'charset', 'title', 'sourceVersion', 'redirects', 'capture', 'text'])
    || s.kind !== 'source-snapshot.v1' || !text(s.requestedUrl, 2048) || !text(s.resolvedUrl, 2048) || !timestamp(s.fetchedAt)
    || !Number.isInteger(s.httpStatus) || s.httpStatus < 200 || s.httpStatus > 299 || !nullableText(s.contentType, 256)
    || !nullableText(s.charset, 128) || !nullableText(s.title, 1000)
    || !(s.sourceVersion === null || exact(s.sourceVersion, ['kind', 'value']) && text(s.sourceVersion.kind, 100) && text(s.sourceVersion.value, 500))
    || !list(s.redirects, redirect, 3) || !exact(c, ['bodyComplete', 'bytesRetained', 'rawBodySha256', 'extractionComplete', 'textSha256', 'extractor', 'limitations'])
    || typeof c.bodyComplete !== 'boolean' || !Number.isSafeInteger(c.bytesRetained) || c.bytesRetained < 0 || c.bytesRetained > 262144
    || (c.bodyComplete ? !hash(c.rawBodySha256) : c.rawBodySha256 !== null) || typeof c.extractionComplete !== 'boolean'
    || !hash(c.textSha256) || !text(c.extractor, 256) || !strings(c.limitations) || !text(s.text, 24000) || s.text.includes('\r')
    || !Array.isArray(value.citationSpans) || !value.citationSpans.length || value.citationSpans.length > 24
    || !value.citationSpans.every(ref => ref?.kind === 'source-text' && ref.callId === value.callId
      && resolveOpportunityCitation(ref, { sourceSnapshots: [value], profileSnapshots: [] }).ok)) return invalid('INVALID_SOURCE_RESULT')
  return valid(value)
}

function boundedJson(value) {
  const seen = new Set()
  let units = 0
  function visit(item, depth) {
    if (depth > 12 || ++units > 30000) return false
    if (item === null || typeof item === 'boolean') return true
    if (typeof item === 'number') return Number.isFinite(item)
    if (typeof item === 'string') { units += item.length; return units <= 100000 }
    if (!item || typeof item !== 'object' || seen.has(item)) return false
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false
    seen.add(item)
    const entries = Object.entries(item)
    if (entries.length > 2000) return false
    for (const [key, child] of entries) { units += key.length; if (units > 100000 || !visit(child, depth + 1)) return false }
    seen.delete(item)
    return true
  }
  return visit(value, 0)
}
export function decodeProfileToolResult(value) {
  if (value?.ok === false) return exact(value, ['ok', 'protocol', 'callId', 'failure']) && value.protocol === OPPORTUNITY_PROTOCOL
    && callId(value.callId) && exact(value.failure, ['code', 'message']) && text(value.failure.code, 128)
    && text(value.failure.message, 1000) ? valid(value) : invalid('INVALID_PROFILE_RESULT')
  const p = value?.profile
  if (!exact(value, ['ok', 'protocol', 'callId', 'profile']) || value.ok !== true || value.protocol !== OPPORTUNITY_PROTOCOL || !callId(value.callId)
    || !exact(p, ['kind', 'datasetVersion', 'observedAt', 'fields', 'limitations']) || p.kind !== 'dataset-profile.v1'
    || !text(p.datasetVersion, 256) || !timestamp(p.observedAt) || !record(p.fields) || !boundedJson(p.fields) || p.fields.dataset_version !== p.datasetVersion
    || !strings(p.limitations)) return invalid('INVALID_PROFILE_RESULT')
  return valid(value)
}

function profileField(root, pointer) {
  if (!/^\/(?:[^~]|~[01])*$/.test(pointer)) return
  let current = root
  for (const part of pointer.slice(1).split('/')) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~')
    if ((!record(current) && !Array.isArray(current)) || !Object.hasOwn(current, key)
      || (Array.isArray(current) && !/^(0|[1-9][0-9]*)$/.test(key))) return
    current = current[key]
  }
  return { value: current }
}

/** Read only from the paired snapshots. The caller owns receipt authority. */
export function resolveOpportunityCitation(ref, { sourceSnapshots, profileSnapshots }) {
  if (!citation(ref)) return { ok: false, reason: 'invalid_reference' }
  if (ref.kind === 'dataset-profile') {
    const profile = profileSnapshots.find(result => result.callId === ref.callId)?.profile
    if (!profile) return { ok: false, reason: 'missing_target' }
    if (profile.datasetVersion !== ref.datasetVersion) return { ok: false, reason: 'version_mismatch' }
    const field = profileField(profile.fields, ref.pointer)
    return field ? { ok: true, kind: 'dataset-profile', profile, value: field.value } : { ok: false, reason: 'missing_target' }
  }
  const snapshot = sourceSnapshots.find(result => result.callId === ref.callId)?.snapshot
  if (!snapshot) return { ok: false, reason: 'missing_target' }
  if (ref.textSha256 !== snapshot.capture.textSha256) return { ok: false, reason: 'hash_mismatch' }
  const s = snapshot.text
  const split = index => index > 0 && index < s.length && /[\uD800-\uDBFF]/.test(s[index - 1]) && /[\uDC00-\uDFFF]/.test(s[index])
  if (ref.end > s.length || split(ref.start) || split(ref.end)) return { ok: false, reason: 'range_mismatch' }
  if (s.slice(ref.start, ref.end) !== ref.quote) return { ok: false, reason: 'quote_mismatch' }
  return { ok: true, kind: 'source-text', snapshot }
}

export function opportunityCitations(product) {
  return [product.goalRelevance, product.proposal.rationale, ...product.applicability.map(item => item.reasoning)]
    .flatMap(item => item.citations).concat(product.sourceClaims.map(item => item.citation))
}
export function decodeOpportunityReceipt(value) {
  const binding = value?.binding, product = value?.product
  if (!exact(value, ['ok', 'protocol', 'kind', 'binding', 'product', 'sourceSnapshots', 'profileSnapshots', 'validation'])
    || value.ok !== true || value.protocol !== OPPORTUNITY_PROTOCOL || value.kind !== 'opportunity-control-receipt.v1'
    || !exact(binding, ['taskId', 'sessionId', 'requestId', 'userMessageId', 'turn', 'turnSeq', 'publicationCallId'])
    || !['taskId', 'sessionId', 'requestId'].every(key => id(binding[key])) || !callId(binding.userMessageId) || !callId(binding.publicationCallId)
    || !Number.isSafeInteger(binding.turn) || binding.turn < 1 || !Number.isSafeInteger(binding.turnSeq) || binding.turnSeq < 0
    || !decodeOpportunityProduct(product).ok || !list(value.sourceSnapshots, item => item?.ok === true && decodeSourceToolResult(item).ok, 4)
    || !list(value.profileSnapshots, item => item?.ok === true && decodeProfileToolResult(item).ok, 4)
    || !exact(value.validation, ['schema', 'ok']) || value.validation.schema !== 'opportunity-control-validation.v1' || value.validation.ok !== true) return invalid('INVALID_RECEIPT')
  const sources = new Map(value.sourceSnapshots.map(item => [item.callId, item]))
  const profiles = new Map(value.profileSnapshots.map(item => [item.callId, item]))
  if (sources.size !== value.sourceSnapshots.length || profiles.size !== value.profileSnapshots.length
    || [...sources.keys()].some(key => profiles.has(key)) || sources.size !== product.sourceCallIds.length || profiles.size !== product.profileCallIds.length
    || !product.sourceCallIds.every(key => sources.has(key)) || !product.profileCallIds.every(key => profiles.has(key))) return invalid('REFERENCE_MISMATCH')
  if (!opportunityCitations(product).every(ref => resolveOpportunityCitation(ref, value).ok)) return invalid('CITATION_MISMATCH')
  const modality = product.applicability.find(item => item.dimension === 'modality')
  if (modality.status === 'supported' && !modality.reasoning.citations.some(ref => {
    if (ref.kind !== 'dataset-profile') return false
    const match = /^\/modalities\/(0|[1-9][0-9]*)\/modality$/.exec(ref.pointer)
    const fields = profiles.get(ref.callId)?.profile.fields
    return !!match && Array.isArray(fields?.modalities) && record(fields.modalities[Number(match[1])])
      && text(fields.modalities[Number(match[1])].modality, 256)
  })) return invalid('LOCAL_PROFILE_FACT_UNAVAILABLE')
  return valid(value)
}

export function decodeOpportunityEnd(value) {
  return exact(value, ['ok', 'protocol', 'taskId', 'requestId', 'outcome', 'publicationCallIds', 'gaps'])
    && value.ok === true && value.protocol === OPPORTUNITY_PROTOCOL && id(value.taskId) && id(value.requestId)
    && ['completed', 'partial', 'no_result', 'unsupported', 'stopped'].includes(value.outcome)
    && uniqueIds(value.publicationCallIds) && strings(value.gaps) ? valid(value) : invalid('INVALID_END')
}

// Native model-facing JSON Schema mirrors the decoder; semantic/log checks still run at publication.
const str = {type:'string',minLength:1,maxLength:4000}
const listOf = items => ({type:'array',items,maxItems:32})
const closed = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const sourceCitationSchema = closed({kind:{const:'source-text'},callId:str,textSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
  start:{type:'integer',minimum:0},end:{type:'integer',minimum:1},quote:{type:'string',minLength:1,maxLength:24000}})
const profileCitationSchema = closed({kind:{const:'dataset-profile'},callId:str,datasetVersion:str,pointer:{type:'string',pattern:'^/'}})
const statementSchema = closed({text:str,citations:listOf({anyOf:[sourceCitationSchema,profileCitationSchema]})})
const checkSchema = closed({dimension:{type:'string',enum:[...OPPORTUNITY_DIMENSIONS]},status:{type:'string',enum:['supported','conditional','incompatible','unknown','conflict']},
  reasoning:statementSchema,missing:listOf(str)})
const proposalSchema = closed({question:str,rationale:statementSchema,tradeoff:str,prerequisites:listOf(str),baselineOrControl:str,independentUnit:str,failureOrStopCondition:str,unknowns:listOf(str)})
export const OPPORTUNITY_PRODUCT_SCHEMA = closed({
  kind:{const:'research-opportunity-product.v1'},sourceKind:{type:'string',enum:['agronomic_finding','computational_method','mixed','unknown']},
  disposition:{type:'string',enum:['investigate','conditional','not_applicable','unknown']},goalRelevance:statementSchema,
  applicability:{type:'array',items:checkSchema,minItems:7,maxItems:7},gaps:listOf(str),
  sourceClaims:listOf(closed({text:{type:'string',minLength:1,maxLength:24000},citation:sourceCitationSchema,attribution:{const:'source_claim_unverified'}})),
  proposal:proposalSchema,sourceCallIds:{...listOf(str),minItems:1,uniqueItems:true},profileCallIds:{...listOf(str),uniqueItems:true},
})
