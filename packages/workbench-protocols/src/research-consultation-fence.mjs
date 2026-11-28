/** Keep scientific, network and code tools denied even if protocol mounting fails. */
import { CONSULTATION_TOOLS, consultationReady, consultationStatus, guardConsultationBudget } from './research-consultation-state.mjs'
import { taskCanRun } from './task-control.mjs'
export const name = 'research-consultation-fence'
export const inject = ['tools']
export function apply(ctx) {
  ctx.effect(() => {
    const permitted = agent => consultationReady(agent) && !consultationStatus(agent)?.closed && taskCanRun(agent)
    const guard = ctx.tools.guard(exec => {
      if (!permitted(exec.agent)) return 'Consultation capability unavailable or closed'
      return guardConsultationBudget(exec) ?? (CONSULTATION_TOOLS.includes(exec.name)
        ? undefined : 'Consultation tool not permitted')
    })
    const step = ctx.on('agent/pre-step', async ({ agent }, next) => {
      const decision = await next()
      return permitted(agent) ? decision : { kind: 'reject' }
    }, { prepend: true })
    const assembly = ctx.on('system-prompt/assemble', async (_args, _context, next) => {
      const result = await next()
      return { ...result, tools: result.tools.filter(tool => CONSULTATION_TOOLS.includes(tool.name)) }
    }, { prepend: true })
    return () => { guard(); step(); assembly() }
  })
}
