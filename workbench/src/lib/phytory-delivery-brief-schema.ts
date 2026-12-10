/**
 * Strict browser-side Zod schema for `delivery-brief/1` (Spec #33, Ticket #42, ADR-0004).
 *
 * Used by the headless `<CopilotSurface>` catalog (`DeliveryBriefCopilotSurface.tsx`)
 * to validate every structured payload once before rendering, and fail closed to raw
 * Markdown whenever a payload is malformed.
 */
import { z } from 'zod';
import {
  BRAKE2_MAX_REPAIR_ROUNDS,
  DELIVERY_BRIEF_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';

export const DELIVERY_BRIEF_CATALOG_ID = 'urn:phytory:delivery-brief:1' as const;

const MAX_PATH_LEN = 1024;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function isSafeRelativeWorkspacePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LEN) return false;
  if (trimmed.includes('\0') || trimmed.includes('\\') || /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('/')) {
    return false;
  }
  if (CONTROL_CHAR_RE.test(trimmed)) return false;
  const segments = trimmed.split('/');
  return !segments.some((seg) => seg === '' || seg === '.' || seg === '..');
}

const SafeRelativeWorkspacePathSchema = z
  .string()
  .min(1)
  .refine(isSafeRelativeWorkspacePath, {
    message: '路径必须是安全的工作区相对路径，禁止绝对路径或 .. 越界',
  });

export const DeliverySummaryViewKindSchema = z.enum([
  'file_tree',
  'call_tree',
  'component_tree',
  'mermaid',
  'diff',
  'pseudocode',
]);

export const DeliveryDoorTypeSchema = z.enum(['one-way', 'two-way']);
export const DeliveryDomainModeSchema = z.enum(['engineering', 'research', 'hybrid']);
export const DeliveryPointerKindSchema = z.enum([
  'evidence_record',
  'analysis_chart',
  'workspace_file',
  'external_url',
]);
export const PaperReviewModeSchema = z.enum(['off', 'overlay', 'switch']);
export const BrakeOutcomeSchema = z.enum(['pass', 'fail', 'not_run']);

export const DeliveryEvidenceItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  detail: z.string().min(1),
  workspace_path: SafeRelativeWorkspacePathSchema.optional(),
  before_path: SafeRelativeWorkspacePathSchema.optional(),
  after_path: SafeRelativeWorkspacePathSchema.optional(),
  command: z.string().min(1).optional(),
}).strict();

export const DeliveryEvidencePointerSchema = z.object({
  kind: DeliveryPointerKindSchema,
  id: z.string().min(1),
  label: z.string().min(1),
  ref: z.string().min(1),
  read_only: z.literal(true),
  frozen: z.boolean().optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i, 'sha256 必须是 64 位十六进制摘要').optional(),
}).strict();

export const DeliveryResearchComparisonSchema = z.object({
  metric_changes: z.array(
    z.object({
      metric: z.string().min(1),
      before: z.string().min(1),
      after: z.string().min(1),
      delta: z.string().min(1),
    }).strict(),
  ),
  chart_before_after: z.array(
    z.object({
      label: z.string().min(1),
      before_ref: z.string().min(1),
      after_ref: z.string().min(1),
    }).strict(),
  ),
}).strict();

export const DeliveryBriefPayloadSchema = z.object({
  schema_version: z.literal(DELIVERY_BRIEF_SCHEMA_VERSION),
  slug: z.string().min(1),
  title: z.string().min(1),
  target_kind: z.enum(['spec', 'slice']),
  target_id: z.string().min(1),
  domain_mode: DeliveryDomainModeSchema,
  summary: z.object({
    view_kind: DeliverySummaryViewKindSchema,
    headline: z.string().min(1),
    content: z.string().min(1),
    key_points: z.array(z.string().min(1)),
  }).strict(),
  evidence: z.object({
    grade_s: z.array(DeliveryEvidenceItemSchema),
    grade_a: z.array(DeliveryEvidenceItemSchema),
    research_comparison: DeliveryResearchComparisonSchema.optional(),
    pointers: z.array(DeliveryEvidencePointerSchema),
  }).strict(),
  merge_danger: z.object({
    door_type: DeliveryDoorTypeSchema,
    rationale: z.string().min(1),
    rollback_plan: z.string().min(1),
    blast_radius: z.object({
      scope: DeliveryDomainModeSchema,
      engineering_consumers: z.array(z.string().min(1)),
      downstream_claims: z.array(z.string().min(1)),
      downstream_charts: z.array(z.string().min(1)),
      analysis_scripts: z.array(z.string().min(1)),
      summary: z.string().min(1),
    }).strict(),
  }).strict(),
  brake_status: z.object({
    brake1: BrakeOutcomeSchema,
    brake2: BrakeOutcomeSchema,
    brake2_rounds: z.number().int().min(0).max(BRAKE2_MAX_REPAIR_ROUNDS),
    paper_review_mode: PaperReviewModeSchema,
  }).strict(),
  git_delivery: z.object({
    is_git_repo: z.boolean(),
    base_branch: z.string().min(1).nullable(),
    integration_branch: z.string().min(1).nullable(),
    slice_branch: z.string().min(1).nullable(),
    head_sha: z.string().min(1).nullable(),
    base_branch_untouched: z.boolean(),
  }).strict(),
}).strict();

export type ValidatedDeliveryBrief = z.infer<typeof DeliveryBriefPayloadSchema>;

export type DeliveryBriefZodResult =
  | { ok: true; data: ValidatedDeliveryBrief }
  | { ok: false; errors: string[] };

export function validateDeliveryBriefZod(raw: unknown): DeliveryBriefZodResult {
  const parsed = DeliveryBriefPayloadSchema.safeParse(raw);
  if (parsed.success) {
    return { ok: true, data: parsed.data };
  }
  const errors = parsed.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
    return `${path}${issue.message}`;
  });
  return { ok: false, errors };
}

/**
 * Guarantee readable raw Markdown fallback whenever a `delivery-brief/1` payload fails Zod validation.
 */
export function buildDeliveryBriefFallbackMarkdown(
  rawPayload: unknown,
  rawMarkdown?: string | null,
  locale: 'zh' | 'en' = 'zh',
): string {
  const trimmedMd = typeof rawMarkdown === 'string' ? rawMarkdown.trim() : '';
  if (trimmedMd.length > 0) {
    return trimmedMd;
  }
  if (typeof rawPayload === 'string' && rawPayload.trim().length > 0) {
    return rawPayload.trim();
  }
  const heading = locale === 'en'
    ? '### Raw payload snapshot (validation failed)'
    : '### 原始载荷快照（校验未通过）';
  try {
    return [heading, '', '```json', JSON.stringify(rawPayload ?? null, null, 2), '```'].join('\n');
  } catch {
    return locale === 'en'
      ? `${heading}\n\nUnable to serialize this delivery payload.`
      : `${heading}\n\n无法序列化该交付载荷。`;
  }
}
