import { useEffect, useMemo, useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  getValidWorkItemStates,
  type WorkItemState,
} from '../../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { openPhytoryWorkspaceFile } from '../../lib/phytory-work-client.ts';
import { emitOpenDrawer } from '../../lib/host-environment-port.ts';
import {
  evaluateManualTriageStateOverride,
} from '../../lib/phytory-triage-flow.ts';
import { computeLineDiff } from '../../lib/phytory-writeback.ts';
import { resolveNodeActionCapabilities } from '../../lib/node-action-policy.ts';
import type { WorkbenchNode } from '../../lib/model.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { getWorkItemCardCopy } from '../../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../../store.ts';
import { Icon } from '../icons.tsx';
import { NodePorts } from '../NodePorts.tsx';
import { TriageWorkPanel } from '../TriageWorkPanel.tsx';
import type { WorkbenchCardProps } from '../types.ts';
import { PhytorySliceControls } from '../PhytorySliceControls.tsx';
import { WayfinderDecisionControls } from '../WayfinderDecisionControls.tsx';
import { OverviewCardShell, type OverviewStatusTone } from './OverviewCardShell.tsx';
import { useIsActiveDrawerNode } from '../CanvasSemanticContexts.tsx';

export function resolveWorkItemStatusBadge(
  props: NonNullable<WorkbenchCardProps['data']['workItemProjection']>,
  copy: ReturnType<typeof getWorkItemCardCopy>,
): {
  label: string;
  tone: 'frontier' | 'blocked' | 'attention' | 'recoverable' | 'done' | 'running' | 'neutral';
  overviewStatus: OverviewStatusTone;
} {
  const { item, blockers, isFrontier, isAttention, activeLease, isRecoverable } = props;
  if (isAttention) {
    if (item.pauseReason === 'retry_fuse') return { label: copy.status.retryFuse, tone: 'attention', overviewStatus: 'failed' };
    if (item.pauseReason === 'merge_conflict') return { label: copy.status.mergeConflict, tone: 'attention', overviewStatus: 'failed' };
    if (item.pauseReason === 'awaiting_user_skill') return { label: copy.status.awaitingUserSkill, tone: 'attention', overviewStatus: 'waiting' };
    if (item.brakeStage === 'brake3') return { label: copy.status.brake3, tone: 'attention', overviewStatus: 'waiting' };
    if (item.kind === 'diagnostic' && !item.redReproRecorded) {
      return { label: copy.status.diagRedMissing, tone: 'attention', overviewStatus: 'failed' };
    }
    return { label: copy.status.needsAttention, tone: 'attention', overviewStatus: 'waiting' };
  }
  if (isRecoverable) {
    return { label: copy.status.recoverable, tone: 'recoverable', overviewStatus: 'stale' };
  }
  if (activeLease) {
    return { label: copy.status.runningLease, tone: 'running', overviewStatus: 'running' };
  }
  if (item.state === 'resolved' || item.state === 'done' || item.state === 'completed') {
    return { label: copy.stateLabels[item.state] ?? item.state, tone: 'done', overviewStatus: 'done' };
  }
  if (isFrontier) {
    return { label: copy.status.frontier, tone: 'frontier', overviewStatus: 'running' };
  }
  if (blockers.length > 0) {
    return { label: copy.status.blocked(blockers.length), tone: 'blocked', overviewStatus: 'pending' };
  }
  return {
    label: copy.stateLabels[item.state] ?? item.state,
    tone: 'neutral',
    overviewStatus: item.state === 'in_progress' || item.state === 'verifying' ? 'running' : 'none',
  };
}

