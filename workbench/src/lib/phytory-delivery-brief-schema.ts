/**
 * Strict browser-side Zod schema adapter for `delivery-brief/1` (Spec #33, Ticket #42, ADR-0004).
 *
 * Delegates directly to the single-source pure-ESM `validateDeliveryBriefPayload`
 * contract in `packages/workbench-protocols/src/phytory-review-delivery-contract.mjs`
 * so host-side and browser-side validation & normalization can never drift.
 */
import { z } from 'zod';
import {
  BRAKE_OUTCOMES,
  DELIVERY_DOMAIN_MODES,
  DELIVERY_DOOR_TYPES,
  DELIVERY_POINTER_KINDS,
  DELIVERY_SUMMARY_VIEW_KINDS,
  PAPER_REVIEW_MODES,
  validateDeliveryBriefPayload,
  type DeliveryBriefPayload,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';

export const DELIVERY_BRIEF_CATALOG_ID = 'urn:phytory:delivery-brief:1' as const;

export const DeliverySummaryViewKindSchema = z.enum(
  DELIVERY_SUMMARY_VIEW_KINDS as [
    'file_tree',
    'call_tree',
    'component_tree',
    'mermaid',
    'diff',
    'pseudocode',
  ],
);
export const DeliveryDoorTypeSchema = z.enum(DELIVERY_DOOR_TYPES as ['one-way', 'two-way']);
export const DeliveryDomainModeSchema = z.enum(
  DELIVERY_DOMAIN_MODES as ['engineering', 'research', 'hybrid'],
);
export const DeliveryPointerKindSchema = z.enum(
  DELIVERY_POINTER_KINDS as ['evidence_record', 'analysis_chart', 'workspace_file', 'external_url'],
);
export const PaperReviewModeSchema = z.enum(PAPER_REVIEW_MODES as ['off', 'overlay', 'switch']);
export const BrakeOutcomeSchema = z.enum(BRAKE_OUTCOMES);

/**
 * Real Zod schema backed by the single-source pure-ESM `validateDeliveryBriefPayload`
 * contract so every payload accepted and normalized on the host validates identically
 * in the browser UI (and vice versa).
 */
export const DeliveryBriefPayloadSchema: z.ZodType<DeliveryBriefPayload, z.ZodTypeDef, unknown> = z
  .unknown()
  .transform((raw, ctx) => {
    const res = validateDeliveryBriefPayload(raw);
    if (!res.ok) {
      for (const message of res.errors) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      }
      return z.NEVER;
    }
    return res.value;
  });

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
 * Guarantee readable raw Markdown fallback whenever a `delivery-brief/1` payload fails validation.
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
