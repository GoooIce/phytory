import { useEffect, useId, useRef, useState } from 'react';
import {
  DEFAULT_AUDIENCE_EXPORT_OPTIONS,
  type LocalRedactionGateResult,
} from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { isImeComposing } from '../lib/a11y.ts';

export interface LocalRedactionGatePreviewProps {
  open: boolean;
  scope: 'session' | 'canvas';
  locale: WorkbenchLocale;
  evaluation: LocalRedactionGateResult | null;
  extraTerms: readonly string[];
  triggeredByQuickTask?: boolean;
  quickTaskTitle?: string | null;
  busy?: boolean;
  onAddExtraTerm: (term: string) => void;
  onRemoveExtraTerm: (term: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Shared single-step human confirmation preview for the Local Redaction Gate (ADR-0022).
 * Uses a native modal `<dialog>` (`showModal()`) so focus containment, inert backdrop,
 * and Escape dismissal are handled by the browser without custom focus traps.
 */
export function LocalRedactionGatePreview({
  open,
  scope,
  locale,
  evaluation,
  extraTerms,
  triggeredByQuickTask = false,
  quickTaskTitle = null,
  busy = false,
  onAddExtraTerm,
  onRemoveExtraTerm,
  onCancel,
  onConfirm,
}: LocalRedactionGatePreviewProps) {
  const isEn = locale === 'en';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const closingViaConfirmRef = useRef(false);
  const [termDraft, setTermDraft] = useState('');
  const titleId = useId();
  const descId = useId();
  const extraInputId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      closingViaConfirmRef.current = false;
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
      cancelBtnRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [open]);

  const handleAddTerm = () => {
    const cleaned = termDraft.trim();
    if (!cleaned) return;
    onAddExtraTerm(cleaned);
    setTermDraft('');
  };

  const handleConfirmClick = () => {
    if (busy) return;
    closingViaConfirmRef.current = true;
    onConfirm();
  };

  const blockedAttachments = evaluation?.blockedAttachments ?? [];
  const matches = evaluation?.matches ?? [];

  return (
    <dialog
      ref={dialogRef}
      className="wb-redaction-dialog nodrag nopan nowheel"
      aria-labelledby={titleId}
      aria-describedby={descId}
      data-redaction-gate-dialog={scope}
      data-redaction-gate-open={open ? 'true' : 'false'}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onCancel();
      }}
      onClose={(event) => {
        const dialog = event.currentTarget;
        const choice = dialog.returnValue;
        dialog.returnValue = '';
        if (closingViaConfirmRef.current) {
          closingViaConfirmRef.current = false;
          return;
        }
        if ((choice === 'cancel' || choice === '') && open && !busy) {
          onCancel();
        }
      }}
    >
      {open && evaluation ? (
        <>
          <header className="wb-redaction-head">
            <div className="wb-redaction-title-group">
              <h1 id={titleId} className="wb-redaction-title">
                {isEn ? 'Local Redaction Gate · Confirm Before Sending' : '本地前置脱敏门禁 · 发送前确认'}
              </h1>
              <span
                className={`wb-redaction-origin-badge${triggeredByQuickTask ? ' is-quick-task' : ''}`}
                data-redaction-trigger={triggeredByQuickTask ? 'quick-task' : 'manual'}
              >
                {triggeredByQuickTask
                  ? (isEn
                    ? `Armed by Domain Quick Task${quickTaskTitle ? `: ${quickTaskTitle}` : ''}`
                    : `由领域快捷任务自动启用${quickTaskTitle ? `：${quickTaskTitle}` : ''}`)
                  : (isEn ? 'Manual pre-send redaction' : '手动开启前置脱敏')}
              </span>
            </div>
            <p id={descId} className="wb-redaction-sub">
              {isEn
                ? 'Deterministic local scan only (zero cloud calls before confirmation). Only the confirmed redacted payload below will be sent to Dynamic Skill Mounting and the model.'
                : '纯本地确定性规则扫描（确认前零网络、零模型与零技能路由调用）。确认后仅将下方已脱敏文本发往技能动态挂载与外部模型。'}
            </p>
          </header>

          <section className="wb-redaction-section" aria-label={isEn ? 'Masked items summary' : '已掩码项统计'}>
            <div className="wb-redaction-section-label">
              {isEn ? 'Masked items by category' : '已掩码项汇总'}
              <span className="wb-redaction-count-total" data-redaction-total-count={evaluation.redactedCount}>
                {isEn ? `${evaluation.redactedCount} masked` : `共 ${evaluation.redactedCount} 处`}
              </span>
            </div>
            <div className="wb-redaction-chip-row" data-redaction-matches="">
              {matches.length > 0 ? matches.map((entry) => (
                <span
                  key={entry.category}
                  className="wb-redaction-cat-chip"
                  data-redaction-category={entry.category}
                  data-redaction-category-count={entry.count}
                >
                  <span>{isEn ? entry.labelEn : entry.labelZh}</span>
                  <span className="wb-redaction-cat-num">×{entry.count}</span>
                </span>
              )) : (
                <span className="wb-redaction-empty-note" data-redaction-no-matches="">
                  {isEn
                    ? 'No preset sensitive patterns matched. Review the outgoing payload below or add custom terms.'
                    : '未命中预设敏感规则；请核对下方待发送载荷，或补充自定义屏蔽词。'}
                </span>
              )}
            </div>
          </section>

          {blockedAttachments.length > 0 ? (
            <section
              className="wb-redaction-blocked-box"
              data-redaction-blocked-media=""
              aria-label={isEn ? 'Blocked local-only raw media' : '已阻断的本机原始媒体'}
            >
              <div className="wb-redaction-blocked-head">
                <strong>
                  {isEn
                    ? `Blocked raw media / binaries (${blockedAttachments.length})`
                    : `已阻断原始媒体 / 二进制文件（${blockedAttachments.length} 项）`}
                </strong>
                <span className="wb-redaction-blocked-policy">
                  {isEn ? 'Local display only · never sent (0 attachments)' : '仅本机展示、绝不入模（0 项附件入模）'}
                </span>
              </div>
              <ul className="wb-redaction-blocked-list">
                {blockedAttachments.map((item) => (
                  <li
                    key={`${item.source}:${item.nodeId ?? ''}:${item.path}`}
                    className="wb-redaction-blocked-item"
                    data-redaction-blocked-item={item.path}
                  >
                    <code className="wb-redaction-blocked-path">{item.path}</code>
                    <span className="wb-redaction-blocked-meta">
                      {item.source === 'wired-source'
                        ? (isEn ? 'Wired Reference Source' : '连线引用资料')
                        : (isEn ? 'Inline @ mention' : '内联 @ 引用')}
                      {' · '}
                      <code>{item.placeholder}</code>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="wb-redaction-section" data-redaction-extra-terms="">
            <label htmlFor={extraInputId} className="wb-redaction-section-label">
              {isEn ? 'Add custom terms to mask' : '追加自定义屏蔽词'}
            </label>
            <div className="wb-redaction-extra-row">
              <input
                id={extraInputId}
                type="text"
                className="wb-redaction-extra-input"
                data-redaction-extra-input=""
                disabled={busy}
                value={termDraft}
                placeholder={isEn ? 'Enter a name, code, or phrase to mask locally…' : '输入需额外屏蔽的姓名、代号或机构短语…'}
                onChange={(event) => setTermDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    if (isImeComposing(event)) return;
                    handleAddTerm();
                  }
                }}
              />
              <button
                type="button"
                className="wb-toolbar-btn"
                data-redaction-extra-add=""
                disabled={busy || !termDraft.trim()}
                onClick={handleAddTerm}
              >
                {isEn ? 'Mask term' : '追加屏蔽'}
              </button>
            </div>
            {extraTerms.length > 0 ? (
              <div className="wb-redaction-chip-row">
                {extraTerms.map((term) => (
                  <span
                    key={term}
                    className="wb-redaction-term-chip"
                    data-redaction-extra-term={term}
                  >
                    <span>{term}</span>
                    <button
                      type="button"
                      className="wb-redaction-term-remove"
                      data-redaction-remove-term={term}
                      aria-label={isEn ? `Remove custom term ${term}` : `移除自定义屏蔽词 ${term}`}
                      disabled={busy}
                      onClick={() => onRemoveExtraTerm(term)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </section>

          <section className="wb-redaction-section">
            <div className="wb-redaction-section-label">
              {isEn ? 'Exact outgoing redacted payload' : '待发送脱敏载荷（精确预览）'}
              <span className="wb-redaction-attachments-badge" data-redaction-attachments-badge="">
                {isEn ? 'Raw attachments blocked (0 sent)' : '原始附件已拦截（0 项入模）'}
              </span>
            </div>
            <pre
              className="wb-redaction-payload-pre"
              data-redaction-payload-preview=""
            >
              {evaluation.redactedText}
            </pre>
          </section>

          <form method="dialog" className="wb-redaction-actions">
            <button
              ref={cancelBtnRef}
              type="submit"
              value="cancel"
              autoFocus
              className="wb-toolbar-btn"
              disabled={busy}
              data-redaction-cancel=""
            >
              {isEn ? 'Cancel & edit' : '取消并返回编辑'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy || !evaluation.redactedText.trim()}
              data-redaction-confirm=""
              onClick={handleConfirmClick}
            >
              {busy
                ? (isEn ? 'Sending…' : '正在发送…')
                : (isEn ? 'Confirm redacted payload & send' : '确认脱敏载荷并发送')}
            </button>
          </form>
        </>
      ) : null}
    </dialog>
  );
}

export interface AudienceExportMediaOptInProps {
  locale: WorkbenchLocale;
  includeRedactedMedia?: boolean;
  disabled?: boolean;
  onChange: (includeRedactedMedia: boolean) => void;
}

/**
 * Reusable opt-in control for audience export surfaces (ADR-0022 §4).
 * Defaults to `includeRedactedMedia: false`; raw unredacted 2D media is never exported.
 */
export function AudienceExportMediaOptIn({
  locale,
  includeRedactedMedia = DEFAULT_AUDIENCE_EXPORT_OPTIONS.includeRedactedMedia,
  disabled = false,
  onChange,
}: AudienceExportMediaOptInProps) {
  const isEn = locale === 'en';
  const checkboxId = useId();
  const hintId = useId();

  return (
    <div className="wb-audience-export-media-optin" data-audience-export-redacted-media="">
      <div className="wb-audience-export-media-row">
        <input
          id={checkboxId}
          type="checkbox"
          className="wb-audience-export-media-checkbox"
          data-audience-export-media-checkbox=""
          checked={includeRedactedMedia}
          disabled={disabled}
          aria-describedby={hintId}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <label htmlFor={checkboxId} className="wb-audience-export-media-label">
          {isEn
            ? 'Include explicitly redacted 2D media in audience export (off by default)'
            : '对外受众导出时显式包含已脱敏二维原图（默认关闭）'}
        </label>
      </div>
      <p id={hintId} className="wb-audience-export-media-hint">
        {isEn
          ? 'Raw unredacted 2D media stays local-only and is never included in exports.'
          : '原始未脱敏二维媒体始终仅保留在本机，绝不纳入对外导出物。'}
      </p>
    </div>
  );
}

export interface LocalRedactionGateToggleProps {
  scope: 'session' | 'draft';
  nodeId?: string;
  locale: WorkbenchLocale;
  enabled: boolean;
  autoArmed: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

/**
 * Shared Local Redaction Gate composer toggle button reused by both
 * `SessionChatPane` and `ResearchCanvasDraftInput` (ADR-0022).
 */
export function LocalRedactionGateToggle({
  scope,
  nodeId,
  locale,
  enabled,
  autoArmed,
  disabled = false,
  onToggle,
}: LocalRedactionGateToggleProps) {
  const isEn = locale === 'en';
  const scopeAttr = scope === 'session'
    ? { 'data-session-redaction-toggle': '' }
    : { 'data-draft-redaction-toggle': nodeId ?? '' };

  return (
    <button
      type="button"
      className={`wb-redaction-toggle${enabled ? ' is-active' : ''}${autoArmed ? ' is-auto-armed' : ''}`}
      {...scopeAttr}
      data-redaction-auto-armed={autoArmed ? 'true' : 'false'}
      aria-pressed={enabled}
      disabled={disabled}
      title={autoArmed
        ? (isEn
          ? 'Local Redaction Gate is required by the selected quick task'
          : '当前领域快捷任务要求启用本地前置脱敏门禁')
        : (isEn
          ? 'Toggle Local Redaction Gate before sending to model'
          : '开启/关闭本地前置脱敏门禁（发送前本地确定性脱敏并预览确认）')}
      onClick={() => {
        if (autoArmed) return;
        onToggle();
      }}
    >
      <span className="wb-redaction-toggle-dot" aria-hidden="true" />
      <span>{isEn ? 'Pre-redaction' : '前置脱敏'}</span>
    </button>
  );
}
