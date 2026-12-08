import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  resolveAudienceExportMediaPolicy,
  type AudienceExportMediaItem,
} from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import type {
  FocusedEntityRef,
  ReportFilterValue,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { buildAudienceExportBrief } from '../session/audience-export.ts';
import { AudienceExportMediaOptIn } from './LocalRedactionGatePreview.tsx';

export interface AudienceExportDialogProps {
  open: boolean;
  card: ReportStageCard | null;
  locale: WorkbenchLocale;
  workspaceId?: string | null;
  focusedEntity?: FocusedEntityRef | null;
  activeFilters?: Record<string, ReportFilterValue>;
  extraMediaItems?: readonly AudienceExportMediaItem[];
  /** Test/initial override; defaults strictly to `resolveAudienceExportMediaPolicy().includeRedactedMedia` (`false`). */
  initialIncludeRedactedMedia?: boolean;
  onClose: () => void;
  onExported?: (result: { action: 'copy' | 'download'; filename: string; includeRedactedMedia: boolean }) => void;
}

/**
 * Production audience-facing brief export dialog wired into ReportFocusedView &
 * Presentation Mode (ADR-0022 §4).
 *
 * Uses native modal `<dialog>` (`showModal()`), defaults `includeRedactedMedia`
 * to `false` via `resolveAudienceExportMediaPolicy()`, and unconditionally
 * excludes raw unredacted 2D media via `filterAudienceExportMedia()`.
 */
export function AudienceExportDialog({
  open,
  card,
  locale,
  workspaceId = null,
  focusedEntity = null,
  activeFilters,
  extraMediaItems,
  initialIncludeRedactedMedia,
  onClose,
  onExported,
}: AudienceExportDialogProps) {
  const isEn = locale === 'en';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descId = useId();

  const defaultOptIn = resolveAudienceExportMediaPolicy(
    initialIncludeRedactedMedia !== undefined ? { includeRedactedMedia: initialIncludeRedactedMedia } : undefined,
  ).includeRedactedMedia;
  const [includeRedactedMedia, setIncludeRedactedMedia] = useState<boolean>(defaultOptIn);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setCopiedNotice(null);
      if (initialIncludeRedactedMedia === undefined) {
        setIncludeRedactedMedia(resolveAudienceExportMediaPolicy().includeRedactedMedia);
      }
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
      closeBtnRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [open, initialIncludeRedactedMedia]);

  const brief = useMemo(() => {
    if (!open || !card) return null;
    return buildAudienceExportBrief({
      card,
      locale,
      workspaceId,
      focusedEntity,
      activeFilters,
      includeRedactedMedia,
      extraMediaItems,
    });
  }, [open, card, locale, workspaceId, focusedEntity, activeFilters, includeRedactedMedia, extraMediaItems]);

  const handleCopy = async () => {
    if (!brief) return;
    try {
      await navigator.clipboard?.writeText(brief.markdown);
      setCopiedNotice(isEn ? 'Sanitized brief copied.' : '已复制受众脱敏摘要。');
      onExported?.({
        action: 'copy',
        filename: brief.filename,
        includeRedactedMedia: brief.policy.includeRedactedMedia,
      });
    } catch {
      setCopiedNotice(isEn ? 'Clipboard unavailable; use Download .md.' : '剪贴板不可用，请点击下载 .md。');
    }
  };

  const handleDownload = () => {
    if (!brief || typeof document === 'undefined' || typeof URL === 'undefined') return;
    const blob = new Blob([brief.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = brief.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setCopiedNotice(isEn ? `Downloaded ${brief.filename}.` : `已导出 ${brief.filename}。`);
      onExported?.({
        action: 'download',
        filename: brief.filename,
        includeRedactedMedia: brief.policy.includeRedactedMedia,
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-redaction-dialog nodrag nopan nowheel"
      aria-labelledby={titleId}
      aria-describedby={descId}
      data-audience-export-dialog=""
      data-audience-export-open={open ? 'true' : 'false'}
      data-include-redacted-media={brief ? String(brief.policy.includeRedactedMedia) : String(includeRedactedMedia)}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClose={(event) => {
        const dialog = event.currentTarget;
        dialog.returnValue = '';
        if (open) onClose();
      }}
    >
      {open && brief ? (
        <>
          <header className="wb-redaction-head">
            <div className="wb-redaction-title-group">
              <h1 id={titleId} className="wb-redaction-title">
                {isEn ? 'Export Sanitized Audience Brief' : '导出受众脱敏摘要'}
              </h1>
              <span
                className="wb-redaction-origin-badge"
                data-audience-export-policy-summary=""
                data-excluded-raw-count={brief.excludedRawMedia.length}
                data-included-redacted-count={brief.includedRedactedMedia.length}
              >
                {isEn
                  ? `Raw 2D media excluded (${brief.excludedRawMedia.length}) · Redacted media included: ${brief.includedRedactedMedia.length}`
                  : `已排除原始媒体 ${brief.excludedRawMedia.length} 项 · 含已脱敏附图 ${brief.includedRedactedMedia.length} 项`}
              </span>
            </div>
            <p id={descId} className="wb-redaction-sub">
              {isEn
                ? 'Exports a local-only sanitized Markdown brief. Raw unredacted 2D media stays local-only and is never exported.'
                : '生成纯本地脱敏受众摘要（Markdown）。原始未脱敏二维媒体始终仅留在本机，绝不纳入对外导出物。'}
            </p>
          </header>

          <section className="wb-redaction-section">
            <AudienceExportMediaOptIn
              locale={locale}
              includeRedactedMedia={brief.policy.includeRedactedMedia}
              onChange={(checked) => setIncludeRedactedMedia(checked)}
            />
          </section>

          <section className="wb-redaction-section">
            <div className="wb-redaction-section-label">
              {isEn ? 'Sanitized export preview' : '导出内容预览'}
              <span className="wb-redaction-attachments-badge">{brief.filename}</span>
            </div>
            <pre
              className="wb-redaction-payload-pre"
              data-audience-export-preview=""
            >
              {brief.markdown}
            </pre>
            {copiedNotice ? (
              <p className="wb-redaction-sub" role="status">{copiedNotice}</p>
            ) : null}
          </section>

          <form method="dialog" className="wb-redaction-actions">
            <button
              ref={closeBtnRef}
              type="submit"
              value="cancel"
              autoFocus
              className="wb-toolbar-btn"
              data-audience-export-close=""
            >
              {isEn ? 'Close' : '关闭'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-audience-export-copy=""
              onClick={() => { void handleCopy(); }}
            >
              {isEn ? 'Copy Markdown' : '复制摘要'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-audience-export-download=""
              onClick={handleDownload}
            >
              {isEn ? 'Download .md' : '下载 .md'}
            </button>
          </form>
        </>
      ) : null}
    </dialog>
  );
}
