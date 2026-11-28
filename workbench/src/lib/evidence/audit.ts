import { contentSha256 } from '../browser-compat.ts';
// Audit-grade export for one evidence record. This is deliberately separate
// from the index export: the bundle is path-scanned, hashed with SHA-256 only,
// and independently verifiable. There is no server write path.

import { methodsCitation, normalizeEvidenceRecord } from './record.ts';
import type { EvidenceAttempt, EvidenceRecord } from './types.ts';

export const AUDIT_SCHEMA = 'genieyumi.workbench.evidence-audit/1';

export interface SensitivePathFinding {
  /** JSON-ish path of the field that contains the match. */
  path: string;
  pattern: string;
  excerpt: string;
}

export interface SensitivePathScan {
  status: 'clean' | 'found' | 'acknowledged';
  findings: SensitivePathFinding[];
}

export interface AuditIntegrity {
  algorithm: 'SHA-256';
  canonicalization: string;
  coverage: string[];
  hashExcludes: string[];
  verification: string;
}

export interface AuditBundle {
  schema: typeof AUDIT_SCHEMA;
  id: string;
  createdAt: string;
  node: { id: string; question: string; response: string } | null;
  record: EvidenceRecord;
  citation: string;
  attempts: EvidenceAttempt[];
  validation: EvidenceRecord['validation'] | null;
  provenance: EvidenceRecord['provenance'] | null;
  privacy: { sensitivePathScan: SensitivePathScan };
  integrity: AuditIntegrity;
  hashAlgorithm: 'SHA-256';
  hash: string;
}

export interface AuditBuildOptions {
  node?: { id: string; question: string; response: string } | null;
  createdAt?: string;
  /** Set only after an operator explicitly acknowledged the scan findings;
   *  it records the acknowledgement in the hashed body. Never default it. */
  acknowledgeSensitivePaths?: boolean;
}

