/** Shared with the independently mounted fail-closed fence. */
import { CONSULTATION_PROTOCOL } from './research-consultation-schema.mjs'
import { guardTaskCall } from './task-control.mjs'
export const CONSULTATION_TOOLS = Object.freeze(['ask_user_question', 'finish_consultation'])
export const consultationStates = new WeakMap()
// Both independent guards see the same immutable native execution object.
// Charge once regardless of plugin ordering, including a denied tool name.
const guardedCalls = new WeakMap()
export function guardConsultationBudget(exec) {
  if (!guardedCalls.has(exec)) guardedCalls.set(exec, guardTaskCall(exec))
  return guardedCalls.get(exec)
}
export function consultationReady(agent) { return consultationStates.get(agent)?.ready === true }
export function consultationStatus(agent) {
  const state = consultationStates.get(agent)
  return state ? {
    protocol: CONSULTATION_PROTOCOL, taskId: state.taskId, requestId: state.requestId,
    closed: state.closed, outcome: state.closed ? 'completed' : null,
    publicationCallIds: state.receipt ? [state.receipt.binding.publicationCallId] : [],
  } : null
}
