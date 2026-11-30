/** Independent /paper-draft evidence and deliverable checks (ADR-0006, Tier2-B). */

export const PAPER_DRAFT_REDLINE_HEADER = '> **内部草稿 · 非 manuscript_export · 对外使用前须真实博士后/课题负责人（PI）复核**'

export const PAPER_DRAFT_ENFORCED_GATES = Object.freeze([
  'authoritative_evidence',
  'non_claims_table',
  'internal_draft_redline_header',
  'six_layer_academic_humanizer',
])

const PAPER_AUDIT_PATH_RE = /^research\/paper-audits\/[a-z0-9][a-z0-9._-]*\.md$/i
const NON_CLAIMS_HEADING_RE = /^#{1,4}\s+.*(?:非主张边界表|non-claims)/im
const MARKDOWN_TABLE_ROW_RE = /^\|[^\n]+\|\s*\n\|\s*:?-{3,}:?\s*\|/m
const REDLINE_CORE_RE = /内部草稿[\s·•-]+非\s*manuscript_export/i

function isAuthoritativeEvidenceSource(src) {
  if (!src || typeof src !== 'object') return false
  if (src.kind === 'evidence-record' && src.citable !== false && src.fixture !== true) {
    return Boolean(src.recordId || src.sourceId)
  }
  if (src.kind === 'paper-audit' && typeof src.path === 'string' && PAPER_AUDIT_PATH_RE.test(src.path.trim())) {
    return true
  }
  if (typeof src.path === 'string' && PAPER_AUDIT_PATH_RE.test(src.path.trim())) {
    return true
  }
  return false
}

export function evaluatePaperDraftAcademicGate({
  claimSensitive = true,
  upstreamSources = [],
} = {}) {
  const list = Array.isArray(upstreamSources) ? upstreamSources : []
  const authoritativeEvidenceSources = []
  const otherContextSources = []

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    if (isAuthoritativeEvidenceSource(raw)) {
      authoritativeEvidenceSources.push({
        sourceId: String(raw.sourceId ?? raw.recordId ?? raw.path ?? ''),
        kind: raw.kind === 'evidence-record' ? 'evidence-record' : 'paper-audit',
        ...(typeof raw.recordId === 'string' ? { recordId: raw.recordId } : {}),
        ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
      })
      continue
    }
    otherContextSources.push({
      sourceId: String(raw.sourceId ?? ''),
      kind: String(raw.kind ?? 'context'),
      ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
    })
  }

  if (claimSensitive !== false && authoritativeEvidenceSources.length === 0) {
    return {
      allowed: false,
      code: 'MISSING_AUTHORITATIVE_EVIDENCE',
      reason: '缺少权威证据源：/paper-draft 起草主张敏感章节前，必须至少连线 1 份已校验冻结 EvidenceRecord 或 research/paper-audits/<slug>.md。',
      authoritativeEvidenceSources,
      otherContextSources,
      enforcedGates: [...PAPER_DRAFT_ENFORCED_GATES],
    }
  }

  return {
    allowed: true,
    code: 'OK',
    reason: '已通过权威证据源校验，全部学术门禁保持启用。',
    authoritativeEvidenceSources,
    otherContextSources,
    enforcedGates: [...PAPER_DRAFT_ENFORCED_GATES],
  }
}

/** Check the internal draft redline, Non-Claims Table and humanized counterpart. */
export function validatePaperDraftDeliverables({
  draftMarkdown = '',
  humanizedMarkdown = '',
} = {}) {
  const missingGates = []
  const draft = typeof draftMarkdown === 'string' ? draftMarkdown : ''
  const humanized = typeof humanizedMarkdown === 'string' ? humanizedMarkdown : ''

  if (!REDLINE_CORE_RE.test(draft)) {
    missingGates.push('internal_draft_redline_header')
  }
  if (!NON_CLAIMS_HEADING_RE.test(draft) || !MARKDOWN_TABLE_ROW_RE.test(draft)) {
    missingGates.push('non_claims_table')
  }
  if (!humanized.trim() || !REDLINE_CORE_RE.test(humanized)) {
    missingGates.push('six_layer_academic_humanizer')
  }

  return {
    ok: missingGates.length === 0,
    missingGates,
    enforcedGates: [...PAPER_DRAFT_ENFORCED_GATES],
  }
}