export const SENSITIVE_PATH_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: '/Users/', pattern: /\/Users\//i },
  { label: '/home/', pattern: /\/home\//i },
  { label: '/Volumes/', pattern: /\/Volumes\//i },
  { label: '/private/', pattern: /\/private\//i },
  { label: '/var/folders/', pattern: /\/var\/folders\//i },
  { label: 'file://', pattern: /file:\/\//i },
  { label: 'Windows user path', pattern: /(?:^|[^A-Za-z])[A-Za-z]:[\\/]Users[\\/]/i },
  { label: 'Windows UNC user path', pattern: /\\\\[^\\\s]+\\Users\\/i },
];

export const AUDIT_INTEGRITY: AuditIntegrity = {
  algorithm: 'SHA-256',
  canonicalization: 'object keys sorted by UTF-16 code unit; undefined omitted; arrays in order; primitives JSON-encoded',
  coverage: ['record', 'node question/response', 'payload', 'raw tool JSON', 'attempts', 'provenance'],
  hashExcludes: ['hash', 'hashAlgorithm', 'id'],
  verification: 'recompute sha256(canonicalJson(body)) over every field except hash/hashAlgorithm/id; id must equal audit_<first 16 hex>; scripts/check_workbench_audit.mjs implements the same rule independently',
};

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function excerptAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 24);
  const end = Math.min(text.length, index + length + 24);
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`;
}

function childPath(base: string, key: string): string {
  const suffix = IDENTIFIER.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
  return base ? `${base}${suffix}` : key;
}

function collectFindings(value: unknown, path: string, out: SensitivePathFinding[]): void {
  if (typeof value === 'string') {
    for (const rule of SENSITIVE_PATH_PATTERNS) {
      const match = rule.pattern.exec(value);
      if (!match) continue;
      if (out.some((item) => item.path === path && item.pattern === rule.label)) continue;
      out.push({
        path: path || '(root)',
        pattern: rule.label,
        excerpt: excerptAround(value, match.index, match[0].length),
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectFindings(item, `${path}[${index}]`, out));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      collectFindings(item, childPath(path, key), out);
    }
  }
}

/** Scan every string in the audit envelope (record question/response, payload,
 *  raw tool JSON, attempts, provenance) for absolute-path patterns. This never
 *  edits the text: it reports the field paths an operator must acknowledge. */
export function scanSensitivePaths(value: unknown): SensitivePathFinding[] {
  const findings: SensitivePathFinding[] = [];
  collectFindings(value, '', findings);
  return findings;
}

export class AuditHashUnavailableError extends Error {
  constructor() {
    super('SHA-256 hashing failed; refusing to produce a non-audit-grade bundle');
    this.name = 'AuditHashUnavailableError';
  }
}

export class SensitiveAuditError extends Error {
  readonly findings: SensitivePathFinding[];

  constructor(findings: SensitivePathFinding[]) {
    const first = findings[0];
    super(
      `audit bundle contains ${findings.length} suspected absolute path field(s)`
        + (first ? ` (first: ${first.path} ${first.pattern})` : '')
        + '; explicit acknowledgement required',
    );
    this.name = 'SensitiveAuditError';
    this.findings = findings;
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      // Code-unit order, not locale order: the same bundle must hash the same
      // way on every machine.
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The canonical JSON the audit hash covers. Exported so the independent
 *  verifier and tests use the exact same rule. */
export function canonicalJson(value: unknown): string {
  return canonical(value);
}

async function sha256Hex(text: string): Promise<string> {
  try { return await contentSha256(text); }
  catch { throw new AuditHashUnavailableError(); }
}

function hashBody(bundle: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(bundle)) {
    if (key === 'hash' || key === 'hashAlgorithm' || key === 'id') continue;
    body[key] = item;
  }
  return body;
}

export function summarizeFindings(findings: SensitivePathFinding[], limit = 5): string {
  const shown = findings.slice(0, limit).map((item) => `· ${item.path}（${item.pattern}）`);
  if (findings.length > shown.length) shown.push(`…另有 ${findings.length - shown.length} 处`);
  return shown.join('\n');
}

/** Build the immutable bundle first, then hash the canonical body. Same input
 *  produces the same hash. A bundle with unacknowledged path findings still
 *  hashes (so the UI can name them), but `assertAuditExportAllowed` refuses
 *  to download it. */
export async function buildAuditBundle(
  recordInput: EvidenceRecord,
  options: AuditBuildOptions = {},
): Promise<AuditBundle> {
  const record = normalizeEvidenceRecord(recordInput);
  const base = {
    schema: AUDIT_SCHEMA as typeof AUDIT_SCHEMA,
    createdAt: options.createdAt ?? new Date().toISOString(),
    node: options.node ?? null,
    record,
    citation: methodsCitation(record, 'provenance'),
    attempts: record.validation?.attempts ?? [],
    validation: record.validation ?? null,
    provenance: record.provenance ?? null,
    integrity: AUDIT_INTEGRITY,
  };
  const findings = scanSensitivePaths(base);
  const privacy = {
    sensitivePathScan: {
      status: findings.length === 0
        ? 'clean' as const
        : options.acknowledgeSensitivePaths
          ? 'acknowledged' as const
          : 'found' as const,
      findings,
    },
  };
  const body = { ...base, privacy };
  const hash = await sha256Hex(canonical(body));
  return {
    ...body,
    hashAlgorithm: 'SHA-256',
    id: `audit_${hash.slice(0, 16)}`,
    hash,
  };
}

export function assertAuditExportAllowed(bundle: AuditBundle): void {
  const scan = bundle.privacy?.sensitivePathScan;
  if (!scan || scan.status === 'clean' || scan.status === 'acknowledged') return;
  throw new SensitiveAuditError(scan.findings);
}

export interface AuditVerification {
  ok: boolean;
  algorithm: 'SHA-256' | 'unknown';
  expectedHash: string | null;
  actualHash: string | null;
  idMatchesHash: boolean;
  reason?: 'hash_mismatch' | 'id_mismatch' | 'not_audit_grade' | 'hash_unavailable' | 'malformed';
}

/** Recompute the hash from the parsed artifact without trusting its hash
 *  field. `scripts/check_workbench_audit.mjs` implements this independently
 *  with Node's crypto so a tampered file fails outside the app too. */
export async function verifyAuditBundle(value: unknown): Promise<AuditVerification> {
  const bundle = value as Record<string, unknown> | null;
  const expectedHash = bundle && typeof bundle.hash === 'string' ? bundle.hash : null;
  const algorithm: AuditVerification['algorithm'] = bundle?.hashAlgorithm === 'SHA-256' ? 'SHA-256' : 'unknown';
  const base: AuditVerification = {
    ok: false,
    algorithm,
    expectedHash,
    actualHash: null,
    idMatchesHash: false,
  };
  if (!bundle || typeof bundle !== 'object' || !expectedHash || typeof bundle.schema !== 'string') {
    return { ...base, reason: 'malformed' };
  }
  if (algorithm !== 'SHA-256') return { ...base, reason: 'not_audit_grade' };
  let actualHash: string;
  try { actualHash = await sha256Hex(canonical(hashBody(bundle))); }
  catch { return { ...base, reason: 'hash_unavailable' }; }
  const idMatchesHash = bundle.id === `audit_${expectedHash.slice(0, 16)}`;
  const ok = actualHash === expectedHash && idMatchesHash;
  return {
    ...base,
    actualHash,
    idMatchesHash,
    ok,
    reason: ok ? undefined : idMatchesHash ? 'hash_mismatch' : 'id_mismatch',
  };
}

export function auditFilename(bundle: AuditBundle): string {
  return `${bundle.id}.json`;
}

export function downloadAuditBundle(bundle: AuditBundle): void {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = auditFilename(bundle);
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
