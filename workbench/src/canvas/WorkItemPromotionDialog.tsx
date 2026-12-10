import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildPromotionDraftFromNode,
  type PromotionTargetKind,
} from '../lib/phytory-writeback.ts';
import { getTriageAndPromotionCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';

export function WorkItemPromotionDialog() {
  const locale = useWorkbench((state) => state.locale);
  const copy = getTriageAndPromotionCopy(locale).promotion;
  const prompt = useWorkbench((state) => state.promotionPrompt);
  const nodes = useWorkbench((state) => state.nodes);
  const snapshot = useWorkbench((state) => state.phytorySnapshot);
  const canvasBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const closePromotionPrompt = useWorkbench((state) => state.closePromotionPrompt);
  const promoteThoughtNode = useWorkbench((state) => state.promoteThoughtNode);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [targetKind, setTargetKind] = useState<PromotionTargetKind>('triage');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [effortSlug, setEffortSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sourceNode = useMemo(
    () => (prompt ? nodes.find((node) => node.id === prompt.sourceNodeId) ?? null : null),
    [nodes, prompt],
  );
  const effectiveOpen = Boolean(prompt && sourceNode && !canvasBlocked && !sourceNode.data.archived);
  const efforts = useMemo(
    () => (snapshot?.workItems ?? []).filter((item) => item.kind === 'effort'),
    [snapshot?.workItems],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (effectiveOpen && sourceNode) {
      const draft = buildPromotionDraftFromNode(sourceNode);
      setTargetKind('triage');
      setTitle(draft.title);
      setBody(draft.body);
      setEffortSlug(efforts[0]?.slug ?? '');
      setError(null);
      setBusy(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [effectiveOpen, sourceNode, efforts]);

  const needsEffort = targetKind === 'decision' || targetKind === 'fog';
  const selectedEffort = efforts.find((item) => item.slug === effortSlug) ?? efforts[0] ?? null;

  const handleSubmit = async () => {
    const live = useWorkbench.getState();
    const liveSource = prompt ? live.nodes.find((node) => node.id === prompt.sourceNodeId) ?? null : null;
    if (!effectiveOpen || !prompt || !sourceNode || live.readOnly || live.presentation || live.switchingProject || liveSource?.data.archived) return;
    if (!title.trim()) {
      setError(copy.errEmptyTitle);
      return;
    }
    if (needsEffort && !selectedEffort) {
      setError(copy.errNoEffort);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await promoteThoughtNode({
      sourceNodeId: prompt.sourceNodeId,
      targetKind,
      title: title.trim(),
      body,
      ...(needsEffort && selectedEffort
        ? { targetEffortSlug: selectedEffort.slug, targetEffortId: selectedEffort.id }
        : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? copy.errFailed);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-promote-dialog"
      aria-labelledby={titleId}
      data-work-promotion-dialog=""
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) closePromotionPrompt();
      }}
    >
      {effectiveOpen ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">{copy.title}</h1>
          <p className="wb-work-init-note">
            {copy.noteBeforeCode}<code>.phytory/</code>{copy.noteAfterCode}
          </p>

          <div className="wb-promote-kinds" role="radiogroup" aria-label={copy.targetGroupAria}>
            {copy.targets.map((opt) => (
              <label
                key={opt.kind}
                className={`wb-promote-kind-option${targetKind === opt.kind ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  name="promote-kind"
                  value={opt.kind}
                  checked={targetKind === opt.kind}
                  data-promote-kind={opt.kind}
                  disabled={busy}
                  onChange={() => {
                    setTargetKind(opt.kind);
                    setError(null);
                  }}
                />
                <span>
                  <strong>{opt.label}</strong>
                  <small>{opt.desc}</small>
                </span>
              </label>
            ))}
          </div>

          {needsEffort ? (
            <label className="wb-work-init-field">
              <span>{copy.effortLabel}</span>
              <select
                value={selectedEffort?.slug ?? ''}
                data-promote-effort-select=""
                disabled={busy || efforts.length === 0}
                onChange={(event) => setEffortSlug(event.target.value)}
              >
                {efforts.length === 0 ? (
                  <option value="">{copy.noEffortsOption}</option>
                ) : (
                  efforts.map((effort) => (
                    <option key={effort.id} value={effort.slug}>
                      {copy.effortOption(effort.title, effort.slug)}
                    </option>
                  ))
                )}
              </select>
            </label>
          ) : null}

          <label className="wb-work-init-field">
            <span>{copy.titleFieldLabel}</span>
            <input
              type="text"
              value={title}
              data-promote-title=""
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          {targetKind !== 'fog' ? (
            <label className="wb-work-init-field">
              <span>{copy.bodyFieldLabel}</span>
              <textarea
                rows={4}
                value={body}
                data-promote-body=""
                disabled={busy}
                onChange={(event) => setBody(event.target.value)}
              />
            </label>
          ) : null}

          {error ? <p className="wb-work-init-error" role="alert" data-promote-error="">{error}</p> : null}

          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-promote-cancel=""
              onClick={closePromotionPrompt}
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy || (needsEffort && !selectedEffort)}
              data-promote-submit=""
              onClick={() => { void handleSubmit(); }}
            >
              {busy ? copy.submitting : copy.submit}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
