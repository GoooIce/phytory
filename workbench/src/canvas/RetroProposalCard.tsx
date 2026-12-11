import { useMemo, useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  sortRetroProposalsBySeverity,
  type RetroProposalItem,
} from '../../../packages/workbench-protocols/src/phytory-retro-contract.mjs';
import {
  applyPhytoryRetroApi,
  buildRetroApplyPayload,
  computeRetroSelectionSummary,
  readPhytoryRetroApi,
  upsertRetroCanvasNode,
  verifyRetroBrake1Api,
  type RetroBrake1VerifyResponse,
  type RetroProposalCardData,
} from '../lib/phytory-retro-client.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { resolveNodeActionCapabilities } from '../lib/node-action-policy.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import type { WorkbenchCardProps } from './types.ts';

function proposalStatusLabel(prop: RetroProposalItem, copy: ReturnType<typeof getCollabAndGatesCopy>['retro']): string {
  if (prop.applied) return copy.statusApplied;
  if (prop.requiresSecondaryConfirmation) return copy.statusBoundary;
  return copy.statusPending;
}

/**
 * Severity-sorted checkable diff proposal card for `/retro` (Spec #33, Ticket #44, ADR-0004).
 *
 * - Default Fresh read-only retrospective; ZERO unchecked items are ever written to disk.
 * - Mechanical guardrails persist under `.phytory/checks/` and immediately execute inside
 *   Brake 1's read-only sandbox.
 * - Never silently writes `.git/hooks/` or global config; Git hook / CI proposals require
 *   an explicit secondary checkbox confirmation inside a Git repository.
 */
