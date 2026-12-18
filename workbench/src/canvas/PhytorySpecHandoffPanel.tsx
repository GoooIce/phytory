/**
 * Inline `/to-spec` handoff panel for Wayfinder Exploration Map Fresh handoff
 * (`WayfinderToSpecInlinePanel`, Spec #33, Ticket #40):
 *   - Default hard-block when open decision tickets remain (lists every open ticket)
 *   - Unlocks only after explicit user confirmation ("仅就已定子集产出局部规格")
 *   - Losslessly reads full resolved decision bodies + research reports + prototype excerpts
 *   - Keeps source Exploration Map open and adds "已交接规格" pointer chip
 */
import { useState } from 'react';
import type { PhytoryRegionFrameMeta } from '../lib/model.ts';
import { phytoryRegionFrameId } from '../lib/phytory-projection.ts';
import {
  OpenDecisionsBlockError,
  createDraftSpecApi,
  inspectEffortForSpecApi,
  type OpenDecisionSummary,
  type PreparedEffortSpecPayload,
} from '../lib/phytory-spec-tickets-client.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { getSpecWorkflowCopy } from '../lib/canvas-specialty-i18n.ts';
import { ensureWorkspacePhytoryInitialized } from '../lib/phytory-init-gate.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';

export function WayfinderToSpecInlinePanel({
  region,
  readOnly: readOnlyProp,
  onClose,
}: {
  region: PhytoryRegionFrameMeta;
  readOnly?: boolean;
  onClose: () => void;
}) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getSpecWorkflowCopy(locale).handoff;
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const regionArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === region.regionId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || regionArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const addProvenanceEdge = useWorkbench((state) => state.addProvenanceEdge);
  const focusNode = useWorkbench((state) => state.focusNode);
  const notify = useWorkbench((state) => state.notify);

  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [blockedInfo, setBlockedInfo] = useState<{
    message: string;
    openTickets: OpenDecisionSummary[];
    fogItems: Array<{ id: string; text: string }>;
    resolvedCount: number;
  } | null>(null);
  const [partialConfirmed, setPartialConfirmed] = useState(false);
  const [prepared, setPrepared] = useState<PreparedEffortSpecPayload | null>(null);
  const [specTitle, setSpecTitle] = useState(() => copy.defaultSpecTitle(region.title));
  const [prototypeNote, setPrototypeNote] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);

  const effortRef = region.workItemId || region.slug;

  if (readOnly) return null;

  const runInspect = async (allowPartial: boolean) => {
    if (readOnly) return;
    if (!phytoryWorkspaceId) {
      setErrorText(copy.errBindWorkspace);
      return;
    }
    setChecking(true);
    setErrorText(null);
    try {
      const initGate = await ensureWorkspacePhytoryInitialized({
        workspaceId: phytoryWorkspaceId,
        action: 'to-spec',
      });
      if (!initGate.ok) {
        if (initGate.status === 'error' && initGate.error) {
          setErrorText(initGate.error);
        }
        return;
      }
      const payload = await inspectEffortForSpecApi(phytoryWorkspaceId, {
        effortIdOrSlug: effortRef,
        allowPartial,
        ...(prototypeNote.trim()
          ? { prototypeExcerpts: [{ title: copy.protoExcerptTitle, summary: prototypeNote.trim() }] }
          : {}),
      });
      setBlockedInfo(null);
      setPrepared(payload);
      setSpecTitle(payload.suggestedTitle);
    } catch (error) {
      if (error instanceof OpenDecisionsBlockError) {
        setPrepared(null);
        setBlockedInfo({
          message: error.message,
          openTickets: error.openTickets,
          fogItems: error.fogItems,
          resolvedCount: error.resolvedCount,
        });
      } else {
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setChecking(false);
    }
  };

  const handleCreateDraftSpec = async () => {
    if (readOnly || !phytoryWorkspaceId || submitting) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setSubmitting(true);
    setErrorText(null);
    try {
      const initGate = await ensureWorkspacePhytoryInitialized({
        workspaceId: phytoryWorkspaceId,
        action: 'to-spec',
      });
      if (!initGate.ok) {
        if (initGate.status === 'error' && initGate.error) {
          setErrorText(initGate.error);
        }
        return;
      }
      const res = await createDraftSpecApi(phytoryWorkspaceId, {
        sourceMode: 'map',
        effortIdOrSlug: effortRef,
        allowPartial: Boolean(prepared?.isPartialSpec || partialConfirmed),
        title: specTitle.trim() || copy.defaultSpecTitle(region.title),
        ...(prototypeNote.trim()
          ? { prototypeExcerpts: [{ title: copy.protoExcerptTitle, summary: prototypeNote.trim() }] }
          : {}),
      });
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      const specFrameId = phytoryRegionFrameId('spec', res.spec.slug);
      addProvenanceEdge(region.regionId, specFrameId);
      focusNode(specFrameId);
      notify(
        'success',
        copy.notifyCreatedFromMap(res.ingestedDecisionCount, res.ingestedResearchPaths.length, res.spec.id),
      );
      onClose();
    } catch (error) {
      if (error instanceof OpenDecisionsBlockError) {
        setBlockedInfo({
          message: error.message,
          openTickets: error.openTickets,
          fogItems: error.fogItems,
          resolvedCount: error.resolvedCount,
        });
      } else {
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className="wb-spec-handoff-panel nodrag nopan"
      data-effort-to-spec-panel={region.slug}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-spec-panel-head">
        <strong>{copy.mapHandoffHeading}</strong>
        <button type="button" className="wb-link-btn" onClick={onClose}>
          {copy.collapse}
        </button>
      </div>
      <p className="wb-spec-panel-hint">
        {copy.mapHandoffHint}
      </p>

      {!blockedInfo && !prepared ? (
        <div className="wb-spec-panel-actions">
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-effort-to-spec-check={region.slug}
            disabled={checking}
            onClick={() => void runInspect(false)}
          >
            {checking ? copy.checkingMap : copy.checkMapBtn}
          </button>
        </div>
      ) : null}

      {blockedInfo ? (
        <div className="wb-spec-block-card" data-to-spec-open-block={region.slug} role="alert">
          <div className="wb-spec-block-title">{copy.blockedTitle}</div>
          <p className="wb-spec-block-desc">{blockedInfo.message}</p>
          <ul className="wb-spec-open-list" data-to-spec-open-list="">
            {blockedInfo.openTickets.map((ticket) => (
              <li key={ticket.id} data-to-spec-open-ticket={ticket.id}>
                <code>{ticket.id}</code> [{ticket.decisionType}] {ticket.title}
              </li>
            ))}
          </ul>
          {blockedInfo.fogItems.length > 0 ? (
            <div className="wb-spec-block-sub">
              {copy.remainingFog(blockedInfo.fogItems.length, blockedInfo.fogItems.map((f) => f.text).join(locale === 'en' ? '; ' : '；'))}
            </div>
          ) : null}
          <label className="wb-spec-partial-check">
            <input
              type="checkbox"
              checked={partialConfirmed}
              data-to-spec-partial-checkbox={region.slug}
              onChange={(event) => setPartialConfirmed(event.target.checked)}
            />
            <span>{copy.partialConfirmText(blockedInfo.resolvedCount)}</span>
          </label>
          <div className="wb-spec-panel-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-to-spec-partial-proceed={region.slug}
              disabled={!partialConfirmed || checking}
              onClick={() => void runInspect(true)}
            >
              {checking ? copy.readingSubset : copy.proceedPartialBtn}
            </button>
          </div>
        </div>
      ) : null}

      {prepared ? (
        <div className="wb-spec-ready-card" data-to-spec-ready={region.slug}>
          <div className="wb-spec-ingest-summary" data-to-spec-ingest-summary="">
            <span>{copy.ingestedDecisions(prepared.resolvedDecisions.length)}</span>
            <span>{copy.ingestedReports(prepared.researchReports.length)}</span>
            <span>{copy.ingestedPrototypes(prepared.prototypeExcerpts.length)}</span>
            {prepared.isPartialSpec ? (
              <span className="wb-work-chip wb-work-chip--attention">{copy.partialBadge}</span>
            ) : null}
          </div>
          <label className="wb-spec-field">
            <span>{copy.specTitleLabel}</span>
            <input
              type="text"
              className="wb-spec-input"
              value={specTitle}
              data-to-spec-title-input={region.slug}
              onChange={(event) => setSpecTitle(event.target.value)}
            />
          </label>
          <label className="wb-spec-field">
            <span>{copy.protoFieldLabel}</span>
            <input
              type="text"
              className="wb-spec-input"
              value={prototypeNote}
              placeholder={copy.protoPlaceholder}
              data-to-spec-proto-input={region.slug}
              onChange={(event) => setPrototypeNote(event.target.value)}
            />
          </label>
          <div className="wb-spec-panel-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-to-spec-create-draft={region.slug}
              disabled={submitting}
              onClick={() => void handleCreateDraftSpec()}
            >
              {submitting ? copy.creatingDraft : copy.createDraftBtn}
            </button>
          </div>
        </div>
      ) : null}

      {errorText ? <p className="wb-spec-error" role="alert">{errorText}</p> : null}
    </section>
  );
}
