import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import {
  GenerativeSurface,
  createBlockCatalog,
  defineBlockSpec,
  type SurfaceIntent,
} from '../lib/generative-surface/index.ts';
import { openBranchDraft, openThoughtDraft } from '../lib/canvas-draft-store.ts';
import type { CanvasViewAction, CanvasViewComponent } from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import { canvasViewNodeId, canvasViewOrder, canvasViewRequest, savedCanvasView, type CanvasViewReceipt, type SavedCanvasView } from '../lib/canvas-composed-view.ts';
import { canvasViewFigure, resolveCanvasViewMaterial, resolveCanvasViewPair, type CanvasViewMaterial, type CanvasViewPairSelection } from '../lib/canvas-view-material.ts';
import {
  investigationVerification,
  projectComposedViewResearchPreview,
  resolveResearchRecord,
} from '../lib/structured-research/index.ts';
import { canWriteGraph, useWorkbench } from '../store.ts';
import { nodeDisplayTitle, stripMarkdown } from '../lib/model.ts';
import { getCanvasCopy, localizeComposedBlockKind, localizeComposedPresetLabel } from '../lib/canvas-i18n.ts';
import { executionKey, useCanvasExecutions } from '../lib/canvas-turn/index.ts';
import { GENERATIVE_ARTIFACT_EXTENSION_TYPE } from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import { GenerativeArtifactSurface } from '../components/generative/GenerativeArtifactSurface.tsx';
import { emitOpenCardFullscreen } from '../lib/drawer-shell-sync.ts';
import { extractGenerativeArtifactRefFromPayload } from '../lib/generative-artifacts-client.ts';
import { emitOpenDrawer } from '../lib/host-environment-port.ts';
import { useIsActiveDrawerNode } from './CanvasSemanticContexts.tsx';
import { executionLabel } from '../lib/canvas-execution-state.ts';
import { evidenceAnatomy } from '../lib/evidence/anatomy.ts';
import type { EvidenceRecord } from '../lib/evidence/types.ts';
import { useCurrentRelationReading } from '../evidence/CurrentRelationReading.tsx';
import { EvidenceSpecimen } from '../evidence/EvidenceSpecimen.tsx';
import { AnalysisChartList } from '../figures/AnalysisChartSurface.tsx';
import { ForestPlot } from '../figures/ForestPlot.tsx';
import { CanvasResearchSurface, CriterionExcerptAction } from './CanvasResearchSurface.tsx';
import { CanvasViewComparison } from './CanvasViewComparison.tsx';
import { ResearchVerificationBranch } from './ResearchVerificationBranch.tsx';
import { ResearchPreview } from './ResearchPreview.tsx';
import { CardFullscreenModal, useCardFullscreenBridge } from './CardFullscreenModal.tsx';
import { SafeMarkdownView } from './materials/SafeMarkdownView.tsx';
import { useDomainComposedViewBlocks } from '../lib/domain-extensions.ts';
import { resolveNodeActionCapabilities } from '../lib/node-action-policy.ts';
import type { WorkbenchCardProps } from './types.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { Icon } from './icons.tsx';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import { buildForestThumbModel, type ComposedViewOverviewThumbModel } from '../lib/composed-view-thumb.ts';
import {
  StageKpiStripBlockView,
  StageRankedCandidatesBlockView,
  StageVariableDictionaryBlockView,
} from '../session/stage-blocks.tsx';

const catalogId = 'urn:genieyumi:canvas-composed-view:1';
const names = { criterion: 'ViewCriterion', quote: 'ViewQuote', reading: 'ViewReading', answer: 'ViewAnswer',
  source: 'ViewSource', figure: 'ViewFigure', status: 'ViewStatus', preset: 'ViewPreset',
  summary: 'ViewSummary', table: 'ViewTable', chart: 'ViewChart', checklist: 'ViewChecklist',
  delivery_brief: 'ViewDeliveryBrief', kpi_strip: 'ViewKpiStrip', ranked_candidates: 'ViewRankedCandidates',
  variable_dictionary: 'ViewVariableDictionary', generative_layout: 'ViewGenerativeLayout', extension: 'ViewExtension' } as Record<string, string>;
type Slot = { component: CanvasViewComponent; material: CanvasViewMaterial };
export type ComposedSurfaceContext = 'canvas-card' | 'drawer' | 'fullscreen';

const Owner = createContext<{
  nodeId: string;
  view: SavedCanvasView;
  receipt: CanvasViewReceipt;
  cardArchived?: boolean;
  canMutate: boolean;
  surfaceContext: ComposedSurfaceContext;
  onCloseFullscreen?: () => void;
} | null>(null);

export function dispatchComposedViewGenerativeIntent(
  intent: Exclude<SurfaceIntent, { type: 'local_state' }>,
  options: {
    nodeId: string;
    canMutate: boolean;
    cardArchived?: boolean;
    onCloseFullscreen?: () => void;
  },
): { status: 'ignored' | 'blocked' | 'error' } | { status: 'spawned'; draftId: string } {
  if (intent.type !== 'prefill_followup') return { status: 'ignored' };
  if (!options.canMutate || options.cardArchived) return { status: 'blocked' };
  const state = useWorkbench.getState();
  const selfNode = state.nodes.find((node) => node.id === options.nodeId);
  if (!selfNode || selfNode.data.archived) return { status: 'blocked' };
  if (
    !canWriteGraph(state, 'graph-edit', {
      requireReady: true,
      requireProject: true,
      targetNodeIds: [options.nodeId],
      targetArchived: Boolean(options.cardArchived || selfNode.data.archived),
    }).ok
  ) {
    return { status: 'blocked' };
  }
  try {
    if (selfNode.data.canvasResearchView === undefined) {
      const draftId = openBranchDraft(options.nodeId, { initialGoal: intent.prompt });
      options.onCloseFullscreen?.();
      return { status: 'spawned', draftId };
    }
    const draftId = openThoughtDraft({
      initialText: intent.prompt,
      position: {
        x: Math.round(selfNode.position.x + 480),
        y: Math.round(selfNode.position.y),
      },
    });
    useWorkbench.getState().addProvenanceEdge(options.nodeId, draftId);
    options.onCloseFullscreen?.();
    return { status: 'spawned', draftId };
  } catch (err) {
    useWorkbench.getState().notify('error', err instanceof Error ? err.message : String(err));
    return { status: 'error' };
  }
}
const PairChoice = createContext<{ selected: CanvasViewPairSelection | null; choose: (choice: CanvasViewPairSelection | null) => void } | null>(null);
function usePairChoice(component: CanvasViewComponent, record: EvidenceRecord | undefined) {
  const choice = useContext(PairChoice);
  const selected = choice?.selected;
  const index = record && selected?.recordId === record.id && selected.raw === record.raw ? selected.index : undefined;
  return { index, choose: (index: number) => {
    if (record?.kind === 'entity_relations') choice?.choose({ componentId: component.id, recordId: record.id, raw: record.raw, index });
  }, clear: () => choice?.choose(null) };
}
function allows(component: CanvasViewComponent, action: CanvasViewAction) {
  return component.actions === undefined || component.actions.includes(action);
}

