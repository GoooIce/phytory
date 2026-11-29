/**
 * Offline Sandboxed HTML Bridge contract & fail-closed postMessage validator
 * (Spec #33, ADR-0005, Ticket #45; shared by Ticket #46 `/teach`).
 *
 * Security boundaries enforced here:
 *   1. Sandboxed `<iframe sandbox="allow-scripts">` ONLY (never `allow-same-origin`).
 *   2. Strict Content-Security-Policy blocking all external network/CDN requests.
 *   3. Only 3 schema-validated whitelisted postMessage channels are accepted:
 *      - `audit:select-candidate`
 *      - `teach:navigate-local`
 *      - `teach:submit-quiz-summary`
 *      All other payloads are dropped fail-closed.
 *   4. External link clicks inside the iframe are intercepted by the host-injected bridge
 *      with a per-render random nonce and validated as safe `http:`/`https:` URLs before
 *      prompting user confirmation to open in the OS browser.
 */

export const OFFLINE_SANDBOX_API_BASE = '/thoughtdag/api/phytory/sandbox'
export const OFFLINE_SANDBOX_CHANNEL = 'phytory-offline-sandbox/1'
export const OFFLINE_SANDBOX_IFRAME_ATTR = 'allow-scripts'
export const OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT = 'sandbox:external-link-request'

export const OFFLINE_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

export const WHITELISTED_SANDBOX_MESSAGE_TYPES = Object.freeze([
  'audit:select-candidate',
  'teach:navigate-local',
  'teach:submit-quiz-summary',
])

const WHITELISTED_SET = new Set(WHITELISTED_SANDBOX_MESSAGE_TYPES)
const ALLOWED_SEVERITIES = new Set(['high', 'medium', 'low'])
const ALLOWED_AUDIT_DOMAINS = new Set(['code', 'pipeline'])
const ALLOWED_VOCABULARY = new Set([
  'module',
  'interface',
  'depth',
  'seam',
  'adapter',
  'leverage',
  'locality',
])

const MAX_SHORT_STRING = 160
const MAX_TEXT_STRING = 2000
const MAX_LIST_ITEMS = 32
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const EXTERNAL_URL_RE = /^(?:https?:|\/\/)/i

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function readBoundedString(value, maxLen, { required = false } = {}) {
  if (value === undefined || value === null) {
    return required ? null : undefined
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return required ? null : undefined
  if (trimmed.length > maxLen) return null
  return trimmed
}

function isSafeRelativeWorkspacePath(raw) {
  if (typeof raw !== 'string') return false
  const normalized = raw.trim().replace(/\\/g, '/')
  if (!normalized || normalized.length > 300) return false
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false
  if (normalized.includes('\0')) return false
  const segments = normalized.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return false
  }
  return true
}

function readBoundedStringArray(raw, { maxItems = MAX_LIST_ITEMS, maxLen = MAX_SHORT_STRING, validator = null } = {}) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > maxItems) return null
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') return null
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > maxLen) return null
    if (validator && !validator(trimmed)) return null
    if (!out.includes(trimmed)) out.push(trimmed)
  }
  return out
}

function isPrivateOrLocalHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase()
  if (!host) return true
  if (host === 'localhost' || host === '::1' || host === '[::1]' || host.endsWith('.local')) {
    return true
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
    if (a === 127 || a === 10 || a === 0) return true
    if (a === 169 && b === 254) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
  }
  return false
}

/**
 * Validate a candidate external URL before host confirmation and OS browser launch.
 * Only permits public `http:` / `https:` URLs; blocks `javascript:`, `file:`, `data:`,
 * and loopback/RFC1918 targets.
 */
export function validateExternalLinkUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: '外部链接必须是字符串' }
  }
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: '外部链接为空或超过长度上限' }
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: '外部链接格式不合法' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `禁止打开非 HTTP(S) 协议链接：${parsed.protocol}` }
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return { ok: false, error: '禁止经沙箱打开本机或内网地址' }
  }
  return { ok: true, url: parsed.toString(), hostname: parsed.hostname }
}

