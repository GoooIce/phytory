import { useState } from 'react';
import { getCanvasCopy } from '../../lib/canvas-i18n.ts';
import type { SourceLoadErrorCode } from '../../lib/materials/source-loader.ts';
import type { MaterialEntry, SourceReaderPluginContext } from '../../lib/materials/types.ts';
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
  onBindWorkspace?: () => void;
  onRetry?: () => void;
  onRelocatePath?: () => void;
}

export interface DegradationRecoveryInput {
  readOnly: boolean;
  workspaceId?: string | null;
  hasWorkspacePath: boolean;
  readerContext?: Pick<
    SourceReaderPluginContext,
    'onOpenSystemApp' | 'onBindWorkspace' | 'onRelocatePath'
  >;
  entry?: MaterialEntry;
  onOpenSystemApp?: () => Promise<void> | void;
  onBindWorkspace?: () => void;
  onRelocatePath?: () => void;
  allowOpenSystemApp?: boolean;
}

/** Shared recovery-action resolver for `SourceDegradationCard` across all material preview views. */
export function resolveDegradationRecoveryProps({
  readOnly,
  workspaceId,
  hasWorkspacePath,
  readerContext,
  entry,
  onOpenSystemApp,
  onBindWorkspace,
  onRelocatePath,
  allowOpenSystemApp = true,
}: DegradationRecoveryInput): Pick<
  SourceDegradationCardProps,
  'canOpenSystemApp' | 'onOpenSystemApp' | 'onBindWorkspace' | 'onRelocatePath'
> {
  const effectiveOpenSystemApp = onOpenSystemApp
    ?? (readerContext?.onOpenSystemApp ? () => readerContext.onOpenSystemApp?.(entry) : undefined);
  const effectiveBindWorkspace = onBindWorkspace ?? readerContext?.onBindWorkspace;
  const effectiveRelocatePath = onRelocatePath ?? readerContext?.onRelocatePath;

  const canOpenSystemApp = !readOnly && allowOpenSystemApp && Boolean(effectiveOpenSystemApp);
  const canBindWorkspace = !readOnly && !workspaceId && hasWorkspacePath && Boolean(effectiveBindWorkspace);

  return {
    canOpenSystemApp,
    onOpenSystemApp: canOpenSystemApp ? effectiveOpenSystemApp : undefined,
    onBindWorkspace: canBindWorkspace ? effectiveBindWorkspace : undefined,
    onRelocatePath: !readOnly ? effectiveRelocatePath : undefined,
  };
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
  onBindWorkspace,
  onRetry,
  onRelocatePath,
}: SourceDegradationCardProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).sourceReader.degradation;
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const hasSystemAppAction = Boolean(canOpenSystemApp && onOpenSystemApp);
  const hasBindWorkspaceAction = Boolean(onBindWorkspace);
  const hasRelocateAction = code === 'missing' && Boolean(onRelocatePath);
  const hasRetryAction = Boolean(onRetry && code !== 'legacy-binary' && code !== 'unsupported');
  const hasRetrieveOriginalAction = !hasSystemAppAction && Boolean(handleId);
  const hasAnyAction = hasSystemAppAction
    || hasBindWorkspaceAction
    || hasRelocateAction
    || hasRetryAction
    || hasRetrieveOriginalAction;

  const heading = legacyFormat
    ? copy.legacyHeading(legacyFormat)
    : copy.headings[code];
  const explicitReason = reason?.trim();
  const explicitReasonMentionsSystemApp = Boolean(
    explicitReason && /系统默认应用|system default app/i.test(explicitReason),
  );
  const usableExplicitReason = explicitReason && (hasSystemAppAction || !explicitReasonMentionsSystemApp)
    ? explicitReason
    : undefined;
  const detail = usableExplicitReason || (
    hasSystemAppAction
      ? copy.reasons[code]
      : hasBindWorkspaceAction
        ? copy.reasonsWithoutSystemApp.bindWorkspace
        : code === 'unbound'
          ? copy.reasonsWithoutSystemApp.unboundReadOnly
          : hasRelocateAction
            ? copy.reasonsWithoutSystemApp.missingRelocate
            : hasRetrieveOriginalAction
              ? copy.reasonsWithoutSystemApp.retrieveCopy
              : copy.reasonsWithoutSystemApp.byCode[code]
  );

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
      {hasAnyAction ? (
        <div className="wb-source-degradation-actions">
          {hasSystemAppAction ? (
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
          {hasBindWorkspaceAction ? (
            <button
              type="button"
              className={`wb-toolbar-btn${!hasSystemAppAction ? ' wb-toolbar-btn--primary' : ''}`}
              data-degradation-bind-workspace=""
              onClick={(event) => {
                event.stopPropagation();
                onBindWorkspace?.();
              }}
            >
              {copy.bindWorkspace}
            </button>
          ) : null}
          {hasRelocateAction ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-degradation-relocate=""
              onClick={(event) => {
                event.stopPropagation();
                onRelocatePath?.();
              }}
            >
              {copy.relocatePath}
            </button>
          ) : null}
          {hasRetryAction ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-degradation-retry=""
              onClick={(event) => {
                event.stopPropagation();
                onRetry?.();
              }}
            >
              {copy.retryRead}
            </button>
          ) : null}
          {hasRetrieveOriginalAction && handleId ? (
            <RetrieveOriginalButton handleId={handleId} filename={title} />
          ) : null}
        </div>
      ) : null}
      {openError ? (
        <p role="alert" className="wb-retrieve-error">{openError}</p>
      ) : null}
    </section>
  );
}
