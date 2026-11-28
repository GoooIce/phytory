// Ticket 06: the print-only A4 container and its print action.
//
// `renderSheetHtml` turns the saved `local draft` into one `.sheet-page` per
// package; this component mounts that HTML inside `.wb-package-sheet`, which is
// hidden on screen and shown by the print stylesheet (one A4 page per package).
// The button only prints what was already saved and validated: the browser
// record is a draft, and the printed sheet is still
// `screening decision, not experimental validation` — greenhouse authorization
// is the printed A4 plus the greenhouse receipt plus the lab-notebook
// signature.

import { useMemo } from 'react';
import { renderSheetHtml, type SheetPackage } from '../../lib/package/sheet-html.ts';

export interface PackageSheetProps {
  /** The saved drafts to print, one page each (normally exactly one). */
  packages: SheetPackage[];
  /** Only a current, validated draft may be printed. */
  canPrint: boolean;
  /** The `generated_at` printed on the sheet; a fixed value keeps it hashable. */
  generatedAt: string;
  /** True when a current draft exists but a member detail is missing. */
  pending?: boolean;
}

export function PackageSheet({ packages, canPrint, generatedAt, pending = false }: PackageSheetProps) {
  const html = useMemo(
    () => renderSheetHtml(packages, { generatedAt }),
    [packages, generatedAt],
  );
  return (
    <div className="wb-package-sheet-wrap" data-package-sheet-wrap="" data-package-sheet-count={packages.length}>
      <div className="wb-package-sheet-actions">
        <button
          type="button"
          className="wb-toolbar-btn wb-package-sheet-print"
          data-package-sheet-print=""
          disabled={!canPrint}
          onClick={() => window.print()}
        >
          打印浏览器本地草稿 A4
        </button>
        <span className="wb-package-sheet-note" data-package-sheet-note={canPrint ? 'ready' : 'blocked'}>
          {canPrint
            ? '打印浏览器草稿；没有 pipeline 回执。screening decision, not experimental validation；不构成温室授权 not greenhouse authorization'
            : pending
              ? '包表：记录里的基因详情没有取到（not_recorded），不能打印'
              : '先保存一份完整的本地草稿 save local draft，才能打印 A4 包表'}
        </span>
      </div>
      {packages.length === 0 ? null : (
        <section
          className="wb-package-sheet"
          data-package-sheet=""
          data-package-sheet-pages={packages.length}
          // The HTML is built by `renderSheetHtml`, which escapes every value;
          // no agent-authored markup reaches this container.
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  );
}
