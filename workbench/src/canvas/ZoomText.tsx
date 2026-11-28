import { useZoomTier } from '../lib/use-zoom-tier.ts';

/**
 * The plaque's text at the current semantic zoom. W1 has no stored ladder;
 * the three projected levels are the topic (glyph distance), the takeaway
 * (map) and the fallback excerpt (work). The data attributes make the level
 * observable in live tests and let a future ladder port replace the source
 * without changing consumers.
 */
export function ZoomText({
  topic,
  summary,
  fallback,
  className = '',
}: {
  topic: string;
  summary: string;
  fallback: string;
  className?: string;
}) {
  const tier = useZoomTier();
  const level = tier === 'glyph' ? 'topic' : tier === 'map' ? 'takeaway' : 'excerpt';
  const text = level === 'topic'
    ? (topic || summary || fallback)
    : level === 'takeaway'
      ? (summary || topic || fallback)
      : (fallback || summary || topic);
  return (
    <span className={className} data-zoom-text="" data-zoom-level={level}>
      {text}
    </span>
  );
}