function summarizeBody(body: string): string {
  const lines = body
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .filter(Boolean);
  const text = lines.join(' ').trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export function WorkItemNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const locale = useWorkbench((state) => state.locale);
  const copy = getWorkItemCardCopy(locale);
  const storeReadOnly = useWorkbench((state) => state.readOnly);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const projectId = useWorkbench((state) => state.projectId);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const toggleCollapse = useWorkbench((state) => state.toggleCollapse);
  const pinArtifactToCanvas = useWorkbench((state) => state.pinArtifactToCanvas);
  const updateWorkItemTruth = useWorkbench((state) => state.updateWorkItemTruth);
  const resolveWorkItemConflict = useWorkbench((state) => state.resolveWorkItemConflict);
  const notify = useWorkbench((state) => state.notify);

  const syntheticNode = useMemo<WorkbenchNode>(() => ({
    id,
    position: { x: 0, y: 0 },
    data,
  }), [id, data]);
  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(syntheticNode, {
      readOnly: storeReadOnly,
      recordPresentation,
      switchingProject,
      projectRecovery,
      tutorialActive,
      projectId,
      workspaceId: phytoryWorkspaceId,
    }),
    [syntheticNode, storeReadOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId, phytoryWorkspaceId],
  );
  const canMutate = capabilities.canMutateNode;
  const readOnly = !canMutate;

  const workItemId = data.workItemProjection?.item.id ?? null;
  const conflict = useWorkbench((state) => (workItemId ? state.workItemConflicts[workItemId] ?? null : null));
  const isInspecting = useIsActiveDrawerNode(id);

  const [saving, setSaving] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [openingExternal, setOpeningExternal] = useState(false);
  const [missingBriefHint, setMissingBriefHint] = useState<string | null>(null);

  const projection = data.workItemProjection;

  useEffect(() => {
    if (!conflict) setShowDiff(false);
  }, [conflict]);

  const diffLines = useMemo(
    () => (conflict && showDiff ? computeLineDiff(conflict.diskBody, conflict.localBody) : []),
    [conflict, showDiff],
  );

  // Degraded read-only card when YAML Frontmatter is broken (ADR-0003)
  if (data.workItemParseError) {
    const err = data.workItemParseError;
    const handleOpenExternal = async () => {
      if (!canMutate) return;
      if (!phytoryWorkspaceId) {
        notify('error', copy.parseError.noWorkspace);
        return;
      }
      setOpeningExternal(true);
      try {
        const res = await openPhytoryWorkspaceFile(phytoryWorkspaceId, err.relativePath);
        notify(
          'info',
          res.opened
            ? copy.parseError.openedExternal(res.relativePath)
            : copy.parseError.openExternalHint(res.absolutePath ?? res.relativePath),
        );
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      } finally {
        setOpeningExternal(false);
      }
    };

    return (
      <article
        className={`wb-node wb-node--work-item wb-node--parse-error wb-node--${tier}${selected ? ' is-selected' : ''}`}
        data-workbench-node-id={id}
        data-node-kind="work-item-parse-error"
        data-node-tier={tier}
        data-work-item-parse-error=""
        data-parse-error-path={err.relativePath}
        data-parse-error-line={String(err.line)}
        tabIndex={0}
      >
        <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
        {tier === 'overview' ? (
          <OverviewCardShell
            icon="alert"
            tone="workflow"
            title={copy.parseError.overviewTitle(err.fileName)}
            summary={copy.parseError.overviewSummary(err.line, err.message)}
            status="failed"
            statusLabel={copy.parseError.overviewStatusLabel}
          />
        ) : (
          <div className="wb-work-card">
            <header className="wb-work-card-head drag-handle">
              <span className="wb-work-chip wb-work-chip--attention">{copy.parseError.badge}</span>
              <span className="wb-work-id" title={err.relativePath}>{err.fileName}</span>
            </header>
            <h3 className="wb-work-title" data-parse-error-location="">
              {copy.parseError.locationHeading(err.line, err.message)}
            </h3>
            <p className="wb-work-body">
              {copy.parseError.bodyBefore}<code>{err.relativePath}</code>{copy.parseError.bodyAfter}
            </p>
            {err.rawPreview ? <pre className="wb-work-error-preview">{err.rawPreview.slice(0, 260)}</pre> : null}
            {canMutate ? (
              <div className="wb-work-card-actions nodrag nopan">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-work-parse-error-open={err.relativePath}
                  disabled={openingExternal}
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleOpenExternal();
                  }}
                >
                  {openingExternal ? copy.parseError.opening : copy.parseError.openBtn}
                </button>
              </div>
            ) : null}
          </div>
        )}
        <Handle type="source" position={Position.Right} id="out" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
      </article>
    );
  }

  if (!projection) return null;

  const { item, blockers, isFrontier, isAttention, activeLease, isRecoverable, linkedArtifacts } = projection;
  const status = resolveWorkItemStatusBadge(projection, copy);
  const kindLabel = copy.kindLabels[item.kind] ?? item.kind;
  const packIds = Object.keys(item.extensions ?? {});
  const bodySummary = summarizeBody(item.body);
  const validStates = getValidWorkItemStates(item.kind);

  const handleStateChange = async (nextState: WorkItemState) => {
    if (readOnly || nextState === item.state) return;
    const overrideCheck = evaluateManualTriageStateOverride(item, nextState, locale);
    setSaving(true);
    const result = await updateWorkItemTruth(
      item.id,
      { expectedEtag: item.etag, state: nextState },
      { localDraft: { title: item.title, body: item.body, state: nextState } },
    );
    setSaving(false);
    if (result.ok) {
      if (overrideCheck.showMissingBriefHint && overrideCheck.message) {
        setMissingBriefHint(overrideCheck.message);
        notify('info', overrideCheck.message);
      } else {
        setMissingBriefHint(null);
        notify('info', copy.card.notifyStateChanged(item.id, copy.stateLabels[nextState] ?? nextState));
      }
    }
  };

  const handleToggleClaim = async () => {
    if (readOnly) return;
    const nextClaim = item.claimedBy ? null : 'local-user';
    setSaving(true);
    const result = await updateWorkItemTruth(
      item.id,
      { expectedEtag: item.etag, claimedBy: nextClaim },
      { localDraft: { title: item.title, body: item.body, claimedBy: nextClaim } },
    );
    setSaving(false);
    if (result.ok) {
      notify('info', nextClaim ? copy.card.notifyClaimed(item.id) : copy.card.notifyUnclaimed(item.id));
    }
  };

  const handleConflictAction = async (resolution: 'adopt-disk' | 'overwrite-local') => {
    if (!canMutate) return;
    setSaving(true);
    const ok = await resolveWorkItemConflict(item.id, resolution);
    setSaving(false);
    if (ok) {
      setShowDiff(false);
    }
  };

  return (
    <article
      className={[
        'wb-node',
        'wb-node--work-item',
        `wb-node--work-${item.kind}`,
        `wb-node--${tier}`,
        isFrontier ? 'is-frontier' : '',
        isAttention ? 'is-attention' : '',
        conflict ? 'is-conflict' : '',
        blockers.length > 0 ? 'is-blocked' : '',
        selected ? 'is-selected' : '',
        isInspecting ? 'is-inspecting' : '',
      ].filter(Boolean).join(' ')}
      data-workbench-node-id={id}
      data-node-kind="work-item"
      data-work-item-id={item.id}
      data-work-item-kind={item.kind}
      data-work-item-domain={item.domain}
      data-work-item-state={item.state}
      data-work-item-frontier={isFrontier ? 'true' : 'false'}
      data-work-item-blocked={blockers.length > 0 ? 'true' : 'false'}
      data-work-item-attention={isAttention ? 'true' : 'false'}
      data-work-item-recoverable={isRecoverable ? 'true' : 'false'}
      data-work-item-conflict={conflict ? 'true' : 'false'}
      data-node-tier={tier}
      role="group"
      tabIndex={0}
      aria-label={copy.card.ariaLabel(kindLabel, item.id, item.title)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Delete' || event.key === 'Backspace') {
          if (!capabilities.canDelete) return;
          event.preventDefault();
          event.stopPropagation();
          const state = useWorkbench.getState();
          if (state.selectedIds.includes(id)) state.deleteSelection();
          else state.deleteNodes([id]);
        }
      }}
    >
      <NodePorts />
      {tier === 'overview' ? (
        <OverviewCardShell
          icon="layers"
          tone="workflow"
          title={`${item.id} · ${item.title}`}
          summary={`${kindLabel} · ${conflict ? copy.status.conflict : status.label}${item.claimedBy ? copy.card.overviewClaimedSuffix(item.claimedBy) : ''}`}
          status={conflict ? 'failed' : status.overviewStatus}
          statusLabel={conflict ? copy.status.conflict : status.label}
        />
      ) : (
        <div className="wb-work-card">
          <header className="wb-work-card-head drag-handle">
            <span className={`wb-work-kind wb-work-kind--${item.domain}`}>{kindLabel}</span>
            <span className="wb-work-id" title={item.relativePath}>{item.id}</span>
            <span
              className={`wb-work-chip wb-work-chip--${conflict ? 'attention' : status.tone}`}
              data-work-status-chip=""
            >
              {conflict ? copy.status.conflict : status.label}
            </span>
            <span className="wb-spacer" />
            <div className="wb-node-head-actions nodrag nopan">
              <button
                type="button"
                className={`wb-toolbar-btn nodrag nopan${isInspecting ? ' wb-toolbar-btn--primary' : ''}`}
                data-card-open-drawer={id}
                aria-pressed={isInspecting}
                onClick={(event) => {
                  event.stopPropagation();
                  useWorkbench.getState().select(id);
                  emitOpenDrawer({ nodeId: id, tab: 'content' });
                }}
              >
                {isInspecting ? copy.card.viewing : copy.card.details}
              </button>
              {capabilities.canToggleCollapse ? (
                <button
                  type="button"
                  className="wb-icon-btn nodrag"
                  aria-label={data.isCollapsed ? copy.card.expandAria : copy.card.collapseAria}
                  title={data.isCollapsed ? copy.card.expandTitle : copy.card.collapseTitle}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!capabilities.canToggleCollapse) return;
                    toggleCollapse(id);
                  }}
                >
                  <Icon name={data.isCollapsed ? 'chevron-right' : 'chevron-down'} size={13} />
                </button>
              ) : null}
            </div>
          </header>

          {conflict ? (
            <section className="wb-work-conflict-panel nodrag nopan" data-work-conflict-panel={item.id}>
              <div className="wb-work-conflict-title">{copy.card.conflictTitle}</div>
              <p className="wb-work-conflict-desc">
                {copy.card.conflictDescBefore}<code>{conflict.relativePath}</code>{copy.card.conflictDescAfter}
              </p>
              <div className="wb-work-conflict-actions">
                {canMutate ? (
                  <>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-conflict-action="adopt-disk"
                      disabled={saving}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleConflictAction('adopt-disk');
                      }}
                    >
                      {copy.card.adoptDisk}
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      data-conflict-action="overwrite-local"
                      disabled={saving}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleConflictAction('overwrite-local');
                      }}
                    >
                      {copy.card.overwriteLocal}
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-conflict-action="toggle-diff"
                  onClick={(event) => {
                    event.stopPropagation();
                    setShowDiff((prev) => !prev);
                  }}
                >
                  {showDiff ? copy.card.hideDiff : copy.card.showDiff}
                </button>
              </div>
              {showDiff ? (
                <div className="wb-work-conflict-diff" data-conflict-diff="">
                  {conflict.diskTitle !== conflict.localTitle ? (
                    <div className="wb-work-diff-title">
                      <div className="wb-diff-line wb-diff-line--removed">{copy.card.diffDiskTitle(conflict.diskTitle)}</div>
                      <div className="wb-diff-line wb-diff-line--added">{copy.card.diffLocalTitle(conflict.localTitle)}</div>
                    </div>
                  ) : null}
                  <div className="wb-work-diff-body">
                    {diffLines.length === 0 ? (
                      <div className="wb-diff-line wb-diff-line--same">{copy.card.diffSameBody}</div>
                    ) : (
                      diffLines.map((line, index) => (
                        <div key={`${line.kind}-${index}`} className={`wb-diff-line wb-diff-line--${line.kind}`}>
                          {line.kind === 'removed' ? '- ' : line.kind === 'added' ? '+ ' : '  '}
                          {line.text || ' '}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          <h3
            className="wb-work-title"
            data-work-item-title=""
            onDoubleClick={(event) => {
              event.stopPropagation();
              useWorkbench.getState().select(id);
              emitOpenDrawer({ nodeId: id, tab: 'content' });
            }}
            title={copy.card.titleDoubleClickHint}
          >
            {item.title}
          </h3>

          {!data.isCollapsed ? (
            <>
              {!bodySummary ? null : (
                <p className="wb-work-body" data-work-item-body="">
                  {bodySummary}
                </p>
              )}

              {!readOnly ? (
                <div className="wb-work-controls nodrag nopan" data-work-controls={item.id}>
                  <select
                    className="wb-work-state-select"
                    value={item.state}
                    data-work-state-select={item.id}
                    aria-label={copy.card.stateSelectAria}
                    disabled={saving}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => {
                      void handleStateChange(event.target.value as WorkItemState);
                    }}
                  >
                    {validStates.map((st) => (
                      <option key={st} value={st}>
                        {copy.stateLabels[st] ?? st}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-work-claim-btn={item.id}
                    disabled={saving}
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleToggleClaim();
                    }}
                  >
                    {item.claimedBy ? copy.card.unclaim : copy.card.claim}
                  </button>
                </div>
              ) : null}

              {item.kind === 'diagnostic' ? (
                <div className="wb-work-meta-row" style={{ marginTop: 6 }}>
                  <span className="wb-work-meta-pill" data-diagnostic-stage-summary="">
                    {copy.card.diagStageSummary(Boolean(item.redReproRecorded))}
                  </span>
                </div>
              ) : null}

              <div className="wb-work-meta-row">
                <span className="wb-work-meta-pill" title={copy.card.diskTruthTooltip}>
                  {item.relativePath.replace(/^\.phytory\/work\//, '')}
                </span>
                {item.claimedBy ? (
                  <span className="wb-work-meta-pill wb-work-meta-pill--claim" data-work-claimed-by={item.claimedBy}>
                    {copy.card.claimedPill(item.claimedBy)}
                  </span>
                ) : null}
                {activeLease ? (
                  <span className="wb-work-meta-pill wb-work-meta-pill--lease" data-work-active-lease={activeLease.runId}>
                    {copy.card.leasePill(activeLease.runId)}
                  </span>
                ) : null}
                {packIds.map((packId) => (
                  <span key={packId} className="wb-work-meta-pill wb-work-meta-pill--pack" data-work-ext-pack={packId}>
                    {copy.card.extPackPill(packId)}
                  </span>
                ))}
              </div>

              {blockers.length > 0 ? (
                <div className="wb-work-blockers" data-work-blockers={blockers.join(',')}>
                  {copy.card.blockersPrefix}{blockers.join(copy.card.blockersSep)}
                </div>
              ) : null}

              {item.kind === 'decision' ? (
                <WayfinderDecisionControls
                  nodeId={id}
                  item={item}
                  readOnly={readOnly}
                  domainDocReceipts={data.domainDocReceipts}
                  domainDocConflict={data.domainDocConflict}
                />
              ) : null}

              {item.kind === 'slice' ? (
                <PhytorySliceControls
                  nodeId={id}
                  item={item}
                  isBlocked={blockers.length > 0}
                  isFrontier={isFrontier}
                  readOnly={readOnly}
                />
              ) : null}

              {linkedArtifacts.length > 0 ? (
                <div className="wb-work-artifacts nodrag" data-work-artifacts="">
                  {linkedArtifacts.map((art) => (
                    <span key={art.id} className="wb-work-artifact-chip">
                      <span>{copy.artifactCategoryLabels[art.category] ?? art.category} · {art.title}</span>
                      {canMutate ? (
                        <button
                          type="button"
                          className="wb-work-pin-btn"
                          data-pin-artifact={art.relativePath}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (!canMutate) return;
                            pinArtifactToCanvas(art, id);
                            notify('info', copy.card.notifyPinned(art.title));
                          }}
                        >
                          {copy.card.pinToCanvas}
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}

              {item.kind === 'triage' ? (
                <TriageWorkPanel
                  nodeId={id}
                  item={item}
                  readOnly={readOnly}
                  missingBriefHint={missingBriefHint}
                  onDismissMissingBriefHint={() => setMissingBriefHint(null)}
                />
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </article>
  );
}
