/**
 * ADR 0038 — Structured academic card contracts (`literature-review/1`,
 * `paper-review/1`), completed-turn extraction, tiered citation guardrails,
 * and downstream draft prompt compilation.
 *
 * Structural payload validation delegates directly to the single-source pure-ESM
 * protocol contract in `packages/workbench-protocols/src/academic-artifact-contract.mjs`.
 * Strictly isolated from frozen `EvidenceRecord` ledgers and never writes to
 * `/api/human-records` or `/api/human-decisions`.
 */
import { z } from 'zod';
import {
  CITATION_AUDIT_STATUSES,
  LITERATURE_ARTIFACT_KINDS,
  LITERATURE_AUDIT_SCHEMA_VERSION,
  PAPER_REVIEW_SCHEMA_VERSION,
  REVIEW_DECISION_STATES,
  REVIEW_DIMENSIONS,
  REVIEW_SCOPES,
  REVIEW_SEVERITIES,
  isSafeRelativeWorkspacePath,
  validateLiteratureAuditPayload,
  validatePaperReviewPayload,
  type CitationAuditStatus,
  type LiteratureArtifactKind,
  type LiteratureAuditArtifact,
  type LiteratureAuditItem,
  type LiteratureAuditPayload,
  type LiteratureAuditProvenance,
  type LiteratureAuditValidationResult,
  type LiteraturePrismaCounts,
  type LiteratureUnavailableSource,
  type PaperReviewArtifact,
  type PaperReviewItem,
  type PaperReviewPayload,
  type PaperReviewSummary,
  type PaperReviewValidationResult,
  type ReviewDecisionState,
  type ReviewDimension,
  type ReviewScope,
  type ReviewSeverity,
} from '../../../../packages/workbench-protocols/src/academic-artifact-contract.mjs';
import type { SessionTool, SessionTurn } from '../session-turns.ts';
import { formatDshFileMention } from '../materials/mention.ts';

export {
  LITERATURE_AUDIT_SCHEMA_VERSION,
  PAPER_REVIEW_SCHEMA_VERSION,
  type CitationAuditStatus,
  type LiteratureArtifactKind,
  type LiteratureAuditArtifact,
  type LiteratureAuditItem,
  type LiteratureAuditPayload,
  type LiteratureAuditProvenance,
  type LiteratureAuditValidationResult,
  type LiteraturePrismaCounts,
  type LiteratureUnavailableSource,
  type PaperReviewArtifact,
  type PaperReviewItem,
  type PaperReviewPayload,
  type PaperReviewSummary,
  type PaperReviewValidationResult,
  type ReviewDecisionState,
  type ReviewDimension,
  type ReviewScope,
  type ReviewSeverity,
};

export const EXTERNAL_LITERATURE_BOUNDARY_HEADER = '外部文献参考 · 非冻结证据库记录' as const;
export const RETRACTED_RISK_TAG = '[RETRACTED — 禁止作为正面支持引文]' as const;
export const ABSTRACT_ONLY_RISK_TAG = '[ABSTRACT_ONLY — 仅限主题综述，不得引用具体实验数值或方法细节]' as const;
export const UNVERIFIED_RISK_TAG = '[UNVERIFIED — 仅限派生补核验分支，禁止直通写作]' as const;

export const CitationAuditStatusSchema = z.enum(CITATION_AUDIT_STATUSES);
export const LiteratureArtifactKindSchema = z.enum(LITERATURE_ARTIFACT_KINDS);
export const ReviewSeveritySchema = z.enum(REVIEW_SEVERITIES);
export const ReviewDimensionSchema = z.enum(REVIEW_DIMENSIONS);
export const ReviewDecisionStateSchema = z.enum(REVIEW_DECISION_STATES);
export const ReviewScopeSchema = z.enum(REVIEW_SCOPES);

/**
 * Zod adapter backed directly by the single-source pure-ESM
 * `validateLiteratureAuditPayload` contract validator.
 */
export const LiteratureAuditPayloadSchema: z.ZodType<LiteratureAuditPayload, z.ZodTypeDef, unknown> = z
  .unknown()
  .transform((val, ctx) => {
    const res = validateLiteratureAuditPayload(val);
    if (!res.ok) {
      for (const message of res.errors) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      }
      return z.NEVER;
    }
    return res.value;
  });

