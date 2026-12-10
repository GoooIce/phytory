/**
 * Smart Zone 3-tier context health & Phase Boundary non-blocking 5-option guidance
 * (Spec #33, Ticket #37; calibrated against Prototype #31).
 *
 * Hard invariant: never auto-compact or force `/compact` mid-phase.
 * Phase Boundary bar appears ONLY at phase boundaries with fixed priority order:
 *   Continue -> Fresh (/clear) -> /handoff -> Subagent -> /compact
 */

import { parseSessionJsonl, type ParsedSession } from './session-turns.ts';
import type { WorkbenchLocale } from './settings.ts';

export const DEFAULT_MAX_SMART_ZONE = 170_000;
export const SMART_ZONE_WARN_TOKENS = 120_000;
export const SMART_ZONE_OVER_TOKENS = 150_000;
export const SMART_ZONE_WARN_RATIO = 0.7;

export type SmartZoneStatus = 'normal' | 'warn' | 'over';

export type PhaseBoundaryOptionId = 'continue' | 'fresh' | 'handoff' | 'subagent' | 'compact';

export interface PhaseBoundaryOption {
  readonly id: PhaseBoundaryOptionId;
  readonly priority: number;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly command?: string;
}

/** Fixed priority order from Spec #33: Continue -> Fresh (/clear) -> /handoff -> Subagent -> /compact. */
export const PHASE_BOUNDARY_OPTIONS: readonly PhaseBoundaryOption[] = Object.freeze([
  Object.freeze({
    id: 'continue',
    priority: 1,
    label: '继续当前会话（Continue）',
    shortLabel: 'Continue',
    description: '上下文仍清晰时原地推进下一阶段。',
  }),
  Object.freeze({
    id: 'fresh',
    priority: 2,
    label: '新开空白会话（Fresh / /clear）',
    shortLabel: 'Fresh /clear',
    description: '以干净上下文窗口开启下一阶段，只带入已落盘结论指针。',
    command: '/clear',
  }),
  Object.freeze({
    id: 'handoff',
    priority: 3,
    label: '便携交接续跑（/handoff）',
    shortLabel: '/handoff',
    description: '生成脱敏交接信封并拉起 Fresh 顶层会话续跑。',
    command: '/handoff',
  }),
  Object.freeze({
    id: 'subagent',
    priority: 4,
    label: '派发子代理（Subagent）',
    shortLabel: 'Subagent',
    description: '将独立只读调研或切片执行交给干净子代理处理。',
  }),
  Object.freeze({
    id: 'compact',
    priority: 5,
    label: '手动压缩上下文（/compact）',
    shortLabel: '/compact',
    description: '仅在确需保留同一会话窗口时由你手动触发压缩。',
    command: '/compact',
  }),
]);

/**
 * Exact 3-tier threshold rule from Spec #33 / Prototype #31:
 *   - `< 70%` (and `< 120k`): `'normal'` (clean header, zero distracting indicator)
 *   - `>= 70%` or `>= 120k`: `'warn'` (soft amber warning)
 *   - `>= 150k`: `'over'` (strong alert)
 */
export function computeSmartZoneStatus(
  tokens: number,
  maxSmartZone = DEFAULT_MAX_SMART_ZONE,
): SmartZoneStatus {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) {
    return 'normal';
  }
  if (tokens >= SMART_ZONE_OVER_TOKENS) return 'over';
  if (tokens >= SMART_ZONE_WARN_TOKENS || (maxSmartZone > 0 && tokens / maxSmartZone >= SMART_ZONE_WARN_RATIO)) {
    return 'warn';
  }
  return 'normal';
}

/**
 * Mid-phase automatic compaction is strictly forbidden across the entire canvas.
 * Even at phase boundaries, `/compact` is manual-only (never auto-triggered).
 */
export function shouldAllowAutoCompact(_input: {
  phase: 'mid-phase' | 'boundary';
  tokens: number;
}): false {
  return false;
}

/** Pick the highlighted recommended option within the fixed 5-option Phase Boundary bar. */
export function recommendPhaseBoundaryOption(
  tokens: number,
  maxSmartZone = DEFAULT_MAX_SMART_ZONE,
): PhaseBoundaryOptionId {
  const status = computeSmartZoneStatus(tokens, maxSmartZone);
  if (status === 'over') return 'handoff';
  if (status === 'warn') return 'fresh';
  return 'continue';
}