export function RetroProposalCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const locale = useWorkbench((s) => s.locale);
  const copy = getCollabAndGatesCopy(locale).retro;
  const payload = data.retroProposal as RetroProposalCardData | undefined;
  const storeReadOnly = useWorkbench((s) => s.readOnly);
  const recordPresentation = useWorkbench((s) => s.recordPresentation);
  const switchingProject = useWorkbench((s) => s.switchingProject);
  const projectRecovery = useWorkbench((s) => s.projectRecovery);
  const tutorialActive = useWorkbench((s) => s.tutorialActive);
  const projectId = useWorkbench((s) => s.projectId);
  const phytoryWorkspaceId = useWorkbench((s) => s.phytoryWorkspaceId);
  const notify = useWorkbench((s) => s.notify);
  const conflictKey = payload?.report?.slug ? `retro:${payload.report.slug}` : '';
  const conflict = useWorkbench((s) => (conflictKey ? s.workItemConflicts[conflictKey] : undefined));
  const resolveWorkItemConflict = useWorkbench((s) => s.resolveWorkItemConflict);
  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(
      { id, position: { x: 0, y: 0 }, data },
      {
        readOnly: storeReadOnly,
        recordPresentation,
        switchingProject,
        projectRecovery,
        tutorialActive,
        projectId,
        workspaceId: phytoryWorkspaceId,
      },
    ),
    [id, data, storeReadOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId, phytoryWorkspaceId],
  );
  const readOnly = !capabilities.canMutateNode;

  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});
  const [secondaryMap, setSecondaryMap] = useState<Record<string, boolean>>({});
  const [glossaryAuthMap, setGlossaryAuthMap] = useState<Record<string, boolean>>({});
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});
  const [blockedById, setBlockedById] = useState<Record<string, { code: string; error: string }>>({});
  const [busyApply, setBusyApply] = useState(false);
  const [busyVerify, setBusyVerify] = useState(false);
  const [brake1Result, setBrake1Result] = useState<RetroBrake1VerifyResponse | null>(null);

  const proposals = useMemo(
    () => sortRetroProposalsBySeverity(payload?.report?.proposals ?? []),
    [payload?.report?.proposals],
  );

  const selectionSummary = useMemo(
    () => computeRetroSelectionSummary(proposals, checkedMap, secondaryMap),
    [proposals, checkedMap, secondaryMap],
  );

  if (!payload?.report) return null;
  const { workspaceId, report } = payload;

  const syncReport = (nextReport: RetroProposalCardData['report']) => {
    if (readOnly) return;
    useWorkbench.getState().transactGraph(
      'graph-edit',
      { targetNodeIds: [id] },
      (state) => {
        if (state.nodes.find((node) => node.id === id)?.data.archived) return null;
        return {
          nodes: upsertRetroCanvasNode(state.nodes, workspaceId, nextReport),
          markDirty: true,
          bumpRevision: true,
        };
      },
    );
  };

  const toggleChecked = (propId: string) => {
    if (readOnly) return;
    setCheckedMap((prev) => {
      const next = !prev[propId];
      if (!next) {
        setSecondaryMap((s) => ({ ...s, [propId]: false }));
      }
      return { ...prev, [propId]: next };
    });
  };

  const toggleSecondary = (propId: string) => {
    if (readOnly) return;
    setSecondaryMap((prev) => ({ ...prev, [propId]: !prev[propId] }));
  };

  const toggleGlossaryAuth = (propId: string) => {
    if (readOnly) return;
    setGlossaryAuthMap((prev) => ({ ...prev, [propId]: !prev[propId] }));
  };

  const handleApplyChecked = async () => {
    const current = useWorkbench.getState();
    if (busyApply || readOnly || !canWriteGraph(current, 'graph-edit', { targetNodeIds: [id] }).ok) return;
    const reqPayload = buildRetroApplyPayload({
      workspaceId,
      proposals,
      checkedMap,
      secondaryConfirmedMap: secondaryMap,
      glossaryAuthMap,
    });
    if (reqPayload.approvedIds.length === 0) {
      notify('info', copy.notifySelectFirst);
      return;
    }

    const applyResultUi = (res: Awaited<ReturnType<typeof applyPhytoryRetroApi>>) => {
      syncReport(res.retro);
      const nextBlocked: Record<string, { code: string; error: string }> = {};
      for (const b of res.blocked) {
        nextBlocked[b.id] = { code: b.code, error: b.error };
      }
      setBlockedById(nextBlocked);
      setCheckedMap((prev) => {
        const nextChecked = { ...prev };
        for (const item of res.applied) {
          nextChecked[item.id] = false;
        }
        return nextChecked;
      });
      if (res.applied.length > 0 && res.blocked.length === 0) {
        notify('success', copy.notifyAppliedAll(res.applied.length));
      } else if (res.applied.length > 0 && res.blocked.length > 0) {
        notify('info', copy.notifyAppliedPartial(res.applied.length, res.blocked.length));
      } else if (res.blocked.length > 0) {
        notify('error', copy.notifyBlocked(res.blocked[0].error));
      }
    };

    setBusyApply(true);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId,
        workItemId: conflictKey,
        conflictClass: 'content',
        execute: () => applyPhytoryRetroApi(report.slug, {
          ...reqPayload,
          ...(report.etag ? { expectedEtag: report.etag } : {}),
        }),
        describeContentConflict: () => ({
          conflictKey,
          origin: 'retro-apply',
          workItemId: conflictKey,
          relativePath: report.artifactPath,
          localTitle: report.title,
          localSummary: `已勾选 ${reqPayload.approvedIds.length} 条复盘提案待回写`,
          retryOverwrite: async (diskEtag) => {
            const retried = await applyPhytoryRetroApi(report.slug, {
              ...reqPayload,
              ...(diskEtag ? { expectedEtag: diskEtag } : {}),
            });
            applyResultUi(retried);
            return { ok: true };
          },
        }),
      });
      if (outcome.ok) {
        applyResultUi(outcome.value);
      }
    } finally {
      setBusyApply(false);
    }
  };

  const handleAdoptDiskRetro = async () => {
    if (readOnly || busyApply) return;
    setBusyApply(true);
    try {
      const fresh = await readPhytoryRetroApi(workspaceId, report.slug);
      syncReport(fresh.retro);
      defaultWorkspaceBindingCoordinator.clearContentConflict(conflictKey);
      notify('info', '已按磁盘最新复盘文件刷新提案卡');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : (locale === 'en' ? 'Failed to read latest retro record from disk' : '读取磁盘最新复盘记录失败'));
    } finally {
      setBusyApply(false);
    }
  };

  const handleVerifyBrake1 = async () => {
    if (busyVerify) return;
    setBusyVerify(true);
    try {
      const res = await verifyRetroBrake1Api(workspaceId);
      setBrake1Result(res);
      notify(res.passed ? 'success' : 'error', res.summary);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : copy.notifyBrake1Failed);
    } finally {
      setBusyVerify(false);
    }
  };

  if (tier === 'overview') {
    return (
      <article
        className={`wb-node wb-node--overview wb-retro-card${selected ? ' is-selected' : ''}`}
        data-node-id={id}
        data-retro-card={report.slug}
      >
        <Handle type="target" position={Position.Left} id="in" className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
        <OverviewCardShell
          icon="file"
          tone="note"
          title={report.title}
          summary={copy.overviewSummary(proposals.length, report.appliedIds.length)}
        />
        <Handle type="source" position={Position.Right} id="out" className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
      </article>
    );
  }

  return (
    <article
      className={`wb-node wb-node--work wb-retro-card nodrag nopan${selected ? ' is-selected' : ''}`}
      data-node-id={id}
      data-retro-card={report.slug}
      data-retro-is-git={report.isGitRepo ? 'true' : 'false'}
      onClick={(event) => event.stopPropagation()}
    >
      <Handle type="target" position={Position.Left} id="in" className="wb-handle wb-handle--anchor wb-handle--anchor-left" />

      <header className="wb-retro-head">
        <div className="wb-retro-head-badges">
          <span className="wb-retro-badge wb-retro-badge--fresh">{copy.badgeFresh}</span>
          <span className="wb-retro-badge wb-retro-badge--redact" data-retro-redaction-count={String(report.redaction.redactedCount)}>
            {copy.badgeRedacted(report.redaction.redactedCount)}
          </span>
          <span className="wb-retro-badge">
            {report.isGitRepo ? copy.badgeGitRepo : copy.badgeNonGit}
          </span>
        </div>
        <h3 className="wb-retro-title">{report.title}</h3>
        <div className="wb-retro-artifact-path" data-retro-artifact-path="">
          {copy.artifactPathPrefix}{report.artifactPath}
        </div>
      </header>

      <div className="wb-retro-policy-note">
        {copy.policyBeforeChecks}<code>.phytory/checks/</code>{copy.policyBetween}<code>.git/hooks/</code>{copy.policyAfterHooks}
      </div>

      {conflict ? (
        <div className="wb-work-conflict-box" data-work-conflict-card={conflictKey} role="alert">
          <div className="wb-work-conflict-title">磁盘复盘文件已外部变更（内容冲突待决）</div>
          <div className="wb-work-conflict-meta">
            {conflict.localSummary || '本地勾选提案尚未落盘，请确认采用磁盘版本或覆盖写回。'}
          </div>
          <div className="wb-work-conflict-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={readOnly || busyApply}
              data-work-conflict-action="adopt-disk"
              onClick={() => void handleAdoptDiskRetro()}
            >
              采用磁盘版本
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={readOnly || busyApply}
              data-work-conflict-action="overwrite-local"
              onClick={() => void resolveWorkItemConflict(conflictKey, 'overwrite-local')}
            >
              以本次勾选覆盖写回
            </button>
          </div>
        </div>
      ) : null}

      {proposals.length === 0 ? (
        <div className="wb-retro-empty" data-retro-empty="">
          {copy.emptyState}
        </div>
      ) : (
        <ul className="wb-retro-list" data-retro-proposal-list="">
          {proposals.map((prop) => {
            const isChecked = Boolean(checkedMap[prop.id]);
            const isSecondary = Boolean(secondaryMap[prop.id]);
            const isExpanded = Boolean(expandedDiffs[prop.id]);
            const blocked = blockedById[prop.id];
            const isGlossaryConflict = blocked?.code === 'DOMAIN_DOC_CONFLICT';
            const disabledGitHook = prop.requiresSecondaryConfirmation && !report.isGitRepo;

            return (
              <li
                key={prop.id}
                className={`wb-retro-item${prop.applied ? ' is-applied' : ''}`}
                data-retro-proposal-id={prop.id}
                data-retro-severity={prop.severity}
                data-retro-applied={prop.applied ? 'true' : 'false'}
              >
                <div className="wb-retro-item-head">
                  <label className="wb-retro-check-label">
                    <input
                      type="checkbox"
                      checked={prop.applied ? true : isChecked}
                      disabled={readOnly || prop.applied || disabledGitHook}
                      data-retro-proposal-check={prop.id}
                      onChange={() => toggleChecked(prop.id)}
                    />
                    <span className={`wb-retro-sev wb-retro-sev--${prop.severity}`}>
                      {copy.severityLabels[prop.severity]}
                    </span>
                    <span className="wb-retro-item-title">{prop.title}</span>
                  </label>
                  <span className={`wb-retro-status${prop.applied ? ' is-applied' : ''}`}>
                    {proposalStatusLabel(prop, copy)}
                  </span>
                </div>

                <div className="wb-retro-meta-row">
                  <span className="wb-retro-kind-pill">{copy.targetKindLabels[prop.targetKind] ?? prop.targetKind}</span>
                  <code className="wb-retro-target-path">{prop.targetPath}</code>
                  <button
                    type="button"
                    className="wb-retro-diff-toggle"
                    data-retro-diff-toggle={prop.id}
                    onClick={() => setExpandedDiffs((prev) => ({ ...prev, [prop.id]: !prev[prop.id] }))}
                  >
                    {isExpanded ? copy.hideDiffBtn : copy.showDiffBtn(prop.diff.addedCount, prop.diff.removedCount)}
                  </button>
                </div>

                <p className="wb-retro-rationale">{prop.rationale}</p>

                {prop.requiresSecondaryConfirmation && !prop.applied ? (
                  <div className="wb-retro-secondary-box" data-retro-secondary-box={prop.id}>
                    {report.isGitRepo ? (
                      <label className="wb-retro-secondary-label">
                        <input
                          type="checkbox"
                          checked={isSecondary}
                          disabled={readOnly || !isChecked}
                          data-retro-secondary-confirm={prop.id}
                          onChange={() => toggleSecondary(prop.id)}
                        />
                        <span>{copy.secondaryConfirmBefore}<code>{prop.targetPath}</code>{copy.secondaryConfirmAfter}</span>
                      </label>
                    ) : (
                      <span className="wb-retro-blocked-msg">
                        {copy.nonGitHookBlocked}
                      </span>
                    )}
                  </div>
                ) : null}

                {blocked ? (
                  <div className="wb-retro-blocked-alert" role="alert" data-retro-blocked={prop.id}>
                    <div>{blocked.error}</div>
                    {isGlossaryConflict && !prop.applied ? (
                      <label className="wb-retro-secondary-label">
                        <input
                          type="checkbox"
                          checked={Boolean(glossaryAuthMap[prop.id])}
                          disabled={readOnly}
                          data-retro-glossary-auth={prop.id}
                          onChange={() => toggleGlossaryAuth(prop.id)}
                        />
                        <span>{copy.glossaryAuthLabel}</span>
                      </label>
                    ) : null}
                  </div>
                ) : null}

                {isExpanded ? (
                  <pre className="wb-retro-diff" data-retro-diff-view={prop.id}>
                    {(prop.diff.lines ?? []).map((line, idx) => (
                      <div key={idx} className={`wb-retro-diff-line is-${line.kind}`}>
                        {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                        {line.text}
                      </div>
                    ))}
                  </pre>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <div className="wb-retro-actions">
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--primary"
          data-retro-apply-btn=""
          disabled={readOnly || busyApply || selectionSummary.checkedCount === 0}
          onClick={() => void handleApplyChecked()}
        >
          {busyApply
            ? copy.applyingBtn
            : copy.applyBtn(selectionSummary.checkedCount, proposals.length)}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          data-retro-verify-brake1-btn=""
          disabled={busyVerify}
          onClick={() => void handleVerifyBrake1()}
        >
          {busyVerify ? copy.verifyingBrake1Btn : copy.verifyBrake1Btn}
        </button>
      </div>

      {brake1Result ? (
        <section
          className={`wb-retro-brake1-panel ${brake1Result.passed ? 'is-pass' : 'is-fail'}`}
          data-retro-brake1-result=""
          data-brake1-passed={brake1Result.passed ? 'true' : 'false'}
        >
          <div className="wb-retro-brake1-summary">{brake1Result.summary}</div>
          <ul className="wb-retro-brake1-list">
            {brake1Result.checks.map((chk) => (
              <li
                key={chk.id}
                className={`wb-retro-brake1-row is-${chk.status}`}
                data-brake1-check-id={chk.id}
                data-brake1-check-status={chk.status}
              >
                <span className="wb-retro-brake1-pill">{chk.status}</span>
                <span className="wb-retro-brake1-name">{chk.name}</span>
                <span className="wb-retro-brake1-detail">{chk.evidence || chk.summary}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Handle type="source" position={Position.Right} id="out" className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
    </article>
  );
}
