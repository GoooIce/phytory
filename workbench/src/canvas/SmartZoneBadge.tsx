import { DEFAULT_MAX_SMART_ZONE, smartZoneHeaderLabel } from '../lib/smart-zone.ts';
import { useWorkbench } from '../store.ts';

/**
 * Smart Zone 3-tier node header indicator (Spec #33, Ticket #37):
 *   - `< 70%` and `< 120k`: renders nothing (zero clutter in normal zone)
 *   - `>= 70%` or `>= 120k`: soft amber warning pill
 *   - `>= 150k`: strong alert pill
 */
export function SmartZoneBadge({
  tokens,
  maxSmartZone = DEFAULT_MAX_SMART_ZONE,
}: {
  tokens?: number;
  maxSmartZone?: number;
}) {
  const locale = useWorkbench((s) => s.locale);
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
    return null;
  }
  const info = smartZoneHeaderLabel(tokens, maxSmartZone, locale);
  if (info.status === 'normal' || !info.label) {
    return null;
  }
  return (
    <span
      className={`wb-smart-zone-badge is-${info.status}`}
      data-smart-zone={info.status}
      data-smart-zone-tokens={Math.round(tokens)}
      title={info.title}
    >
      {info.label}
    </span>
  );
}