/**
 * Zod adapter backed directly by the single-source pure-ESM
 * `validatePaperReviewPayload` contract validator.
 */
export const PaperReviewPayloadSchema: z.ZodType<PaperReviewPayload, z.ZodTypeDef, unknown> = z
  .unknown()
  .transform((val, ctx) => {
    const res = validatePaperReviewPayload(val);
    if (!res.ok) {
      for (const message of res.errors) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      }
      return z.NEVER;
    }
    return res.value;
  });

export interface AcademicArtifactRef {
  kind: string;
  workspace_path: string;
  label?: string;
}

export interface LiteratureAuditNodeState {
  selectedIds: string[];
  retractedConfirmedIds: string[];
}

export interface PaperReviewItemDecision {
  decision: ReviewDecisionState;
  note?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Fail-closed validator for `literature-review/1`. Never throws, never parses free Markdown. */
export function validateLiteratureAudit(input: unknown): LiteratureAuditValidationResult {
  return validateLiteratureAuditPayload(input);
}

/** Fail-closed validator for `paper-review/1`. Never throws, never parses free Markdown. */
export function validatePaperReview(input: unknown): PaperReviewValidationResult {
  return validatePaperReviewPayload(input);
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
}

function extractToolPayload(tool: SessionTool): { parsed: unknown; rawText: string } {
  if (typeof tool.result === 'string' && tool.result.trim()) {
    return { parsed: tryParseJson(tool.result), rawText: tool.result };
  }
  const content = tool.resultMessage?.content;
  if (asRecord(content)) {
    return { parsed: content, rawText: JSON.stringify(content) };
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      const rec = asRecord(part);
      if (rec && typeof rec.text === 'string' && rec.text.trim()) {
        const parsed = tryParseJson(rec.text);
        if (parsed !== null) return { parsed, rawText: rec.text };
      }
      if (rec && asRecord(rec.json)) {
        return { parsed: rec.json, rawText: JSON.stringify(rec.json) };
      }
    }
  }
  return { parsed: null, rawText: tool.result ?? '' };
}

export function mergeAcademicArtifacts(
  existing: ReadonlyArray<AcademicArtifactRef> | undefined,
  incoming: ReadonlyArray<AcademicArtifactRef> | undefined,
): AcademicArtifactRef[] {
  const out: AcademicArtifactRef[] = [];
  const seen = new Set<string>();
  const add = (list: ReadonlyArray<AcademicArtifactRef> | undefined) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item.workspace_path !== 'string') continue;
      const path = item.workspace_path.trim();
      if (!path || !isSafeRelativeWorkspacePath(path) || seen.has(path)) continue;
      seen.add(path);
      out.push({
        kind: typeof item.kind === 'string' && item.kind.trim() ? item.kind.trim() : 'file',
        workspace_path: path,
        ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim() } : {}),
      });
    }
  };
  add(existing);
  add(incoming);
  return out;
}

export interface ExtractedAcademicTurnCards {
  literatureAudits: Record<string, unknown>[];
  paperReviews: Record<string, unknown>[];
  academicArtifacts: AcademicArtifactRef[];
}

function collectRawArtifacts(record: Record<string, unknown>, bucket: AcademicArtifactRef[]): void {
  if (!Array.isArray(record.artifacts)) return;
  for (const entry of record.artifacts) {
    const rec = asRecord(entry);
    if (!rec || typeof rec.workspace_path !== 'string') continue;
    const path = rec.workspace_path.trim();
    if (!path || !isSafeRelativeWorkspacePath(path)) continue;
    bucket.push({
      kind: typeof rec.kind === 'string' && rec.kind.trim() ? rec.kind.trim() : 'file',
      workspace_path: path,
      ...(typeof rec.label === 'string' && rec.label.trim() ? { label: rec.label.trim() } : {}),
    });
  }
}

const FILE_WRITE_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'create_file',
  'replace_file',
  'save_file',
  'write',
  'edit',
  'str_replace_editor',
]);

const FILE_WRITE_PATH_KEYS = ['path', 'file_path', 'filePath', 'target_file', 'targetFile', 'filename'] as const;
const ARTIFACT_MARKER_RE = /\[artifact:\s*([^|\]]+?)\s*\|\s*([^\]]+?)\s*\]/gi;

