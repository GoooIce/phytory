import assert from 'node:assert/strict'
import test from 'node:test'
import {
  REDACTED_PLACEHOLDER,
  hasSensitiveContent,
  redactSensitiveText,
  redactSensitiveValue,
} from '../src/redaction.mjs'

test('redacts API keys, tokens, JWTs, PEM keys, and key-value secrets while preserving env-var indirection', () => {
  const sample = [
    'OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop',
    'GH_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyz',
    'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
    'DEEPSEEK_KEY=sk-9876543210fedcba9876543210',
    'token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'SAFE_ENV_REF=export OPENAI_API_KEY="$OPENAI_API_KEY" && curl -H "Authorization: Bearer ${API_TOKEN}"',
  ].join('\n')

  assert.equal(hasSensitiveContent(sample), true)
  const result = redactSensitiveText(sample)

  assert.doesNotMatch(result.text, /sk-proj-1234567890/)
  assert.doesNotMatch(result.text, /ghp_1234567890/)
  assert.doesNotMatch(result.text, /AKIAIOSFODNN7EXAMPLE/)
  assert.doesNotMatch(result.text, /sk-9876543210/)
  assert.doesNotMatch(result.text, /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9/)
  assert.match(result.text, new RegExp(REDACTED_PLACEHOLDER))
  // Environment variable references must stay readable so repro scripts stay valid.
  assert.match(result.text, /\$OPENAI_API_KEY/)
  assert.match(result.text, /\$\{API_TOKEN\}/)
  assert.ok(result.redactedCount >= 5)

  // Redaction is idempotent on already-redacted text.
  const second = redactSensitiveText(result.text)
  assert.equal(second.text, result.text)
  assert.equal(second.redactedCount, 0)
})

test('redacts auth headers, cookies, URL credentials, and PEM private key blocks', () => {
  const pem = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAtestsecretblock1234567890',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n')
  const sample = [
    'Authorization: Bearer super-secret-bearer-token-9999',
    'X-API-Key: my-secret-header-key-12345',
    'Cookie: session_id=abc123def456; csrf=xyz789',
    'curl https://alice:s3cr3tPass@api.example.org/v1/data',
    pem,
  ].join('\n')

  const result = redactSensitiveText(sample)
  assert.doesNotMatch(result.text, /super-secret-bearer-token-9999/)
  assert.doesNotMatch(result.text, /my-secret-header-key-12345/)
  assert.doesNotMatch(result.text, /abc123def456/)
  assert.doesNotMatch(result.text, /s3cr3tPass/)
  assert.doesNotMatch(result.text, /MIIEowIBAAKCAQEA/)
  assert.match(result.text, /Authorization: Bearer <REDACTED>/)
  assert.match(result.text, /X-API-Key: <REDACTED>/)
  assert.match(result.text, /Cookie: <REDACTED>/)
  assert.match(result.text, /https:\/\/<REDACTED>@api\.example\.org\/v1\/data/)
})

test('redacts private RFC1918/link-local IPs and internal hostnames while keeping loopback 127.0.0.1 usable', () => {
  const sample = [
    'Connecting to http://192.168.10.42:8080/api',
    'Internal db at 10.24.0.8:5432 and 172.18.4.9',
    'Metadata endpoint 169.254.169.254 and host lab-server.local / metrics.internal',
    'Local repro server http://127.0.0.1:3080/health',
  ].join('\n')

  const result = redactSensitiveText(sample)
  assert.doesNotMatch(result.text, /192\.168\.10\.42/)
  assert.doesNotMatch(result.text, /10\.24\.0\.8/)
  assert.doesNotMatch(result.text, /172\.18\.4\.9/)
  assert.doesNotMatch(result.text, /169\.254\.169\.254/)
  assert.doesNotMatch(result.text, /lab-server\.local/)
  assert.doesNotMatch(result.text, /metrics\.internal/)
  assert.match(result.text, /http:\/\/127\.0\.0\.1:3080\/health/)
})

test('redacts macOS, Linux, Windows local absolute paths and custom workspacePath', () => {
  const sample = [
    'File "/Users/researcher/secret-project/src/norm.py", line 42',
    'Traceback in /home/alice/datasets/private/run.sh',
    'Windows path C:\\Users\\bob\\Documents\\lab\\pipeline.py',
    'Workspace path /tmp/custom-ws-root/scripts/repro.mjs',
  ].join('\n')

  const result = redactSensitiveText(sample, { workspacePath: '/tmp/custom-ws-root' })
  assert.doesNotMatch(result.text, /\/Users\/researcher/)
  assert.doesNotMatch(result.text, /\/home\/alice/)
  assert.doesNotMatch(result.text, /C:\\Users\\bob/)
  assert.doesNotMatch(result.text, /\/tmp\/custom-ws-root/)
  assert.match(result.text, /<REDACTED>\/scripts\/repro\.mjs/)
  assert.ok(result.redactedCount >= 4)
})

test('redactSensitiveValue deeply sanitizes nested objects and arrays without mutating input', () => {
  const input = {
    command: 'curl -H "Authorization: Bearer tok_secret_123" http://192.168.1.9/test',
    nested: {
      lines: ['Error in /Users/dev/app/index.ts:12', 'Clean line'],
      count: 2,
      ok: false,
    },
  }
  const snapshotBefore = JSON.stringify(input)
  const { value, redactedCount, matches } = redactSensitiveValue(input)

  assert.equal(JSON.stringify(input), snapshotBefore, 'input object must not be mutated')
  assert.doesNotMatch(JSON.stringify(value), /tok_secret_123|192\.168\.1\.9|\/Users\/dev/)
  assert.equal(value.nested.count, 2)
  assert.equal(value.nested.ok, false)
  assert.equal(value.nested.lines[1], 'Clean line')
  assert.ok(redactedCount >= 3)
  assert.ok(matches.length >= 2)
})
