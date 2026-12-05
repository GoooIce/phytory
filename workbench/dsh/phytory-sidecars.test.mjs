import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getSharedPackBindings,
  getSharedSidecarEndpoints,
  updateSharedSidecarEndpoint,
} from './active-tasks-registry.mjs'
import { registerPhytorySidecars } from './phytory-sidecars.mjs'

test('phytorySidecars Cordis service provides read-only endpoint retention across 5 states, shallow-copied bindings, and disposable subscriptions', (t) => {
  const endpointsMap = getSharedSidecarEndpoints()
  const bindingsMap = getSharedPackBindings()
  t.after(() => {
    endpointsMap.delete('demo-pack')
    endpointsMap.delete('other-pack')
    bindingsMap.delete('demo-pack')
  })

  const provided = new Map()
  const ctx = {
    provide(name, service) {
      provided.set(name, service)
      return () => {
        provided.delete(name)
      }
    },
  }

  registerPhytorySidecars(ctx, {
    domainPackBindings: {
      'demo-pack': {
        'core-kb': { path: '/data/core-kb', schemaVersion: '1.0', required: true },
        'opt-kb': { path: '/data/opt-kb', schemaVersion: '2.0', required: false },
      },
    },
  })

  const svc = provided.get('phytorySidecars')
  assert.ok(svc, 'expected ctx.provide("phytorySidecars", ...) to register service')
  assert.equal(Object.isFrozen(svc), true)
  assert.equal(svc.getEndpoint('demo-pack'), null)

  // getBindings returns shallow-copied validated slots (mutations cannot poison host store)
  const b1 = svc.getBindings('demo-pack')
  assert.deepEqual(b1, {
    'core-kb': { path: '/data/core-kb', schemaVersion: '1.0', required: true },
    'opt-kb': { path: '/data/opt-kb', schemaVersion: '2.0', required: false },
  })
  b1['core-kb'].path = '/tampered'
  b1['injected'] = { path: '/evil', schemaVersion: null, required: false }
  assert.deepEqual(svc.getBindings('demo-pack'), {
    'core-kb': { path: '/data/core-kb', schemaVersion: '1.0', required: true },
    'opt-kb': { path: '/data/opt-kb', schemaVersion: '2.0', required: false },
  })
  assert.deepEqual(svc.getBindings('unknown-pack'), {})

  // onChanged only fires for subscribed packId and stops after dispose()
  const seen = []
  const dispose = svc.onChanged('demo-pack', (event) => {
    seen.push(event)
  })

  updateSharedSidecarEndpoint({ packId: 'other-pack', baseUrl: 'http://127.0.0.1:41111', status: 'ready' })
  assert.equal(seen.length, 0)

  // 5-state lifecycle: starting -> ready -> restarting (baseUrl: null retained!) -> degraded -> stopped
  updateSharedSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'starting' })
  const epStarting = svc.getEndpoint('demo-pack')
  assert.equal(epStarting.packId, 'demo-pack')
  assert.equal(epStarting.baseUrl, null)
  assert.equal(epStarting.status, 'starting')
  assert.equal(typeof epStarting.updatedAt, 'string')

  updateSharedSidecarEndpoint({ packId: 'demo-pack', baseUrl: 'http://127.0.0.1:45001', status: 'ready' })
  assert.equal(svc.getEndpoint('demo-pack').baseUrl, 'http://127.0.0.1:45001')
  assert.equal(svc.getEndpoint('demo-pack').status, 'ready')

  updateSharedSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'restarting' })
  const epRestarting = svc.getEndpoint('demo-pack')
  assert.ok(epRestarting, 'baseUrl: null must retain status entry rather than deleting it')
  assert.equal(epRestarting.baseUrl, null)
  assert.equal(epRestarting.status, 'restarting')

  updateSharedSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'degraded' })
  assert.equal(svc.getEndpoint('demo-pack').status, 'degraded')
  assert.equal(svc.getEndpoint('demo-pack').baseUrl, null)

  dispose()
  updateSharedSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'stopped' })
  assert.equal(svc.getEndpoint('demo-pack').status, 'stopped')
  assert.deepEqual(seen.map((e) => [e.status, e.baseUrl]), [
    ['starting', null],
    ['ready', 'http://127.0.0.1:45001'],
    ['restarting', null],
    ['degraded', null],
  ])
})
