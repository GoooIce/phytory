import { useState } from 'react';
import type { HandoffPacket } from '../../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import { writeClipboardText } from '../lib/browser-compat.ts';
import {
  archiveHandoffPacketApi,
  buildFreshHandoffCanvasAddition,
  continueHandoffInAppApi,
  exportHandoffPacketApi,
} from '../lib/phytory-handoff-client.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';

/**
 * Compact inline `/handoff` envelope panel (Spec #33, Ticket #48).
 * Supports:
 *   - Default `.phytory/runtime/handoffs/` (or `$TMPDIR` when unbound) with one-click archive to `.phytory/artifacts/handoffs/`
 *   - Exit 1: In-app Fresh top-level session launch linked by non-blocking provenance edge
 *   - Exit 2: Portable `$TMPDIR` export & redacted Markdown copy
 */
export function HandoffPanel({
  nodeId,
  packet,
  markdown,
  workspaceId,
  readOnly: readOnlyProp,
  onClose,
}: {
  nodeId: string;
  packet: HandoffPacket;
  markdown?: string;
  workspaceId?: string | null;
  readOnly?: boolean;
  onClose: () => void;
}) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [lastExportPath, setLastExportPath] = useState<string | null>(packet.exportPath ?? null);
  const locale = useWorkbench((s) => s.locale);
  const copy = getCollabAndGatesCopy(locale).handoff;
  const notify = useWorkbench((s) => s.notify);
  const storeReadOnly = useWorkbench((s) => !canWriteGraph(s, 'graph-edit').ok);
  const archived = useWorkbench((s) => Boolean(s.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);

  const storageLabel = packet.storageTier === 'artifact'
    ? copy.storageArtifact
    : packet.storageTier === 'runtime'
      ? copy.storageRuntime
      : copy.storageTmpdir;

  const handleArchive = async () => {
    if (readOnly || !workspaceId || !packet.relativePath || busyAction) return;
    setBusyAction('archive');
    try {
      const archived = await archiveHandoffPacketApi(workspaceId, packet.relativePath);
      useWorkbench.getState().updateNodeData(nodeId, {
        handoffPacket: archived.packet,
        handoffMarkdown: archived.markdown,
      }, false);
      notify('success', copy.notifyArchived(archived.relativePath ?? ''));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : copy.notifyArchiveFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const handleContinueInApp = async () => {
    if (busyAction || readOnly) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setBusyAction('continue');
    try {
      const launched = await continueHandoffInAppApi({
        workspaceId: workspaceId ?? null,
        relativePath: packet.relativePath,
        packet,
        sourceNodeId: nodeId,
      });
      const tx = useWorkbench.getState().transactGraph(
        'graph-edit',
        {
          projectId: capturedProjectId,
          bindingEpoch: capturedEpoch,
          targetNodeIds: [nodeId],
        },
        (state) => {
          const liveSource = state.nodes.find((n) => n.id === nodeId);
          if (!liveSource || liveSource.data.archived) return null;
          const { node: freshNode, provenanceEdge } = buildFreshHandoffCanvasAddition({
            sourceNode: liveSource,
            packet: launched.packet,
            markdown: launched.markdown,
            freshSessionId: launched.sessionId,
            handoffPrompt: launched.handoffPrompt,
          });
          return {
            nodes: [...state.nodes, freshNode],
            edges: provenanceEdge ? [...state.edges, provenanceEdge] : state.edges,
            selectedId: freshNode.id,
            selectedIds: [freshNode.id],
            markDirty: true,
            bumpRevision: true,
          };
        },
      );
      if (tx.ok && tx.changed) {
        notify('success', copy.notifyContinued(launched.sessionId));
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : copy.notifyContinueFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportTmpdir = async () => {
    if (readOnly || busyAction) return;
    setBusyAction('export');
    try {
      const exported = await exportHandoffPacketApi({
        workspaceId: workspaceId ?? null,
        relativePath: packet.relativePath,
        packet,
      });
      setLastExportPath(exported.exportPath);
      useWorkbench.getState().updateNodeData(nodeId, {
        handoffPacket: exported.packet,
        handoffMarkdown: exported.markdown,
      }, false);
      notify('success', copy.notifyExported(exported.exportPath, exported.packet.redactionSummary.totalRedacted));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : copy.notifyExportFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyMarkdown = async () => {
    if (busyAction) return;
    setBusyAction('copy');
    try {
      let text = markdown ?? '';
      if (!text) {
        const exported = await exportHandoffPacketApi({
          workspaceId: workspaceId ?? null,
          relativePath: packet.relativePath,
          packet,
        });
        text = exported.markdown;
      }
      await writeClipboardText(text);
      notify('success', copy.notifyCopied(packet.redactionSummary.totalRedacted));
    } catch {
      notify('info', copy.notifyCopyFallback);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      className="wb-handoff-panel nodrag nopan"
      data-handoff-panel={nodeId}
      data-handoff-storage-tier={packet.storageTier}
      aria-label={copy.panelAriaLabel}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-handoff-head">
        <strong>{copy.panelTitle}</strong>
        <span className="wb-handoff-pill" data-handoff-tier-badge={packet.storageTier}>
          {storageLabel}
        </span>
        <span className="wb-handoff-pill is-safe" data-handoff-redacted-count={packet.redactionSummary.totalRedacted}>
          {copy.redactedCount(packet.redactionSummary.totalRedacted)}
        </span>
        <span className="wb-spacer" />
        {!readOnly ? (
          <button type="button" className="wb-link-btn" data-handoff-close={nodeId} onClick={onClose}>
            {copy.collapseBtn}
          </button>
        ) : null}
      </div>

      <p className="wb-handoff-summary" data-handoff-summary={nodeId}>{packet.summary}</p>

      {packet.relativePath ? (
        <div className="wb-handoff-path" data-handoff-path={packet.relativePath}>
          <span>{copy.fileLabel}</span><code>{packet.relativePath}</code>
        </div>
      ) : null}

      {lastExportPath ? (
        <div className="wb-handoff-path" data-handoff-export-path={lastExportPath}>
          <span>{copy.exportPathLabel}</span><code>{lastExportPath}</code>
        </div>
      ) : null}

      {packet.pointers.length > 0 ? (
        <div className="wb-handoff-pointers">
          <span className="wb-handoff-label">{copy.pointersLabel}</span>
          <div className="wb-handoff-chips">
            {packet.pointers.map((ptr, idx) => (
              <span key={`${ptr.ref}-${idx}`} className="wb-handoff-chip">
                [{ptr.kind}] {ptr.label}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className="wb-handoff-skills" data-handoff-suggested-skills={nodeId}>
        <span className="wb-handoff-label">{copy.suggestedSkillsLabel}</span>
        <div className="wb-handoff-chips">
          {packet.suggestedSkills.map((item) => (
            <span key={item.skill} className="wb-handoff-chip is-skill" title={item.reason}>
              /{item.skill}
            </span>
          ))}
        </div>
      </div>

      <div className="wb-handoff-actions">
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--primary"
          data-handoff-continue-btn={nodeId}
          disabled={busyAction !== null || readOnly}
          onClick={() => void handleContinueInApp()}
        >
          {busyAction === 'continue' ? copy.continuingBtn : copy.continueBtn}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          data-handoff-export-btn={nodeId}
          disabled={busyAction !== null || readOnly}
          onClick={() => void handleExportTmpdir()}
        >
          {busyAction === 'export' ? copy.exportingBtn : copy.exportBtn}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          data-handoff-copy-btn={nodeId}
          disabled={busyAction !== null}
          onClick={() => void handleCopyMarkdown()}
        >
          {copy.copyMarkdownBtn}
        </button>
        {packet.storageTier === 'runtime' && workspaceId && packet.relativePath ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-handoff-archive-btn={nodeId}
            disabled={busyAction !== null || readOnly}
            onClick={() => void handleArchive()}
          >
            {busyAction === 'archive' ? copy.archivingBtn : copy.archiveBtn}
          </button>
        ) : null}
      </div>
    </section>
  );
}