/**
 * Strictly validate an incoming postMessage payload from an offline sandboxed iframe.
 * Accepts ONLY the 3 ADR-0005 whitelisted message types; everything else fails closed.
 */
export function validateSandboxPostMessage(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'payload_not_object' }
  }
  if (raw.channel !== OFFLINE_SANDBOX_CHANNEL) {
    return { ok: false, reason: 'invalid_channel' }
  }
  const type = raw.type
  if (typeof type !== 'string' || !WHITELISTED_SET.has(type)) {
    return { ok: false, reason: 'disallowed_message_type' }
  }

  if (type === 'audit:select-candidate') {
    const reportId = readBoundedString(raw.reportId, MAX_SHORT_STRING, { required: true })
    const candidateId = readBoundedString(raw.candidateId, MAX_SHORT_STRING, { required: true })
    const title = readBoundedString(raw.title, 240, { required: true })
    if (!reportId || !SAFE_ID_RE.test(reportId)) {
      return { ok: false, reason: 'invalid_report_id' }
    }
    if (!candidateId || !SAFE_ID_RE.test(candidateId)) {
      return { ok: false, reason: 'invalid_candidate_id' }
    }
    if (!title) {
      return { ok: false, reason: 'invalid_title' }
    }

    const summary = readBoundedString(raw.summary, MAX_TEXT_STRING)
    if (raw.summary !== undefined && summary === null) {
      return { ok: false, reason: 'invalid_summary' }
    }

    const severity = raw.severity === undefined
      ? 'medium'
      : (typeof raw.severity === 'string' && ALLOWED_SEVERITIES.has(raw.severity) ? raw.severity : null)
    if (!severity) return { ok: false, reason: 'invalid_severity' }

    const domain = raw.domain === undefined
      ? 'code'
      : (typeof raw.domain === 'string' && ALLOWED_AUDIT_DOMAINS.has(raw.domain) ? raw.domain : null)
    if (!domain) return { ok: false, reason: 'invalid_domain' }

    const files = readBoundedStringArray(raw.files, {
      maxItems: 40,
      maxLen: 300,
      validator: isSafeRelativeWorkspacePath,
    })
    if (files === null) return { ok: false, reason: 'invalid_files' }

    const vocabularyTags = readBoundedStringArray(raw.vocabularyTags, {
      maxItems: 10,
      maxLen: 32,
      validator: (tag) => ALLOWED_VOCABULARY.has(tag),
    })
    if (vocabularyTags === null) return { ok: false, reason: 'invalid_vocabulary_tags' }

    return {
      ok: true,
      message: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'audit:select-candidate',
        reportId,
        candidateId,
        title,
        ...(summary ? { summary } : {}),
        severity,
        domain,
        files,
        vocabularyTags,
      },
    }
  }

  if (type === 'teach:navigate-local') {
    const trackSlug = readBoundedString(raw.trackSlug, MAX_SHORT_STRING, { required: true })
    const targetPath = readBoundedString(raw.targetPath, 300, { required: true })
    if (!trackSlug || !SAFE_SLUG_RE.test(trackSlug)) {
      return { ok: false, reason: 'invalid_track_slug' }
    }
    if (!targetPath || !isSafeRelativeWorkspacePath(targetPath)) {
      return { ok: false, reason: 'invalid_target_path' }
    }
    const anchor = readBoundedString(raw.anchor, 128)
    if (raw.anchor !== undefined && (anchor === null || (anchor && !SAFE_ID_RE.test(anchor)))) {
      return { ok: false, reason: 'invalid_anchor' }
    }
    return {
      ok: true,
      message: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'teach:navigate-local',
        trackSlug,
        targetPath: targetPath.replace(/\\/g, '/'),
        ...(anchor ? { anchor } : {}),
      },
    }
  }

  if (type === 'teach:submit-quiz-summary') {
    const trackSlug = readBoundedString(raw.trackSlug, MAX_SHORT_STRING, { required: true })
    const lessonId = readBoundedString(raw.lessonId, MAX_SHORT_STRING, { required: true })
    if (!trackSlug || !SAFE_SLUG_RE.test(trackSlug)) {
      return { ok: false, reason: 'invalid_track_slug' }
    }
    if (!lessonId || !SAFE_ID_RE.test(lessonId)) {
      return { ok: false, reason: 'invalid_lesson_id' }
    }
    const score = raw.score
    const total = raw.total
    if (
      typeof score !== 'number'
      || typeof total !== 'number'
      || !Number.isInteger(score)
      || !Number.isInteger(total)
      || total <= 0
      || score < 0
      || score > total
      || total > 500
    ) {
      return { ok: false, reason: 'invalid_quiz_score' }
    }

    const masteredTerms = readBoundedStringArray(raw.masteredTerms, { maxItems: 64, maxLen: 120 })
    if (masteredTerms === null) return { ok: false, reason: 'invalid_mastered_terms' }

    const missedTopics = readBoundedStringArray(raw.missedTopics, { maxItems: 64, maxLen: 160 })
    if (missedTopics === null) return { ok: false, reason: 'invalid_missed_topics' }

    const completedAt = readBoundedString(raw.completedAt, 64)
    if (raw.completedAt !== undefined && completedAt === null) {
      return { ok: false, reason: 'invalid_completed_at' }
    }

    return {
      ok: true,
      message: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'teach:submit-quiz-summary',
        trackSlug,
        lessonId,
        score,
        total,
        masteredTerms,
        missedTopics,
        ...(completedAt ? { completedAt } : {}),
      },
    }
  }

  return { ok: false, reason: 'disallowed_message_type' }
}

