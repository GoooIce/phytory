import { useState } from 'react';
import type {
  PhytoryRouteCardPayload,
  PhytoryRouteEntry,
} from '../../../packages/workbench-protocols/src/phytory-route-contract.mjs';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { createPhytoryWorkItem } from '../lib/phytory-work-client.ts';
import { ensureWorkspacePhytoryInitialized } from '../lib/phytory-init-gate.ts';
import { addLocalWorkspaceViaNativePicker } from '../lib/sidebar-bridge.ts';
import { workItemNodeId } from '../lib/phytory-projection.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import {
  ensureGuardedProvenanceEdgeOnStore,
  spawnPrefilledWorkItemThoughtDraftOnStore,
} from '../lib/phytory-writeback.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';

function spawnPrefilledRightThoughtNode(sourceNodeId: string, entry: PhytoryRouteEntry): string | null {
  const copy = getCollabAndGatesCopy(useWorkbench.getState().locale).router;
  const pointerSummary = entry.contextPointers.length > 0
    ? `${copy.contextPointersPrefix}${entry.contextPointers.map((p) => `${p.label} (${p.ref})`).join(copy.contextPointersSep)}`
    : '';
  const draftText = `/${entry.skill} ${entry.prefillPrompt}${pointerSummary}`;
  return spawnPrefilledWorkItemThoughtDraftOnStore(useWorkbench.getState(), {
    idPrefix: 'thought-route',
    sourceNodeId,
    question: draftText,
    summary: entry.label,
    topic: `/${entry.skill}`,
    branchContext: entry.rationale,
    draftSkill: entry.skill,
    edgeRole: 'thought',
    edgeIdPrefix: 'route-thought',
    siblingFilter: 'thought-only',
  });
}

function ensureProvenanceEdge(sourceNodeId: string, targetNodeId: string): void {
  ensureGuardedProvenanceEdgeOnStore(useWorkbench.getState(), sourceNodeId, targetNodeId, {
    edgeId: `prov-route:${sourceNodeId}->${targetNodeId}`,
  });
}

/**
 * Execute a `/ask-phytory` router entry click under Push Right rules:
 * - `work-item` entries gate on bound & initialized `.phytory/` workspace before creating/focusing truth items.
 * - Non-`work-item` entries immediately spawn a prefilled Thought Node to the right without gating.
 */
export async function activatePhytoryRouteEntry(
  nodeId: string,
  entry: PhytoryRouteEntry,
): Promise<void> {
  const wb = useWorkbench.getState();
  if (!canWriteGraph(wb, 'graph-edit', { targetNodeIds: [nodeId] }).ok) return;
  const copy = getCollabAndGatesCopy(wb.locale).router;
  const capturedProjectId = wb.projectId;
  let capturedEpoch = wb.bindingEpoch;

  if (entry.actionKind === 'work-item') {
    let wsId = wb.phytoryWorkspaceId
      ?? (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [nodeId], wb.nodes) : undefined)
      ?? undefined;

    if (!wsId) {
      const added = await addLocalWorkspaceViaNativePicker({ sourceNodeId: nodeId });
      if (added.status !== 'added') return;
      wsId = added.workspaceId;
      const postBind = useWorkbench.getState();
      if (!canWriteGraph(postBind, 'graph-edit', { targetNodeIds: [nodeId] }).ok) return;
      capturedEpoch = postBind.bindingEpoch;
    }

    if (!(wb.phytorySnapshot?.initialized === true && wb.phytorySnapshot.workspaceId === wsId)) {
      const initGate = await ensureWorkspacePhytoryInitialized({
        workspaceId: wsId,
        action: entry.skill === 'to-spec' ? 'to-spec' : entry.skill === 'triage' ? 'triage' : 'work-item',
        actionLabel: `/${entry.skill}`,
      });
      if (!initGate.ok) {
        if (initGate.status === 'error' && initGate.error) {
          useWorkbench.getState().notify('error', initGate.error);
        }
        return;
      }
      const afterInit = useWorkbench.getState();
      if (!canWriteGraph(afterInit, 'graph-edit', { targetNodeIds: [nodeId], expect: { projectId: capturedProjectId, bindingEpoch: capturedEpoch } }).ok) {
        return;
      }
    }

    const activeSnapshot = useWorkbench.getState().phytorySnapshot;

    // 1. Open existing matched work item if present
    if (entry.workItemId && activeSnapshot?.workItems.some((item) => item.id === entry.workItemId)) {
      const targetId = workItemNodeId(entry.workItemId);
      ensureProvenanceEdge(nodeId, targetId);
      wb.select(targetId);
      wb.focusNode(targetId);
      wb.notify('success', copy.notifyLocatedWorkItem(entry.workItemId));
      return;
    }

    // 2. Otherwise create work item in local `.phytory/` truth and project deterministically
    const workKind = entry.workItemKind ?? 'triage';
    const pointerLines = entry.contextPointers.map((p) => `- ${p.label}: \`${p.ref}\``);
    const bodyParts = [
      entry.prefillPrompt,
      ...(pointerLines.length > 0 ? ['', copy.contextPointersHeading, ...pointerLines] : []),
    ];
    const created = await createPhytoryWorkItem(wsId, {
      kind: workKind,
      title: entry.suggestedTitle || entry.label,
      body: bodyParts.join('\n'),
    });
    const latestWb = useWorkbench.getState();
    const liveSource = latestWb.nodes.find((n) => n.id === nodeId);
    if (!canWriteGraph(latestWb, 'graph-edit', { targetNodeIds: [nodeId], expect: { projectId: capturedProjectId, bindingEpoch: capturedEpoch } }).ok || !liveSource) {
      return;
    }
    defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(wsId, created.snapshot, {
      projectId: capturedProjectId,
      bindingEpoch: capturedEpoch,
    });
    const targetId = workItemNodeId(created.item.id);
    ensureProvenanceEdge(nodeId, targetId);
    latestWb.select(targetId);
    latestWb.focusNode(targetId);
    latestWb.notify('success', copy.notifyCreatedWorkItem(created.item.title));
    return;
  }

  // Research-action or non-work-item methodology entry -> spawn prefilled Thought Node on the right
  const spawnedId = spawnPrefilledRightThoughtNode(nodeId, entry);
  if (spawnedId) {
    wb.notify('success', copy.notifySpawnedThought(entry.skill));
  }
}

