import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  HostRouteError,
  buildSystemOpenCommand,
  openWithSystemDefault,
  readJsonBody,
  resolveWorkspace,
  validateWorkspaceId,
} from './host-utils.mjs'

test('buildSystemOpenCommand never invokes cmd on win32 for URLs with shell metacharacters', () => {
  const hostileUrls = [
    'https://example.org/search?a=1&b=2&calc.exe',
    'https://example.org/path|whoami',
    'https://example.org/escape^caret',
    'https://example.org/%COMSPEC%/test',
  ]

  for (const url of hostileUrls) {
    const spec = buildSystemOpenCommand(url, { platform: 'win32', kind: 'url' })
    assert.notEqual(spec.command.toLowerCase(), 'cmd')
    assert.notEqual(spec.command.toLowerCase(), 'cmd.exe')
    assert.equal(spec.command, 'rundll32.exe')
    assert.deepEqual(spec.args, ['url.dll,FileProtocolHandler', url])
    assert.equal(spec.options.shell, false)
  }
})

test('buildSystemOpenCommand uses explorer.exe with shell:false for local paths on win32 and OS defaults elsewhere', () => {
  const winPath = buildSystemOpenCommand('C:\\Users\\demo\\file & note.md', { platform: 'win32', kind: 'path' })
  assert.equal(winPath.command, 'explorer.exe')
  assert.deepEqual(winPath.args, ['C:\\Users\\demo\\file & note.md'])
  assert.equal(winPath.options.shell, false)

  const macUrl = buildSystemOpenCommand('https://example.org/a&b', { platform: 'darwin', kind: 'url' })
  assert.equal(macUrl.command, 'open')
  assert.deepEqual(macUrl.args, ['https://example.org/a&b'])
  assert.equal(macUrl.options.shell, false)

  const linuxPath = buildSystemOpenCommand('/tmp/report.md', { platform: 'linux', kind: 'path' })
  assert.equal(linuxPath.command, 'xdg-open')
  assert.deepEqual(linuxPath.args, ['/tmp/report.md'])
  assert.equal(linuxPath.options.shell, false)
})

test('openWithSystemDefault spawns direct non-shell executable on win32 and rejects control characters', async () => {
  const prevDisable = process.env.PHYTORY_DISABLE_SYSTEM_OPEN
  delete process.env.PHYTORY_DISABLE_SYSTEM_OPEN
  const calls = []
  const fakeSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    const ee = new EventEmitter()
    ee.unref = () => {}
    return ee
  }

  try {
    const hostileUrl = 'https://example.org/run?x=1&y=2|echo^%COMSPEC%'
    const res = await openWithSystemDefault(hostileUrl, {
      platform: 'win32',
      kind: 'url',
      spawnFn: fakeSpawn,
    })
    assert.equal(res.opened, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].cmd, 'rundll32.exe')
    assert.deepEqual(calls[0].args, ['url.dll,FileProtocolHandler', hostileUrl])
    assert.equal(calls[0].opts.shell, false)

    const bad = await openWithSystemDefault('https://example.org/bad\ncmd', {
      platform: 'win32',
      kind: 'url',
      spawnFn: fakeSpawn,
    })
    assert.equal(bad.opened, false)
    assert.equal(calls.length, 1)
  } finally {
    if (prevDisable === undefined) delete process.env.PHYTORY_DISABLE_SYSTEM_OPEN
    else process.env.PHYTORY_DISABLE_SYSTEM_OPEN = prevDisable
  }
})

function fakeReq(chunks, headers = {}) {
  const req = Readable.from(chunks)
  req.headers = headers
  return req
}

test('readJsonBody parses valid objects, handles empty bodies, enforces size/schema/allowedFields', async () => {
  assert.deepEqual(await readJsonBody(fakeReq(['{"a":1}'])), { a: 1 })
  assert.deepEqual(await readJsonBody(fakeReq(['   '])), {})

  await assert.rejects(
    readJsonBody(fakeReq(['']), { allowEmpty: false, messages: { invalidJson: 'invalid JSON' } }),
    err => err instanceof HostRouteError && err.status === 400 && err.message === 'invalid JSON',
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{bad'])),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['[1,2]'])),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{"a":"123456"}']), 8),
    err => err instanceof HostRouteError && err.status === 413,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{"a":1}'], { 'content-length': '9999' }), 16),
    err => err instanceof HostRouteError && err.status === 413,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{"a":1,"b":2}']), { allowedFields: ['a'] }),
    err => err instanceof HostRouteError && err.status === 400 && err.message === 'unknown field',
  )
  assert.deepEqual(await readJsonBody(fakeReq(['{"a":1}']), { allowedFields: ['a'] }), { a: 1 })
})

test('validateWorkspaceId trims valid IDs and rejects empty or traversal characters', () => {
  assert.equal(validateWorkspaceId(' ws-demo '), 'ws-demo')
  for (const bad of ['', '   ', null, 123, 'a/b', 'a\\b', 'a\0b']) {
    assert.throws(
      () => validateWorkspaceId(bad),
      err => err instanceof HostRouteError && err.status === 400,
    )
  }
  assert.throws(
    () => validateWorkspaceId('', { message: 'invalid workspaceId' }),
    err => err instanceof HostRouteError && err.status === 400 && err.message === 'invalid workspaceId',
  )
})

test('resolveWorkspace resolves from ctx.get or ctx.workspaceRegistry and fails with 503/404', () => {
  const ws = { id: 'ws-1', path: '/tmp/ws-1' }
  const map = new Map([['ws-1', ws], ['ws-empty', { id: 'ws-empty', path: '   ' }]])
  assert.equal(resolveWorkspace({ get: k => (k === 'workspaceRegistry' ? map : undefined) }, 'ws-1'), ws)
  assert.equal(resolveWorkspace({ workspaceRegistry: map }, 'ws-1'), ws)

  assert.throws(
    () => resolveWorkspace({}, 'ws-1'),
    err => err instanceof HostRouteError && err.status === 503 && err.message === '工作区注册表不可用',
  )
  assert.throws(
    () => resolveWorkspace({}, 'ws-1', { registryUnavailableMessage: 'workspace registry unavailable' }),
    err => err instanceof HostRouteError && err.status === 503 && err.message === 'workspace registry unavailable',
  )
  assert.throws(
    () => resolveWorkspace({ workspaceRegistry: map }, 'missing'),
    err => err instanceof HostRouteError && err.status === 404 && err.message === '未找到本地工作区：missing',
  )
  assert.throws(
    () => resolveWorkspace({ workspaceRegistry: map }, 'ws-empty', { notFoundMessage: 'workspace not found' }),
    err => err instanceof HostRouteError && err.status === 404 && err.message === 'workspace not found',
  )
})
