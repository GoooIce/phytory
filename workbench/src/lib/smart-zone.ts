/**
 * Smart Zone 3-tier context health & Phase Boundary non-blocking 5-option guidance
 * (Spec #33, Ticket #37; calibrated against Prototype #31).
 *
 * Hard invariant: never auto-compact or force `/compact` mid-phase.
 * Phase Boundary bar appears ONLY at phase boundaries with fixed priority order:
 *   Continue -> Fresh (/clear) -> /handoff -> Subagent -> /compact
 */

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

export function smartZoneHeaderLabel(
  tokens: number,
  maxSmartZone = DEFAULT_MAX_SMART_ZONE,
): { status: SmartZoneStatus; label: string | null; title: string } {
  const status = computeSmartZoneStatus(tokens, maxSmartZone);
  const compact = formatTokenCountCompact(tokens);
  const pct = maxSmartZone > 0 ? Math.round((tokens / maxSmartZone) * 100) : 0;
  if (status === 'normal') {
    return {
      status: 'normal',
      label: null,
      title: `上下文占用正常（约 ${compact} tokens，${pct}%）`,
    };
  }
  if (status === 'warn') {
    return {
      status: 'warn',
      label: `上下文 ${compact} · 预警`,
      title: `已进入上下文预警区（约 ${compact} tokens，${pct}%）；阶段中途不会自动压缩，建议在阶段边界换窗或交接。`,
    };
  }
  return {
    status: 'over',
    label: `上下文 ${compact} · 超区`,
    title: `已超出清晰工作区（约 ${compact} tokens，${pct}%）；绝不会静默切断或自动压缩，建议切至「输出引用」或使用 /handoff 交接。`,
  };
}

/** Extract the latest token usage count from a dsh session JSONL log. */
export function estimateSessionTokensFromLog(log: string | null | undefined): number {
  if (typeof log !== 'string' || !log.trim()) return 0;
  let latest = 0;
  for (const line of log.split('\n')) {
    if (!line.trim()) continue;
    let ev: { data?: Record<string, unknown> };
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    const data = ev?.data;
    if (!data || typeof data !== 'object') continue;
    const msg = data.message as { usage?: Record<string, unknown> } | undefined;
    const usage = (data.usage && typeof data.usage === 'object' ? data.usage : msg?.usage) as Record<string, unknown> | undefined;
    if (usage) {
      const total = typeof usage.total_tokens === 'number'
        ? usage.total_tokens
        : typeof usage.totalTokens === 'number'
          ? usage.totalTokens
          : null;
      if (total !== null && Number.isFinite(total) && total > 0) {
        latest = total;
        continue;
      }
      const input = typeof usage.input_tokens === 'number'
        ? usage.input_tokens
        : (typeof usage.inputTokens === 'number' ? usage.inputTokens : 0);
      const output = typeof usage.output_tokens === 'number'
        ? usage.output_tokens
        : (typeof usage.outputTokens === 'number' ? usage.outputTokens : 0);
      const cacheRead = typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0;
      const sum = input + output + cacheRead;
      if (sum > 0) latest = sum;
    } else if (typeof data.contextTokens === 'number' && Number.isFinite(data.contextTokens) && data.contextTokens > 0) {
      latest = data.contextTokens;
    }
  }
  return latest;
}