/**
 * Validate a host-injected external-link click interception request.
 * Requires exact match against the per-iframe `expectedNonce` so untrusted page scripts
 * cannot forge external link prompts without a user click handled by the host bridge.
 */
export function validateSandboxExternalLinkRequest(raw, expectedNonce) {
  if (!expectedNonce || typeof expectedNonce !== 'string') {
    return { ok: false, reason: 'missing_expected_nonce' }
  }
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'payload_not_object' }
  }
  if (raw.channel !== OFFLINE_SANDBOX_CHANNEL || raw.type !== OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT) {
    return { ok: false, reason: 'not_external_link_request' }
  }
  if (raw.nonce !== expectedNonce) {
    return { ok: false, reason: 'nonce_mismatch' }
  }
  const checked = validateExternalLinkUrl(raw.url)
  if (!checked.ok) {
    return { ok: false, reason: 'invalid_external_url', error: checked.error }
  }
  const label = readBoundedString(raw.label, 240)
  return {
    ok: true,
    url: checked.url,
    hostname: checked.hostname,
    label: label ?? checked.hostname,
  }
}

export function isExternalCdnUrl(url) {
  return typeof url === 'string' && EXTERNAL_URL_RE.test(url.trim())
}

/**
 * Strip remote `<script src="http...">` and `<link href="http...">` tags from Agent-generated HTML
 * so offline sandbox rendering never attempts external CDN requests.
 */
export function stripExternalCdnTags(rawHtml) {
  if (typeof rawHtml !== 'string') {
    return { html: '', strippedCount: 0 }
  }
  let strippedCount = 0
  let html = rawHtml.replace(
    /<script\b[^>]*\bsrc\s*=\s*(?:"(?:https?:|\/\/)[^"]*"|'(?:https?:|\/\/)[^']*')[^>]*>[\s\S]*?<\/script>/gi,
    () => {
      strippedCount += 1
      return '<!-- phytory-sandbox: external script stripped -->'
    },
  )
  html = html.replace(
    /<link\b[^>]*\bhref\s*=\s*(?:"(?:https?:|\/\/)[^"]*"|'(?:https?:|\/\/)[^']*')[^>]*\/?>/gi,
    () => {
      strippedCount += 1
      return '<!-- phytory-sandbox: external stylesheet stripped -->'
    },
  )
  return { html, strippedCount }
}
