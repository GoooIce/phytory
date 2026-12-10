import { useState } from 'react';
import type {
  PhytoryRouteCardPayload,
  PhytoryRouteEntry,
} from '../../../packages/workbench-protocols/src/phytory-route-contract.mjs';
import { NODE_WIDTH } from '../lib/graph.ts';
import { createPhytoryWorkItem } from '../lib/phytory-work-client.ts';
import { workItemNodeId } from '../lib/phytory-projection.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';

function spawnPrefilledRightThoughtNode(sourceNodeId: string, entry: PhytoryRouteEntry): string | null {
  const state = useWorkbench.getState();
  const copy = getCollabAndGatesCopy(state.locale).router;
  const projectId = state.projectId;
  if (!projectId || state.readOnly || state.presentation || state.switchingProject) return null;
  const source = state.nodes.find((n) => n.id === sourceNodeId);
  if (!source || source.data.archived) return null;

  const newId = `thought-route-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const pointerSummary = entry.contextPointers.length > 0
    ? `${copy.contextPointersPrefix}${entry.contextPointers.map((p) => `${p.label} (${p.ref})`).join(copy.contextPointersSep)}`
    : '';
  const draftText = `/${entry.skill} ${entry.prefillPrompt}${pointerSummary}`;
  const workspaceId = source.data.questionDraft?.workspaceId
    ?? inheritedCanvasWorkspace(projectId, [sourceNodeId], state.nodes)
    ?? state.phytoryWorkspaceId
    ?? undefined;

  const existingRightSiblings = state.edges
    .filter((e) => e.source === sourceNodeId && e.data.edgeRole !== 'dependency' && e.data.edgeRole !== 'provenance')
    .length;

  const position = {
    x: Math.round(source.position.x + NODE_WIDTH + 96),
    y: Math.round(source.position.y + existingRightSiblings * 180),
  };

  const newNode = {
    id: newId,
    position,
    data: {
      kind: 'thought' as const,
      question: draftText,
      response: '',
      summary: entry.label,
      topic: `/${entry.skill}`,
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: entry.rationale,
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      createdAt: now,
      modifiedAt: now,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: true,
      isEvaluator: false,
      importSource: false,
      draftSkill: entry.skill,
      dshPreset: source.data.dshPreset ?? 'standard',
      dshModel: source.data.dshModel,
      dshTurnState: 'draft' as const,
      questionDraft: {
        version: 1 as const,
        requestId: newId,
        projectId,
        composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
        question: draftText,
        branchDraftText: draftText,
        intent: 'branch' as const,
        branchParentNodeId: sourceNodeId,
        sourceNodeIds: [sourceNodeId],
        sourceSnapshots: [],
        contextText: draftText,
        ...(workspaceId ? { workspaceId } : {}),
        createdAt: now,
        updatedAt: now,
      },
    },
  };

  const newEdge = {
    id: `route-thought:${sourceNodeId}->${newId}`,
    source: sourceNodeId,
    target: newId,
    data: {
      isCrossLink: false,
      edgeRole: 'thought' as const,
      createdAt: now,
    },
  };

  useWorkbench.setState((current) => ({
    nodes: [...current.nodes, newNode],
    edges: [...current.edges, newEdge],
    selectedIds: [newId],
    selectedId: newId,
    dirty: true,
    revision: current.revision + 1,
  }));
  useWorkbench.getState().focusNode(newId, { draftInput: true });
  return newId;
}

function ensureProvenanceEdge(sourceNodeId: string, targetNodeId: string): void {
  const edgeId = `prov-route:${sourceNodeId}->${targetNodeId}`;
  useWorkbench.setState((current) => {
    const liveSource = current.nodes.find((n) => n.id === sourceNodeId);
    if (current.readOnly || current.presentation || current.switchingProject || !liveSource || liveSource.data.archived) {
      return current;
    }
    const exists = current.edges.some(
      (e) => e.source === sourceNodeId && e.target === targetNodeId && e.data.edgeRole === 'provenance',
    );
    if (exists) return current;
    return {
      edges: [
        ...current.edges,
        {
          id: edgeId,
          source: sourceNodeId,
          target: targetNodeId,
          data: {
            isCrossLink: true,
            edgeRole: 'provenance' as const,
            createdAt: new Date().toISOString(),
          },
        },
      ],
      dirty: true,
      revision: current.revision + 1,
    };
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
  const copy = getCollabAndGatesCopy(wb.locale).router;
  const source = wb.nodes.find((n) => n.id === nodeId);
  if (wb.readOnly || wb.presentation || wb.switchingProject || source?.data.archived) return;

  if (entry.actionKind === 'work-item') {
    const wsId = wb.phytoryWorkspaceId
      ?? (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [nodeId], wb.nodes) : undefined)
      ?? undefined;

    if (!wsId || !wb.phytorySnapshot?.initialized) {
      wb.openWorkspaceInitPrompt({
        command: `/${entry.skill}`,
        reason: !wsId
          ? copy.needBindWorkspaceReason
          : copy.needInitWorkspaceReason,
        pendingText: `/${entry.skill} ${entry.prefillPrompt}`,
        sourceNodeId: nodeId,
      });
      return;
    }

    // 1. Open existing matched work item if present
    if (entry.workItemId && wb.phytorySnapshot.workItems.some((item) => item.id === entry.workItemId)) {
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
    if (latestWb.readOnly || latestWb.presentation || latestWb.switchingProject || !liveSource || liveSource.data.archived) {
      return;
    }
    latestWb.applyPhytorySnapshot(created.snapshot);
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
  const storeReadOnly = useWorkbench((s) => s.readOnly || s.presentation || s.switchingProject);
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