export function formatTokenCountCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(Math.round(tokens));
}

/** Localized fixed-priority Phase Boundary 5-option list (`zh` preserves exact canonical list). */
export function getLocalizedPhaseBoundaryOptions(
  locale: WorkbenchLocale = 'zh',
): readonly PhaseBoundaryOption[] {
  if (locale !== 'en') return PHASE_BOUNDARY_OPTIONS;
  return [
    {
      id: 'continue',
      priority: 1,
      label: 'Continue current session',
      shortLabel: 'Continue',
      description: 'Advance to the next phase in place while context is still clear.',
    },
    {
      id: 'fresh',
      priority: 2,
      label: 'Start a Fresh session (/clear)',
      shortLabel: 'Fresh /clear',
      description: 'Open the next phase in a clean context window carrying only persisted conclusion pointers.',
      command: '/clear',
    },
    {
      id: 'handoff',
      priority: 3,
      label: 'Portable Handoff (/handoff)',
      shortLabel: '/handoff',
      description: 'Generate a redacted Handoff Packet and launch a Fresh top-level session.',
      command: '/handoff',
    },
    {
      id: 'subagent',
      priority: 4,
      label: 'Dispatch Subagent',
      shortLabel: 'Subagent',
      description: 'Delegate independent read-only research or slice execution to a clean subagent.',
    },
    {
      id: 'compact',
      priority: 5,
      label: 'Manual Context Compact (/compact)',
      shortLabel: '/compact',
      description: 'Manually trigger compaction only when you explicitly need to stay in the same session window.',
      command: '/compact',
    },
  ];
}

export function smartZoneHeaderLabel(
  tokens: number,
  maxSmartZone = DEFAULT_MAX_SMART_ZONE,
  locale: WorkbenchLocale = 'zh',
): { status: SmartZoneStatus; label: string | null; title: string } {
  const status = computeSmartZoneStatus(tokens, maxSmartZone);
  const compact = formatTokenCountCompact(tokens);
  const pct = maxSmartZone > 0 ? Math.round((tokens / maxSmartZone) * 100) : 0;
  const en = locale === 'en';
  if (status === 'normal') {
    return {
      status: 'normal',
      label: null,
      title: en
        ? `Context usage normal (~${compact} tokens, ${pct}%)`
        : `上下文占用正常（约 ${compact} tokens，${pct}%）`,
    };
  }
  if (status === 'warn') {
    return {
      status: 'warn',
      label: en ? `Context ${compact} · Warn` : `上下文 ${compact} · 预警`,
      title: en
        ? `Approaching Smart Zone threshold (~${compact} tokens, ${pct}%); auto-compaction never runs mid-phase—consider a Fresh session or /handoff at the phase boundary.`
        : `已进入上下文预警区（约 ${compact} tokens，${pct}%）；阶段中途不会自动压缩，建议在阶段边界换窗或交接。`,
    };
  }
  return {
    status: 'over',
    label: en ? `Context ${compact} · Over` : `上下文 ${compact} · 超区`,
    title: en
      ? `Over Smart Zone (~${compact} tokens, ${pct}%); never truncated or auto-compacted—switch to Output Citation or /handoff.`
      : `已超出清晰工作区（约 ${compact} tokens，${pct}%）；绝不会静默切断或自动压缩，建议切至「输出引用」或使用 /handoff 交接。`,
  };
}

/** Project the latest token usage count from an already-decoded session. */
export function estimateSessionTokensFromParsed(parsed: ParsedSession | null | undefined): number {
  const tokens = parsed?.latestTokens;
  return typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
}

/** Extract the latest token usage count from a dsh session JSONL log or decoded session. */
export function estimateSessionTokensFromLog(logOrParsed: string | ParsedSession | null | undefined): number {
  if (!logOrParsed) return 0;
  if (typeof logOrParsed !== 'string') {
    return estimateSessionTokensFromParsed(logOrParsed);
  }
  if (!logOrParsed.trim()) return 0;
  return estimateSessionTokensFromParsed(parseSessionJsonl(logOrParsed));
}
