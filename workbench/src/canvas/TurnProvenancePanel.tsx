import { useMemo } from 'react';
import { findMountedWorkspacePathNode } from '../lib/canvas-mention-autocomplete.ts';
import { formatPageRangesSummary } from '../lib/materials/page-ranges.ts';
import { formatFrozenColumnLabels } from '../lib/materials/plugins/table.ts';
import { formatExcerptProvenance } from '../lib/materials/reference-submission-gate.ts';
import type { FrozenTableCitation, SourceHighlightTarget } from '../lib/materials/types.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import {
  sanitizeMaterialSnapshotForProvenance,
  type ToolReadReceiptEntry,
  type ToolReadReceiptRange,
} from '../lib/provenance-types.ts';
import { buildSourceHighlightFromExcerpt, readSourceExcerptProvenance } from '../lib/research-excerpt.ts';
import type { ResearchMaterialSnapshot } from '../lib/research-material-snapshot.ts';
import type { ResearchSubmissionSnapshot } from '../lib/structured-research/index.ts';
import { isUnsentCanvasDraftNode } from '../lib/canvas-drafts.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import { useWorkbench } from '../store.ts';

/** Focus and select an upstream canvas node from the provenance panel. */
export function navigateProvenanceNode(nodeId: string): boolean {
  const state = useWorkbench.getState();
  const target = state.nodes.find(n => n.id === nodeId && !n.data.archived);
  if (!target) return false;
  state.select(target.id);
  state.focusNode(target.id);
  return true;
}

/** Open a mounted Reference Source card in the single-instance Source Reader (or focus fallback). */
export function navigateProvenanceMaterial(nodeId: string): boolean {
  const state = useWorkbench.getState();
  const target = state.nodes.find(n => n.id === nodeId && !n.data.archived);
  if (!target) return false;
  if (target.data.kind === 'file') {
    state.openSourceReader(target.id);
    return true;
  }
  state.select(target.id);
  state.focusNode(target.id);
  return true;
}

/** Open a Source Excerpt's originating Reference Source at its highlight anchor in Source Reader (or focus excerpt). */
export function navigateProvenanceExcerpt(
  material: Extract<ResearchMaterialSnapshot, { kind: 'excerpt' }>,
): boolean {
  const state = useWorkbench.getState();
  const normalized = readSourceExcerptProvenance(material.provenance);
  const sourceNodeId = normalized?.sourceNodeId;
  if (sourceNodeId) {
    const sourceNode = state.nodes.find(n => n.id === sourceNodeId && !n.data.archived && n.data.kind === 'file');
    if (sourceNode) {
      const highlight = buildSourceHighlightFromExcerpt(material.nodeId, material.text, material.provenance);
      if (highlight) {
        state.openSourceReader(sourceNode.id, {
          ...(highlight.entryId ? { entryId: highlight.entryId } : {}),
          highlight,
        });
      } else {
        state.openSourceReader(sourceNode.id);
      }
      return true;
    }
  }
  return navigateProvenanceNode(material.nodeId);
}

/** Open a workspace path from a tool-read receipt in the single-instance Source Reader when mounted on canvas. */
export function navigateProvenanceReceiptFile(
  entry: Pick<ToolReadReceiptEntry, 'path' | 'lineRange' | 'pageRange'>,
): boolean {
  if (!entry.path) return false;
  const state = useWorkbench.getState();
  const mounted = findMountedWorkspacePathNode(state.nodes, entry.path);
  if (!mounted || mounted.data.archived || mounted.data.kind !== 'file') return false;
  if (entry.lineRange || entry.pageRange) {
    const highlight: SourceHighlightTarget = {
      filename: mounted.data.workspacePath?.split('/').pop() ?? entry.path.split('/').pop(),
      ...(mounted.data.fileVersion ? { fileVersion: mounted.data.fileVersion } : {}),
      anchor: {
        ...(entry.lineRange ? { startLine: entry.lineRange.start, endLine: entry.lineRange.end } : {}),
        ...(entry.pageRange ? { page: entry.pageRange.start } : {}),
      },
    };
    state.openSourceReader(mounted.id, { highlight });
  } else {
    state.openSourceReader(mounted.id);
  }
  return true;
}

function formatRangeBadge(prefix: 'L' | 'p.', range?: ToolReadReceiptRange): string | null {
  if (!range) return null;
  if (range.start === range.end) return `${prefix}${range.start}`;
  return prefix === 'L' ? `L${range.start}–L${range.end}` : `p.${range.start}–${range.end}`;
}

