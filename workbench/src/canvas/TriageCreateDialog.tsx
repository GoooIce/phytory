import { useEffect, useId, useRef, useState } from 'react';
import {
  TRIAGE_CATEGORIES,
  type TriageCategory,
} from '../../../packages/workbench-protocols/src/phytory-triage-contract.mjs';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { getTriageAndPromotionCopy } from '../lib/canvas-specialty-i18n.ts';
import { intakeTriageApi } from '../lib/phytory-triage-client.ts';
import { ensureWorkspacePhytoryInitialized } from '../lib/phytory-init-gate.ts';
import { buildTriageIntakeThoughtDraft } from '../lib/phytory-triage-flow.ts';
import { workItemNodeId } from '../lib/phytory-projection.ts';
import { spawnPrefilledWorkItemThoughtDraftOnStore } from '../lib/phytory-writeback.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';

export function TriageCreateDialog() {
  const locale = useWorkbench((s) => s.locale);
  const copy = getTriageAndPromotionCopy(locale).create;
  const open = useWorkbench((s) => s.triageCreatePromptOpen);
  const canvasBlocked = useWorkbench((s) => !canWriteGraph(s, 'graph-edit').ok);
  const effectiveOpen = open && !canvasBlocked;
  const closeTriageCreatePrompt = useWorkbench((s) => s.closeTriageCreatePrompt);
  const phytoryWorkspaceId = useWorkbench((s) => s.phytoryWorkspaceId);
  const select = useWorkbench((s) => s.select);
  const focusNode = useWorkbench((s) => s.focusNode);
  const notify = useWorkbench((s) => s.notify);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState<'' | TriageCategory>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (effectiveOpen) {
      setTitle('');
      setBody('');
      setCategory('');
      setError(null);
      setBusy(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [effectiveOpen]);

  const submitIntake = async (launchInteractiveSkill: boolean) => {
    const live = useWorkbench.getState();
    if (canvasBlocked || !canWriteGraph(live, 'graph-edit').ok) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError(copy.errEmptyTitle);
      return;
    }
    if (!phytoryWorkspaceId) {
      setError(copy.errNoWorkspace);
      return;
    }
    const capturedProjectId = live.projectId;
    const capturedEpoch = live.bindingEpoch;
    setBusy(true);
    setError(null);
    try {
      const initGate = await ensureWorkspacePhytoryInitialized({
        workspaceId: phytoryWorkspaceId,
        action: 'triage',
      });
      if (!initGate.ok) {
        if (initGate.status === 'error' && initGate.error) {
          setError(initGate.error);
        }
        return;
      }
      const res = await intakeTriageApi(phytoryWorkspaceId, {
        title: cleanTitle,
        body: body.trim(),
        ...(category && TRIAGE_CATEGORIES.includes(category) ? { category } : {}),
        state: 'needs-triage',
        runAnalysis: launchInteractiveSkill,
      });
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      closeTriageCreatePrompt();
      const targetNodeId = workItemNodeId(res.item.id);

      if (launchInteractiveSkill) {
        const draft = buildTriageIntakeThoughtDraft({
          triageItemId: res.item.id,
          triageTitle: res.item.title,
          triagePath: res.item.relativePath,
        });
        const spawnedId = spawnPrefilledWorkItemThoughtDraftOnStore(useWorkbench.getState(), {
          idPrefix: 'thought-triage-intake',
          sourceNodeId: targetNodeId,
          requireSourceNode: false,
          fallbackPosition: { x: 560, y: 120 },
          question: draft.question,
          summary: draft.summary,
          topic: '/triage',
          branchContext: draft.branchContext,
          draftSkill: 'triage',
          edgeRole: 'provenance',
          edgeIdPrefix: 'prov-triage-intake',
          workspaceId: phytoryWorkspaceId,
          expect: { projectId: capturedProjectId, bindingEpoch: capturedEpoch },
        });
        if (spawnedId) {
          notify('success', copy.notifyInteractive(res.item.id));
        }
      } else {
        select(targetNodeId);
        focusNode(targetNodeId);
        notify('success', copy.notifyManual(res.item.id, res.item.relativePath));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-triage-create-dialog"
      aria-labelledby={titleId}
      data-triage-create-dialog=""
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) closeTriageCreatePrompt();
      }}
    >
      {effectiveOpen ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">{copy.title}</h1>
          <p className="wb-work-init-note">
            {copy.noteBeforeCode}<code>.phytory/work/triage/</code>{copy.noteAfterCode}
          </p>

          <label className="wb-work-init-field">
            <span>{copy.titleLabel}</span>
            <input
              type="text"
              value={title}
              data-triage-create-title=""
              disabled={busy}
              placeholder={copy.titlePlaceholder}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          <label className="wb-work-init-field">
            <span>{copy.bodyLabel}</span>
            <textarea
              rows={4}
              value={body}
              data-triage-create-body=""
              disabled={busy}
              placeholder={copy.bodyPlaceholder}
              onChange={(event) => setBody(event.target.value)}
            />
          </label>

          <label className="wb-work-init-field">
            <span>{copy.categoryLabel}</span>
            <select
              value={category}
              data-triage-create-category=""
              disabled={busy}
              onChange={(event) => setCategory(event.target.value as '' | TriageCategory)}
            >
              {copy.categoryOptions.map((opt) => (
                <option key={opt.value || 'auto'} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>

          {error ? <p className="wb-work-init-error" role="alert" data-triage-create-error="">{error}</p> : null}

          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-triage-create-cancel=""
              onClick={closeTriageCreatePrompt}
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-triage-create-interactive=""
              onClick={() => { void submitIntake(true); }}
            >
              {busy ? copy.creating : copy.createInteractive}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy}
              data-triage-create-manual=""
              onClick={() => { void submitIntake(false); }}
            >
              {busy ? copy.creating : copy.createManual}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
