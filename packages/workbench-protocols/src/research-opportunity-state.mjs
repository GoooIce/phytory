/** Minimal shared admission state for the independent fail-closed fence. */
export const OPPORTUNITY_TOOLS = Object.freeze(['read_opportunity_source', 'read_opportunity_profile', 'publish_research_opportunity', 'end_research_opportunity'])
export const opportunityStates = new WeakMap()
export function opportunityReady(agent) { return opportunityStates.get(agent)?.ready === true }
export function opportunityStatus(agent) {
  const state = opportunityStates.get(agent)
  return state ? { protocol:'research-opportunity.v1', taskId:state.taskId, requestId:state.requestId,
    closed:state.closed, outcome:state.outcome ?? null, publicationCallIds:state.publications.map(item => item.binding.publicationCallId) } : null
}
