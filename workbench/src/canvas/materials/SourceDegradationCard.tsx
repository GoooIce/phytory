import { useState } from 'react';
import { getCanvasCopy } from '../../lib/canvas-i18n.ts';
import type { SourceLoadErrorCode } from '../../lib/materials/source-loader.ts';
import { formatByteSize } from '../../lib/materials/workspace-match.ts';
import { useWorkbench } from '../../store.ts';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';

export interface SourceDegradationCardProps {
  title: string;
  formatLabel?: string;
  size?: number;
  code: SourceLoadErrorCode;
  reason?: string;
  legacyFormat?: 'xls' | 'doc' | 'ppt';
  resolvedPath?: string;
  canOpenSystemApp?: boolean;
  handleId?: string;
  onOpenSystemApp?: () => Promise<void> | void;
  onRetry?: () => void;
  onRelocatePath?: () => void;
}

export function SourceDegradationCard({
  title,
  formatLabel,
  size,
  code,
  reason,
  legacyFormat,
  resolvedPath,
  canOpenSystemApp = false,
  handleId,
  onOpenSystemApp,
  onRetry,
  onRelocatePath,
}: SourceDegradationCardProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).sourceReader.degradation;
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const heading = legacyFormat
    ? copy.legacyHeading(legacyFormat)
    : copy.headings[code];
  const detail = reason?.trim() || copy.reasons[code];

  const handleOpenSystem = async () => {
    if (!onOpenSystemApp || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      await onOpenSystemApp();
    } catch (caught) {
      setOpenError(caught instanceof Error ? caught.message : copy.openSystemAppFailed);
    } finally {
      setOpening(false);
    }
  };

  return (
    <section
      className="wb-source-degradation"
      data-source-degradation={code}
      aria-label={copy.aria(title)}
    >
      <div className="wb-source-degradation-head">
        <strong className="wb-source-degradation-title">{heading}</strong>
        <div className="wb-source-degradation-meta">
          {formatLabel ? <span className="wb-source-chip">{formatLabel}</span> : null}
          {legacyFormat ? <span className="wb-source-chip">.{legacyFormat}</span> : null}
          {typeof size === 'number' ? <span className="wb-source-chip wb-tabular">{formatByteSize(size)}</span> : null}
        </div>
      </div>
      <div className="wb-source-degradation-filename">{title}</div>
      {resolvedPath ? (
        <div className="wb-source-degradation-path">@{resolvedPath}</div>
      ) : null}
      <p className="wb-source-degradation-reason">{detail}</p>
      <div className="wb-source-degradation-actions">
        {canOpenSystemApp && onOpenSystemApp ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-open-system-app=""
            disabled={opening}
            onClick={(event) => {
              event.stopPropagation();
              void handleOpenSystem();
            }}
          >
            {opening ? copy.opening : copy.openSystemApp}
          </button>
        ) : null}
        {code === 'missing' && onRelocatePath ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-degradation-relocate=""
            onClick={(event) => {
              event.stopPropagation();
              onRelocatePath();
            }}
          >
            {copy.relocatePath}
          </button>
        ) : null}
        {onRetry && code !== 'legacy-binary' && code !== 'unsupported' ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-degradation-retry=""
            onClick={(event) => {
              event.stopPropagation();
              onRetry();
            }}
          >
            {copy.retryRead}
          </button>
        ) : null}
        {!canOpenSystemApp && handleId ? (
          <RetrieveOriginalButton handleId={handleId} filename={title} />
        ) : null}
      </div>
      {openError ? (
        <p role="alert" className="wb-retrieve-error">{openError}</p>
      ) : null}
    </section>
  );
}
