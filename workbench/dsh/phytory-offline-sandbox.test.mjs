import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  OFFLINE_SANDBOX_CSP,
  OFFLINE_SANDBOX_CHANNEL,
} from '../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs'
import { initPhytoryWorkspace } from './phytory-store.mjs'
import {
  assembleOfflineSandboxHtml,
  createPhytoryOfflineSandboxHandler,
} from './phytory-offline-sandbox.mjs'

async function withTempWs(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-sandbox-test-'))
  try {
    await initPhytoryWorkspace(dir)
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function withServer(wsDir, opts, fn) {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return { get: (id) => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) }
      }
      return undefined
    },
  }
  const { handler } = createPhytoryOfflineSandboxHandler(ctx, opts)
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    return await fn(baseUrl)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('assembleOfflineSandboxHtml strips remote CDNs, injects strict CSP, offline Mermaid, and safe ./assets/ data URIs', async () => {
  await withTempWs(async (wsDir) => {
    const lessonDir = join(wsDir, '.phytory', 'artifacts', 'learning', 'mcmc')
    const assetsDir = join(lessonDir, 'assets')
    await mkdir(assetsDir, { recursive: true })
    await writeFile(
      join(assetsDir, 'curve.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4"/></svg>',
      'utf8',
    )
    // Create an out-of-root file and symlink inside assets to verify symlink refusal
    const outsideFile = join(wsDir, 'secret.svg')
    await writeFile(outsideFile, '<svg>secret</svg>', 'utf8')
    await symlink(outsideFile, join(assetsDir, 'escape.svg'))

    const rawHtml = `<!doctype html>
<html>
<head>
  <script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>
  <link rel="stylesheet" href="https://cdn.tailwindcss.com/3.4.css" />
</head>
<body>
  <h1>MCMC 课节</h1>
  <img src="./assets/curve.svg" alt="Posterior" />
  <img src="./assets/escape.svg" alt="Symlink" />
  <img src="../outside.svg" alt="Traversal" />
  <div class="mermaid">flowchart LR\nA[Prior] --> B[Posterior]</div>
  <a href="https://example.com/docs">参考资料</a>
</body>
</html>`

    const assembled = await assembleOfflineSandboxHtml({
      rawHtml,
      mode: 'teach',
      reportId: 'lesson-01',
      workspaceRoot: wsDir,
      assetsRoot: lessonDir,
    })

    assert.equal(assembled.strippedCdnCount, 2)
    assert.equal(assembled.inlinedAssetCount, 1)
    assert.equal(assembled.html.includes('cdn.jsdelivr.net'), false)
    assert.equal(assembled.html.includes('cdn.tailwindcss.com'), false)
    assert.equal(assembled.html.includes(OFFLINE_SANDBOX_CSP), true)
    assert.equal(assembled.html.includes('window.phytoryMermaid'), true)
    assert.equal(assembled.html.includes(OFFLINE_SANDBOX_CHANNEL), true)
    assert.equal(assembled.html.includes('data:image/svg+xml;base64,'), true)
    assert.equal(assembled.html.includes('<svg>secret</svg>'), false)
    assert.ok(assembled.bridgeNonce.length >= 16)
  })
})

test('host sandbox HTTP routes assemble workspace HTML files and guard external browser opens', async () => {
  await withTempWs(async (wsDir) => {
    const htmlRel = '.phytory/runtime/audits/sample.html'
    await writeFile(
      join(wsDir, htmlRel),
      '<!doctype html><html><body><div class="mermaid">flowchart TD\nA --> B</div></body></html>',
      'utf8',
    )
    const openedUrls = []
    await withServer(
      wsDir,
      {
        openExternal: async (url) => {
          openedUrls.push(url)
          return { opened: true }
        },
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/thoughtdag/api/phytory/sandbox/assemble`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: baseUrl },
          body: JSON.stringify({ workspaceId: 'ws-1', relativePath: htmlRel, mode: 'audit', reportId: 'sample' }),
        })
        assert.equal(res.status, 200)
        const data = await res.json()
        assert.equal(data.ok, true)
        assert.equal(data.html.includes('phytoryMermaid'), true)
        assert.equal(data.html.includes(OFFLINE_SANDBOX_CSP), true)

        // Reject assembling arbitrary files outside allowed audit/learning directories
        const badPath = await fetch(`${baseUrl}/thoughtdag/api/phytory/sandbox/assemble`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: baseUrl },
          body: JSON.stringify({ workspaceId: 'ws-1', relativePath: 'README.md', mode: 'audit' }),
        })
        assert.equal(badPath.status, 403)

        // Reject unconfirmed external open
        const unconfirmed = await fetch(`${baseUrl}/thoughtdag/api/phytory/sandbox/open-external`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: baseUrl },
          body: JSON.stringify({ url: 'https://example.com/guide', confirmed: false }),
        })
        assert.equal(unconfirmed.status, 400)

        // Reject dangerous scheme
        const badScheme = await fetch(`${baseUrl}/thoughtdag/api/phytory/sandbox/open-external`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: baseUrl },
          body: JSON.stringify({ url: 'javascript:alert(1)', confirmed: true }),
        })
        assert.equal(badScheme.status, 400)

        // Accept confirmed public HTTPS URL
        const okOpen = await fetch(`${baseUrl}/thoughtdag/api/phytory/sandbox/open-external`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: baseUrl },
          body: JSON.stringify({ url: 'https://example.com/guide', confirmed: true }),
        })
        assert.equal(okOpen.status, 200)
        assert.deepEqual(openedUrls, ['https://example.com/guide'])
      },
    )
  })
})

test('host sandbox /assemble resolves learning track root assets for lessons/*.html (CSS, JS, SVG) and blocks escapes', async () => {
  await withTempWs(async (wsDir) => {
    const trackRoot = join(wsDir, '.phytory', 'artifacts', 'learning', 'stats-101')
    await mkdir(join(trackRoot, 'lessons'), { recursive: true })
    await mkdir(join(trackRoot, 'assets'), { recursive: true })
    await writeFile(join(trackRoot, 'assets', 'teach-theme.css'), '.teach-box { color: #047857; }', 'utf8')
    await writeFile(join(trackRoot, 'assets', 'teach-widgets.js'), 'window.__teachWidgetLoaded = true;', 'utf8')
    await writeFile(
      join(trackRoot, 'assets', 'zpd.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
      'utf8',
    )
    const outsideCss = join(wsDir, 'outside-secret.css')
    await writeFile(outsideCss, 'body { background: red; }', 'utf8')
    await symlink(outsideCss, join(trackRoot, 'assets', 'escape.css'))

    const lessonRel = '.phytory/artifacts/learning/stats-101/lessons/0001-intro.html'
    await writeFile(
      join(wsDir, lessonRel),
      [
        '<!doctype html><html><head>',
        '<link rel="stylesheet" href="../assets/teach-theme.css" />',
        '<link rel="stylesheet" href="../assets/escape.css" />',
        '<link rel="stylesheet" href="../../outside-secret.css" />',
        '</head><body>',
        '<img src="../assets/zpd.svg" alt="ZPD" />',
        '<script src="../assets/teach-widgets.js"></script>',
        '</body></html>',
      ].join('\n'),
      'utf8',
    )

    await withServer(wsDir, {}, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/thoughtdag/api/phytory/sandbox/assemble`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          relativePath: lessonRel,
          mode: 'teach',
          reportId: 'stats-101:0001-intro',
        }),
      })
      assert.equal(res.status, 200)
      const data = await res.json()
      assert.equal(data.ok, true)
      assert.equal(data.inlinedAssetCount, 3)
      assert.equal(data.html.includes('.teach-box { color: #047857; }'), true)
      assert.equal(data.html.includes('window.__teachWidgetLoaded = true;'), true)
      assert.equal(data.html.includes('data:image/svg+xml;base64,'), true)
      assert.equal(data.html.includes('background: red'), false)
    })
  })
})
