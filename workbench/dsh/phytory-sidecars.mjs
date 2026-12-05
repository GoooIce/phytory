/**
 * Official read-only `phytorySidecars` Cordis service (ADR-0017, hostContractVersion 2.0.0).
 *
 * External domain-pack `dshPlugin`s declare `export const inject = ['tools', 'phytorySidecars']`
 * and consume strictly read-only sidecar discovery, validated dataset bindings, and change events
 * without ever importing internal desktop or Symbol.for backing stores.
 */
import {
  getSharedPackBindingsForPack,
  getSharedSidecarEndpoint,
  setSharedPackBindings,
  subscribeSharedSidecarEndpoint,
} from './active-tasks-registry.mjs'

export function createPhytorySidecarsService({
  getEndpointImpl = getSharedSidecarEndpoint,
  getBindingsImpl = getSharedPackBindingsForPack,
  subscribeImpl = subscribeSharedSidecarEndpoint,
} = {}) {
  return Object.freeze({
    getEndpoint(packId) {
      if (typeof packId !== 'string' || !packId.trim()) return null
      const ep = getEndpointImpl(packId.trim())
      return ep ? { ...ep } : null
    },
    getBindings(packId) {
      if (typeof packId !== 'string' || !packId.trim()) return {}
      const raw = getBindingsImpl(packId.trim())
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const copy = {}
      for (const [slotId, slot] of Object.entries(raw)) {
        if (!slot || typeof slot !== 'object' || Array.isArray(slot)) continue
        copy[slotId] = { ...slot }
      }
      return copy
    },
    onChanged(packId, listener) {
      if (typeof packId !== 'string' || !packId.trim() || typeof listener !== 'function') {
        return () => {}
      }
      return subscribeImpl(packId.trim(), (record) => {
        listener({ ...record })
      })
    },
  })
}

export function registerPhytorySidecars(ctx, config = {}) {
  if (config?.domainPackBindings && typeof config.domainPackBindings === 'object') {
    setSharedPackBindings(config.domainPackBindings)
  }
  const service = createPhytorySidecarsService()
  let dispose = () => {}
  if (typeof ctx?.provide === 'function') {
    dispose = ctx.provide('phytorySidecars', service)
  }
  return { service, dispose }
}
