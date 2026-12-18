import type { ReportStageCard } from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { WorkbenchLocale } from '../settings.ts';

export const DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH = '生成式探索块';
export const DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN = 'Generative Exploration';

const DEFAULT_GENERATIVE_EXPLORATION_BADGES_LOWER = new Set<string>([
  DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH,
  DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN.toLowerCase(),
  'generative exploration block',
]);

/**
 * True when a stored or incoming card badge matches one of the built-in default
 * Exploration Block labels (`生成式探索块` / `Generative Exploration`).
 * Custom domain-specific badges always return `false`.
 */
export function isDefaultGenerativeExplorationBadge(badge: string | null | undefined): boolean {
  if (typeof badge !== 'string') return false;
  const trimmed = badge.trim();
  if (!trimmed) return false;
  return DEFAULT_GENERATIVE_EXPLORATION_BADGES_LOWER.has(trimmed.toLowerCase());
}

/** Resolve the localized default badge for Generative Exploration Block cards. */
export function resolveDefaultGenerativeExplorationBadge(locale: WorkbenchLocale): string {
  return locale === 'en'
    ? DEFAULT_GENERATIVE_EXPLORATION_BADGE_EN
    : DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH;
}

/**
 * Normalize a badge stored on a Generative Exploration Block stage card:
 * - Custom non-default badges are preserved verbatim (trimmed).
 * - Missing or default exploration block labels normalize to the canonical default
 *   token so render layers derive localized copy dynamically from active `locale`.
 */
export function normalizeGenerativeExplorationBadge(
  badge?: string | null,
  fallbackCustomBadge?: string | null,
): string {
  if (typeof badge === 'string') {
    const trimmed = badge.trim();
    if (trimmed && !isDefaultGenerativeExplorationBadge(trimmed)) {
      return trimmed;
    }
  }
  if (typeof fallbackCustomBadge === 'string') {
    const existingTrimmed = fallbackCustomBadge.trim();
    if (existingTrimmed && !isDefaultGenerativeExplorationBadge(existingTrimmed)) {
      return existingTrimmed;
    }
  }
  return DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH;
}

export function hasGenerativeLayoutBlock(card: Pick<ReportStageCard, 'blocks'>): boolean {
  return Array.isArray(card.blocks) && card.blocks.some((block) => block.kind === 'generative_layout');
}
