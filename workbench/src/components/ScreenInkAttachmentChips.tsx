import type { PendingScreenInkSnapshot } from '../lib/screen-ink-store.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';

export interface ScreenInkAttachmentChipsProps {
  readonly snapshots: readonly PendingScreenInkSnapshot[];
  readonly locale: WorkbenchLocale;
  readonly disabled?: boolean;
  readonly error?: string | null;
  readonly onRemove: (snapshotId: string) => void;
  readonly onDismissError?: () => void;
}

/**
 * Removable Screen Ink composite snapshot preview chips rendered as Citation Items
 * inside both Session Mode (`SessionChatPane`) and Canvas Mode (`ResearchCanvasDraftInput`).
 */
export function ScreenInkAttachmentChips({
  snapshots,
  locale,
  disabled = false,
  error = null,
  onRemove,
  onDismissError,
}: ScreenInkAttachmentChipsProps) {
  const isEn = locale === 'en';
  if (snapshots.length === 0 && !error) return null;

  return (
    <div className="wb-screen-ink-attachments" data-screen-ink-attachments="">
      {error ? (
        <div className="wb-screen-ink-error" role="alert" data-screen-ink-attachment-error="">
          <span>{error}</span>
          {onDismissError ? (
            <button
              type="button"
              className="wb-screen-ink-chip-remove"
              aria-label={isEn ? 'Dismiss Screen Ink error' : '关闭屏幕标注提示'}
              onClick={onDismissError}
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}

      {snapshots.length > 0 ? (
        <div
          className="wb-screen-ink-chip-list"
          role="list"
          aria-label={isEn ? 'Attached Screen Ink snapshots' : '已附着的屏幕圈图快照'}
        >
          {snapshots.map((snap) => {
            const previewSrc = `data:${snap.mediaType};base64,${snap.dataBase64}`;
            const appSuffix = snap.apps.length > 0 ? ` · ${snap.apps[0]}` : '';
            const strokeSuffix = snap.strokeCount > 0
              ? (isEn ? ` · ${snap.strokeCount} strokes` : ` · ${snap.strokeCount} 笔`)
              : '';
            const label = isEn
              ? `Screen Ink snapshot${appSuffix}${strokeSuffix}`
              : `屏幕圈图快照${appSuffix}${strokeSuffix}`;
            return (
              <span
                key={snap.snapshotId}
                className="wb-screen-ink-chip"
                role="listitem"
                data-screen-ink-attachment-chip={snap.snapshotId}
              >
                <img
                  className="wb-screen-ink-chip-thumb"
                  src={previewSrc}
                  alt={label}
                  width={32}
                  height={22}
                />
                <span className="wb-screen-ink-chip-label" title={label}>
                  {label}
                </span>
                {!disabled ? (
                  <button
                    type="button"
                    className="wb-screen-ink-chip-remove"
                    data-remove-screen-ink-attachment={snap.snapshotId}
                    aria-label={isEn ? `Remove ${label}` : `移除 ${label}`}
                    title={isEn ? `Remove ${label}` : `移除 ${label}`}
                    onClick={() => onRemove(snap.snapshotId)}
                  >
                    ×
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