function collectValidatedCardPayload<T extends { artifacts: ReadonlyArray<{ kind: string; workspace_path: string }> }>(
  record: Record<string, unknown>,
  bucket: Record<string, unknown>[],
  validate: (input: unknown) => { ok: true; value: T } | { ok: false },
  rawArtifacts: AcademicArtifactRef[],
): void {
  bucket.push(record);
  const validated = validate(record);
  if (validated.ok) {
    for (const art of validated.value.artifacts) {
      rawArtifacts.push({ kind: art.kind, workspace_path: art.workspace_path });
    }
  }
}

function collectMarkdownWriteArtifact(tool: SessionTool, rawArtifacts: AcademicArtifactRef[]): void {
  if (!FILE_WRITE_TOOL_NAMES.has(tool.name.trim().toLowerCase())) return;
  const callArgs = asRecord(tryParseJson(tool.call));
  if (!callArgs) return;
  for (const key of FILE_WRITE_PATH_KEYS) {
    const raw = callArgs[key];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || !/\.md$/i.test(trimmed) || !isSafeRelativeWorkspacePath(trimmed)) continue;
    rawArtifacts.push({
      kind: /\.humanized\.md$/i.test(trimmed) ? 'humanized_draft' : 'markdown',
      workspace_path: trimmed,
    });
    return;
  }
}

function collectExplicitArtifactMarkers(text: string, rawArtifacts: AcademicArtifactRef[]): void {
  if (!text) return;
  ARTIFACT_MARKER_RE.lastIndex = 0;
  for (const match of text.matchAll(ARTIFACT_MARKER_RE)) {
    const kind = (match[1] ?? '').trim() || 'file';
    const workspacePath = (match[2] ?? '').trim();
    if (!workspacePath || !isSafeRelativeWorkspacePath(workspacePath)) continue;
    rawArtifacts.push({ kind, workspace_path: workspacePath });
  }
}

/**
 * Pure extraction from a completed dsh turn's tool calls/results and explicit
 * `[artifact: <kind> | <workspace_path>]` markers.
 * Never parses free Markdown prose (`turn.response`) into structured audit/review cards.
 * Malformed payloads emitted by `emit_literature_audit` / `emit_paper_review`
 * are preserved so the UI surface can fail closed with diagnostics.
 */
export function extractAcademicCardsFromTurn(turn: SessionTurn): ExtractedAcademicTurnCards {
  const literatureAudits: Record<string, unknown>[] = [];
  const paperReviews: Record<string, unknown>[] = [];
  const rawArtifacts: AcademicArtifactRef[] = [];

  for (const tool of turn.tools) {
    if (tool.resultMessage?.isError === true) continue;
    const { parsed, rawText } = extractToolPayload(tool);
    const parsedRec = asRecord(parsed);

    if (tool.name === 'emit_literature_audit') {
      if (parsedRec) {
        collectValidatedCardPayload(parsedRec, literatureAudits, validateLiteratureAudit, rawArtifacts);
      } else if (rawText.trim()) {
        literatureAudits.push({
          schema_version: LITERATURE_AUDIT_SCHEMA_VERSION,
          _malformed_result: rawText.slice(0, 500),
        });
      }
      continue;
    }

    if (tool.name === 'emit_paper_review') {
      if (parsedRec) {
        collectValidatedCardPayload(parsedRec, paperReviews, validatePaperReview, rawArtifacts);
      } else if (rawText.trim()) {
        paperReviews.push({
          schema_version: PAPER_REVIEW_SCHEMA_VERSION,
          _malformed_result: rawText.slice(0, 500),
        });
      }
      continue;
    }

    if (tool.name === 'emit_publication_figure') {
      if (parsedRec && parsedRec.schema_version === 'analysis-chart/1') {
        collectRawArtifacts(parsedRec, rawArtifacts);
      }
      continue;
    }

    // Also capture structured payloads emitted by wrapper tools matching exact schema_version
    if (parsedRec?.schema_version === LITERATURE_AUDIT_SCHEMA_VERSION) {
      collectValidatedCardPayload(parsedRec, literatureAudits, validateLiteratureAudit, rawArtifacts);
    } else if (parsedRec?.schema_version === PAPER_REVIEW_SCHEMA_VERSION) {
      collectValidatedCardPayload(parsedRec, paperReviews, validatePaperReview, rawArtifacts);
    } else {
      collectMarkdownWriteArtifact(tool, rawArtifacts);
    }
  }

  collectExplicitArtifactMarkers(turn.response, rawArtifacts);

  return {
    literatureAudits,
    paperReviews,
    academicArtifacts: mergeAcademicArtifacts(undefined, rawArtifacts),
  };
}

