import assert from 'node:assert/strict'
import test from 'node:test'
import {
  OFFLINE_SANDBOX_API_BASE,
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_CSP,
  OFFLINE_SANDBOX_IFRAME_ATTR,
  WHITELISTED_SANDBOX_MESSAGE_TYPES,
  isExternalCdnUrl,
  stripExternalCdnTags,
  validateExternalLinkUrl,
  validateSandboxExternalLinkRequest,
  validateSandboxPostMessage,
} from '../src/phytory-offline-sandbox-contract.mjs'
import {
  OFFLINE_MERMAID_LICENSE,
  buildOfflineMermaidInlineScript,
  renderMermaidToSvg,
} from '../src/phytory-offline-mermaid.mjs'

test('sandbox constants enforce allow-scripts without allow-same-origin and strict zero-network CSP', () => {
  assert.equal(OFFLINE_SANDBOX_API_BASE, '/thoughtdag/api/phytory/sandbox')
  assert.equal(OFFLINE_SANDBOX_IFRAME_ATTR, 'allow-scripts')
  assert.equal(OFFLINE_SANDBOX_IFRAME_ATTR.includes('allow-same-origin'), false)
  assert.match(OFFLINE_SANDBOX_CSP, /default-src 'none'/)
  assert.match(OFFLINE_SANDBOX_CSP, /connect-src 'none'/)
  assert.match(OFFLINE_SANDBOX_CSP, /frame-src 'none'/)
  assert.deepEqual(
    [...WHITELISTED_SANDBOX_MESSAGE_TYPES],
    ['audit:select-candidate', 'teach:navigate-local', 'teach:submit-quiz-summary'],
  )
})

test('validateSandboxPostMessage accepts all 3 whitelisted ADR-0005 schemas and rejects unknown/malformed payloads fail-closed', () => {
  // 1. audit:select-candidate
  const auditMsg = validateSandboxPostMessage({
    channel: OFFLINE_SANDBOX_CHANNEL,
    type: 'audit:select-candidate',
    reportId: 'audit-20260401-a1',
    candidateId: 'cand-1',
    title: '合并分散的数据校验适配器为深模块',
    summary: '3 处脚本重复解析样本元信息，建议收口到单一边界。',
    severity: 'high',
    domain: 'pipeline',
    files: ['pipeline/loader.py', 'pipeline/validate.py'],
    vocabularyTags: ['module', 'interface', 'depth', 'seam'],
  })
  assert.equal(auditMsg.ok, true)
  assert.equal(auditMsg.message.type, 'audit:select-candidate')
  assert.equal(auditMsg.message.candidateId, 'cand-1')
  assert.deepEqual(auditMsg.message.files, ['pipeline/loader.py', 'pipeline/validate.py'])

  // 2. teach:navigate-local
  const navMsg = validateSandboxPostMessage({
    channel: OFFLINE_SANDBOX_CHANNEL,
    type: 'teach:navigate-local',
    trackSlug: 'bayesian-mcmc',
    targetPath: 'lessons/02-sampling.html',
    anchor: 'gibbs',
  })
  assert.equal(navMsg.ok, true)
  assert.equal(navMsg.message.type, 'teach:navigate-local')
  assert.equal(navMsg.message.targetPath, 'lessons/02-sampling.html')

  // Reject path traversal in teach:navigate-local
  assert.equal(
    validateSandboxPostMessage({
      channel: OFFLINE_SANDBOX_CHANNEL,
      type: 'teach:navigate-local',
      trackSlug: 'bayesian-mcmc',
      targetPath: '../../etc/passwd',
    }).ok,
    false,
  )

  // 3. teach:submit-quiz-summary
  const quizMsg = validateSandboxPostMessage({
    channel: OFFLINE_SANDBOX_CHANNEL,
    type: 'teach:submit-quiz-summary',
    trackSlug: 'bayesian-mcmc',
    lessonId: 'lesson-02',
    score: 4,
    total: 5,
    masteredTerms: ['后验分布', '马尔可夫链'],
    missedTopics: ['收敛诊断'],
  })
  assert.equal(quizMsg.ok, true)
  assert.equal(quizMsg.message.type, 'teach:submit-quiz-summary')
  assert.equal(quizMsg.message.score, 4)

  // Reject impossible score > total
  assert.equal(
    validateSandboxPostMessage({
      channel: OFFLINE_SANDBOX_CHANNEL,
      type: 'teach:submit-quiz-summary',
      trackSlug: 'bayesian-mcmc',
      lessonId: 'lesson-02',
      score: 6,
      total: 5,
    }).ok,
    false,
  )

  // Fail-closed drop on unknown types, missing channel, wrong primitives, prototype keys
  const invalidCases = [
    null,
    'audit:select-candidate',
    { type: 'audit:select-candidate', reportId: 'a', candidateId: 'c', title: 't' }, // missing channel
    { channel: OFFLINE_SANDBOX_CHANNEL, type: 'audit:run-shell', command: 'rm -rf /' },
    { channel: OFFLINE_SANDBOX_CHANNEL, type: 'phytory:open-external-link', url: 'https://example.com' },
    { channel: OFFLINE_SANDBOX_CHANNEL, type: 'audit:select-candidate', reportId: '', candidateId: 'c1', title: 't' },
    { channel: OFFLINE_SANDBOX_CHANNEL, type: 'audit:select-candidate', reportId: 'a', candidateId: 'c1', title: 't', files: ['../secret'] },
  ]
  for (const bad of invalidCases) {
    const res = validateSandboxPostMessage(bad)
    assert.equal(res.ok, false, `expected fail-closed drop for ${JSON.stringify(bad)}`)
  }
})