export function PhytoryRouterCard({
  nodeId,
  card,
  variant = 'compact',
  readOnly: readOnlyProp,
}: {
  nodeId: string;
  card: PhytoryRouteCardPayload;
  variant?: 'compact' | 'drawer';
  readOnly?: boolean;
}) {
  const locale = useWorkbench((s) => s.locale);
  const copy = getCollabAndGatesCopy(locale).router;
  const storeReadOnly = useWorkbench((s) => !canWriteGraph(s, 'graph-edit').ok);
  const archived = useWorkbench((s) => Boolean(s.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);
  const notify = useWorkbench((s) => s.notify);
  const [busySkill, setBusySkill] = useState<string | null>(null);

  const handleEntryClick = async (entry: PhytoryRouteEntry) => {
    if (readOnly || busySkill) return;
    setBusySkill(entry.skill);
    try {
      await activatePhytoryRouteEntry(nodeId, entry);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusySkill(null);
    }
  };

  return (
    <section
      className={`wb-route-card wb-route-card--${variant} nodrag nopan`}
      aria-label={copy.ariaLabel}
      data-phytory-route-card={nodeId}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-route-card-head">
        <strong className="wb-route-card-title">{copy.title}</strong>
        <span className="wb-route-card-count">{copy.entryCount(card.entries.length)}</span>
      </div>
      <p className="wb-route-card-summary">{card.summary}</p>
      <div className="wb-route-card-entries">
        {card.entries.map((entry) => {
          const isWorkItem = entry.actionKind === 'work-item';
          const isBusy = busySkill === entry.skill;
          return (
            <div
              key={`${entry.skill}:${entry.label}`}
              className={`wb-route-entry wb-route-entry--${entry.role}`}
              data-route-entry={entry.skill}
              data-route-action-kind={entry.actionKind}
            >
              <div className="wb-route-entry-top">
                <code className="wb-route-entry-skill">/{entry.skill}</code>
                <span className={`wb-route-role-badge is-${entry.role}`}>
                  {entry.role === 'methodology' ? copy.roleMethodology : copy.roleResearchAction}
                </span>
                <button
                  type="button"
                  className={`wb-toolbar-btn ${isWorkItem ? 'wb-toolbar-btn--primary' : ''}`}
                  data-route-trigger={entry.skill}
                  disabled={readOnly || busySkill !== null}
                  onClick={() => void handleEntryClick(entry)}
                >
                  {isBusy ? copy.busyBtn : entry.label}
                </button>
              </div>
              <p className="wb-route-entry-rationale">{entry.rationale}</p>
              {entry.contextPointers.length > 0 ? (
                <div className="wb-route-pointers">
                  {entry.contextPointers.map((ptr, idx) => (
                    <span
                      key={`${ptr.ref}-${idx}`}
                      className="wb-route-pointer-chip"
                      data-route-context-pointer={ptr.ref}
                      title={`${ptr.label} (${ptr.ref})`}
                    >
                      {ptr.label} · <code>{ptr.ref}</code>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {card.disambiguation ? (
        <aside className="wb-route-disambiguation" data-route-disambiguation="">
          <strong>
            {copy.disambiguationPrefix(card.disambiguation.comparedSkills[0], card.disambiguation.comparedSkills[1])}
          </strong>
          <span>{card.disambiguation.note}</span>
        </aside>
      ) : null}
    </section>
  );
}