function MaterialSource({ component, material }: Slot) {
  const owner = useContext(Owner)!;
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale);
  const { nodeId, requestNodeId } = material;
  function open(id: string) {
    const state = useWorkbench.getState();
    if (state.source !== 'project' || state.projectId !== owner.view.projectId || state.switchingProject) return;
    const current = resolveCanvasViewMaterial(state.nodes, owner.view, owner.receipt, component);
    if (current.issue || current.nodeId !== material.nodeId || current.requestNodeId !== material.requestNodeId
      || current.record?.raw !== material.record?.raw) return;
    if (!state.nodes.some(node => node.id === id && !node.data.archived)) return;
    state.focusNode(id, { savedEvidence: id === nodeId && Boolean(material.record) });
  }
  return <nav className="wb-composed-sources" aria-label={copy.composed.sourcesAria}>
    {nodeId && allows(component, 'source') && <button type="button" className="wb-source-link" data-view-source-node={nodeId} onClick={() => open(nodeId)}>{copy.composed.viewSource}</button>}
    {requestNodeId && requestNodeId !== nodeId && allows(component, 'source') && <button type="button" className="wb-source-link"
      data-view-source-request={requestNodeId} onClick={() => open(requestNodeId)}>{copy.composed.viewRequest}</button>}
    {material.quote && <small>{material.quote.attribution}</small>}
    {material.record && <small>{locale === 'en' ? `Record ${material.record.id} · dataset ${material.record.datasetVersion ?? 'unrecorded'}` : `记录 ${material.record.id} · dataset ${material.record.datasetVersion ?? '未记录'}`}</small>}
  </nav>;
}

/** Small read unit shares the original anatomy and row identity. */
function PairReading({ record, nodeId, component, selectPair = true }: { record: EvidenceRecord; nodeId?: string; component: CanvasViewComponent; selectPair?: boolean }) {
  const projectId = useWorkbench(state => state.projectId);
  const source = useWorkbench(state => state.source ?? 'unavailable');
  const switchingProject = useWorkbench(state => state.switchingProject);
  const { index, choose } = useCurrentRelationReading(record, { projectId, nodeId, source, switchingProject });
  const pairChoice = usePairChoice(component, record);
  const selectedIndex = pairChoice.index ?? index;
  const anatomy = useMemo(() => evidenceAnatomy(record, selectedIndex), [record, selectedIndex]);
  const primary = anatomy.primary;
  return <div data-view-pair-reading="">
    {selectPair && anatomy.relations.length > 1 && <label>当前配对<select className="wb-composed-pair" data-view-select-pair=""
      value={anatomy.primaryRelationIndex} onChange={event => { const index = Number(event.target.value); choose(index); pairChoice.choose(index); }}>
      {anatomy.relations.map(row => <option key={row.index} value={row.index}>{row.srcText ?? '来源未记录'} → {row.dstText ?? '目标未记录'}</option>)}
    </select></label>}
    {selectPair && record.kind === 'entity_relations' && <button type="button" className="wb-toolbar-btn" data-view-use-pair=""
      onClick={() => pairChoice.choose(anatomy.primaryRelationIndex)}>选用当前配对</button>}
    {selectPair && pairChoice.index !== undefined && <button type="button" className="wb-toolbar-btn" data-view-clear-pair="" onClick={pairChoice.clear}>清除配对选择</button>}
    <p data-view-pair="">{anatomy.currentRelation
      ? `${anatomy.currentRelation.src ?? '来源未记录'} → ${anatomy.currentRelation.dst ?? '目标未记录'}` : anatomy.header.pairText}</p>
    <p>{anatomy.header.conditionText} · dataset {anatomy.header.datasetVersion}</p>
    {primary.available ? <dl className="wb-specimen-kv">
      <dt>统计量</dt><dd data-view-stat="">{primary.statText}</dd>
      <dt>estimate</dt><dd>{primary.estimateText}</dd>
      <dt>95% CI</dt><dd>{primary.ciText}</dd>
      <dt>{primary.nEffLabel}</dt><dd data-view-effective-n="">{primary.nEffText}</dd>
      <dt>p_raw</dt><dd>{primary.pRawText}</dd>
      <dt>{primary.pAdjDetail}</dt><dd>{primary.pAdjText}</dd>
    </dl> : primary.negative ? <><p>{primary.negative.headline}</p><p>{primary.negative.detail}</p></>
      : <p>统计量未记录</p>}
    {(record.kind === 'entity_relations' || record.kind === 'evidence_bundle') && <p data-view-significance="unrecorded">配对显著性：判定未记录</p>}
    {primary.missing.length > 0 && <p>缺值：{primary.missing.join('、')}</p>}
  </div>;
}

function QuoteReading({ slot, ownerKey }: { slot: Slot; ownerKey: string }) {
  const owner = useContext(Owner)!;
  const { material, component } = slot;
  const quote = material.quote!;
  const pairChoice = useContext(PairChoice);
  const nodes = useWorkbench(state => state.nodes);
  const projectId = useWorkbench(state => state.projectId);
  const writable = useWorkbench(state => !owner.cardArchived
    && canWriteGraph(state, 'graph-edit', { requireProject: true, expect: { projectId: owner.view.projectId } }).ok);
  const requestId = material.requestNodeId;
  const execution = useCanvasExecutions(state => requestId ? state.views[executionKey(owner.view.projectId, requestId)] : undefined);
  type Prefill = NonNullable<Parameters<typeof ResearchVerificationBranch>[0]['prefill']>;
  const [picked, setPicked] = useState<Prefill | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [issue, setIssue] = useState('');
  const context = { projectId, selectedId: execution?.execution.nodeId ?? null, nodes };
  const source = execution && investigationVerification(execution, context);
  const pair = pairChoice?.selected && requestId ? resolveCanvasViewPair(nodes, owner.view, owner.receipt, pairChoice.selected, requestId) : null;
  const collectionInView = owner.receipt.declaration.components.some(item =>
    ['reading', 'figure', 'preset'].includes(item.kind) && resolveCanvasViewMaterial(nodes, owner.view, owner.receipt, item).record?.kind === 'entity_relations');
  const needsPair = material.record?.kind === 'entity_relations' || !material.record && collectionInView;
  const pairNodeId = pair?.nodeId ?? (material.record?.kind === 'evidence_bundle' ? material.nodeId : undefined);
  const pairIssue = pair?.issue ?? (material.record?.kind === 'evidence_bundle' && pair?.nodeId && pair.nodeId !== material.nodeId
    ? '所选集合配对与这段配对证据不同，请从所选配对的原文起草。'
    : needsPair && !pairNodeId ? '请先明确选择集合中的配对，再引用原文。' : undefined);
  const canPrepare = writable && source && !pairIssue && (!pairNodeId || source.pairs.some(item => item.nodeId === pairNodeId));
  const currentPick = picked?.text === quote.text && picked.predictionCallId === quote.predictionCallId
    && picked.publicationCallId === quote.publicationCallId && picked.pairNodeId === pairNodeId ? picked : null;
  const pick = (text: string, start: number, end: number) => {
    const state = useWorkbench.getState();
    const fresh = resolveCanvasViewMaterial(state.nodes, owner.view, owner.receipt, component);
    const freshPair = pairChoice?.selected && requestId ? resolveCanvasViewPair(state.nodes, owner.view, owner.receipt, pairChoice.selected, requestId) : null;
    if (!writable || owner.cardArchived || !canWriteGraph(state, 'graph-edit', { expect: { projectId: owner.view.projectId } }).ok
      || fresh.issue || !fresh.quote || fresh.quote.text !== text || fresh.quote.predictionCallId !== quote.predictionCallId
      || fresh.quote.publicationCallId !== quote.publicationCallId || freshPair?.issue || freshPair?.nodeId !== pair?.nodeId
      || pairIssue || start < 0 || end <= start || end > text.length) {
      setIssue('原文或来源已变化，请重新读取并选择。'); return;
    }
    setPicked({ text, start, end, predictionCallId: quote.predictionCallId, publicationCallId: quote.publicationCallId,
      ...(pairNodeId ? { pairNodeId } : {}) });
    setPreparing(false); setIssue('');
  };
  return <>
    {material.record?.kind === 'entity_relations' && allows(component, 'select_pair')
      && <PairReading component={component} record={material.record} nodeId={material.nodeId} />}
    <CriterionExcerptAction.Provider value={writable && allows(component, 'quote') ? pick : null}>
      <CanvasResearchSurface owner={ownerKey} value={{ kind: 'criterionSource', text: quote.text, source: quote.attribution }} />
    </CriterionExcerptAction.Provider>
    {currentPick && <blockquote className="wb-composed-excerpt" data-view-quoted-range={`${currentPick.start}:${currentPick.end}`}>
      {currentPick.text.slice(currentPick.start, currentPick.end)}
    </blockquote>}
    {writable && allows(component, 'draft_verification') && <button type="button" className="wb-toolbar-btn" data-view-draft-verification="" disabled={!currentPick || !canPrepare}
      onClick={() => setPreparing(true)}>从选中原文起草核验</button>}
    {currentPick && !canPrepare && <p role="status">尚无可核对的核验配对或原生调查记录，请查看原请求。</p>}
    {pairIssue && <p role="status" data-view-pair-issue="">{pairIssue}</p>}
    {preparing && currentPick && canPrepare && allows(component, 'draft_verification') && <ResearchVerificationBranch key={JSON.stringify([ownerKey, currentPick])}
      view={execution} context={context} prefill={currentPick} />}
    {issue && <p role="alert">{issue}</p>}
  </>;
}

