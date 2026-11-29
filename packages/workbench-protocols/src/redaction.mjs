/**
 * Deterministic sensitive-data redaction utility (Spec #33, Ticket #43, reusable by #44 /retro & #48 /handoff).
 *
 * Masks API keys, tokens, PEM private keys, auth headers, URL credentials,
 * private network addresses/internal hostnames, and local absolute paths with `<REDACTED>`
 * while preserving safe environment-variable indirection (`$API_KEY`, `${TOKEN}`) and loopback `127.0.0.1`.
 */

export const REDACTED_PLACEHOLDER = '<REDACTED>'

const ENV_REF_RE = /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/

function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isSafePlaceholderOrEnvRef(value) {
  if (typeof value !== 'string') return true
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '')
  if (!trimmed) return true
  if (trimmed === REDACTED_PLACEHOLDER) return true
  if (trimmed.includes(REDACTED_PLACEHOLDER)) return true
  return ENV_REF_RE.test(trimmed)
}

function applyPattern(text, re, category, replacer, counts) {
  let localCount = 0
  const next = text.replace(re, (...args) => {
    const out = replacer(...args)
    if (out !== args[0]) {
      localCount += 1
    }
    return out
  })
  if (localCount > 0) {
    counts.set(category, (counts.get(category) ?? 0) + localCount)
  }
  return next
}

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g

