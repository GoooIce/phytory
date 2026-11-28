/** Native control protocol. Source and profile are actual dsh tool calls, never evidence. */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { taskCanRun, taskStatus, guardTaskCall } from './task-control.mjs'
import { createSourceReader } from './opportunity-source-reader.mjs'
import { opportunityStates as states, OPPORTUNITY_TOOLS, opportunityStatus, opportunityReady } from './research-opportunity-state.mjs'
export { OPPORTUNITY_TOOLS, opportunityStatus, opportunityReady } from './research-opportunity-state.mjs'
import { getJson } from './http-client.mjs'
import { decodeOpportunityAdmission, decodeOpportunityReceipt, decodeSourceToolResult, decodeProfileToolResult, OPPORTUNITY_PROTOCOL, OPPORTUNITY_PRODUCT_SCHEMA } from './research-opportunity-schema.mjs'

export const OPPORTUNITY_SOURCE_CONFIG = Object.freeze({ policyVersion:'research-opportunity-source.v1', allowedSchemes:['https:'], allowedPorts:[443],
  allowedContentTypes:['text/plain','text/markdown','text/html','application/xhtml+xml','application/vnd.github.raw+json'],
  maxUrlChars:2048, maxRedirects:3, maxBodyBytesPerResponse:262144, maxTextUtf16Units:24000, timeoutMs:15000, extractorVersion:'research-source-text.v1' })