test('validateSandboxExternalLinkRequest enforces nonce match and safe http/https URLs only', () => {
  const nonce = 'nonce-abc123def456'
  const ok = validateSandboxExternalLinkRequest(
    {
      channel: OFFLINE_SANDBOX_CHANNEL,
      type: 'sandbox:external-link-request',
      nonce,
      url: 'https://docs.python.org/3/library/pathlib.html',
      label: 'Python pathlib 文档',
    },
    nonce,
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.url, 'https://docs.python.org/3/library/pathlib.html')

  // Wrong or missing nonce -> fail-closed
  assert.equal(
    validateSandboxExternalLinkRequest(
      { channel: OFFLINE_SANDBOX_CHANNEL, type: 'sandbox:external-link-request', nonce: 'wrong', url: 'https://example.com' },
      nonce,
    ).ok,
    false,
  )

  // Dangerous schemes -> rejected
  for (const badUrl of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'http://127.0.0.1:8080/admin',
    'http://localhost:3000/',
  ]) {
    assert.equal(validateExternalLinkUrl(badUrl).ok, false, `must reject ${badUrl}`)
  }
})

test('stripExternalCdnTags strips remote CDN scripts/stylesheets and preserves inline markup', () => {
  assert.equal(isExternalCdnUrl('https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js'), true)
  assert.equal(isExternalCdnUrl('./assets/diagram.svg'), false)

  const dirty = [
    '<html><head>',
    '<script src="https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"></script>',
    '<link rel="stylesheet" href="https://cdn.tailwindcss.com/3.4.0.css" />',
    '<style>body { color: #111; }</style>',
    '</head><body><div class="mermaid">flowchart LR\nA[Input] --> B[Output]</div></body></html>',
  ].join('\n')

  const stripped = stripExternalCdnTags(dirty)
  assert.equal(stripped.strippedCount, 2)
  assert.equal(stripped.html.includes('cdn.jsdelivr.net'), false)
  assert.equal(stripped.html.includes('cdn.tailwindcss.com'), false)
  assert.equal(stripped.html.includes('<div class="mermaid">'), true)
})

test('offline MIT Mermaid engine deterministically renders flowchart, sequence, and state diagrams into inline SVG', () => {
  assert.equal(OFFLINE_MERMAID_LICENSE, 'MIT')

  const flow = renderMermaidToSvg(`
    flowchart LR
      A[原始测序脚本] -->|重复解析| B(浅层封装模块)
      B --> C((深模块接缝))
  `)
  assert.equal(flow.ok, true)
  assert.equal(flow.diagramType, 'flowchart')
  assert.match(flow.svg, /^<svg\b/)
  assert.match(flow.svg, /原始测序脚本/)
  assert.match(flow.svg, /重复解析/)
  assert.match(flow.svg, /深模块接缝/)
  assert.equal(/\b(?:src|href)\s*=\s*["']https?:/i.test(flow.svg), false)
  assert.equal(flow.svg.includes('cdn.jsdelivr.net'), false)

  const seq = renderMermaidToSvg(`
    sequenceDiagram
      User->>Host: 触发只读架构审计
      Host-->>Sandbox: 注入本地 Mermaid 并渲染
  `)
  assert.equal(seq.ok, true)
  assert.equal(seq.diagramType, 'sequence')
  assert.match(seq.svg, /触发只读架构审计/)

  const inlineScript = buildOfflineMermaidInlineScript()
  assert.match(inlineScript, /phytoryMermaid/)
  assert.equal(inlineScript.includes('cdn.jsdelivr.net'), false)
})