const AUTH_HEADER_SCHEME_RE = /\b(Authorization|Proxy-Authorization)(\s*:\s*)(Bearer|Basic|Token|Digest|ApiKey)(\s+)([^\r\n"'`]+)/gi
const SENSITIVE_HEADER_RE = /\b(X-Api-Key|X-Auth-Token|Api-Key|X-Access-Token|Cookie|Set-Cookie)(\s*:\s*)([^\r\n"'`]+)/gi
const URL_CREDENTIALS_RE = /\b(https?|wss?|ftp|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/([^/\s:@"'`]+:[^/\s@"'`]+)@/gi

const KNOWN_TOKEN_RE = /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g

const SECRET_ASSIGNMENT_RE = /\b([A-Za-z_][A-Za-z0-9_-]*(?:api[_-]?key|secret|token|password|passwd|pwd|private[_-]?key|access[_-]?key|auth[_-]?key))(\s*[:=]\s*)(["']?)(\$\{[A-Za-z_][A-Za-z0-9_]*\}|[^"'\s,;}\]]+)\3/gi

// compliance-ignore: redaction-pattern
const PRIVATE_IPV4_RE = /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/g
const PRIVATE_IPV6_ULA_RE = /\b(?:fc|fd)[0-9a-f]{2}:[0-9a-f:]{2,}\b/gi
const PRIVATE_HOSTNAME_RE = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:local|internal|lan|corp|home\.arpa)\b/gi

// compliance-ignore: redaction-pattern
const UNIX_HOME_PATH_RE = /(?:\/Users\/|\/home\/|\/private\/var\/folders\/)[A-Za-z0-9._-]+(?:\/[^\s"'`),;:<>|]*)?/g
// compliance-ignore: redaction-pattern
const WINDOWS_USER_PATH_RE = /\b[A-Za-z]:\\Users\\[^\\\s"'`),;:<>|]+(?:\\[^\s"'`),;:<>|]*)?/gi
// compliance-ignore: redaction-pattern
const WINDOWS_USER_SLASH_PATH_RE = /\b[A-Za-z]:\/Users\/[^/\s"'`),;:<>|]+(?:\/[^\s"'`),;:<>|]*)?/gi

/**
 * Deterministically redact sensitive values from a UTF-8 string.
 * Returns `{ text, redactedCount, matches }` where `matches` lists `{ category, count }`.
 */
export function redactSensitiveText(input, options = {}) {
  if (typeof input !== 'string' || input.length === 0) {
    return { text: typeof input === 'string' ? input : '', redactedCount: 0, matches: [] }
  }

  const counts = new Map()
  let text = input

  // 1. Optional workspace root path redaction first (before generic path patterns)
  if (typeof options.workspacePath === 'string' && options.workspacePath.trim().length >= 3) {
    const normalizedRoot = options.workspacePath.trim().replace(/[\\/]+$/, '')
    const variants = new Set([normalizedRoot])
    if (normalizedRoot.includes('\\')) variants.add(normalizedRoot.replaceAll('\\', '/'))
    if (normalizedRoot.includes('/')) variants.add(normalizedRoot.replaceAll('/', '\\'))
    for (const variant of variants) {
      if (!variant) continue
      const wsRe = new RegExp(escapeRegExp(variant), 'g')
      text = applyPattern(text, wsRe, 'local-path', () => REDACTED_PLACEHOLDER, counts)
    }
  }

  // 2. PEM private key blocks
  text = applyPattern(text, PEM_PRIVATE_KEY_RE, 'secret', () => REDACTED_PLACEHOLDER, counts)

  // 3. Auth headers & URL credentials
  text = applyPattern(
    text,
    AUTH_HEADER_SCHEME_RE,
    'auth-header',
    (match, header, sep, scheme, ws, value) => {
      if (isSafePlaceholderOrEnvRef(value)) return match
      return `${header}${sep}${scheme}${ws}${REDACTED_PLACEHOLDER}`
    },
    counts,
  )
  text = applyPattern(
    text,
    SENSITIVE_HEADER_RE,
    'auth-header',
    (match, header, sep, value) => {
      if (isSafePlaceholderOrEnvRef(value)) return match
      return `${header}${sep}${REDACTED_PLACEHOLDER}`
    },
    counts,
  )
  text = applyPattern(
    text,
    URL_CREDENTIALS_RE,
    'auth-header',
    (match, proto, creds) => {
      if (isSafePlaceholderOrEnvRef(creds)) return match
      return `${proto}://${REDACTED_PLACEHOLDER}@`
    },
    counts,
  )

  // 4. Known token prefixes (OpenAI/DeepSeek/Anthropic/GitHub/AWS/Slack/Google/JWT)
  text = applyPattern(text, KNOWN_TOKEN_RE, 'secret', () => REDACTED_PLACEHOLDER, counts)

  // 5. Generic secret/token/key/password key-value assignments
  text = applyPattern(
    text,
    SECRET_ASSIGNMENT_RE,
    'secret',
    (match, key, sep, quote, value) => {
      if (isSafePlaceholderOrEnvRef(value)) return match
      return `${key}${sep}${quote}${REDACTED_PLACEHOLDER}${quote}`
    },
    counts,
  )

  // 6. Private network IPv4/IPv6 and internal hostnames
  text = applyPattern(text, PRIVATE_IPV4_RE, 'private-network', () => REDACTED_PLACEHOLDER, counts)
  text = applyPattern(text, PRIVATE_IPV6_ULA_RE, 'private-network', () => REDACTED_PLACEHOLDER, counts)
  text = applyPattern(text, PRIVATE_HOSTNAME_RE, 'private-network', () => REDACTED_PLACEHOLDER, counts)

  // 7. Local absolute paths (macOS / Linux / Windows)
  text = applyPattern(text, UNIX_HOME_PATH_RE, 'local-path', () => REDACTED_PLACEHOLDER, counts)
  text = applyPattern(text, WINDOWS_USER_PATH_RE, 'local-path', () => REDACTED_PLACEHOLDER, counts)
  text = applyPattern(text, WINDOWS_USER_SLASH_PATH_RE, 'local-path', () => REDACTED_PLACEHOLDER, counts)

  const matches = [...counts.entries()].map(([category, count]) => ({ category, count }))
  const redactedCount = matches.reduce((sum, entry) => sum + entry.count, 0)
  return { text, redactedCount, matches }
}

/**
 * Check whether a string contains any detectable sensitive secret, header, private address, or local path.
 */
export function hasSensitiveContent(input, options = {}) {
  return redactSensitiveText(input, options).redactedCount > 0
}

/**
 * Recursively redact all string values inside a plain object or array without mutating input.
 */
export function redactSensitiveValue(value, options = {}) {
  const counts = new Map()

  const walk = node => {
    if (typeof node === 'string') {
      const res = redactSensitiveText(node, options)
      for (const m of res.matches) {
        counts.set(m.category, (counts.get(m.category) ?? 0) + m.count)
      }
      return res.text
    }
    if (Array.isArray(node)) {
      return node.map(item => walk(item))
    }
    if (node !== null && typeof node === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(node)) {
        out[k] = walk(v)
      }
      return out
    }
    return node
  }

  const sanitized = walk(value)
  const matches = [...counts.entries()].map(([category, count]) => ({ category, count }))
  const redactedCount = matches.reduce((sum, entry) => sum + entry.count, 0)
  return { value: sanitized, redactedCount, matches }
}