const fail = message => { throw new Error(`opportunity: ${message}`) }
const clone = value => structuredClone(value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const same = (a,b) => isDeepStrictEqual(a,b)
function stateOf(agent) { const state = agent && states.get(agent); if (!state) fail('task not admitted'); return state }
function nativeTrace(agent, events = agent?.session?.snapshotEvents?.()) {
  const state = stateOf(agent)
  if (!Array.isArray(events)) fail('native events unavailable')
  if (events.some((event,index) => !Number.isSafeInteger(event.seq) || index > 0 && event.seq <= events[index-1].seq)) fail('native event order invalid')
  const users = events.filter(item => item.type === 'user/message' && item.data?.source?.kind === 'user')
  const parts = users[0]?.data?.content
  const text = typeof parts === 'string' ? parts : Array.isArray(parts) && parts.every(part => part.type === 'text' && typeof part.text === 'string') ? parts.map(part => part.text).join('\n') : null
  if (users.length !== 1 || users[0].data.source.rpcId !== state.requestId || text !== state.promptText) fail('native request mismatch')
  const user = users[0], start = events.filter(item => item.type === 'turn/start' && item.seq <= user.seq).at(-1)
  if (!start || !Number.isSafeInteger(start.data?.turn) || typeof user.data.id !== 'string') fail('native turn unavailable')
  const end = events.find(item => item.seq > start.seq && (item.type === 'turn/end' || item.type === 'turn/start'))
  const pairs = new Map()
  for (const event of events) {
    if (event.seq <= start.seq || end && event.seq > end.seq) continue
    if ((event.type === 'tool/call' || event.type === 'tool/result') && event.seq <= user.seq) fail('native tool predates user request')
    if (event.type === 'tool/call') {
      const data = event.data
      if (typeof data?.callId !== 'string' || !data.callId || pairs.has(data.callId)) fail('duplicate native call')
      let input
      try { input = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments } catch { fail('malformed native call') }
      pairs.set(data.callId, { name:data.name, input, callSeq:event.seq })
    }
    if (event.type === 'tool/result') {
      const message = event.data?.message, callId = message?.source?.callId ?? message?.toolCallId
      if (!callId || message.source?.callId && message.toolCallId && message.source.callId !== message.toolCallId) fail('native result identity mismatch')
      const pair = pairs.get(callId)
      if (!pair || pair.resultSeq !== undefined) fail('unpaired native result')
      pair.resultSeq = event.seq; pair.isError = message.isError === true
      try {
        const content = message.content
        if (Array.isArray(content) && !content.every(part => part.type === 'text' && typeof part.text === 'string')) fail('native text required')
        pair.value = JSON.parse(typeof content === 'string' ? content : content.map(part => part.text).join('\n'))
      } catch { pair.isError = true }
    }
  }
  return { userMessageId:user.data.id, turn:start.data.turn, turnSeq:start.seq, pairs }
}
function active(exec) {
  const state = stateOf(exec?.agent)
  if (state.closed || state.ending && state.ending !== exec.callId || !taskCanRun(exec.agent) || exec.signal?.aborted) fail('task closed or ending')
  if (!exec.callId || exec.parent || exec.rootCallId && exec.rootCallId !== exec.callId) fail('root native call required')
  const trace = nativeTrace(exec.agent), pair = trace.pairs.get(exec.callId)
  if (!pair || pair.name !== exec.name || !same(pair.input, exec.arguments) || pair.resultSeq !== undefined) fail('native call identity mismatch')
  if ([...trace.pairs.values()].some(item => item.name === 'end_research_opportunity' && item.callSeq < pair.callSeq
    && (item.resultSeq === undefined || !item.isError && item.value?.ok === true))) fail('terminal call already issued')
  return state
}
export function admitOpportunity(agent, options) {
  if (!agent || states.has(agent) || agent.id !== options?.sessionId || !decodeOpportunityAdmission(options).ok) fail('invalid task admission')
  states.set(agent, { ...clone(options), closed:false, captures:0, requests:0, bytes:0, profileCalls:0, data:new Map(), publications:[], inFlight:0, publishing:false, ready:false })
}
export function opportunityPromptMatches(agent, messages) {
  const state = states.get(agent)
  if (!state || state.closed) return false
  return !messages || messages.filter(message => message.source?.kind === 'user').every(message => {
    const text = typeof message.content === 'string' ? message.content : Array.isArray(message.content) && message.content.every(part => part.type === 'text') ? message.content.map(part => part.text).join('\n') : null
    return message.source.rpcId === state.requestId && text === state.promptText
  })
}
async function checkpoint(ctx, agent) {
  if (!ctx.sessions?.flush || !ctx.sessionPersistence?.open || !await ctx.sessions.flush(agent.session)) fail('durable session unavailable')
  const handle = await ctx.sessionPersistence.open(agent.id, 'read')
  try { if (handle.header?.id !== agent.id) fail('durable session identity mismatch'); return (await handle.read()).events }
  finally { await handle.close() }
}
function paired(agent, entry, events) {
  const pair = nativeTrace(agent, events).pairs.get(entry.callId)
  if (!pair || pair.name !== entry.name || !same(pair.input, entry.input) || pair.isError || pair.resultSeq === undefined || !same(pair.value, entry.value)) fail('native result mismatch')
  return pair
}
function repoOf(value) {
  try {
    const u = new URL(value), p = u.pathname.split('/').filter(Boolean)
    if (!['github.com','raw.githubusercontent.com'].includes(u.hostname) || p.length < 2) return null
    return `${p[0].toLowerCase()}/${p[1].toLowerCase()}`
  } catch { return null }
}
function containsLiteralLink(text, url) {
  let offset = text.indexOf(url)
  while (offset !== -1) {
    const before = offset === 0 ? '' : text[offset-1], after = text[offset+url.length] ?? ''
    if ((!before || /[\s"'(<\[{]/u.test(before)) && (!after || /[\s"')>\]}]/u.test(after))) return true
    offset = text.indexOf(url,offset+1)
  }
  return false
}
function sourceAllowed(state, url, agent) {
  if (state.captures === 0) return url === state.sourceUrl
  const repo = repoOf(state.sourceUrl)
  if (!repo || repoOf(url) !== repo) return false
  return [...state.data.values()].some(item => item.name === 'read_opportunity_source' && item.value.ok === true
    && (paired(agent,item), containsLiteralLink(item.value.snapshot.text,url)))
}
function citationSpans(snapshot, callId) {
  const source = snapshot.text, spans = []
  let offset = 0
  while (offset < source.length && spans.length < 24) {
    while (offset < source.length && /\s/u.test(source[offset])) offset++
    if (offset >= source.length) break
    let end = Math.min(offset + 400, source.length)
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end-1]) && /[\uDC00-\uDFFF]/.test(source[end])) end--
    const line = source.lastIndexOf('\n', end-1)
    if (line > offset + 40) end = line
    const quote = source.slice(offset,end)
    if (quote.trim()) spans.push({kind:'source-text',callId,textSha256:snapshot.capture.textSha256,start:offset,end,quote})
    offset = end
  }
  return spans
}
const output = { schema:{ type:'object',additionalProperties:true }, render:(_args,value) => [{type:'text',text:JSON.stringify(value)}] }
const definition = (name, description, properties, required, run) => ({ name, description,
  parameters:{type:'object',properties,required,additionalProperties:false}, output,
  async execute(args,exec) { const state = active(exec); return run(args,exec,state) } })
export function createOpportunityProtocol({ sourceReader, profileReader } = {}) {
  function buildTools(ctx) {
    return [
      definition('read_opportunity_source','Read the admitted source as untrusted text; same-repository links must be present in an actual prior capture. Copy citationSpans entries directly as source-text citations; start/end are UTF-16 offsets into snapshot.text.',
        {sourceUrl:{type:'string'}},['sourceUrl'],async (args,exec,state) => {
          if (!exact(args,['sourceUrl']) || !sourceAllowed(state,args.sourceUrl,exec.agent)) fail('source outside admitted scope')
          if (state.captures >= 4 || state.publishing || state.publications.length) fail('source capture budget or publication closed')
          if (!sourceReader || typeof sourceReader.read !== 'function') fail('source reader unavailable')
          state.captures++; state.inFlight++
          const budget = { reserveHttpRequest() { if (!taskCanRun(exec.agent) || exec.signal?.aborted) fail('task closed or cancelled'); if (state.requests >= 4) fail('HTTP budget exhausted'); state.requests++ },
            consumeBodyBytes(count) { if (!taskCanRun(exec.agent) || exec.signal?.aborted) fail('task closed or cancelled'); if (!Number.isSafeInteger(count) || count < 0 || state.bytes + count > 4*262144) fail('body budget exhausted'); state.bytes += count },
            remainingMs() { if (!taskCanRun(exec.agent) || exec.signal?.aborted) return 0; const status=taskStatus(exec.agent,state.taskId); return Math.max(0,status.deadlineMs-status.elapsedMs) } }
          try {
            const captured = await sourceReader.read({sourceUrl:args.sourceUrl,signal:exec.signal,budget})
            active(exec)
            const value = { ...captured, protocol:OPPORTUNITY_PROTOCOL, callId:exec.callId, ...(captured.ok ? {citationSpans:citationSpans(captured.snapshot,exec.callId)} : {}) }
            if (!decodeSourceToolResult(value).ok || value.ok && (value.snapshot.requestedUrl !== args.sourceUrl
              || createHash('sha256').update(value.snapshot.text,'utf8').digest('hex') !== value.snapshot.capture.textSha256)) fail('invalid source capture')
            state.data.set(exec.callId,{name:exec.name,callId:exec.callId,input:clone(args),value:clone(value)})
            return value
          } finally { state.inFlight-- }
        }),
      definition('read_opportunity_profile','Read actual current dataset overview; unknown fields are not inferred.',{},[],async (args,exec,state) => {
        if (!exact(args,[]) || state.publishing || state.publications.length || state.profileCalls) fail('invalid or closed profile read')
        state.profileCalls++
        if (typeof profileReader !== 'function') fail('profile reader unavailable')
        state.inFlight++
        try {
          let value
          try {
            const fields = await profileReader(exec.signal)
            active(exec)
            value = {ok:true,protocol:OPPORTUNITY_PROTOCOL,callId:exec.callId,profile:{kind:'dataset-profile.v1',datasetVersion:fields?.dataset_version,observedAt:new Date().toISOString(),fields,limitations:[]}}
            if (!decodeProfileToolResult(value).ok) throw new Error('invalid dataset profile')
          } catch (error) {
            active(exec)
            value = {ok:false,protocol:OPPORTUNITY_PROTOCOL,callId:exec.callId,failure:{code:'PROFILE_UNAVAILABLE',message:'Current dataset profile unavailable'}}
          }
          state.data.set(exec.callId,{name:exec.name,callId:exec.callId,input:clone(args),value:clone(value)})
          return value
        } finally { state.inFlight-- }
      }),
      definition('publish_research_opportunity','Publish one typed unverified control proposal grounded in native source and profile captures.',
        {product:OPPORTUNITY_PRODUCT_SCHEMA},['product'],async (args,exec,state) => {
          if (!exact(args,['product']) || state.publishing || state.inFlight || state.publications.length) fail('publication unavailable or already submitted')
          state.publishing = true
          try {
            const trace = nativeTrace(exec.agent), product = args.product
            if (!record(product) || !Array.isArray(product.sourceCallIds) || !Array.isArray(product.profileCallIds)) fail('invalid product references')
            const sourceSnapshots = product.sourceCallIds.map(callId => state.data.get(callId))
            const profileSnapshots = product.profileCallIds.map(callId => state.data.get(callId))
            if (!sourceSnapshots.length || sourceSnapshots.some(item => !item || item.name !== 'read_opportunity_source' || !item.value.ok)
              || profileSnapshots.some(item => !item || item.name !== 'read_opportunity_profile' || !item.value.ok)) fail('successful source/profile call required')
            const sourceAttempts = [...state.data.values()].filter(item => item.name === 'read_opportunity_source')
            if (!sourceAttempts.length || sourceAttempts[0].input.sourceUrl !== state.sourceUrl || !sourceAttempts[0].value.ok
              || sourceAttempts.some(item => item.value.ok && !product.sourceCallIds.includes(item.callId))) fail('original source lineage required')
            const profileAttempts = [...state.data.values()].filter(item => item.name === 'read_opportunity_profile')
            if (profileAttempts.length !== 1 || profileAttempts[0].value.ok && !product.profileCallIds.includes(profileAttempts[0].callId)
              || !profileAttempts[0].value.ok && product.profileCallIds.length) fail('actual profile attempt required')
            const entries = [...sourceAttempts,...profileAttempts], durable = await checkpoint(ctx,exec.agent)
            active(exec)
            const storedTrace = nativeTrace(exec.agent,durable), storedCall = storedTrace.pairs.get(exec.callId)
            if (!storedCall || storedCall.name !== exec.name || !same(storedCall.input,args) || storedCall.resultSeq !== undefined
              || storedCall.callSeq !== trace.pairs.get(exec.callId).callSeq || storedTrace.userMessageId !== trace.userMessageId
              || storedTrace.turn !== trace.turn || storedTrace.turnSeq !== trace.turnSeq) fail('durable publication call mismatch')
            for (const entry of entries) {
              const live = paired(exec.agent,entry), stored = paired(exec.agent,entry,durable)
              if (live.resultSeq >= trace.pairs.get(exec.callId).callSeq || stored.resultSeq >= trace.pairs.get(exec.callId).callSeq) fail('input ordering mismatch')
            }
            const receipt = {ok:true,protocol:OPPORTUNITY_PROTOCOL,kind:'opportunity-control-receipt.v1',
              binding:{taskId:state.taskId,sessionId:exec.agent.id,requestId:state.requestId,userMessageId:trace.userMessageId,turn:trace.turn,turnSeq:trace.turnSeq,publicationCallId:exec.callId},
              product:clone(product),sourceSnapshots:sourceSnapshots.map(item=>clone(item.value)),profileSnapshots:profileSnapshots.map(item=>clone(item.value)),
              validation:{schema:'opportunity-control-validation.v1',ok:true}}
            if (!decodeOpportunityReceipt(receipt).ok) fail('invalid product or citations')
            state.publications.push(clone(receipt))
            return receipt
          } finally { state.publishing = false }
        }),
      definition('end_research_opportunity','End the control task; preserve gaps and do not claim a scientific result.',
        {outcome:{type:'string',enum:['completed','partial','no_result','unsupported','stopped']},gaps:{type:'array',items:{type:'string'},maxItems:32}},['outcome','gaps'],async (args,exec,state) => {
          if (!exact(args,['outcome','gaps']) || !['completed','partial','no_result','unsupported','stopped'].includes(args.outcome)
            || !Array.isArray(args.gaps) || args.gaps.length > 32 || !args.gaps.every(item=>typeof item === 'string' && item.trim() && item.length <= 1000)
            || state.inFlight || state.publishing || args.outcome === 'completed' && !state.publications.length
            || args.outcome === 'no_result' && state.publications.length) fail('invalid terminal outcome')
          state.ending = exec.callId
          try {
            const durable = await checkpoint(ctx,exec.agent)
            active(exec)
            const trace = nativeTrace(exec.agent,durable), endCall = trace.pairs.get(exec.callId)
            if (!endCall || endCall.name !== exec.name || !same(endCall.input,args) || endCall.resultSeq !== undefined) fail('durable terminal call mismatch')
            for (const item of state.publications) {
              paired(exec.agent,{name:'publish_research_opportunity',callId:item.binding.publicationCallId,input:{product:item.product},value:item},durable)
              for (const entry of state.data.values()) paired(exec.agent,entry,durable)
            }
            state.closed=true; state.outcome=args.outcome
            exec.concludeTurn?.()
            return {ok:true,protocol:OPPORTUNITY_PROTOCOL,taskId:state.taskId,requestId:state.requestId,outcome:args.outcome,publicationCallIds:state.publications.map(item=>item.binding.publicationCallId),gaps:clone(args.gaps)}
          } finally { state.ending = null }
        }),
    ]
  }
  function apply(ctx) {
    for (const tool of buildTools(ctx)) ctx.tools.register(tool)
    ctx.effect(() => {
      const assembly=ctx.on('system-prompt/assemble',async (_a,_c,next)=>{const result=await next();return {...result,tools:result.tools.filter(tool=>OPPORTUNITY_TOOLS.includes(tool.name))}},{prepend:true})
      const step=ctx.on('agent/pre-step',async ({agent,messages},next)=>{if(!taskCanRun(agent,messages)||!opportunityPromptMatches(agent,messages))return {kind:'reject'};const result=await next();return taskCanRun(agent)?result:{kind:'reject'}})
      const ready=ctx.on('agent/pre-step',async ({agent},next)=>{const state=states.get(agent);if(state)state.ready=true;return next()},{prepend:true})
      const guard=ctx.tools.guard(exec=>!OPPORTUNITY_TOOLS.includes(exec.name)?'Opportunity tool not permitted':!states.has(exec.agent)?'Opportunity task not admitted':stateOf(exec.agent).closed?'Opportunity terminal fence closed':guardTaskCall(exec))
      return ()=>{assembly();step();ready();guard()}
    })
  }
  return {buildTools,apply}
}
export const name = 'research-opportunity'
export const inject = ['tools','sessions','sessionPersistence']
export function apply(ctx, config = {}) {
  const reader = createSourceReader(OPPORTUNITY_SOURCE_CONFIG)
  const baseUrl = config?.baseUrl
  const profileReader = typeof config?.profileReader === 'function'
    ? config.profileReader
    : signal => getJson(baseUrl, '/api/v1/dataset/overview', {}, { signal, toolName: 'read_opportunity_profile' })
  return createOpportunityProtocol({ sourceReader: reader, profileReader }).apply(ctx)
}