/** The declaration chooses a named native preset. Its data still belongs to
 * the resolved request and the original successful native receipts. */
function PresetReading({ slot, ownerKey }: { slot: Slot; ownerKey: string }) {
  const { component, material } = slot;
  const owner = useContext(Owner)!;
  const nodes = useWorkbench(state => state.nodes);
  const pairChoice = usePairChoice(component, material.record);
  const native = useCanvasExecutions(state => material.requestNodeId
    ? state.views[executionKey(owner.view.projectId, material.requestNodeId)] : undefined);
  const preset = component.kind === 'preset' ? component.preset : undefined;
  if (!preset || preset === 'EvidenceSpecimen') return material.record
    ? <EvidenceSpecimen record={material.record} answerNodeId={material.nodeId} variant="full" savedEvidence actions={component.actions}
      relationIndex={pairChoice.index} onRelationChange={pairChoice.choose} />
    : <p role="status">{material.status ?? '尚无可核对的完整证据卡。'}</p>;
  const projected = projectComposedViewResearchPreview({
    projectId: owner.view.projectId,
    view: native,
    nodes,
    allowSourceLinks: allows(component, 'source'),
  });
  if (!projected.ok) return <p role="status">{projected.status}</p>;
  const { run, preview, recordTargets } = projected;
  const sources = new Map<string, () => void>();
  for (const [sourceId, target] of recordTargets) {
    sources.set(sourceId, () => {
      const state = useWorkbench.getState();
      if (state.projectId !== owner.view.projectId || state.source !== 'project' || state.switchingProject) return;
      const current = useCanvasExecutions.getState().views[executionKey(owner.view.projectId, run.nodeId)];
      const resolved = resolveResearchRecord(target, run, current, { projectId: state.projectId, selectedId: run.nodeId, nodes: state.nodes });
      if (resolved.ok) state.focusNode(resolved.nodeId, { savedEvidence: target.kind === 'scientific' });
    });
  }
  return <ResearchPreview owner={ownerKey} data={preview.data} figures={preview.figures} sources={sources}
    preset={preset === 'InvestigationPreview' ? undefined : preset} actions={component.actions} />;
}

function formatTableCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function GenericTableBlock({ markdown, payload }: { markdown?: string; payload?: unknown }) {
  const tableData = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as { columns?: unknown; rows?: unknown }
    : null;
  const columns = Array.isArray(tableData?.columns) ? tableData.columns.map(String) : [];
  const rows = Array.isArray(tableData?.rows)
    ? tableData.rows.flatMap((row): string[][] => {
        if (Array.isArray(row)) {
          return [columns.map((_, idx) => formatTableCell(row[idx]))];
        }
        if (row && typeof row === 'object') {
          const rec = row as Record<string, unknown>;
          return [columns.map((col) => formatTableCell(rec[col]))];
        }
        return [];
      })
    : [];
  if (columns.length > 0) {
    return (
      <div className="wb-table-preview-wrap" data-composed-table="">
        <table>
          <thead>
            <tr>{columns.map((col, idx) => <th key={idx}>{col}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={rIdx}>{columns.map((_, cIdx) => <td key={cIdx}>{row[cIdx] ?? ''}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (markdown) return <SafeMarkdownView text={markdown} />;
  return <p role="status">暂无可展示的表格内容。</p>;
}

function GenericChartBlock({
  ownerKey,
  title,
  markdown,
  payload,
}: {
  ownerKey: string;
  title?: string;
  markdown?: string;
  payload?: unknown;
}) {
  const [clientMounted, setClientMounted] = useState(false);
  useEffect(() => {
    setClientMounted(true);
  }, []);

  const rec = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : null;
  if (rec?.schema_version === 'analysis-chart/1') {
    const flintSpec = rec.flint_spec && typeof rec.flint_spec === 'object' && !Array.isArray(rec.flint_spec)
      ? rec.flint_spec as Record<string, unknown>
      : null;
    const chartSpec = flintSpec?.chart_spec && typeof flintSpec.chart_spec === 'object' && !Array.isArray(flintSpec.chart_spec)
      ? flintSpec.chart_spec as Record<string, unknown>
      : null;
    const dataObj = flintSpec?.data && typeof flintSpec.data === 'object' && !Array.isArray(flintSpec.data)
      ? flintSpec.data as Record<string, unknown>
      : null;
    const chartType = typeof chartSpec?.chartType === 'string' ? chartSpec.chartType : 'chart';
    const pointCount = Array.isArray(dataObj?.values) ? dataObj.values.length : 0;
    const chartTitle = typeof rec.title === 'string' && rec.title.trim()
      ? rec.title.trim()
      : (title || '分析图表');

    return (
      <div data-composed-chart="" data-composed-chart-type={chartType}>
        {clientMounted ? (
          <AnalysisChartList
            ownerId={`composed:${ownerKey}`}
            charts={[rec]}
            variant="compact"
          />
        ) : (
          <div className="wb-report-chart-preview" data-composed-chart-preview="">
            <div className="wb-report-chart-preview-head">
              <span className="wb-report-chart-preview-kind">{chartType}</span>
              <span className="wb-report-chart-preview-title">{chartTitle}</span>
            </div>
            <div className="wb-report-chart-preview-meta">
              {pointCount} 条数据点 · 只读渲染
            </div>
          </div>
        )}
      </div>
    );
  }
  if (markdown) return <SafeMarkdownView text={markdown} />;
  return <p role="status">图表摘要已就绪，打开详情抽屉查看完整数据。</p>;
}

function GenericChecklistBlock({ markdown, payload }: { markdown?: string; payload?: unknown }) {
  const listData = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as { items?: unknown }
    : null;
  const items = Array.isArray(listData?.items)
    ? listData.items.filter((item): item is { label: string; checked?: boolean } =>
      Boolean(item && typeof item === 'object' && typeof (item as { label?: unknown }).label === 'string'))
    : [];
  if (items.length > 0) {
    return (
      <ul className="wb-composed-checklist" data-composed-checklist="">
        {items.map((item, idx) => (
          <li key={idx} data-checked={item.checked ? 'true' : 'false'}>
            <span aria-hidden="true">{item.checked ? '✓' : '○'}</span> {item.label}
          </li>
        ))}
      </ul>
    );
  }
  if (markdown) return <SafeMarkdownView text={markdown} />;
  return <p role="status">暂无清单项。</p>;
}

function ExtensionBlock({ component, material }: { component: Extract<CanvasViewComponent, { kind: 'extension' }>; material: CanvasViewMaterial }) {
  const blocks = useDomainComposedViewBlocks();
  const owner = useContext(Owner);
  const storeBlocked = useWorkbench(state => !canWriteGraph(state, 'graph-edit').ok);
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const sessionModeWorkspaceId = useWorkbench(state => state.sessionModeWorkspaceId);
  const readOnly = storeBlocked || Boolean(owner?.cardArchived) || (owner ? !owner.canMutate : false);
  if (component.extension_type === GENERATIVE_ARTIFACT_EXTENSION_TYPE) {
    const artifactRef = extractGenerativeArtifactRefFromPayload(component.payload ?? material.payload);
    if (artifactRef) {
      const ctxMode = owner?.surfaceContext ?? 'canvas-card';
      const resolvedWorkspaceId =
        owner?.view.handoffProvenance?.workspaceId
        ?? phytoryWorkspaceId
        ?? sessionModeWorkspaceId
        ?? null;
      return (
        <div data-composed-structured-block="generative_artifact">
          <GenerativeArtifactSurface
            artifactId={artifactRef.artifactId}
            scopeId={artifactRef.scopeId}
            workspaceId={resolvedWorkspaceId}
            viewId={artifactRef.viewId}
            title={component.title ?? material.title ?? artifactRef.title}
            subtitle={artifactRef.subtitle}
            description={artifactRef.description}
            entry={artifactRef.entry}
            revision={artifactRef.revision ?? null}
            readOnly={readOnly}
            chromeMode={ctxMode === 'canvas-card' ? 'compact-canvas-card' : 'embedded-controls'}
            compact={ctxMode === 'drawer'}
            presentationMode={ctxMode === 'fullscreen'}
            onPrefillFollowup={
              owner
                ? (draftPrompt) => {
                    if (readOnly || !owner.canMutate || owner.cardArchived) return false;
                    const res = dispatchComposedViewGenerativeIntent(
                      { type: 'prefill_followup', prompt: draftPrompt },
                      {
                        nodeId: owner.nodeId,
                        canMutate: owner.canMutate,
                        cardArchived: owner.cardArchived,
                        onCloseFullscreen: owner.onCloseFullscreen,
                      },
                    );
                    return res.status === 'spawned';
                  }
                : undefined
            }
            onOpenDetails={
              owner
                ? () => {
                    useWorkbench.getState().select(owner.nodeId);
                    emitOpenDrawer({ nodeId: owner.nodeId, tab: 'content' });
                  }
                : undefined
            }
            onOpenFullscreen={
              owner
                ? () => {
                    emitOpenCardFullscreen(owner.nodeId);
                  }
                : undefined
            }
          />
        </div>
      );
    }
  }
  const descriptor = blocks.find((entry) => entry.extensionType === component.extension_type);
  if (descriptor) {
    const Renderer = descriptor.component;
    return (
      <Renderer
        id={component.id}
        kind={component.kind}
        title={component.title ?? material.title}
        markdown={component.markdown ?? material.markdown}
        source={component.source}
        payload={component.payload ?? material.payload}
        readOnly={readOnly}
      />
    );
  }
  const fallbackText = component.markdown || material.markdown || `扩展区块「${component.extension_type}」尚未注册，已安全回退为文本摘要。`;
  return (
    <div data-composed-fallback="markdown" data-composed-extension-type={component.extension_type}>
      <SafeMarkdownView text={fallbackText} />
    </div>
  );
}

function MaterialReading({ slot }: { slot: Slot }) {
  const { component, material } = slot;
  const owner = useContext(Owner)!;
  const locale = useWorkbench(state => state.locale);
  if (material.issue) return <p role="status" data-view-material-issue="">{material.issue}</p>;
  const key = JSON.stringify([owner.view.projectId, owner.view.viewId, owner.receipt.callId, component.id, material.nodeId]);
  switch (component.kind) {
    case 'summary':
      return <div data-composed-summary="">
        {component.markdown || material.markdown
          ? <SafeMarkdownView text={component.markdown || material.markdown || ''} />
          : <p>{material.status ?? '暂无摘要正文。'}</p>}
      </div>;
    case 'table':
      return <GenericTableBlock markdown={component.markdown ?? material.markdown} payload={component.payload ?? material.payload} />;
    case 'chart': {
      if (material.record) {
        const figure = canvasViewFigure(material.record);
        if ('plot' in figure && figure.plot) return <ForestPlot rows={figure.plot.rows} title={figure.plot.title} />;
      }
      const chartPayload = component.payload ?? material.payload;
      if (chartPayload && typeof chartPayload === 'object' && !Array.isArray(chartPayload)
        && (chartPayload as { schema_version?: unknown }).schema_version === 'analysis-chart/1') {
        return (
          <GenericChartBlock
            ownerKey={key}
            title={component.title ?? material.title}
            markdown={component.markdown ?? material.markdown}
            payload={chartPayload}
          />
        );
      }
      if (component.markdown || material.markdown) {
        return <SafeMarkdownView text={component.markdown || material.markdown || ''} />;
      }
      return <p role="status">{material.status ?? '图表摘要已就绪，打开详情抽屉查看完整数据。'}</p>;
    }
    case 'checklist':
      return <GenericChecklistBlock markdown={component.markdown ?? material.markdown} payload={component.payload ?? material.payload} />;
    case 'delivery_brief':
      return <div data-composed-delivery-brief="">
        {component.markdown || material.markdown
          ? <SafeMarkdownView text={component.markdown || material.markdown || ''} />
          : <p>{material.status ?? '交付证据摘要已关联，打开详情抽屉审阅完整内容。'}</p>}
      </div>;
    case 'kpi_strip':
      return <div data-composed-structured-block="kpi_strip">
        <StageKpiStripBlockView
          payload={component.payload ?? material.payload}
          markdown={component.markdown ?? material.markdown}
          readOnly
        />
      </div>;
    case 'ranked_candidates':
      return <div data-composed-structured-block="ranked_candidates">
        <StageRankedCandidatesBlockView
          cardId={owner.view.viewId}
          payload={component.payload ?? material.payload}
          markdown={component.markdown ?? material.markdown}
          readOnly
        />
      </div>;
    case 'variable_dictionary':
      return <div data-composed-structured-block="variable_dictionary">
        <StageVariableDictionaryBlockView
          cardId={owner.view.viewId}
          payload={component.payload ?? material.payload}
          markdown={component.markdown ?? material.markdown}
          readOnly
        />
      </div>;
    case 'generative_layout': {
      const rawPayload = component.payload ?? material.payload;
      const payloadRec = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
        ? (rawPayload as Record<string, unknown>)
        : null;
      const code = typeof payloadRec?.code === 'string' ? payloadRec.code : '';
      const fallbackMd = (typeof payloadRec?.fallbackMarkdown === 'string' && payloadRec.fallbackMarkdown)
        || component.markdown
        || material.markdown
        || '生成式探索块未通过视图校验，已安全回退为文本摘要。';
      const resolvedWorkspaceId = owner.view.handoffProvenance?.workspaceId
        ?? useWorkbench.getState().phytoryWorkspaceId
        ?? useWorkbench.getState().sessionModeWorkspaceId
        ?? null;
      return (
        <div data-composed-structured-block="generative_layout">
          <GenerativeSurface
            source={{ kind: 'phytory-ui', code, isStreaming: false }}
            locale={locale}
            readOnly={!owner.canMutate}
            workspaceId={resolvedWorkspaceId}
            containerSurface={owner.surfaceContext}
            onIntent={(intent) => {
              dispatchComposedViewGenerativeIntent(intent, {
                nodeId: owner.nodeId,
                canMutate: owner.canMutate,
                cardArchived: owner.cardArchived,
                onCloseFullscreen: owner.onCloseFullscreen,
              });
            }}
            fallback={() => (
              <div data-composed-fallback="markdown">
                <SafeMarkdownView text={fallbackMd} />
              </div>
            )}
          />
        </div>
      );
    }
    case 'extension':
      return <ExtensionBlock component={component} material={material} />;
    case 'criterion':
    case 'quote':
      return material.quote ? <QuoteReading key={key} slot={slot} ownerKey={key} />
        : <p role="status">{material.status ?? '尚无可核对的原文。'}</p>;
    case 'reading':
      return material.record ? <PairReading record={material.record} nodeId={material.nodeId} component={component} selectPair={allows(component, 'select_pair')} />
        : <p role="status">{material.status ?? '尚无可核对的配对读数。'}</p>;
    case 'answer':
      return material.quote ? <CanvasResearchSurface owner={key} value={{ kind: 'interpretation', text: material.quote.text }} />
        : <p role="status">{material.status ?? '尚无已接收的判读原文。'}</p>;
    case 'preset':
      return <PresetReading slot={slot} ownerKey={key} />;
    case 'figure': {
      if (!material.record) return <p role="status">{material.status ?? '尚无可核对的图形记录。'}</p>;
      const figure = canvasViewFigure(material.record);
      return <>{'plot' in figure && figure.plot ? <ForestPlot rows={figure.plot.rows} title={figure.plot.title} />
        : <><p role="status" data-view-figure-issue="">{figure.issue}</p>
          <PairReading record={material.record} nodeId={material.nodeId} component={component} selectPair={allows(component, 'select_pair')} /></>}</>;
    }
    case 'source':
      return component.markdown || material.markdown
        ? <SafeMarkdownView text={component.markdown || material.markdown || ''} />
        : <p>{material.status ?? material.quote?.attribution ?? '保留原记录身份，使用下方入口查阅。'}</p>;
    case 'status': return <p role="status">{material.status ?? '执行状态未记录'}</p>;
    default: {
      const unknown = component as { markdown?: string };
      return (
        <div data-composed-fallback="markdown">
          <SafeMarkdownView text={unknown.markdown || '该组合视图区块类型未识别，已安全回退为文本摘要。'} />
        </div>
      );
    }
  }
}

function SlotReading({ slot }: { slot: Slot }) {
  const owner = useContext(Owner)!;
  const nodes = useWorkbench(state => state.nodes);
  const locale = useWorkbench(state => state.locale);
  const label = slot.component.title
    || (slot.component.kind === 'preset' && slot.component.preset
      ? localizeComposedPresetLabel(slot.component.preset, locale)
      : localizeComposedBlockKind(slot.component.kind, locale))
    || slot.component.kind;
  return <section className="wb-composed-slot" data-view-component={slot.component.id} data-view-kind={slot.component.kind}
    data-composed-block-kind={slot.component.kind}
    data-view-preset={slot.component.kind === 'preset' ? slot.component.preset ?? 'EvidenceSpecimen' : undefined}
    data-view-material-node={slot.material.nodeId} data-view-material-record={slot.material.record?.id}
    aria-label={label}>
    <h3>{label}</h3>
    <MaterialReading slot={slot} />
    {slot.material.quote && !['quote', 'criterion'].includes(slot.component.kind) && slot.component.actions?.includes('quote')
      ? <details data-view-material-quote=""><summary>引用当前来源原文</summary>
        <QuoteReading slot={slot} ownerKey={JSON.stringify([owner.view.projectId, owner.receipt.callId, slot.component.id, 'quote-action'])} />
      </details> : null}
    {slot.material.history?.length ? <details data-view-quote-history=""><summary>历史预测原文（{slot.material.history.length}）</summary>
      {slot.material.history.map(item => <section key={item.predictionCallId} data-view-history-prediction={item.predictionCallId}>
        <p>{item.attribution}</p><pre className="wb-criterion-original" tabIndex={0}>{item.text}</pre>
      </section>)}
    </details> : null}
    {slot.material.attempts?.length ? <details data-view-attempts=""><summary>核验尝试（{slot.material.attempts.length}）</summary>
      <ol>{slot.material.attempts.map(attempt => {
        const node = nodes.find(item => item.id === attempt.nodeId && !item.data.archived);
        const run = node?.data.canvasExecution;
        const valid = run?.projectId === owner.view.projectId && run.attemptId === attempt.attemptId && run.requestId === attempt.requestId;
        return <li key={JSON.stringify([attempt.nodeId, attempt.attemptId, attempt.requestId])} data-view-attempt={attempt.attemptId}>
          <p>{attempt.label}</p><p>请求 {attempt.requestId} · 尝试 {attempt.attemptId}</p>
          <p role="status">{valid ? executionLabel(run) : '无法核对此次尝试的当前状态。'}</p>
          {allows(slot.component, 'source') && <button type="button" className="wb-source-link" disabled={!valid} data-view-attempt-node={attempt.nodeId} onClick={() => {
            const state = useWorkbench.getState();
            const current = state.nodes.find(item => item.id === attempt.nodeId && !item.data.archived)?.data.canvasExecution;
            if (state.source === 'project' && state.projectId === owner.view.projectId && !state.switchingProject
              && current?.attemptId === attempt.attemptId && current.requestId === attempt.requestId) state.focusNode(attempt.nodeId);
          }}>查看此次核验请求</button>}
        </li>;
      })}</ol>
    </details> : null}
    {!slot.material.issue && <MaterialSource {...slot} />}
  </section>;
}

function DeclarationHistory({
  nodeId,
  view,
  receipt,
  cardArchived,
  canMutate,
}: {
  nodeId: string;
  view: SavedCanvasView;
  receipt: CanvasViewReceipt;
  cardArchived?: boolean;
  canMutate: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <details data-view-declaration-history={receipt.callId} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>历史展示 · 第 {receipt.turn} 回合 · {receipt.callId}</summary>
    <p>请求 {receipt.requestId} · 尝试 {receipt.attemptId} · 原生事件 {receipt.callSeq}–{receipt.resultSeq}</p>
    {open && <ComposedSurface nodeId={nodeId} view={view} receipt={receipt} cardArchived={cardArchived} canMutate={canMutate} />}
  </details>;
}

const catalog = createBlockCatalog(catalogId, [
  ...(['row', 'column'] as const).map(direction =>
    defineBlockSpec({
      name: direction === 'row' ? 'ViewRow' : 'ViewColumn',
      schema: z.object({ children: z.array(z.string().min(1)) }).strict(),
      render: ({ props, renderChildren }) => (
        <div className="wb-composed-layout" data-composed-layout={direction}>
          {props.children.map(id => <div key={id}>{renderChildren([id])}</div>)}
        </div>
      ),
    }),
  ),
  ...Object.entries(names).map(([kind, name]) =>
    defineBlockSpec({
      name,
      schema: z.object({ slot: z.custom<Slot>((v) => Boolean(v && typeof v === 'object')) }).strict(),
      render: ({ props }) => (props.slot?.component.kind === kind ? <SlotReading slot={props.slot} /> : null),
    }),
  ),
]);

export function ComposedSurface({
  nodeId,
  view,
  receipt,
  cardArchived,
  canMutate,
  surfaceContext,
  containerSurface,
  onCloseFullscreen,
}: {
  nodeId: string;
  view: SavedCanvasView;
  receipt: CanvasViewReceipt;
  cardArchived?: boolean;
  canMutate: boolean;
  surfaceContext?: ComposedSurfaceContext;
  containerSurface?: ComposedSurfaceContext;
  onCloseFullscreen?: () => void;
}) {
  const resolvedSurfaceContext: ComposedSurfaceContext =
    surfaceContext ?? containerSurface ?? (onCloseFullscreen ? 'fullscreen' : 'canvas-card');
  const nodes = useWorkbench(state => state.nodes);
  const components = useMemo(() => canvasViewOrder(view, receipt), [view, receipt]);
  const [selectedPair, choosePair] = useState<CanvasViewPairSelection | null>(null);
  const structuredSource = useMemo(() => {
    const slotIds = components.map((_, index) => `slot${index}`);
    return {
      kind: 'structured-blocks' as const,
      rootIds: ['root'],
      blocks: [
        {
          id: 'root',
          blockName: receipt.declaration.layout === 'row' ? 'ViewRow' : 'ViewColumn',
          props: { children: slotIds },
          children: slotIds,
        },
        ...components.map((component, index) => ({
          id: `slot${index}`,
          blockName: names[component.kind] ?? 'ViewSummary',
          props: {
            slot: {
              component,
              material: resolveCanvasViewMaterial(nodes, view, receipt, component),
            },
          },
        })),
      ],
    };
  }, [components, nodes, receipt, view]);

  return <div data-composed-runtime={components.length > 0 ? 'surface' : 'unavailable'}>
    <Owner.Provider value={{ nodeId, view, receipt, cardArchived: Boolean(cardArchived), canMutate, surfaceContext: resolvedSurfaceContext, onCloseFullscreen }}><PairChoice.Provider value={{ selected: selectedPair, choose: choosePair }}>
      {components.length > 0 ? (
        <GenerativeSurface
          source={structuredSource}
          catalog={catalog}
          fallback={() => <p role="status">组合视图已回退为可读摘要，可从原请求查阅来源。</p>}
        />
      ) : (
        <p role="status">组合视图已回退为可读摘要，可从原请求查阅来源。</p>
      )}
    </PairChoice.Provider></Owner.Provider>
  </div>;
}

function extractFirstBlockSummaryText(
  component: CanvasViewComponent,
  material: CanvasViewMaterial | null,
  locale: 'zh' | 'en',
): string | undefined {
  const rawMarkdown = component.markdown || material?.markdown || material?.quote?.text || material?.status;
  if (rawMarkdown && rawMarkdown.trim()) {
    const plain = stripMarkdown(rawMarkdown, locale);
    if (plain) return plain.length > 120 ? `${plain.slice(0, 119)}…` : plain;
  }
  const payload = component.payload ?? material?.payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    if (Array.isArray(rec.columns)) {
      const cols = rec.columns.map(String).slice(0, 3).join(' / ');
      const rowCount = Array.isArray(rec.rows) ? rec.rows.length : 0;
      return locale === 'en'
        ? `${cols}${rowCount > 0 ? ` · ${rowCount} rows` : ''}`
        : `${cols}${rowCount > 0 ? ` · 共 ${rowCount} 行` : ''}`;
    }
    if (Array.isArray(rec.items)) {
      const labelsList = rec.items
        .map((item) => (item && typeof item === 'object' && typeof (item as { label?: unknown }).label === 'string' ? (item as { label: string }).label : ''))
        .filter(Boolean)
        .slice(0, 2);
      if (labelsList.length > 0) return labelsList.join(' · ');
    }
  }
  return undefined;
}

function ComposedViewOverviewThumb({
  model,
  locale,
}: {
  model: ComposedViewOverviewThumbModel;
  locale: 'zh' | 'en';
}) {
  const copy = getCanvasCopy(locale);
  if (model.kind === 'forest') {
    const padX = 18;
    const width = 360;
    const height = 64;
    const plotW = width - padX * 2;
    const toX = (ratio: number) => padX + ratio * plotW;
    const zeroX = toX(model.zeroRatio);
    const step = height / (model.rows.length + 1);
    return (
      <div className="wb-composed-overview-thumb" data-composed-overview-thumb="forest" aria-label={copy.composed.forestAria(model.title)}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={model.title} preserveAspectRatio="xMidYMid meet">
          <line x1={zeroX} x2={zeroX} y1={6} y2={height - 6} stroke="var(--color-ink-faint)" strokeWidth="1.5" strokeDasharray="3 3" />
          {model.rows.map((row, idx) => {
            const y = step * (idx + 1);
            const tone = row.decision === 'keep' ? 'var(--color-status-ok)' : row.decision === 'drop' ? 'var(--color-status-danger)' : 'var(--color-botanical)';
            return (
              <g key={row.id}>
                <line x1={padX} x2={width - padX} y1={y} y2={y} stroke="var(--color-line)" strokeWidth="1" />
                {row.ciLowRatio !== null && row.ciHighRatio !== null ? (
                  <line x1={toX(row.ciLowRatio)} x2={toX(row.ciHighRatio)} y1={y} y2={y} stroke={tone} strokeWidth="2.5" strokeLinecap="round" />
                ) : null}
                {row.effectRatio !== null ? (
                  <circle cx={toX(row.effectRatio)} cy={y} r="4" fill={tone} />
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  return (
    <div
      className="wb-composed-overview-thumb wb-composed-overview-summary"
      data-composed-overview-thumb="slots"
      data-composed-overview-block-count={model.slotCount}
      aria-label={copy.composed.overviewAria(model.slotCount)}
    >
      <div className="wb-composed-overview-meta">
        <span className="wb-composed-overview-count">{copy.composed.blocksCount(model.slotCount)}</span>
        {model.firstBlockKind ? (
          <span className="wb-composed-overview-kind">{model.firstBlockKind}</span>
        ) : null}
      </div>
      {model.firstBlockTitle ? (
        <div className="wb-composed-overview-block-title" data-composed-overview-first-title="">
          {model.firstBlockTitle}
        </div>
      ) : null}
      {model.firstBlockSummary ? (
        <p className="wb-composed-overview-block-excerpt" data-composed-overview-first-summary="">
          {model.firstBlockSummary}
        </p>
      ) : null}
    </div>
  );
}

export function CanvasComposedViewCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const projectId = useWorkbench(state => state.projectId);
  const nodes = useWorkbench(state => state.nodes);
  const readOnly = useWorkbench(state => state.readOnly);
  const recordPresentation = useWorkbench(state => state.recordPresentation);
  const switchingProject = useWorkbench(state => state.switchingProject);
  const projectRecovery = useWorkbench(state => state.projectRecovery);
  const tutorialActive = useWorkbench(state => state.tutorialActive);
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const locale = useWorkbench(state => state.locale);
  const copy = useMemo(() => getCanvasCopy(locale), [locale]);
  const toggleCollapse = useWorkbench(state => state.toggleCollapse);
  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(
      { id, position: { x: 0, y: 0 }, data },
      {
        readOnly,
        recordPresentation,
        switchingProject,
        projectRecovery,
        tutorialActive,
        projectId,
        workspaceId: phytoryWorkspaceId,
      },
    ),
    [id, data, readOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId, phytoryWorkspaceId],
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenRoot, setFullscreenRoot] = useState<ShadowRoot | Document | null>(null);
  const cardRootRef = useRef<HTMLDivElement | null>(null);
  const fullscreenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const fullscreenReturnFocusRef = useRef<HTMLElement | null>(null);
  const isInspecting = useIsActiveDrawerNode(id);
  const [editingAlias, setEditingAlias] = useState(false);
  const [aliasDraft, setAliasDraft] = useState('');
  const aliasInputRef = useRef<HTMLInputElement | null>(null);
  const aliasComposingRef = useRef(false);
  const aliasCommitGuardRef = useRef(false);
  const aliasInitialDraftRef = useRef('');
  const collapsed = data.isCollapsed;
  const view = savedCanvasView(data.canvasResearchView);
  const receipt = view?.declarations.at(-1);
  const isStaticView = Boolean(view && receipt && view.mode === 'static');
  const available = Boolean(view && receipt && (
    isStaticView
    || (id === canvasViewNodeId(view.ownerNodeId, view.viewId)
      && view.projectId === projectId
      && canvasViewRequest(nodes, view.projectId, receipt))
  ));

  const overviewThumb = useMemo<ComposedViewOverviewThumbModel>(() => {
    if (available && view && receipt) {
      const components = canvasViewOrder(view, receipt);
      for (const component of components) {
        if (!['figure', 'reading', 'preset'].includes(component.kind)) continue;
        const material = resolveCanvasViewMaterial(nodes, view, receipt, component);
        if (material.issue || !material.record) continue;
        const figure = canvasViewFigure(material.record);
        if ('plot' in figure && figure.plot && figure.plot.rows.length > 0) {
          const model = buildForestThumbModel(figure.plot.title, figure.plot.rows);
          if (model) return model;
        }
      }
      const firstComponent = components[0];
      const firstMaterial = firstComponent
        ? resolveCanvasViewMaterial(nodes, view, receipt, firstComponent)
        : null;
      const firstBlockKind = firstComponent
        ? (firstComponent.kind === 'preset' && firstComponent.preset
          ? localizeComposedPresetLabel(firstComponent.preset, locale)
          : localizeComposedBlockKind(firstComponent.kind, locale))
        : undefined;
      const firstBlockTitle = firstComponent?.title?.trim() || firstMaterial?.title?.trim() || firstBlockKind;
      const firstBlockSummary = firstComponent
        ? extractFirstBlockSummaryText(firstComponent, firstMaterial, locale)
        : undefined;
      return {
        kind: 'slots',
        slotCount: components.length,
        layout: receipt.declaration.layout,
        firstBlockTitle,
        firstBlockKind,
        firstBlockSummary,
      };
    }
    return {
      kind: 'slots',
      slotCount: receipt?.declaration.components.length ?? 1,
      layout: receipt?.declaration.layout ?? 'column',
      firstBlockTitle: data.summary || data.question || copy.composed.defaultTitle,
    };
  }, [available, copy.composed.defaultTitle, data.question, data.summary, locale, nodes, receipt, view]);

  const aliasTitle = nodeDisplayTitle(data);
  const naturalTitle = (overviewThumb.kind === 'forest' && overviewThumb.title)
    || data.question
    || data.topic
    || view?.viewId
    || copy.composed.defaultTitle;
  const overviewTitle = aliasTitle ?? naturalTitle;
  const workHeadTitle = aliasTitle ?? (data.question || copy.composed.defaultTitle);

  const startAliasEdit = () => {
    if (!capabilities.canEditDisplayAlias) return;
    const initial = aliasTitle ?? workHeadTitle;
    aliasInitialDraftRef.current = initial;
    aliasCommitGuardRef.current = false;
    setAliasDraft(initial);
    setEditingAlias(true);
  };

  const cancelAliasEdit = () => {
    aliasCommitGuardRef.current = true;
    setEditingAlias(false);
    setAliasDraft(aliasTitle ?? workHeadTitle);
  };

  const commitAliasEdit = () => {
    if (aliasCommitGuardRef.current) return;
    aliasCommitGuardRef.current = true;
    setEditingAlias(false);
    if (!capabilities.canEditDisplayAlias) return;
    const trimmed = aliasDraft.trim();
    if (trimmed === '') {
      useWorkbench.getState().setNodeDisplayTitle(id, null, { record: true });
      return;
    }
    if (trimmed === aliasInitialDraftRef.current.trim()) return;
    useWorkbench.getState().setNodeDisplayTitle(id, trimmed, {
      source: 'user',
      locked: true,
      record: true,
    });
  };

  useEffect(() => {
    if (!editingAlias) return;
    const frame = requestAnimationFrame(() => {
      aliasInputRef.current?.focus();
      aliasInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [editingAlias]);

  useEffect(() => {
    if (!capabilities.canEditDisplayAlias && editingAlias) {
      setEditingAlias(false);
    }
  }, [capabilities.canEditDisplayAlias, editingAlias]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onStartRename = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId?: string }>).detail;
      if (detail?.nodeId === id && tier === 'work' && capabilities.canEditDisplayAlias) {
        const initial = aliasTitle ?? workHeadTitle;
        aliasInitialDraftRef.current = initial;
        aliasCommitGuardRef.current = false;
        setAliasDraft(initial);
        setEditingAlias(true);
      }
    };
    window.addEventListener('wb-start-node-rename', onStartRename);
    return () => window.removeEventListener('wb-start-node-rename', onStartRename);
  }, [id, tier, capabilities.canEditDisplayAlias, aliasTitle, workHeadTitle]);

  useCardFullscreenBridge({
    nodeId: id,
    triggerRef: fullscreenTriggerRef,
    cardRootRef,
    returnFocusRef: fullscreenReturnFocusRef,
    onOpen: (root) => {
      setFullscreenRoot(root);
      setFullscreen(true);
    },
  });

  return <div ref={cardRootRef} className={`wb-node wb-node--thought wb-node--composed wb-node--${tier}${collapsed && tier === 'work' ? ' is-collapsed' : ''} wb-composed-view${selected ? ' is-selected' : ''}${isInspecting ? ' is-inspecting' : ''}`}
    data-workbench-node-id={id} data-canvas-composed-view={id} data-composed-view-id={view?.viewId} data-node-tier={tier} role="group" tabIndex={0}
    aria-label={overviewTitle} onClick={() => useWorkbench.getState().select(id)}
    onDoubleClick={(event) => {
      if ((event.target as HTMLElement).closest('button,input,textarea,a,summary,.nodrag,[data-node-display-title]')) return;
      useWorkbench.getState().focusNode(id);
    }}
    onKeyDown={event => {
      if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
        event.preventDefault(); useWorkbench.getState().select(id);
      }
    }}>
    {tier === 'overview' ? (
      <OverviewCardShell
        icon="chart"
        tone="composed"
        title={overviewTitle}
        status={available ? 'done' : 'stale'}
        statusLabel={available ? copy.composed.verifiedStatus : copy.composed.pendingStatus}
      >
        <ComposedViewOverviewThumb model={overviewThumb} locale={locale} />
      </OverviewCardShell>
    ) : (
      <>
        <header className="wb-node-head wb-node-head--thought drag-handle">
          <span className="wb-node-mark" data-tone="composed" aria-hidden="true">
            <Icon name="chart" size={16} />
          </span>
          {editingAlias && capabilities.canEditDisplayAlias ? (
            <input
              ref={aliasInputRef}
              type="text"
              className="wb-node-title-input nodrag nopan"
              data-node-alias-input={id}
              aria-label={copy.composed.editAliasAria}
              placeholder={data.question || copy.composed.defaultTitle}
              value={aliasDraft}
              onChange={(event) => setAliasDraft(event.currentTarget.value)}
              onCompositionStart={() => { aliasComposingRef.current = true; }}
              onCompositionEnd={() => { aliasComposingRef.current = false; }}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onBlur={commitAliasEdit}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing || aliasComposingRef.current || event.nativeEvent.keyCode === 229) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitAliasEdit();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelAliasEdit();
                }
              }}
            />
          ) : (
            <div className="wb-node-title-slot">
              <span
                className={`wb-node-head-title${capabilities.canEditDisplayAlias ? ' is-editable' : ''}`}
                data-node-display-title={id}
                data-has-display-alias={aliasTitle ? 'true' : 'false'}
                title={capabilities.canEditDisplayAlias ? copy.composed.doubleClickAliasHint(workHeadTitle) : workHeadTitle}
                onDoubleClick={(event) => {
                  if (!capabilities.canEditDisplayAlias) return;
                  event.stopPropagation();
                  startAliasEdit();
                }}
              >
                {workHeadTitle}
              </span>
            </div>
          )}
          <div className="wb-node-head-actions nodrag nopan">
            <button
              type="button"
              className={`wb-toolbar-btn nodrag nopan${isInspecting ? ' wb-toolbar-btn--primary' : ''}`}
              data-card-open-drawer={id}
              aria-pressed={isInspecting}
              aria-label={copy.composed.detailsAria}
              onClick={(event) => {
                event.stopPropagation();
                useWorkbench.getState().select(id);
                emitOpenDrawer({ nodeId: id, tab: 'content' });
              }}
            >
              {isInspecting ? copy.composed.viewing : copy.composed.details}
            </button>
            <button
              ref={fullscreenTriggerRef}
              type="button"
              className="wb-toolbar-btn wb-card-fullscreen-btn nodrag nopan"
              data-card-fullscreen=""
              aria-label={copy.composed.fullscreenAria}
              onClick={(event) => {
                event.stopPropagation();
                fullscreenReturnFocusRef.current = event.currentTarget;
                setFullscreenRoot(event.currentTarget.getRootNode() as ShadowRoot | Document);
                setFullscreen(true);
              }}
            >
              {copy.composed.fullscreen}
            </button>
            {capabilities.canToggleCollapse ? (
              <button
                type="button"
                className="wb-icon-btn nodrag"
                aria-expanded={!collapsed}
                aria-label={collapsed ? copy.composed.expand : copy.composed.collapse}
                title={collapsed ? copy.composed.expand : copy.composed.collapse}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!capabilities.canToggleCollapse) return;
                  toggleCollapse(id);
                }}
              >
                <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} />
              </button>
            ) : null}
          </div>
        </header>
        {collapsed ? null : (
          <div className="wb-composed-body nodrag nopan nowheel" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
            {available && view && receipt ? <>
              {!isStaticView ? (
                <details className="wb-composed-origin"><summary>展示声明与原生回合</summary>
                  <p data-composed-view-identity="">{view.viewId}</p>
                  <p>请求 {receipt.requestId} · 尝试 {receipt.attemptId} · 第 {receipt.turn} 回合 · 调用 {receipt.callId}</p>
                  <button type="button" className="wb-source-link" onClick={() => useWorkbench.getState().focusNode(view.ownerNodeId)}>回到原请求</button>
                </details>
              ) : null}
              <ComposedSurface nodeId={id} view={view} receipt={receipt} cardArchived={data.archived} canMutate={capabilities.canMutateNode} />
              {!isStaticView ? <CanvasViewComparison nodeId={id} view={view} readOnly={!capabilities.canMutateNode} /> : null}
              {!isStaticView ? view.declarations.slice(0, -1).map(previous => <DeclarationHistory key={previous.callId} nodeId={id} view={view} receipt={previous} cardArchived={data.archived} canMutate={capabilities.canMutateNode} />) : null}
            </> : <p role="status">组合视图已回退为可读摘要：无法核对视图声明对应的项目、请求或执行尝试。</p>}
          </div>
        )}
        </>
      )}
    <CardFullscreenModal
      open={fullscreen}
      title={overviewTitle}
      root={fullscreenRoot}
      returnFocusTo={fullscreenReturnFocusRef}
      onClose={() => setFullscreen(false)}
      headerActions={(
        <button
          type="button"
          className="wb-toolbar-btn"
          data-fullscreen-open-drawer=""
          aria-label={copy.fullscreen.openDetailsAria}
          onClick={() => {
            fullscreenReturnFocusRef.current = null;
            setFullscreen(false);
            useWorkbench.getState().select(id);
            emitOpenDrawer({ nodeId: id, tab: 'content' });
          }}
        >
          {copy.fullscreen.openDetails}
        </button>
      )}
    >
      <div className="wb-composed-body">
        {available && view && receipt ? (
          <ComposedSurface
            nodeId={id}
            view={view}
            receipt={receipt}
            cardArchived={data.archived}
            canMutate={capabilities.canMutateNode}
            surfaceContext="fullscreen"
            onCloseFullscreen={() => setFullscreen(false)}
          />
        ) : <p role="status">组合视图已回退为可读摘要。</p>}
      </div>
    </CardFullscreenModal>
  </div>;
}