/**
 * Filter out workspace artifacts already owned and rendered inline by
 * `literatureAudits`, `paperReviews`, or `analysisCharts` on the same node so
 * standalone `<ArtifactPathChips>` never duplicates chips.
 */
export function filterStandaloneAcademicArtifacts(data: {
  academicArtifacts?: ReadonlyArray<AcademicArtifactRef>;
  literatureAudits?: ReadonlyArray<Record<string, unknown>>;
  paperReviews?: ReadonlyArray<Record<string, unknown>>;
  analysisCharts?: ReadonlyArray<Record<string, unknown>>;
}): AcademicArtifactRef[] {
  if (!Array.isArray(data.academicArtifacts) || data.academicArtifacts.length === 0) {
    return [];
  }
  const owned = new Set<string>();

  if (Array.isArray(data.literatureAudits)) {
    for (const raw of data.literatureAudits) {
      const validated = validateLiteratureAudit(raw);
      if (validated.ok) {
        for (const art of validated.value.artifacts) {
          owned.add(art.workspace_path.trim());
        }
      }
    }
  }
  if (Array.isArray(data.paperReviews)) {
    for (const raw of data.paperReviews) {
      const validated = validatePaperReview(raw);
      if (validated.ok) {
        for (const art of validated.value.artifacts) {
          owned.add(art.workspace_path.trim());
        }
      }
    }
  }
  if (Array.isArray(data.analysisCharts)) {
    for (const raw of data.analysisCharts) {
      const rec = asRecord(raw);
      if (!rec || !Array.isArray(rec.artifacts)) continue;
      for (const entry of rec.artifacts) {
        const art = asRecord(entry);
        if (art && typeof art.workspace_path === 'string' && art.workspace_path.trim()) {
          owned.add(art.workspace_path.trim());
        }
      }
    }
  }

  return data.academicArtifacts.filter(item => {
    const path = typeof item?.workspace_path === 'string' ? item.workspace_path.trim() : '';
    return path !== '' && !owned.has(path);
  });
}

/** Deterministic state key for storing per-card selection state on a canvas node. */
export function literatureAuditStateKey(
  payload: Pick<LiteratureAuditPayload, 'topic'> | Record<string, unknown>,
  index: number,
): string {
  const topic = typeof payload.topic === 'string' && payload.topic.trim() ? payload.topic.trim() : 'audit';
  return `${index}:${topic}`;
}

function normalizeSkillTarget(targetSkill?: string): string | null {
  if (!targetSkill || !targetSkill.trim()) return null;
  return targetSkill.trim().replace(/^\/+/, '').toLowerCase();
}

export interface LiteratureSelectionValidation {
  ok: boolean;
  acceptedItems: LiteratureAuditItem[];
  unconfirmedRetractedIds: string[];
  hasUnverified: boolean;
  blockedForDraft: boolean;
  reason?: string;
}

/**
 * Enforces tiered citation guardrails:
 * - `retracted` items require explicit membership in `retractedConfirmedIds`.
 * - `unverified` items always set `blockedForDraft: true` and reject targeting `/paper-draft`.
 */
