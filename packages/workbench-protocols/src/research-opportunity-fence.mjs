/** Independent fail-closed fence if the protocol or persistence services cannot mount. */
import { OPPORTUNITY_TOOLS, opportunityReady, opportunityStatus } from './research-opportunity-state.mjs'
import { taskCanRun } from './task-control.mjs'
export const name = 'research-opportunity-fence'
export const inject = ['tools']
export function apply(ctx) {
  ctx.effect(() => {
    const guard = ctx.tools.guard(exec => OPPORTUNITY_TOOLS.includes(exec.name) && opportunityReady(exec.agent)
      && !opportunityStatus(exec.agent)?.closed && taskCanRun(exec.agent) ? undefined : 'Opportunity capability unavailable or closed')
    const step = ctx.on('agent/pre-step', async ({agent},next) => {
      const decision = await next()
      return opportunityReady(agent) && taskCanRun(agent) ? decision : {kind:'reject'}
    }, {prepend:true})
    const assembly = ctx.on('system-prompt/assemble', async (_a,_c,next) => {
      const result = await next()
      return {...result,tools:result.tools.filter(tool => OPPORTUNITY_TOOLS.includes(tool.name))}
    }, {prepend:true})
    return () => {guard();step();assembly()}
  })
}