function formatShortHash(value?: string): string | null {
  if (!value) return null;
  const clean = value.trim();
  if (!clean) return null;
  return clean.length > 10 ? clean.slice(0, 10) : clean;
}

function formatMaterialRangeNote(
  material: Extract<ResearchMaterialSnapshot, { kind: 'file-ref' }>,
  locale: 'zh' | 'en' = 'zh',
): string | null {
  const en = locale === 'en';
  const parts: string[] = [];
  const pageLabel = formatPageRangesSummary(material.structuralRange?.pageRanges, locale);
  if (pageLabel) parts.push(pageLabel);
  if (material.structuralRange?.activeSheet) {
    parts.push(en ? `Sheet ${material.structuralRange.activeSheet}` : `工作表 ${material.structuralRange.activeSheet}`);
  }
  const ftList: FrozenTableCitation[] = Array.isArray(material.frozenTables) && material.frozenTables.length > 0
    ? material.frozenTables
    : (material.frozenTable ? [material.frozenTable] : []);
  const colLabels = ftList.length > 0
    ? ftList.flatMap(ft => formatFrozenColumnLabels(ft, locale))
    : material.selectedColumns;
  if (colLabels.length > 0) {
    const preview = colLabels.length > 4
      ? (en
        ? `${colLabels.slice(0, 4).join(', ')} (+${colLabels.length - 4} more)`
        : `${colLabels.slice(0, 4).join('、')} 等 ${colLabels.length} 列`)
      : colLabels.join(en ? ', ' : '、');
    parts.push(en ? `Columns: ${preview}` : `选列：${preview}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function strategyBadgeLabel(
  strategyKind: 'continue' | 'fork' | 'create',
  hasInputs: boolean,
  locale: 'zh' | 'en',
): { text: string; tone: 'carry' | 'citation' | 'neutral' } {
  const p = getCanvasCopy(locale).provenance;
  if (strategyKind === 'continue') return { text: p.strategyContinue, tone: 'carry' };
  if (strategyKind === 'fork') return { text: p.strategyFork, tone: 'carry' };
  if (hasInputs) return { text: p.strategyCitation, tone: 'citation' };
  return { text: p.strategyStandalone, tone: 'neutral' };
}

/**
 * Independent, always-visible deterministic provenance section in CanvasRightDrawer (ADR-0012 §3 / Ticket #111).
 * Strictly separates Layer 1 (frozen deterministic input snapshot) from Layer 2 (host JSONL tool-read receipts),
 * completely decoupled from model-authored inline citations.
 * When both layers are empty (standalone / legacy turns), collapses into a single compact status line (ADR-0030 F12).
 */
export function TurnProvenancePanel({ node }: { node: WorkbenchNode }) {
  const nodes = useWorkbench(state => state.nodes);
  const locale = useWorkbench(state => state.locale);
  const p = getCanvasCopy(locale).provenance;
  const requestAnchor = useMemo(
    () => (node.data.canvasAnswer?.requestNodeId
      ? nodes.find(item => item.id === node.data.canvasAnswer?.requestNodeId)
      : undefined),
    [node.data.canvasAnswer?.requestNodeId, nodes],
  );
  const provenance = node.data.turnProvenance ?? requestAnchor?.data.turnProvenance;
  const receipt = node.data.toolReadReceipt ?? requestAnchor?.data.toolReadReceipt;
  const legacySendSnapshot = useMemo(() => {
    const raw = node.data.researchSendSnapshot ?? requestAnchor?.data.researchSendSnapshot;
    if (!raw || typeof raw !== 'object') return null;
    const candidate = raw as Partial<ResearchSubmissionSnapshot>;
    if (candidate.version !== 1 || !Array.isArray(candidate.materials)) return null;
    return candidate;
  }, [node.data.researchSendSnapshot, requestAnchor?.data.researchSendSnapshot]);

  const activeNodeById = useMemo(() => {
    const map = new Map<string, WorkbenchNode>();
    for (const item of nodes) {
      if (!item.data.archived) map.set(item.id, item);
    }
    return map;
  }, [nodes]);

  const effectiveMaterials = useMemo<ResearchMaterialSnapshot[]>(() => {
    if (provenance) return provenance.materials;
    if (!legacySendSnapshot?.materials) return [];
    return legacySendSnapshot.materials
      .map(sanitizeMaterialSnapshotForProvenance)
      .filter((item): item is ResearchMaterialSnapshot => item !== undefined);
  }, [provenance, legacySendSnapshot]);

  const materialNodeIds = useMemo(
    () => new Set(effectiveMaterials.map(item => item.nodeId)),
    [effectiveMaterials],
  );

  const shortCodeByNodeId = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of provenance?.nodes ?? []) {
      if (item.shortCode) map.set(item.nodeId, item.shortCode);
    }
    for (const entry of provenance?.shortCodeIndex ?? []) {
      if (entry.nodeId && !map.has(entry.nodeId)) map.set(entry.nodeId, entry.code);
    }
    return map;
  }, [provenance]);

  const carryParent = useMemo(() => {
    if (!provenance?.carryParentNodeId) return null;
    const entry = provenance.nodes.find(
      item => item.nodeId === provenance.carryParentNodeId && item.passMode === 'session-carry',
    );
    return {
      nodeId: provenance.carryParentNodeId,
      sessionId: provenance.carryParentSessionId,
      shortCode: entry?.shortCode ?? shortCodeByNodeId.get(provenance.carryParentNodeId),
      title: entry?.title ?? activeNodeById.get(provenance.carryParentNodeId)?.data.question.split('\n')[0] ?? provenance.carryParentNodeId,
      artifactPaths: entry?.artifactPaths,
    };
  }, [provenance, activeNodeById, shortCodeByNodeId]);

  const citedNodes = useMemo(() => {
    if (!provenance) return [];
    return provenance.nodes.filter(
      item => item.passMode === 'output-citation' && !materialNodeIds.has(item.nodeId),
    );
  }, [provenance, materialNodeIds]);

  const fileMaterials = useMemo(
    () => effectiveMaterials.filter(
      (item): item is Extract<ResearchMaterialSnapshot, { kind: 'file-ref' | 'unavailable' }> =>
        item.kind === 'file-ref' || item.kind === 'unavailable',
    ),
    [effectiveMaterials],
  );

  const excerptMaterials = useMemo(
    () => effectiveMaterials.filter(
      (item): item is Extract<ResearchMaterialSnapshot, { kind: 'excerpt' }> => item.kind === 'excerpt',
    ),
    [effectiveMaterials],
  );

  const inlineMentions = provenance?.inlineWorkspaceMentions ?? [];
  const hasAnyInputs = Boolean(
    carryParent
    || citedNodes.length > 0
    || fileMaterials.length > 0
    || excerptMaterials.length > 0
    || inlineMentions.length > 0,
  );

  const modeBadge = provenance
    ? strategyBadgeLabel(provenance.strategyKind, hasAnyInputs, locale)
    : (legacySendSnapshot ? { text: p.strategyLegacy, tone: 'neutral' as const } : null);

  const receiptEntries = useMemo(() => receipt?.entries ?? [], [receipt]);
  const receiptGroups = useMemo(() => {
    const fileReads: ToolReadReceiptEntry[] = [];
    const commands: ToolReadReceiptEntry[] = [];
    const writes: ToolReadReceiptEntry[] = [];
    const evidences: ToolReadReceiptEntry[] = [];
    const mcpReads: ToolReadReceiptEntry[] = [];
    const memoryReads: ToolReadReceiptEntry[] = [];
    const screenInkSnapshots: ToolReadReceiptEntry[] = [];
    let okFileReads = 0;
    let errorCount = 0;
    for (const entry of receiptEntries) {
      if (entry.status === 'error') errorCount += 1;
      if (entry.kind === 'file-read') {
        fileReads.push(entry);
        if (entry.status === 'ok') okFileReads += 1;
      } else if (entry.kind === 'command') {
        commands.push(entry);
      } else if (entry.kind === 'artifact-write') {
        writes.push(entry);
      } else if (entry.kind === 'evidence') {
        evidences.push(entry);
      } else if (entry.kind === 'mcp-read') {
        mcpReads.push(entry);
      } else if (entry.kind === 'memory-read') {
        memoryReads.push(entry);
      } else if (entry.kind === 'screen-ink-snapshot') {
        screenInkSnapshots.push(entry);
      }
    }
    return { fileReads, commands, writes, evidences, mcpReads, memoryReads, screenInkSnapshots, okFileReads, errorCount };
  }, [receiptEntries]);

  const isRunning = node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting';
  const convention = legacySendSnapshot?.convention ?? null;
  const bothEmpty = !hasAnyInputs && !convention && receiptEntries.length === 0;

  if (isUnsentCanvasDraftNode(node)) {
    return null;
  }

  if (bothEmpty) {
    const compactText = isRunning && !receipt
      ? p.compactRunning
      : !provenance
        ? p.compactNoRecord
        : p.compactEmpty;
    return (
      <section
        className="wb-drawer-section wb-provenance-panel is-compact-empty"
        data-drawer-provenance-panel=""
        data-provenance-compact-empty="true"
        aria-label={p.aria}
      >
        <div className="wb-provenance-compact-line" data-provenance-no-tool-reads="">
          <span>{compactText}</span>
          {modeBadge ? (
            <span className={`wb-provenance-mode-badge is-${modeBadge.tone}`} data-provenance-mode={modeBadge.tone}>
              {modeBadge.text}
            </span>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section
      className="wb-drawer-section wb-provenance-panel"
      data-drawer-provenance-panel=""
      aria-label={p.aria}
    >
      <div className="wb-drawer-section-head">
        <div className="wb-drawer-section-title wb-provenance-heading">{p.title}</div>
        {modeBadge ? (
          <span className={`wb-provenance-mode-badge is-${modeBadge.tone}`} data-provenance-mode={modeBadge.tone}>
            {modeBadge.text}
          </span>
        ) : null}
      </div>

      {/* Layer 1: Deterministic Frozen Input Snapshot */}
      <div className="wb-provenance-block" data-provenance-input-snapshot="">
        <div className="wb-provenance-subhead">
          <span>{p.inputSnapshot}</span>
          {provenance?.capturedAt ? (
            <span className="wb-provenance-meta-mono wb-tabular">{p.frozenBeforeSend}</span>
          ) : null}
        </div>

        {!provenance && !hasAnyInputs ? (
          <div className="wb-provenance-empty">{p.noInputRecorded}</div>
        ) : !hasAnyInputs ? (
          <div className="wb-provenance-empty">{p.noUpstreamInput}</div>
        ) : (
          <div className="wb-provenance-groups">
            {carryParent ? (
              <div className="wb-provenance-group" data-provenance-carry-parent="">
                <div className="wb-provenance-group-label">{p.carryParentGroup}</div>
                <div className="wb-provenance-row">
                  {activeNodeById.has(carryParent.nodeId) ? (
                    <button
                      type="button"
                      className="wb-provenance-link-btn"
                      data-provenance-focus-node={carryParent.nodeId}
                      onClick={() => { navigateProvenanceNode(carryParent.nodeId); }}
                    >
                      {carryParent.shortCode ? (
                        <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={carryParent.shortCode}>
                          [{carryParent.shortCode}]
                        </code>
                      ) : null}
                      <span className="wb-provenance-row-title">{carryParent.title}</span>
                      <span className="wb-provenance-action-hint">{p.locateNode}</span>
                    </button>
                  ) : (
                    <span className="wb-provenance-row-title is-muted">
                      {carryParent.shortCode ? (
                        <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={carryParent.shortCode}>
                          [{carryParent.shortCode}]
                        </code>
                      ) : null}
                      {carryParent.title}{p.removedFromCanvas}
                    </span>
                  )}
                  {carryParent.sessionId ? (
                    <div className="wb-provenance-meta-line">
                      <code className="wb-provenance-code wb-tabular">{locale === 'en' ? `Session ${carryParent.sessionId}` : `会话 ${carryParent.sessionId}`}</code>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {citedNodes.length > 0 ? (
              <div className="wb-provenance-group" data-provenance-cited-nodes="">
                <div className="wb-provenance-group-label">{p.citedNodesGroup(citedNodes.length)}</div>
                <ul className="wb-provenance-list">
                  {citedNodes.map(item => {
                    const liveExists = activeNodeById.has(item.nodeId);
                    const code = item.shortCode ?? shortCodeByNodeId.get(item.nodeId);
                    return (
                      <li key={item.nodeId} className="wb-provenance-row">
                        {liveExists ? (
                          <button
                            type="button"
                            className="wb-provenance-link-btn"
                            data-provenance-focus-node={item.nodeId}
                            onClick={() => { navigateProvenanceNode(item.nodeId); }}
                          >
                            {code ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={code}>
                                [{code}]
                              </code>
                            ) : null}
                            <span className="wb-provenance-row-title">{item.title}</span>
                            <span className="wb-provenance-action-hint">{p.locateNode}</span>
                          </button>
                        ) : (
                          <span className="wb-provenance-row-title is-muted">
                            {code ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={code}>
                                [{code}]
                              </code>
                            ) : null}
                            {item.title}{p.removedFromCanvas}
                          </span>
                        )}
                        {item.artifactPaths && item.artifactPaths.length > 0 ? (
                          <div className="wb-provenance-meta-line">
                            {item.artifactPaths.map(artifactPath => (
                              <code key={artifactPath} className="wb-provenance-code wb-tabular">
                                @{artifactPath}
                              </code>
                            ))}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {fileMaterials.length > 0 ? (
              <div className="wb-provenance-group" data-provenance-materials="">
                <div className="wb-provenance-group-label">{p.materialsGroup(fileMaterials.length)}</div>
                <ul className="wb-provenance-list">
                  {fileMaterials.map(mat => {
                    const liveFile = activeNodeById.get(mat.nodeId);
                    const canOpenReader = liveFile?.data.kind === 'file';
                    if (mat.kind === 'unavailable') {
                      return (
                        <li key={mat.nodeId} className="wb-provenance-row">
                          <div className="wb-provenance-row-title is-muted">{mat.name}</div>
                          <div className="wb-provenance-meta-line is-danger">{mat.explanation}</div>
                        </li>
                      );
                    }
                    const rangeNote = formatMaterialRangeNote(mat, locale);
                    const shortVer = formatShortHash(mat.version);
                    const code = shortCodeByNodeId.get(mat.nodeId);
                    return (
                      <li key={mat.nodeId} className="wb-provenance-row">
                        {canOpenReader ? (
                          <button
                            type="button"
                            className="wb-provenance-link-btn"
                            data-provenance-open-source={mat.nodeId}
                            onClick={() => { navigateProvenanceMaterial(mat.nodeId); }}
                          >
                            {code ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={code}>
                                [{code}]
                              </code>
                            ) : null}
                            <span className="wb-provenance-row-title">{mat.name}</span>
                            <span className="wb-provenance-action-hint">{p.openInReader}</span>
                          </button>
                        ) : (
                          <span className="wb-provenance-row-title is-muted">
                            {code ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={code}>
                                [{code}]
                              </code>
                            ) : null}
                            {mat.name}{p.unmounted}
                          </span>
                        )}
                        <div className="wb-provenance-meta-line">
                          {mat.resolvedPath ? (
                            <code className="wb-provenance-code wb-tabular">@{mat.resolvedPath}</code>
                          ) : null}
                          {shortVer ? (
                            <code className="wb-provenance-hash wb-tabular" title={mat.version}>
                              v:{shortVer}
                            </code>
                          ) : null}
                        </div>
                        {rangeNote ? (
                          <div className="wb-provenance-meta-text">{rangeNote}</div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {excerptMaterials.length > 0 ? (
              <div className="wb-provenance-group" data-provenance-excerpts="">
                <div className="wb-provenance-group-label">{p.excerptsGroup(excerptMaterials.length)}</div>
                <ul className="wb-provenance-list">
                  {excerptMaterials.map(mat => {
                    const parsedExc = readSourceExcerptProvenance(mat.provenance);
                    const originFile = parsedExc?.sourceNodeId ? activeNodeById.get(parsedExc.sourceNodeId) : undefined;
                    const canOpenReader = originFile?.data.kind === 'file';
                    const canFocusCard = activeNodeById.has(mat.nodeId);
                    const canNavigate = canOpenReader || canFocusCard;
                    const anchorNote = formatExcerptProvenance(mat.provenance, locale);
                    const snippet = mat.text.length > 100 ? `${mat.text.slice(0, 100)}…` : mat.text;
                    const code = shortCodeByNodeId.get(mat.nodeId);
                    return (
                      <li key={mat.nodeId} className="wb-provenance-row">
                        {canNavigate ? (
                          <button
                            type="button"
                            className="wb-provenance-link-btn"
                            data-provenance-open-excerpt={mat.nodeId}
                            onClick={() => { navigateProvenanceExcerpt(mat); }}
                          >
                            {code ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={code}>
                                [{code}]
                              </code>
                            ) : null}
                            <span className="wb-provenance-row-title">{snippet || (locale === 'en' ? 'Source excerpt' : '资料摘录')}</span>
                            <span className="wb-provenance-action-hint">
                              {canOpenReader ? p.locateInReader : p.locateExcerpt}
                            </span>
                          </button>
                        ) : (
                          <span className="wb-provenance-row-title is-muted">
                            {code ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={code}>
                                [{code}]
                              </code>
                            ) : null}
                            {snippet || (locale === 'en' ? 'Source excerpt' : '资料摘录')}
                          </span>
                        )}
                        <div className="wb-provenance-meta-text">{anchorNote}</div>
                        {mat.persistedPath ? (
                          <div className="wb-provenance-meta-line">
                            <code className="wb-provenance-code wb-tabular">@{mat.persistedPath}</code>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {inlineMentions.length > 0 ? (
              <div className="wb-provenance-group" data-provenance-inline-mentions="">
                <div className="wb-provenance-group-label">{p.inlineMentionsGroup(inlineMentions.length)}</div>
                <ul className="wb-provenance-list">
                  {inlineMentions.map(item => {
                    const liveMounted = (item.mountedNodeId ? activeNodeById.get(item.mountedNodeId) : undefined)
                      ?? findMountedWorkspacePathNode(nodes, item.path);
                    const canOpenReader = liveMounted?.data.kind === 'file' && !liveMounted.data.archived;
                    const displayPath = `@${item.path}${item.isDirectory ? '/' : ''}`;
                    const shortVer = formatShortHash(item.fileVersion ?? liveMounted?.data.fileVersion);
                    return (
                      <li key={`${item.path}:${item.isDirectory ? 'dir' : 'file'}`} className="wb-provenance-row">
                        {canOpenReader && liveMounted ? (
                          <button
                            type="button"
                            className="wb-provenance-link-btn"
                            data-provenance-open-source={liveMounted.id}
                            onClick={() => { navigateProvenanceMaterial(liveMounted.id); }}
                          >
                            {item.shortCode ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={item.shortCode}>
                                [{item.shortCode}]
                              </code>
                            ) : null}
                            <code className="wb-provenance-code wb-tabular">{displayPath}</code>
                            <span className="wb-provenance-action-hint">{p.openInReader}</span>
                          </button>
                        ) : (
                          <div className="wb-provenance-meta-line">
                            {item.shortCode ? (
                              <code className="wb-provenance-shortcode wb-tabular" data-provenance-shortcode={item.shortCode}>
                                [{item.shortCode}]
                              </code>
                            ) : null}
                            <code className="wb-provenance-code wb-tabular">{displayPath}</code>
                            <span className="wb-provenance-meta-text">{p.unmountedCanvas}</span>
                          </div>
                        )}
                        {shortVer ? (
                          <div className="wb-provenance-meta-line">
                            <code className="wb-provenance-hash wb-tabular">v:{shortVer}</code>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        )}

        {convention ? (
          <details className="wb-provenance-convention" data-provenance-convention="">
            <summary>{p.conventionSummary(convention.version)}</summary>
            <pre className="wb-provenance-convention-text">{convention.text}</pre>
          </details>
        ) : null}
      </div>

      {/* Layer 2: Deterministic Host JSONL Tool-Read Receipts */}
      <div className="wb-provenance-block" data-provenance-tool-receipts="">
        <div className="wb-provenance-subhead">
          <span>{p.toolReceipts}</span>
          {receiptEntries.length > 0 ? (
            <span className="wb-provenance-meta-mono wb-tabular">
              {[
                receiptGroups.okFileReads > 0 ? (locale === 'en' ? `Read ${receiptGroups.okFileReads}` : `已实读 ${receiptGroups.okFileReads}`) : '',
                receiptGroups.commands.length > 0 ? (locale === 'en' ? `Cmd ${receiptGroups.commands.length}` : `命令 ${receiptGroups.commands.length}`) : '',
                receiptGroups.writes.length > 0 ? (locale === 'en' ? `Write ${receiptGroups.writes.length}` : `写入 ${receiptGroups.writes.length}`) : '',
                receiptGroups.evidences.length > 0 ? (locale === 'en' ? `Evidence ${receiptGroups.evidences.length}` : `证据 ${receiptGroups.evidences.length}`) : '',
                receiptGroups.mcpReads.length > 0 ? (locale === 'en' ? `Lookup ${receiptGroups.mcpReads.length}` : `外部查库 ${receiptGroups.mcpReads.length}`) : '',
                receiptGroups.memoryReads.length > 0 ? (locale === 'en' ? `Memory ${receiptGroups.memoryReads.length}` : `时间轴记忆 ${receiptGroups.memoryReads.length}`) : '',
                receiptGroups.screenInkSnapshots.length > 0 ? (locale === 'en' ? `Ink ${receiptGroups.screenInkSnapshots.length}` : `屏幕标注 ${receiptGroups.screenInkSnapshots.length}`) : '',
                receiptGroups.errorCount > 0 ? (locale === 'en' ? `Err ${receiptGroups.errorCount}` : `失败 ${receiptGroups.errorCount}`) : '',
              ].filter(Boolean).join(' · ')}
            </span>
          ) : null}
        </div>

        {receiptEntries.length === 0 ? (
          <div className="wb-provenance-empty" data-provenance-no-tool-reads="">
            {isRunning && !receipt ? p.noToolReadsRunning : p.noToolReads}
          </div>
        ) : (
          <div className="wb-provenance-groups">
            {receiptGroups.fileReads.length > 0 ? (
              <div className="wb-provenance-group" data-receipt-group="file-read">
                <div className="wb-provenance-group-label">{p.fileReadsGroup(receiptGroups.fileReads.length)}</div>
                <ul className="wb-provenance-list">
                  {receiptGroups.fileReads.map(entry => {
                    const lineBadge = formatRangeBadge('L', entry.lineRange);
                    const pageBadge = formatRangeBadge('p.', entry.pageRange);
                    const mounted = entry.path ? findMountedWorkspacePathNode(nodes, entry.path) : undefined;
                    const canOpen = Boolean(mounted && !mounted.data.archived && mounted.data.kind === 'file');
                    return (
                      <li key={entry.id} className="wb-provenance-receipt-row" data-receipt-status={entry.status}>
                        <div className="wb-provenance-receipt-head">
                          <code className="wb-provenance-tool-tag">{entry.tool}</code>
                          <span className={`wb-provenance-status-pill is-${entry.status}`}>
                            {entry.status === 'ok' ? p.statusRead : p.statusError}
                          </span>
                          {lineBadge ? <code className="wb-provenance-range wb-tabular">{lineBadge}</code> : null}
                          {pageBadge ? <code className="wb-provenance-range wb-tabular">{pageBadge}</code> : null}
                        </div>
                        {entry.path ? (
                          canOpen ? (
                            <button
                              type="button"
                              className="wb-provenance-link-btn"
                              data-receipt-open-source={mounted!.id}
                              onClick={() => { navigateProvenanceReceiptFile(entry); }}
                            >
                              <code className="wb-provenance-code wb-tabular">{entry.path}</code>
                              <span className="wb-provenance-action-hint">{p.openInReader}</span>
                            </button>
                          ) : (
                            <code className="wb-provenance-code wb-tabular">{entry.path}</code>
                          )
                        ) : null}
                        {entry.status === 'error' && entry.errorDetail ? (
                          <div className="wb-provenance-error-note">{entry.errorDetail}</div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {receiptGroups.commands.length > 0 ? (
              <div className="wb-provenance-group" data-receipt-group="command">
                <div className="wb-provenance-group-label">{p.commandsGroup(receiptGroups.commands.length)}</div>
                <ul className="wb-provenance-list">
                  {receiptGroups.commands.map(entry => (
                    <li key={entry.id} className="wb-provenance-receipt-row" data-receipt-status={entry.status}>
                      <div className="wb-provenance-receipt-head">
                        <code className="wb-provenance-tool-tag">{entry.tool}</code>
                        <span className={`wb-provenance-status-pill is-${entry.status}`}>
                          {entry.status === 'ok' ? p.statusOk : p.statusError}
                        </span>
                      </div>
                      {entry.summary ? (
                        <code className="wb-provenance-code wb-provenance-cmd">{entry.summary}</code>
                      ) : null}
                      {entry.status === 'error' && entry.errorDetail ? (
                        <div className="wb-provenance-error-note">{entry.errorDetail}</div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {receiptGroups.writes.length > 0 ? (
              <div className="wb-provenance-group" data-receipt-group="artifact-write">
                <div className="wb-provenance-group-label">{p.writesGroup(receiptGroups.writes.length)}</div>
                <ul className="wb-provenance-list">
                  {receiptGroups.writes.map(entry => {
                    const mounted = entry.path ? findMountedWorkspacePathNode(nodes, entry.path) : undefined;
                    const canOpen = Boolean(mounted && !mounted.data.archived && mounted.data.kind === 'file');
                    return (
                      <li key={entry.id} className="wb-provenance-receipt-row" data-receipt-status={entry.status}>
                        <div className="wb-provenance-receipt-head">
                          <code className="wb-provenance-tool-tag">{entry.tool}</code>
                          <span className={`wb-provenance-status-pill is-${entry.status}`}>
                            {entry.status === 'ok' ? p.statusWritten : p.statusError}
                          </span>
                        </div>
                        {entry.path ? (
                          canOpen ? (
                            <button
                              type="button"
                              className="wb-provenance-link-btn"
                              data-receipt-open-source={mounted!.id}
                              onClick={() => { navigateProvenanceReceiptFile(entry); }}
                            >
                              <code className="wb-provenance-code wb-tabular">{entry.path}</code>
                              <span className="wb-provenance-action-hint">{p.openInReader}</span>
                            </button>
                          ) : (
                            <code className="wb-provenance-code wb-tabular">{entry.path}</code>
                          )
                        ) : null}
                        {entry.status === 'error' && entry.errorDetail ? (
                          <div className="wb-provenance-error-note">{entry.errorDetail}</div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {receiptGroups.evidences.length > 0 ? (
              <div className="wb-provenance-group" data-receipt-group="evidence">
                <div className="wb-provenance-group-label">{p.evidencesGroup(receiptGroups.evidences.length)}</div>
                <ul className="wb-provenance-list">
                  {receiptGroups.evidences.map(entry => (
                    <li key={entry.id} className="wb-provenance-receipt-row" data-receipt-status={entry.status}>
                      <div className="wb-provenance-receipt-head">
                        <code className="wb-provenance-tool-tag">{entry.tool}</code>
                        <span className={`wb-provenance-status-pill is-${entry.status}`}>
                          {entry.status === 'ok' ? p.statusSubmitted : p.statusError}
                        </span>
                        {entry.evidenceRecordId ? (
                          <code className="wb-provenance-range wb-tabular">{entry.evidenceRecordId}</code>
                        ) : null}
                      </div>
                      {entry.summary ? (
                        <div className="wb-provenance-meta-text">{entry.summary}</div>
                      ) : null}
                      {entry.status === 'error' && entry.errorDetail ? (
                        <div className="wb-provenance-error-note">{entry.errorDetail}</div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {receiptGroups.mcpReads.length > 0 ? (
              <div className="wb-provenance-group" data-receipt-group="mcp-read">
                <div className="wb-provenance-group-label">{p.mcpReadsGroup(receiptGroups.mcpReads.length)}</div>
                <ul className="wb-provenance-list">
                  {receiptGroups.mcpReads.map(entry => (
                    <li
                      key={entry.id}
                      className="wb-provenance-receipt-row"
                      data-receipt-status={entry.status}
                      data-receipt-provenance={entry.provenance ?? 'external/not_evidence'}
                    >
                      <div className="wb-provenance-receipt-head">
                        <code className="wb-provenance-tool-tag">{entry.tool}</code>
                        <span className={`wb-provenance-status-pill is-${entry.status}`}>
                          {entry.status === 'ok' ? p.statusLookedUp : p.statusError}
                        </span>
                        <code className="wb-provenance-range">external / not_evidence</code>
                      </div>
                      {entry.summary ? (
                        <div className="wb-provenance-meta-text">{entry.summary}</div>
                      ) : null}
                      {entry.status === 'error' && entry.errorDetail ? (
                        <div className="wb-provenance-error-note">{entry.errorDetail}</div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {receiptGroups.memoryReads.length > 0 ? (
              <div className="wb-provenance-group" data-receipt-group="memory-read">
                <div className="wb-provenance-group-label">{p.memoryReadsGroup(receiptGroups.memoryReads.length)}</div>
                <ul className="wb-provenance-list">
                  {receiptGroups.memoryReads.map(entry => (
                    <li
                      key={entry.id}
                      className="wb-provenance-receipt-row"
                      data-receipt-status={entry.status}
                      data-receipt-provenance={entry.provenance ?? 'desktop-timeline-memory'}
                    >
                      <div className="wb-provenance-receipt-head">
                        <code className="wb-provenance-tool-tag">{entry.tool}</code>
                        <span className={`wb-provenance-status-pill is-${entry.status}`}>
                          {entry.status === 'ok' ? p.statusRead : p.statusError}
                        </span>
                      </div>
                      {entry.summary ? (
                        <div className="wb-provenance-meta-text">{entry.summary}</div>
                      ) : null}
                      {entry.status === 'error' && entry.errorDetail ? (
                        <div className="wb-provenance-error-note">{entry.errorDetail}</div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {receiptGroups.screenInkSnapshots.length > 0 ? (
              <div className="wb-provenance-group" data-receipt-group="screen-ink-snapshot">
                <div className="wb-provenance-group-label">{p.screenInkSnapshotsGroup(receiptGroups.screenInkSnapshots.length)}</div>
                <ul className="wb-provenance-list">
                  {receiptGroups.screenInkSnapshots.map(entry => (
                    <li
                      key={entry.id}
                      className="wb-provenance-receipt-row"
                      data-receipt-status={entry.status}
                      data-receipt-provenance={entry.provenance ?? 'screen-ink'}
                    >
                      <div className="wb-provenance-receipt-head">
                        <code className="wb-provenance-tool-tag">{entry.tool}</code>
                        <span className={`wb-provenance-status-pill is-${entry.status}`}>
                          {entry.status === 'ok' ? p.statusCaptured : p.statusError}
                        </span>
                      </div>
                      {entry.summary ? (
                        <div className="wb-provenance-meta-text">{entry.summary}</div>
                      ) : null}
                      {entry.status === 'error' && entry.errorDetail ? (
                        <div className="wb-provenance-error-note">{entry.errorDetail}</div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