export function validateLiteratureSelectionForTarget(
  payload: LiteratureAuditPayload,
  selectedIds: readonly string[],
  retractedConfirmedIds: readonly string[],
  targetSkill?: string,
): LiteratureSelectionValidation {
  const selectedSet = new Set(selectedIds);
  const confirmedSet = new Set(retractedConfirmedIds);
  const acceptedItems: LiteratureAuditItem[] = [];
  const unconfirmedRetractedIds: string[] = [];

  for (const item of payload.items) {
    if (!selectedSet.has(item.id)) continue;
    if (item.status === 'retracted' && !confirmedSet.has(item.id)) {
      unconfirmedRetractedIds.push(item.id);
      continue;
    }
    acceptedItems.push(item);
  }

  const hasUnverified = acceptedItems.some(item => item.status === 'unverified');
  const blockedForDraft = hasUnverified;
  const normalizedTarget = normalizeSkillTarget(targetSkill);

  if (unconfirmedRetractedIds.length > 0) {
    return {
      ok: false,
      acceptedItems,
      unconfirmedRetractedIds,
      hasUnverified,
      blockedForDraft,
      reason: `撤稿文献（${unconfirmedRetractedIds.join(', ')}）未经边界确认，禁止直接勾选或带入下游节点`,
    };
  }

  if (normalizedTarget === 'paper-draft' && blockedForDraft) {
    return {
      ok: false,
      acceptedItems,
      unconfirmedRetractedIds,
      hasUnverified,
      blockedForDraft: true,
      reason: '选中列表包含未核验条目（unverified），禁止直通 /paper-draft，仅可派生补核验分支（/lit-review）',
    };
  }

  return {
    ok: true,
    acceptedItems,
    unconfirmedRetractedIds,
    hasUnverified,
    blockedForDraft,
  };
}

function riskTagForStatus(status: CitationAuditStatus): string {
  switch (status) {
    case 'retracted':
      return RETRACTED_RISK_TAG;
    case 'abstract_only':
      return ABSTRACT_ONLY_RISK_TAG;
    case 'unverified':
      return UNVERIFIED_RISK_TAG;
    case 'verified_fulltext':
      return '[VERIFIED_FULLTEXT]';
  }
}

/**
 * Compiles selected literature items into a structured downstream prompt carrying
 * the mandatory boundary header, citation metadata, local `@path` mentions, and
 * tiered risk constraint tags. Fails closed if guardrails are violated.
 */
export function compileSelectedLiteraturePrompt(
  payload: LiteratureAuditPayload,
  selectedIds: readonly string[],
  retractedConfirmedIds: readonly string[],
  options?: { targetSkill?: string },
): string {
  const check = validateLiteratureSelectionForTarget(
    payload,
    selectedIds,
    retractedConfirmedIds,
    options?.targetSkill,
  );
  if (!check.ok) {
    throw new Error(check.reason ?? '选中条目未通过引文分级防呆校验');
  }
  if (check.acceptedItems.length === 0) {
    throw new Error('请至少勾选 1 篇文献后再创建下游节点');
  }

  const normalizedTarget = normalizeSkillTarget(options?.targetSkill);
  let leadLine: string;
  if (check.hasUnverified) {
    leadLine = '/lit-review 补核验以下未核实文献：';
  } else if (normalizedTarget) {
    leadLine = `/${normalizedTarget} 基于以下已选文献继续推进（主题：${payload.topic}）：`;
  } else {
    leadLine = `基于以下已选 ${check.acceptedItems.length} 篇文献开展后续精读与综合（主题：${payload.topic}）：`;
  }

  const lines: string[] = [
    leadLine,
    '',
    `[${EXTERNAL_LITERATURE_BOUNDARY_HEADER}]`,
    `来源主题：${payload.topic}（检索式：${payload.query_summary}）`,
    '',
  ];

  check.acceptedItems.forEach((item, index) => {
    const authorsText = item.authors.length > 0 ? item.authors.join(', ') : '未知作者';
    const yearText = item.year !== null ? String(item.year) : '年份未知';
    const venueText = item.venue ? ` · ${item.venue}` : '';
    lines.push(`${index + 1}. ${item.title} (${authorsText}, ${yearText}${venueText})`);
    lines.push(`   - 状态约束：${riskTagForStatus(item.status)}`);
    if (item.retraction_note) {
      lines.push(`   - 撤稿说明：${item.retraction_note}`);
    }
    if (item.doi) {
      lines.push(`   - DOI：${item.doi}`);
    }
    if (item.url) {
      lines.push(`   - URL：${item.url}`);
    }
    if (item.local_pdf_path) {
      lines.push(`   - 本地全文：${formatDshFileMention(item.local_pdf_path, false)}`);
    }
    if (item.abstract_snippet) {
      lines.push(`   - 摘要摘录：${item.abstract_snippet}`);
    }
  });

  return lines.join('\n');
}
