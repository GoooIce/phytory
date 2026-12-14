import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  FocusedEntityRef,
  ReportFilterValue,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { buildAudienceExportBrief } from '../session/audience-export.ts';

export interface AudienceExportDialogProps {
  open: boolean;
  card: ReportStageCard | null;
  locale: WorkbenchLocale;
  workspaceId?: string | null;
  focusedEntity?: FocusedEntityRef | null;
  activeFilters?: Record<string, ReportFilterValue>;
  onClose: () => void;
  onExported?: (result: { action: 'copy' | 'download'; filename: string }) => void;
}

/**
 * Production audience-facing brief export dialog wired into ReportFocusedView &
 * Presentation Mode.
 *
 * Uses native modal `<dialog>` (`showModal()`) without pre-export redaction toggles
 * or local redaction rule scanning (ADR-0034 §2).
 */
export function AudienceExportDialog({
  open,
  card,
  locale,
  workspaceId = null,
  focusedEntity = null,
  activeFilters,
  onClose,
  onExported,
}: AudienceExportDialogProps) {
  const isEn = locale === 'en';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descId = useId();

  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setCopiedNotice(null);
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
      closeBtnRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [open]);

  const brief = useMemo(() => {
    if (!open || !card) return null;
    return buildAudienceExportBrief({
      card,
      locale,
      workspaceId,
      focusedEntity,
      activeFilters,
    });
  }, [open, card, locale, workspaceId, focusedEntity, activeFilters]);

  const handleCopy = async () => {
    if (!brief) return;
    try {
      await navigator.clipboard?.writeText(brief.markdown);
      setCopiedNotice(isEn ? 'Audience brief copied.' : '已复制受众摘要。');
      onExported?.({
        action: 'copy',
        filename: brief.filename,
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
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-audience-export-dialog nodrag nopan nowheel"
      aria-labelledby={titleId}
      aria-describedby={descId}
      data-audience-export-dialog=""
      data-audience-export-open={open ? 'true' : 'false'}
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
          <header className="wb-audience-export-head">
            <div className="wb-audience-export-title-group">
              <h1 id={titleId} className="wb-audience-export-title">
                {isEn ? 'Export Audience Brief' : '导出受众摘要'}
              </h1>
            </div>
            <p id={descId} className="wb-audience-export-sub">
              {isEn
                ? 'Exports a Markdown summary brief of the current report view.'
                : '生成当前报表视角的受众摘要（Markdown）。'}
            </p>
          </header>

          <section className="wb-audience-export-section">
            <div className="wb-audience-export-section-label">
              {isEn ? 'Export preview' : '导出内容预览'}
              <span className="wb-audience-export-file-badge">{brief.filename}</span>
            </div>
            <pre
              className="wb-audience-export-payload-pre"
              data-audience-export-preview=""
            >
              {brief.markdown}
            </pre>
            {copiedNotice ? (
              <p className="wb-audience-export-sub" role="status">{copiedNotice}</p>
            ) : null}
          </section>

          <form method="dialog" className="wb-audience-export-actions">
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
