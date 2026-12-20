import type { GenerativeBlockPreviewSummary } from '../../lib/generative-surface/preview-summary.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';

export interface ThoughtGenerativePreviewCardProps {
  summary: GenerativeBlockPreviewSummary;
  locale?: WorkbenchLocale;
  nodeId?: string;
  cardAnchorId?: string;
  extraCount?: number;
  isInspecting?: boolean;
  onOpenDetail?: () => void;
}

/**
 * Compact 408px Canvas preview card for a Generative Exploration Block or Micro-App (ADR-0037 T2 / #275).
 * Replaces the blind-box grey chip with a semantic single-button preview showing title, core KPIs,
 * current filter/state summary, and an explicit open-details CTA (zero nested interactive controls).
 */
export function ThoughtGenerativePreviewCard({
  summary,
  locale = 'zh',
  nodeId,
  cardAnchorId,
  extraCount = 0,
  isInspecting,
  onOpenDetail,
}: ThoughtGenerativePreviewCardProps) {
  const en = locale === 'en';
  const isArtifact = summary.kind === 'phytory-artifact';
  const kindLabel = isArtifact
    ? (en ? 'Micro-App' : '微应用')
    : (en ? 'Exploration' : '探索块');
  const ctaLabel = isInspecting
    ? (en ? 'Viewing →' : '查看中 →')
    : (en ? 'Open details →' : '打开详情交互 →');

  return (
    <button
      type="button"
      className={`wb-gen-thought-preview nodrag nopan${isInspecting ? ' is-inspecting' : ''}`}
      data-gen-thought-preview=""
      data-gen-thought-chip={isArtifact ? undefined : ''}
      data-gen-artifact-thought-chip={isArtifact ? '' : undefined}
      data-thought-phytory-ui-chip={nodeId}
      data-phytory-ui-view-id={summary.viewId}
      data-card-anchor={cardAnchorId}
      aria-pressed={isInspecting}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onOpenDetail?.();
      }}
    >
      <span className="wb-gen-preview-head">
        <span className="wb-gen-preview-head-main">
          <span className="wb-gen-preview-kind">{kindLabel}</span>
          <span className="wb-gen-preview-title" data-gen-preview-title="">
            {summary.title}
          </span>
          {extraCount > 0 ? (
            <span className="wb-gen-preview-more" aria-hidden="true">
              +{extraCount}
            </span>
          ) : null}
        </span>
        <span className="wb-gen-preview-cta" data-gen-preview-cta="">
          {ctaLabel}
        </span>
      </span>

      {summary.kpis.length > 0 ? (
        <span className="wb-gen-preview-kpis" data-gen-preview-kpis="">
          {summary.kpis.map((kpi, idx) => (
            <span
              key={`${kpi.label}-${idx}`}
              className={`wb-gen-preview-kpi wb-gen-preview-kpi--${kpi.tone ?? 'neutral'}`}
            >
              <span className="wb-gen-preview-kpi-label">{kpi.label}</span>
              <span className="wb-gen-preview-kpi-value">
                {kpi.value}
                {kpi.unit ? <span className="wb-gen-preview-kpi-unit">{kpi.unit}</span> : null}
              </span>
              {kpi.delta ? <span className="wb-gen-preview-kpi-delta">{kpi.delta}</span> : null}
            </span>
          ))}
        </span>
      ) : null}

      {summary.stateItems.length > 0 || summary.subtitle ? (
        <span className="wb-gen-preview-state" data-gen-preview-state="">
          {summary.stateItems.map((item, idx) => (
            <span key={`${item.label}-${idx}`} className="wb-gen-preview-state-pill">
              <span className="wb-gen-preview-state-key">{item.label}</span>
              <span className="wb-gen-preview-state-sep" aria-hidden="true">:</span>
              <span className="wb-gen-preview-state-val">{item.value}</span>
            </span>
          ))}
          {summary.stateItems.length === 0 && summary.subtitle ? (
            <span className="wb-gen-preview-subtitle">{summary.subtitle}</span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}
