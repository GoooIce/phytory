import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { projectZoomText } from '../lib/zoom.ts';

/**
 * The plaque's text at the current semantic zoom. Two tiers are projected:
 * the takeaway (overview) and the fallback excerpt (work). The data attributes
 * make the level observable in tests and let a future ladder port replace the
 * source without changing consumers.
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
  const { level, text } = projectZoomText(tier, { topic, summary, fallback });
  return (
    <span className={className} data-zoom-text="" data-zoom-level={level}>
      {text}
    </span>
  );
}
