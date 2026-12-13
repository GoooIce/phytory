import { NodePorts } from '../NodePorts.tsx';
import { NodeResizer } from '@xyflow/react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { nodeDisplayTitle, noteText, type StepKind, type WorkbenchNode } from '../../lib/model.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { isImeComposing } from '../../lib/a11y.ts';
import { getCanvasCopy, localizeMaterialKindLabel, localizeStepKind } from '../../lib/canvas-i18n.ts';
import { Icon, type IconName } from '../icons.tsx';
import { KIND_LABEL } from '../node-meta.ts';
import { OverviewCardShell, type OverviewAccentTone } from './OverviewCardShell.tsx';
import { FIXED_CARD_WIDTH, overviewCardSummary } from '../../lib/canvas-card-layout.ts';
import type { WorkbenchCardProps } from '../types.ts';
import { CardFullscreenModal } from '../CardFullscreenModal.tsx';
import { commitNoteEdit, readNoteVersion } from '../../lib/canvas-notes.ts';
import { submitsBranchKey } from '../../lib/canvas-drafts.ts';
import { openBranchDraft } from '../../lib/canvas-draft-store.ts';
import { defaultMaterialRegistry } from '../../lib/materials/registry.ts';
import { formatPageRangesSummary } from '../../lib/materials/page-ranges.ts';
import { readReferenceSourceMetadata } from '../../lib/materials/reference-lifecycle.ts';
import { columnLabel, resolvePreviewSheetProfile, resolveSelectedIndices } from '../../lib/materials/plugins/table.ts';
import { formatEncodingDisplayLabel } from '../../lib/materials/text-encoding.ts';
import type { MaterialPageRange } from '../../lib/materials/types.ts';
import { formatByteSize, validateWorkspacePathDraft } from '../../lib/materials/workspace-match.ts';
import { inheritedCanvasWorkspace } from '../../lib/canvas-workspace-selection.ts';
import { useIsActiveDrawerNode, useNodeLineageState } from '../CanvasSemanticContexts.tsx';
import { emitOpenDrawer } from '../../lib/host-environment-port.ts';
import { OPEN_CARD_FULLSCREEN_EVENT, type OpenCardFullscreenDetail } from '../../lib/drawer-shell-sync.ts';
import {
  buildSourceHighlightFromExcerpt,
  formatSourceExcerptAnchorLabel,
  isImageExcerptKind,
  isSourceTextExcerptKind,
  readSourceExcerptProvenance,
} from '../../lib/research-excerpt.ts';
import { resolveSourceOriginLabel } from '../SourceReaderPanel.tsx';
import { AnalysisChartList } from '../../figures/AnalysisChartSurface.tsx';
import {
  analysisChartTitle,
  extractSingleChartToCanvasNode,
  readAnswerChartExcerpt,
} from '../../lib/figures/chart-node-projection.ts';
import { resolveNodeActionCapabilities } from '../../lib/node-action-policy.ts';

function contentKind(kind: StepKind): 'note' | 'file' | 'link' | null {
  if (kind === 'note' || kind === 'file' || kind === 'link') return kind;
  return null;
}

const CONTENT_ICON: Record<'note' | 'file' | 'link', IconName> = {
  note: 'sticky',
  file: 'paperclip',
  link: 'link',
};

// The same text wraps at the same width in the work and overview tiers.
const MATERIAL_FONT_SIZES = {
  '--wb-node-copy-size': '15px',
  '--wb-node-title-size': '17px',
} as CSSProperties;

function domainOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function formatPageRangesLabel(ranges: MaterialPageRange[] | undefined, locale: 'zh' | 'en' = 'zh'): string | null {
  const summary = formatPageRangesSummary(ranges);
  if (!summary) return null;
  return locale === 'en' ? `Pages: ${summary}` : `页范围：${summary}`;
}

export function ContentNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const kind = contentKind(data.kind);
  const tier = useZoomTier();
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).content;
  const record = useWorkbench((state) => state.record);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const focusNode = useWorkbench((state) => state.focusNode);
  const openSourceReader = useWorkbench((state) => state.openSourceReader);
  const openSourceRelocateDialog = useWorkbench((state) => state.openSourceRelocateDialog);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const activeReaderNodeId = useWorkbench((state) => state.sourceReader?.nodeId ?? null);

  // Fullscreen modal state is ONLY used for note/link/excerpt cards (file cards use single-instance Source Reader).
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenRoot, setFullscreenRoot] = useState<ShadowRoot | Document | null>(null);
  const cardRootRef = useRef<HTMLDivElement | null>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement | null>(null);
  const fullscreenReturnFocusRef = useRef<HTMLElement | null>(null);
  const activeInDrawer = useIsActiveDrawerNode(id);
  const isInspecting = kind !== 'file' && activeInDrawer;
  const [fallbackModalRoot, setFallbackModalRoot] = useState<ShadowRoot | Document | null>(null);
  const [fallbackSnapshotModal, setFallbackSnapshotModal] = useState<{
    filename: string;
    anchorLabel: string;
    image?: string;
    text?: string;
    fileVersion?: string;
  } | null>(null);
  const [editingWorkspacePath, setEditingWorkspacePath] = useState(false);
  const [workspacePathDraft, setWorkspacePathDraft] = useState('');
  const [workspacePathError, setWorkspacePathError] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [editingAlias, setEditingAlias] = useState(false);
  const [aliasDraft, setAliasDraft] = useState('');
  const aliasInputRef = useRef<HTMLInputElement | null>(null);
  const aliasComposingRef = useRef(false);
  const aliasCommitGuardRef = useRef(false);
  const aliasInitialDraftRef = useRef('');
  const [activeChartIndex, setActiveChartIndex] = useState<number>(() => readAnswerChartExcerpt(data.researchExcerpt)?.activeIndex ?? 0);
  const noteComposingRef = useRef(false);
  const storeReadOnly = useWorkbench((state) => state.readOnly);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const sourceNodes = useWorkbench((state) => state.nodes);
  const projectId = useWorkbench((state) => (state.source === 'project' && !state.readOnly ? state.projectId : null));
  const notify = useWorkbench((state) => state.notify);

  const syntheticNode = useMemo<WorkbenchNode>(() => ({
    id,
    position: { x: 0, y: 0 },
    data,
  }), [id, data]);
  const lineageState = useNodeLineageState(id);
  const boundWorkspaceId = projectId ? inheritedCanvasWorkspace(projectId, [], sourceNodes) : undefined;
  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(syntheticNode, {
      readOnly: storeReadOnly,
      recordPresentation,
      switchingProject,
      projectRecovery,
      tutorialActive,
      projectId,
      workspaceId: boundWorkspaceId ?? phytoryWorkspaceId,
    }),
    [syntheticNode, storeReadOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId, boundWorkspaceId, phytoryWorkspaceId],
  );

  const aliasTitle = nodeDisplayTitle(data);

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
        const initial = aliasTitle ?? '';
        aliasInitialDraftRef.current = initial;
        aliasCommitGuardRef.current = false;
        setAliasDraft(initial);
        setEditingAlias(true);
      }
    };
    window.addEventListener('wb-start-node-rename', onStartRename);
    return () => window.removeEventListener('wb-start-node-rename', onStartRename);
  }, [id, tier, capabilities.canEditDisplayAlias, aliasTitle]);

  useEffect(() => {
    if (typeof window === 'undefined' || kind === null || kind === 'file') return undefined;
    const onOpenFullscreen = (event: Event) => {
      const detail = (event as CustomEvent<OpenCardFullscreenDetail>).detail;
      if (detail?.nodeId !== id) return;
      const rootNode = fullscreenBtnRef.current?.getRootNode() ?? cardRootRef.current?.getRootNode() ?? document;
      setFullscreenRoot(rootNode instanceof ShadowRoot || rootNode instanceof Document ? rootNode : document);
      fullscreenReturnFocusRef.current = detail.returnFocusEl ?? fullscreenBtnRef.current ?? cardRootRef.current;
      setFullscreen(true);
    };
    window.addEventListener(OPEN_CARD_FULLSCREEN_EVENT, onOpenFullscreen);
    return () => window.removeEventListener(OPEN_CARD_FULLSCREEN_EVENT, onOpenFullscreen);
  }, [id, kind]);

  if (kind === null) return null;

  const fileMeta = kind === 'file' ? readReferenceSourceMetadata(syntheticNode) : null;
  const materialPreview = data.materialPreview as import('../../lib/canvas-material-import.ts').CanvasMaterialPreview | undefined;

  const firstLine = data.question.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
  const title = fileMeta
    ? fileMeta.title
    : kind === 'link'
      ? (data.linkTitle || data.linkUrl || copy.untitledLink)
      : (firstLine.replace(/^#+\s*/, '') || copy.note);
  const noteBody = kind === 'note' ? noteText(data.question) : '';

  const normalizedExcerpt = readSourceExcerptProvenance(data.researchExcerpt);
  const excerptSource = typeof normalizedExcerpt?.sourceNodeId === 'string'
    ? sourceNodes.find((node) => node.id === normalizedExcerpt.sourceNodeId && !node.data.archived)
    : undefined;
  const chartExcerpt = readAnswerChartExcerpt(data.researchExcerpt);
  const excerptCharts = Array.isArray(data.analysisCharts) ? data.analysisCharts : [];
  const isChartExcerpt = chartExcerpt !== null && excerptCharts.length > 0;
  const safeChartIndex = isChartExcerpt ? Math.max(0, Math.min(excerptCharts.length - 1, activeChartIndex)) : 0;
  const isExcerptCard = normalizedExcerpt !== null;
  const isStickyNote = kind === 'note' && !isExcerptCard;
  const noteVersion = isStickyNote ? readNoteVersion(data) : 1;
  const noteHistory = isStickyNote && Array.isArray(data.noteHistory)
    ? data.noteHistory as Array<{ version: number; text: string; savedAt?: string }>
    : [];
  const isImageExcerpt = isImageExcerptKind(normalizedExcerpt?.kind);
  const isSourceTextExcerpt = isSourceTextExcerptKind(normalizedExcerpt?.kind);
  const isTextExcerpt = isSourceTextExcerpt || normalizedExcerpt?.kind === 'answer-text';
  const isSourceBackedExcerpt = isSourceTextExcerpt || normalizedExcerpt?.kind === 'pdf-image';

  const isFolder = Boolean(fileMeta?.isFolder);
  const folderEntries = fileMeta ? fileMeta.entries : [];

  const resolvedPlugin = fileMeta
    ? defaultMaterialRegistry.resolve({
        name: fileMeta.title,
        mimeType: fileMeta.mimeType,
        isDirectory: isFolder,
        kindHint: fileMeta.kind,
        node: syntheticNode,
      })
    : null;

  const isPdfCard = kind === 'file' && resolvedPlugin?.kind === 'pdf';
  const isReadingThisCard = kind === 'file' && activeReaderNodeId === id;

  const localizedPluginLabel = resolvedPlugin
    ? localizeMaterialKindLabel(resolvedPlugin.kind, resolvedPlugin.label, locale)
    : null;
  const badgeLabel = isChartExcerpt
    ? (excerptCharts.length > 1 ? copy.chartViewer : copy.chartExcerpt)
    : isImageExcerpt
      ? copy.imageExcerpt
      : isSourceTextExcerpt
        ? copy.sourceExcerpt
        : isTextExcerpt
          ? copy.textExcerpt
          : isStickyNote
            ? copy.note
            : localizedPluginLabel
              ? localizedPluginLabel
              : (locale === 'en' ? localizeStepKind(kind, 'en') : KIND_LABEL[kind]);
  const badgeTone = isExcerptCard || isPdfCard ? 'source' : kind === 'file' ? 'table' : 'note';
  const icon: IconName = isChartExcerpt
    ? 'chart'
    : isTextExcerpt
      ? 'quote'
      : isImageExcerpt
        ? 'crop'
        : isPdfCard
          ? 'book'
          : resolvedPlugin?.kind === 'model3d'
            ? 'cube'
            : resolvedPlugin?.kind === 'database'
              ? 'database'
              : CONTENT_ICON[kind];
  const overviewTone: OverviewAccentTone = isExcerptCard ? 'excerpt' : kind;
  const naturalTitle = isChartExcerpt
    ? analysisChartTitle(excerptCharts[safeChartIndex], safeChartIndex)
    : title;
  const displayTitle = aliasTitle ?? naturalTitle;
  const noteSecondaryText = kind === 'note'
    ? noteText(data.question).split('\n').slice(1).join(' ').trim()
    : '';
  const overviewSummary = overviewCardSummary(displayTitle, [
    kind === 'note' ? (isChartExcerpt ? copy.chartsCount(excerptCharts.length) : (aliasTitle ? naturalTitle : noteSecondaryText)) : undefined,
    kind === 'file'
      ? (data.workspacePathStatus === 'missing'
          ? resolveSourceOriginLabel(fileMeta?.sourceOrigin, 'missing', locale)
          : isFolder
            ? copy.filesCount(folderEntries.length)
            : data.workspacePath
              ? `@${data.workspacePath}`
              : (aliasTitle ? naturalTitle : (localizedPluginLabel ?? resolvedPlugin?.label)))
      : undefined,
    kind === 'link' ? (domainOf(data.linkUrl) || data.question) : undefined,
  ]);

  const startAliasEdit = () => {
    if (!capabilities.canEditDisplayAlias) return;
    const initial = aliasTitle ?? naturalTitle;
    aliasInitialDraftRef.current = aliasTitle ?? '';
    aliasCommitGuardRef.current = false;
    setAliasDraft(initial);
    setEditingAlias(true);
  };

  const cancelAliasEdit = () => {
    aliasCommitGuardRef.current = true;
    setEditingAlias(false);
    setAliasDraft(aliasTitle ?? '');
  };

  const commitAliasEdit = () => {
    if (aliasCommitGuardRef.current) return;
    aliasCommitGuardRef.current = true;
    setEditingAlias(false);
    if (!capabilities.canEditDisplayAlias) return;
    const trimmed = aliasDraft.trim();
    if (trimmed === '' || trimmed === naturalTitle) {
      if (aliasTitle !== null) {
        useWorkbench.getState().setNodeDisplayTitle(id, null, { record: true });
      }
      return;
    }
    if (trimmed === aliasInitialDraftRef.current.trim()) return;
    useWorkbench.getState().setNodeDisplayTitle(id, trimmed, {
      source: 'user',
      locked: true,
      record: true,
    });
  };

  const startEditingNote = () => {
    if (!capabilities.canEditStickyNote) return;
    setNoteDraft(data.question);
    setEditingNote(true);
  };

  const finishEditingNote = (nextText = noteDraft) => {
    setEditingNote(false);
    let versionBumped = false;
    const tx = useWorkbench.getState().transactGraph(
      'graph-edit',
      { targetNodeIds: [id] },
      (state) => {
        const freshProjectId = state.source === 'project' && !state.readOnly ? state.projectId : null;
        const freshNode = state.nodes.find((item) => item.id === id) ?? syntheticNode;
        const freshCaps = resolveNodeActionCapabilities(freshNode, {
          readOnly: state.readOnly,
          recordPresentation: state.recordPresentation,
          switchingProject: state.switchingProject,
          projectRecovery: state.projectRecovery,
          tutorialActive: state.tutorialActive,
          projectId: freshProjectId,
          workspaceId: state.phytoryWorkspaceId,
        });
        if (!freshCaps.canEditStickyNote) return null;
        const result = commitNoteEdit(state.nodes, state.edges, id, nextText);
        if (!result.changed) return null;
        versionBumped = result.versionBumped;
        return {
          nodes: result.nodes,
          recordHistory: true,
          markDirty: true,
          bumpRevision: true,
        };
      },
    );
    if (tx.ok && tx.changed && versionBumped) {
      useWorkbench.getState().notify('info', '新版便签已叠在原便签上');
    }
  };

  const rootClass = [
    'wb-node',
    'wb-node--content',
    `wb-node--${kind}`,
    kind === 'file' ? 'fileCard wb-node--source-summary' : '',
    `wb-node--${tier}`,
    isExcerptCard ? 'wb-node--excerpt' : '',
    isChartExcerpt ? 'wb-node--chart-excerpt' : '',
    isStickyNote && noteVersion > 1 ? 'wb-node--note-stacked' : '',
    isPdfCard ? 'wb-node--pdf' : '',
    isReadingThisCard ? 'is-reading' : '',
    isInspecting ? 'is-inspecting' : '',
    selected ? 'is-selected' : '',
  ].filter(Boolean).join(' ');

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (kind === 'file' && event.key === 'Enter') {
      event.preventDefault();
      openSourceReader(id);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      useWorkbench.getState().select(id);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      if (!capabilities.canDelete) return;
      const state = useWorkbench.getState();
      if (state.selectedIds.includes(id)) state.deleteSelection();
      else deleteNodes([id]);
    }
  };

  const renderFileLightSummaryBody = () => {
    const workspaceStatus = fileMeta?.workspacePathStatus ?? (data.workspacePathStatus ?? (data.workspacePath ? 'matched' : 'unmatched'));
    const sourceOrigin = fileMeta?.sourceOrigin ?? 'local-preview';
    const originLabel = resolveSourceOriginLabel(sourceOrigin, workspaceStatus, locale);
    const candidates = Array.isArray(data.workspacePathCandidates) ? data.workspacePathCandidates : [];
    const datalistId = `wb-ws-candidates-${id}`;

    const commitWorkspacePathDraft = () => {
      if (!capabilities.canEditWorkspacePath) return;
      const checked = validateWorkspacePathDraft(workspacePathDraft);
      if (!checked.valid) {
        setWorkspacePathError(checked.error);
        return;
      }
      setWorkspacePathError(null);
      updateNodeData(id, {
        workspacePath: checked.normalized,
        workspacePathStatus: checked.normalized ? 'matched' : 'unmatched',
      });
      setEditingWorkspacePath(false);
    };

    const metaChips: string[] = [];
    const size = fileMeta?.size;
    if (isFolder) {
      metaChips.push(copy.filesCount(folderEntries.length));
    } else if (typeof size === 'number') {
      metaChips.push(formatByteSize(size));
    }

    const pageCount = fileMeta?.pageCount;
    const slideCount = fileMeta?.slideCount;
    const lineCount = fileMeta?.lineCount;
    const outlineCount = fileMeta?.outline?.length ?? 0;
    const encodingLabel = formatEncodingDisplayLabel(fileMeta?.encoding);
    const tableProfile = fileMeta?.profile;
    const sheetsList = Array.isArray(fileMeta?.sheets) ? fileMeta.sheets : [];
    const sheetsCount = sheetsList.length;
    const activeSheetName = data.structuralRange?.activeSheet?.trim()
      || tableProfile?.sheetName?.trim()
      || (materialPreview?.kind === 'excel' ? sheetsList[0]?.sheetName?.trim() : undefined)
      || undefined;
    const previewForSheet = materialPreview ?? undefined;
    const activeTableProfile = activeSheetName
      ? (resolvePreviewSheetProfile(previewForSheet, activeSheetName) ?? tableProfile)
      : tableProfile;

    if (typeof pageCount === 'number' && pageCount > 0) metaChips.push(copy.pagesCount(pageCount));
    if (typeof slideCount === 'number' && slideCount > 0) metaChips.push(copy.slidesCount(slideCount));
    if (activeSheetName && !materialPreview?.legacyFormat) {
      metaChips.push(copy.sheetLabel(activeSheetName));
    }
    if (sheetsCount > 1) metaChips.push(copy.sheetsCount(sheetsCount));
    if (activeTableProfile && activeTableProfile.columns > 0) {
      metaChips.push(copy.rowsCols(activeTableProfile.rowCount, activeTableProfile.columns));
    } else if (materialPreview?.table && materialPreview.table.headers.length > 0) {
      metaChips.push(copy.rowsCols(materialPreview.table.totalRows, materialPreview.table.headers.length));
    }
    if (typeof lineCount === 'number' && lineCount > 0) metaChips.push(copy.approxLines(lineCount));
    if (outlineCount > 0) metaChips.push(copy.headingsCount(outlineCount));
    if (encodingLabel) metaChips.push(copy.encoding(encodingLabel));
    if (materialPreview?.legacyFormat) metaChips.push(copy.legacyFmt(materialPreview.legacyFormat));
    if (materialPreview?.database?.tables) metaChips.push(copy.dbTables(materialPreview.database.tables.length));
    if (materialPreview?.model3d?.vertexCount) metaChips.push(copy.vertices(materialPreview.model3d.vertexCount));
    if (materialPreview?.model3d?.atomCount) metaChips.push(copy.atoms(materialPreview.model3d.atomCount));

    // Structural range chips (lightweight local-reference tags without spawning extra cards)
    const rangeChips: Array<{ key: string; label: string; tone?: 'default' | 'warn' }> = [];
    const pageRangesLabel = formatPageRangesLabel(data.structuralRange?.pageRanges, locale);
    if (pageRangesLabel) {
      rangeChips.push({ key: 'pages', label: pageRangesLabel });
    }
    if (!materialPreview?.legacyFormat) {
      const selections = Array.isArray(data.columnSelections) ? data.columnSelections : undefined;
      if (selections && selections.length > 0) {
        const activeSheetKey = activeSheetName ?? activeTableProfile?.sheetName ?? '';
        const activeNames: string[] = [];
        let totalSelectedCols = 0;
        let offSheetSelectedCols = 0;
        const offSheetNames: string[] = [];

        for (const sel of selections) {
          if (!Array.isArray(sel?.indices) || sel.indices.length === 0) continue;
          const sheetProf = resolvePreviewSheetProfile(previewForSheet, sel.sheet);
          const validIdx = sheetProf
            ? resolveSelectedIndices(sheetProf, [sel], undefined)
            : [...new Set(sel.indices.filter((i) => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
          if (validIdx.length === 0) continue;
          totalSelectedCols += validIdx.length;
          const isCurrentSheet = (sel.sheet ?? '') === activeSheetKey
            || (sel.sheet === '' && activeTableProfile !== undefined && sheetsCount <= 1);
          if (isCurrentSheet) {
            for (const idx of validIdx) {
              const posInSel = sel.indices.indexOf(idx);
              activeNames.push(sheetProf ? columnLabel(sheetProf, idx) : (sel.headers?.[posInSel] || (locale === 'en' ? `Col ${idx + 1}` : `列 ${idx + 1}`)));
            }
          } else {
            offSheetSelectedCols += validIdx.length;
            if (sel.sheet && !offSheetNames.includes(sel.sheet)) {
              offSheetNames.push(sel.sheet);
            }
          }
        }

        if (totalSelectedCols > 0) {
          if (activeNames.length > 0) {
            const sep = locale === 'en' ? ', ' : '、';
            const previewNames = activeNames.slice(0, 3).join(sep);
            const activeSuffix = activeNames.length > 3
              ? (locale === 'en' ? ` (+${activeNames.length - 3} more)` : ` 等 ${activeNames.length} 列`)
              : '';
            const crossSheetSuffix = offSheetSelectedCols > 0
              ? (locale === 'en' ? ` (${totalSelectedCols} total, +${offSheetSelectedCols} other sheet)` : `（共 ${totalSelectedCols} 列，含其他工作表 ${offSheetSelectedCols} 列）`)
              : '';
            rangeChips.push({
              key: 'cols',
              label: `${locale === 'en' ? 'Columns: ' : '已选列：'}${previewNames}${activeSuffix}${crossSheetSuffix}`,
            });
          } else {
            const sep = locale === 'en' ? ', ' : '、';
            const sheetHint = offSheetNames.length > 0
              ? (locale === 'en'
                ? ` (${offSheetNames.slice(0, 2).join(sep)}${offSheetNames.length > 2 ? ` +${offSheetNames.length - 2}` : ''})`
                : `（${offSheetNames.slice(0, 2).join(sep)}${offSheetNames.length > 2 ? ` 等 ${offSheetNames.length} 表` : ''}）`)
              : '';
            rangeChips.push({
              key: 'cols-count',
              label: locale === 'en' ? `${totalSelectedCols} cols selected${sheetHint}` : `已选 ${totalSelectedCols} 列${sheetHint}`,
            });
          }
        }
      } else if (activeTableProfile && selections === undefined && fileMeta?.legacySelectedColumns.length) {
        const selIdx = resolveSelectedIndices(activeTableProfile, undefined, fileMeta.legacySelectedColumns);
        if (selIdx.length > 0) {
          const sep = locale === 'en' ? ', ' : '、';
          const names = selIdx.slice(0, 3).map((i) => columnLabel(activeTableProfile, i)).join(sep);
          rangeChips.push({
            key: 'cols',
            label: locale === 'en'
              ? `Columns: ${names}${selIdx.length > 3 ? ` (+${selIdx.length - 3} more)` : ''}`
              : `已选列：${names}${selIdx.length > 3 ? ` 等 ${selIdx.length} 列` : ''}`,
          });
        }
      }
    }
    if (Array.isArray(data.dbSelections) && data.dbSelections.length > 0) {
      const sep = locale === 'en' ? ', ' : '、';
      const tableNames = data.dbSelections.map((s) => s.table).slice(0, 2).join(sep);
      rangeChips.push({
        key: 'db',
        label: locale === 'en'
          ? `Tables: ${tableNames}${data.dbSelections.length > 2 ? ` (+${data.dbSelections.length - 2})` : ''}`
          : `已选表：${tableNames}${data.dbSelections.length > 2 ? ` 等 ${data.dbSelections.length} 张` : ''}`,
      });
    }
    const activeStaleColumns = Array.isArray(data.staleColumns) && data.staleColumns.length > 0
      ? data.staleColumns
      : isFolder
        ? folderEntries.flatMap((item) => (Array.isArray(item.staleColumns) ? item.staleColumns : []))
        : [];
    if (activeStaleColumns.length > 0) {
      rangeChips.push({ key: 'stale', label: copy.staleColumns, tone: 'warn' });
    }
    if (materialPreview?.parseError) {
      rangeChips.push({ key: 'parse-err', label: copy.parseError, tone: 'warn' });
    }

    const pathPillText = workspaceStatus === 'missing'
      ? copy.pathMissingPill(data.workspacePath)
      : sourceOrigin === 'local-preview' && !data.workspacePath
        ? copy.pathLocalPreviewPill
        : workspaceStatus === 'matched' && data.workspacePath
          ? `${originLabel} · @${data.workspacePath}`
          : workspaceStatus === 'ambiguous'
            ? copy.pathAmbiguousPill
            : copy.pathUnboundPill;

    return (
      <div className="wb-source-summary-body" data-source-summary-card="">
        {editingAlias && capabilities.canEditDisplayAlias ? (
          <input
            ref={aliasInputRef}
            type="text"
            className="wb-node-alias-input nodrag nopan"
            data-node-alias-input={id}
            aria-label={copy.editAliasAria}
            placeholder={title}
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
              if (isImeComposing(event, aliasComposingRef.current)) return;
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
          <div
            className={`wb-source-card-title${capabilities.canEditDisplayAlias ? ' is-editable' : ''}`}
            data-node-display-title={id}
            data-has-display-alias={aliasTitle ? 'true' : 'false'}
            title={capabilities.canEditDisplayAlias
              ? copy.doubleClickAliasHint(displayTitle)
              : displayTitle}
            onDoubleClick={(event) => {
              if (!capabilities.canEditDisplayAlias) return;
              event.stopPropagation();
              startAliasEdit();
            }}
          >
            {displayTitle}
          </div>
        )}
        {aliasTitle ? (
          <div className="wb-source-original-name" data-source-original-name="" title={title}>
            {copy.originalFile(title)}
          </div>
        ) : null}

        {metaChips.length > 0 ? (
          <div className="wb-source-card-meta wb-tabular" data-source-meta-strip="">
            {metaChips.map((chip, idx) => (
              <span key={`${idx}-${chip}`} className="wb-source-chip">{chip}</span>
            ))}
          </div>
        ) : null}

        {isFolder && folderEntries.length > 0 ? (
          <div className="wb-source-folder-peek" data-source-folder-peek="">
            {folderEntries.slice(0, 3).map((item) => (
              <span key={item.id} className="wb-source-folder-peek-item">{item.name}</span>
            ))}
            {folderEntries.length > 3 ? (
              <span className="wb-source-meta-inline wb-tabular">+{folderEntries.length - 3}</span>
            ) : null}
          </div>
        ) : null}

        {rangeChips.length > 0 ? (
          <div className="wb-source-card-ranges" data-source-range-chips="">
            {rangeChips.map((chip) => (
              <span
                key={chip.key}
                className={`wb-source-range-chip${chip.tone === 'warn' ? ' is-warn' : ''}`}
              >
                {chip.label}
              </span>
            ))}
          </div>
        ) : null}

        <div className="wb-workspace-path-bar nodrag nopan" data-workspace-path-status={workspaceStatus}>
          {capabilities.canEditWorkspacePath && editingWorkspacePath ? (
            <div className="wb-workspace-path-editor">
              <input
                type="text"
                list={datalistId}
                value={workspacePathDraft}
                aria-label={copy.pathInputAria}
                placeholder={copy.pathInputPlaceholder}
                onChange={(event) => {
                  setWorkspacePathDraft(event.currentTarget.value);
                  if (workspacePathError) setWorkspacePathError(null);
                }}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (isImeComposing(event)) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitWorkspacePathDraft();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setWorkspacePathError(null);
                    setEditingWorkspacePath(false);
                  }
                }}
              />
              {candidates.length > 0 ? (
                <datalist id={datalistId}>
                  {candidates.map((candidate) => <option key={candidate} value={candidate} />)}
                </datalist>
              ) : null}
              <button type="button" className="wb-toolbar-btn" onClick={commitWorkspacePathDraft}>
                {copy.save}
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => {
                  setWorkspacePathError(null);
                  setEditingWorkspacePath(false);
                }}
              >
                {copy.cancel}
              </button>
            </div>
          ) : capabilities.canEditWorkspacePath || capabilities.canBranchFollowUp ? (
            <div className="wb-source-card-footer-row">
              {capabilities.canEditWorkspacePath ? (
                <button
                  type="button"
                  className={`wb-workspace-path-badge nodrag nopan${workspaceStatus === 'missing' ? ' is-missing' : ''}`}
                  data-workspace-path-pill=""
                  data-edit-workspace-path=""
                  data-relocate-source-trigger={workspaceStatus === 'missing' && capabilities.canRelocateSourcePath ? id : undefined}
                  title={pathPillText}
                  aria-label={workspaceStatus === 'missing'
                    ? (locale === 'en' ? 'Missing path, click to relocate workspace path' : '路径失效，点击重新定位工作区路径')
                    : (locale === 'en' ? 'Edit workspace relative path' : '编辑工作区相对路径')}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (workspaceStatus === 'missing') {
                      if (capabilities.canRelocateSourcePath) openSourceRelocateDialog(id);
                      return;
                    }
                    setWorkspacePathError(null);
                    setWorkspacePathDraft(data.workspacePath ?? candidates[0] ?? '');
                    setEditingWorkspacePath(true);
                  }}
                >
                  {pathPillText}
                </button>
              ) : (
                <span className={`wb-workspace-path-badge${workspaceStatus === 'missing' ? ' is-missing' : ''}`} title={pathPillText}>
                  {pathPillText}
                </span>
              )}
              {capabilities.canBranchFollowUp ? (
                <button
                  type="button"
                  className="wb-toolbar-btn wb-source-ask-btn"
                  data-material-ask-btn=""
                  onClick={(event) => {
                    event.stopPropagation();
                    try { openBranchDraft(id); }
                    catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
                  }}
                >
                  {copy.askWithSource}
                </button>
              ) : null}
            </div>
          ) : (
            <span className={`wb-workspace-path-badge${workspaceStatus === 'missing' ? ' is-missing' : ''}`} title={pathPillText}>
              {pathPillText}
            </span>
          )}
          {workspacePathError ? (
            <p role="alert" className="wb-retrieve-error" data-workspace-path-error="">
              {workspacePathError}
            </p>
          ) : null}
        </div>
      </div>
    );
  };

  const handleOpenExcerptOrigin = (rootNode: ShadowRoot | Document | null) => {
    if (!normalizedExcerpt) return;
    setFullscreen(false);
    const highlight = buildSourceHighlightFromExcerpt(id, data.question, data.researchExcerpt);
    if (highlight && excerptSource) {
      openSourceReader(excerptSource.id, {
        ...(highlight.entryId ? { entryId: highlight.entryId } : {}),
        highlight,
      });
      return;
    }
    if (normalizedExcerpt.image || normalizedExcerpt.snapshotText || data.question) {
      setFallbackModalRoot(rootNode);
      setFallbackSnapshotModal({
        filename: normalizedExcerpt.filename ?? '引用资料',
        anchorLabel: formatSourceExcerptAnchorLabel(normalizedExcerpt),
        image: normalizedExcerpt.image,
        text: normalizedExcerpt.snapshotText ?? (isImageExcerpt ? undefined : data.question),
        fileVersion: normalizedExcerpt.fileVersion,
      });
      return;
    }
    notify('info', '原引用资料卡已不在当前画布上');
  };

  const fallbackPortalTarget = fallbackModalRoot instanceof Document ? fallbackModalRoot.body : fallbackModalRoot;

  return (
    <div
      ref={cardRootRef}
      className={rootClass}
      style={kind === 'note' ? undefined : MATERIAL_FONT_SIZES}
      data-workbench-node-id={id}
      data-card={id}
      data-kind={resolvedPlugin?.kind ?? kind}
      data-node-kind={kind}
      data-node-tier={tier}
      data-lineage-role={lineageState.role ?? undefined}
      data-lineage-focal={lineageState.focal ? 'true' : undefined}
      role="group"
      tabIndex={0}
      aria-label={locale === 'en' ? `${localizeStepKind(kind, 'en')}: ${displayTitle}` : `${KIND_LABEL[kind]}：${displayTitle}`}
      aria-current={selected ? 'true' : undefined}
      onKeyDown={onKeyDown}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button,input,textarea,a,.nodrag,[data-node-display-title]')) return;
        if (kind === 'file') {
          openSourceReader(id);
          return;
        }
        focusNode(id);
      }}
    >
      <NodePorts input={isExcerptCard} />
      {tier === 'work' ? (
        <NodeResizer
          isVisible={selected && capabilities.canResize}
          minWidth={FIXED_CARD_WIDTH}
          maxWidth={FIXED_CARD_WIDTH}
          minHeight={140}
          onResizeStart={record}
          lineClassName="wb-resize-line"
          handleClassName="wb-resize-handle"
        />
      ) : null}
      {tier === 'overview' ? (
        <OverviewCardShell
          icon={icon}
          tone={overviewTone}
          title={displayTitle}
          summary={overviewSummary}
          status={kind === 'file' ? (data.workspacePathStatus === 'missing' ? 'failed' : data.workspacePathStatus === 'matched' ? 'done' : 'none') : 'none'}
          statusLabel={kind === 'file'
            ? (data.workspacePathStatus === 'missing' ? resolveSourceOriginLabel(fileMeta?.sourceOrigin, 'missing', locale) : data.workspacePath ? `@${data.workspacePath}` : undefined)
            : undefined}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
            <span className="wb-node-mark" data-tone={badgeTone} aria-hidden="true">
              <Icon name={icon} size={16} />
            </span>
            <span
              className={`wb-node-kind${kind === 'note' && capabilities.canEditDisplayAlias ? ' is-editable' : ''}`}
              title={kind === 'note' && capabilities.canEditDisplayAlias ? (locale === 'en' ? 'Double-click to set display alias' : '双击设置节点显示别名') : undefined}
              onDoubleClick={kind === 'note' && capabilities.canEditDisplayAlias ? (event) => {
                event.stopPropagation();
                startAliasEdit();
              } : undefined}
            >
              {badgeLabel}
            </span>
            {kind === 'note' && editingAlias && capabilities.canEditDisplayAlias ? (
              <input
                ref={aliasInputRef}
                type="text"
                className="wb-node-title-input nodrag nopan"
                data-node-alias-input={id}
                aria-label={copy.editAliasAria}
                placeholder={naturalTitle}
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
                  if (isImeComposing(event, aliasComposingRef.current)) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitAliasEdit();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    cancelAliasEdit();
                  }
                }}
              />
            ) : kind === 'note' && aliasTitle ? (
              <span
                className={`wb-node-head-alias${capabilities.canEditDisplayAlias ? ' is-editable' : ''}`}
                data-node-display-title={id}
                data-has-display-alias="true"
                title={capabilities.canEditDisplayAlias ? copy.doubleClickAliasHint(aliasTitle) : aliasTitle}
                onDoubleClick={(event) => {
                  if (!capabilities.canEditDisplayAlias) return;
                  event.stopPropagation();
                  startAliasEdit();
                }}
              >
                {aliasTitle}
              </span>
            ) : null}
            {kind === 'file' ? (
              <span
                className={`wb-source-origin-chip is-${data.workspacePathStatus === 'missing' ? 'missing' : (fileMeta?.sourceOrigin ?? 'local-preview')}`}
                data-source-origin-badge={fileMeta?.sourceOrigin ?? 'local-preview'}
              >
                {resolveSourceOriginLabel(fileMeta?.sourceOrigin, data.workspacePathStatus, locale)}
              </span>
            ) : isChartExcerpt && excerptCharts.length > 1 ? (
              <span className="wb-node-token" data-chart-viewer-counter="">{safeChartIndex + 1} / {excerptCharts.length}</span>
            ) : isStickyNote && noteVersion > 1 ? (
              <span className="wb-node-token" data-note-version={noteVersion}>{copy.noteVersion(noteVersion)}</span>
            ) : !isExcerptCard && !isStickyNote ? (
              <span className="wb-node-token">{domainOf(data.linkUrl)}</span>
            ) : null}
            {!(kind === 'note' && (editingAlias || Boolean(aliasTitle))) ? <span className="wb-spacer" /> : null}
            {kind === 'file' ? (
              <div className="fileActions nodrag nopan">
                <button
                  type="button"
                  className={`wb-toolbar-btn${isReadingThisCard ? ' wb-toolbar-btn--primary' : ''}`}
                  data-card-read=""
                  aria-label={copy.readAria(title)}
                  onClick={(event) => {
                    event.stopPropagation();
                    openSourceReader(id);
                  }}
                >
                  {isReadingThisCard ? copy.reading : copy.read}
                </button>
              </div>
            ) : (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} className="nodrag nopan">
                {isChartExcerpt && capabilities.canBranchFollowUp ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-chart-ask-btn=""
                    title={copy.askChartTitle}
                    onClick={(event) => {
                      event.stopPropagation();
                      try { openBranchDraft(id); }
                      catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
                    }}
                  >
                    {copy.ask}
                  </button>
                ) : null}
                <button
                  ref={fullscreenBtnRef}
                  type="button"
                  className="wb-toolbar-btn wb-card-fullscreen-btn nodrag nopan"
                  data-card-fullscreen=""
                  aria-label={copy.fullscreenAria}
                  onClick={(event) => {
                    event.stopPropagation();
                    fullscreenReturnFocusRef.current = event.currentTarget;
                    setFullscreenRoot(event.currentTarget.getRootNode() as ShadowRoot | Document);
                    setFullscreen(true);
                  }}
                >
                  {copy.fullscreen}
                </button>
              </div>
            )}
            {capabilities.canDelete ? (
              <button
                type="button"
                className="wb-icon-btn wb-icon-btn--danger nodrag"
                aria-label={copy.deleteNode}
                title={copy.deleteNode}
                onClick={(event) => {
                  event.stopPropagation();
                  deleteNodes([id]);
                }}
              >
                <Icon name="close" />
              </button>
            ) : null}
          </div>

          {kind === 'file' ? (
            <section
              className="wb-content-body fileSpace wb-file-space nodrag nopan"
              data-content-body=""
              aria-label={displayTitle}
              onKeyDown={(event) => event.stopPropagation()}
            >
              {renderFileLightSummaryBody()}
            </section>
          ) : (
            <div
              className="wb-content-body nodrag"
              data-content-body=""
              onWheel={(event) => {
                if (!event.ctrlKey && !event.metaKey) {
                  const targetEl = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-content-body]') ?? event.currentTarget;
                  if (targetEl.scrollHeight > targetEl.clientHeight + 2) event.stopPropagation();
                }
              }}
            >
              {kind === 'note' ? (
                <div className="wb-note-text">
                  {isChartExcerpt ? (
                    <div className="wb-chart-viewer-shell nodrag nopan" data-chart-excerpt-viewer={id}>
                      {excerptCharts.length > 1 ? (
                        <>
                          <div className="wb-chart-viewer-bar">
                            <div className="wb-chart-viewer-nav">
                              <button
                                type="button"
                                className="wb-toolbar-btn"
                                data-chart-viewer-prev=""
                                disabled={safeChartIndex <= 0}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setActiveChartIndex((prev) => Math.max(0, prev - 1));
                                }}
                              >
                                {copy.prevChart}
                              </button>
                              <span className="wb-chart-viewer-count">{safeChartIndex + 1} / {excerptCharts.length}</span>
                              <button
                                type="button"
                                className="wb-toolbar-btn"
                                data-chart-viewer-next=""
                                disabled={safeChartIndex >= excerptCharts.length - 1}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setActiveChartIndex((prev) => Math.min(excerptCharts.length - 1, prev + 1));
                                }}
                              >
                                {copy.nextChart}
                              </button>
                            </div>
                            {capabilities.canPopoutSingleChart ? (
                              <button
                                type="button"
                                className="wb-toolbar-btn"
                                data-chart-viewer-popout=""
                                onClick={(event) => {
                                  event.stopPropagation();
                                  const res = extractSingleChartToCanvasNode(
                                    chartExcerpt.sourceNodeId,
                                    safeChartIndex,
                                    excerptCharts,
                                  );
                                  if (res) {
                                    const currentTitle = analysisChartTitle(excerptCharts[safeChartIndex], safeChartIndex);
                                    notify('success', res.created
                                      ? (locale === 'en' ? `Popped out chart card: ${currentTitle}` : `已拆出独立图表卡：${currentTitle}`)
                                      : (locale === 'en' ? `Focused chart card: ${currentTitle}` : `已定位图表卡：${currentTitle}`));
                                  }
                                }}
                              >
                                {copy.popoutChart}
                              </button>
                            ) : null}
                          </div>
                          <div className="wb-chart-viewer-tabs" role="tablist" aria-label={copy.switchChartAria}>
                            {excerptCharts.map((chartItem, idx) => {
                              const tabTitle = analysisChartTitle(chartItem, idx);
                              return (
                                <button
                                  key={`${idx}-${tabTitle}`}
                                  type="button"
                                  role="tab"
                                  aria-selected={idx === safeChartIndex}
                                  className={`wb-chart-viewer-tab${idx === safeChartIndex ? ' is-active' : ''}`}
                                  data-chart-viewer-tab={idx}
                                  title={tabTitle}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setActiveChartIndex(idx);
                                  }}
                                >
                                  {idx + 1}. {tabTitle}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      ) : null}
                      <AnalysisChartList
                        ownerId={`${id}:chart-${safeChartIndex}`}
                        nodeId={id}
                        charts={[excerptCharts[safeChartIndex]]}
                        variant="drawer"
                        onOpenFullscreen={() => {
                          fullscreenReturnFocusRef.current = fullscreenBtnRef.current;
                          setFullscreenRoot(fullscreenBtnRef.current?.getRootNode() as ShadowRoot | Document ?? document);
                          setFullscreen(true);
                        }}
                      />
                    </div>
                  ) : isImageExcerpt && typeof normalizedExcerpt?.image === 'string' ? (
                    <div className="wb-excerpt-image-frame">
                      <img
                        src={normalizedExcerpt.image}
                        alt={normalizedExcerpt.kind === 'answer-image'
                          ? '摘自回答的图表'
                          : `摘自 ${normalizedExcerpt.filename ?? 'PDF'} ${formatSourceExcerptAnchorLabel(normalizedExcerpt)}`}
                      />
                    </div>
                  ) : isStickyNote ? (
                    editingNote && capabilities.canEditStickyNote ? (
                      <textarea
                        className="wb-sticky-input nodrag nopan nowheel"
                        data-note-editor={id}
                        aria-label={copy.noteEditorAria}
                        autoFocus
                        rows={4}
                        value={noteDraft}
                        placeholder={copy.notePlaceholder}
                        onChange={(event) => setNoteDraft(event.target.value)}
                        onCompositionStart={() => { noteComposingRef.current = true; }}
                        onCompositionEnd={() => { noteComposingRef.current = false; }}
                        onBlur={() => finishEditingNote(noteDraft)}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === 'Escape' && !event.nativeEvent.isComposing && !noteComposingRef.current) {
                            event.preventDefault();
                            setEditingNote(false);
                            setNoteDraft(data.question);
                          } else if (submitsBranchKey({
                            key: event.key,
                            shiftKey: event.shiftKey,
                            isComposing: event.nativeEvent.isComposing || noteComposingRef.current,
                            keyCode: event.nativeEvent.keyCode,
                          })) {
                            event.preventDefault();
                            finishEditingNote(noteDraft);
                          }
                        }}
                      />
                    ) : capabilities.canEditStickyNote ? (
                      <button
                        type="button"
                        className="wb-sticky-body nodrag nopan"
                        data-note-body={id}
                        onClick={(event) => { event.stopPropagation(); startEditingNote(); }}
                      >
                        {data.question.trim() === '' ? copy.notePlaceholder : noteBody}
                      </button>
                    ) : (
                      <div className="wb-sticky-body" data-note-body={id}>
                        {data.question.trim() === '' ? copy.notePlaceholder : noteBody}
                      </div>
                    )
                  ) : (
                    <div className={isTextExcerpt ? 'wb-excerpt-quote' : undefined}>
                      {data.question === '' ? copy.emptyNote : isTextExcerpt ? data.question : noteBody}
                    </div>
                  )}
                  {noteHistory.length > 0 ? (
                    <details className="wb-note-history nodrag nopan" data-note-history={id}>
                      <summary>{copy.noteHistorySummary(noteHistory.length)}</summary>
                      {noteHistory.map((entry) => (
                        <div key={entry.version} className="wb-note-history-item">
                          <strong>{copy.noteVersion(entry.version)}</strong>
                          <p>{entry.text}</p>
                        </div>
                      ))}
                    </details>
                  ) : null}
                  {isExcerptCard && normalizedExcerpt ? (
                    <div className="wb-excerpt-origin-bar">
                      {(normalizedExcerpt.kind === 'answer-text' || normalizedExcerpt.kind === 'answer-image' || normalizedExcerpt.kind === 'answer-chart') && typeof normalizedExcerpt.sourceNodeId === 'string' ? (
                        <button type="button" className="wb-excerpt-origin-link" onClick={() => focusNode(normalizedExcerpt.sourceNodeId!)}>
                          {copy.fromAnswer}
                        </button>
                      ) : null}
                      {chartExcerpt ? (
                        <span className="wb-pdf-mode-tag" data-chart-excerpt-origin={chartExcerpt.origin}>
                          {chartExcerpt.origin === 'auto-intent'
                            ? (locale === 'en' ? 'Auto-extracted' : '意图识别 · 自动引出')
                            : (locale === 'en' ? 'Manual excerpt' : '手动摘出')}
                        </span>
                      ) : null}
                      {isSourceBackedExcerpt ? (
                        <>
                          <span className="wb-excerpt-anchor-pill" data-excerpt-anchor="">
                            {normalizedExcerpt.filename ? `${normalizedExcerpt.filename} · ` : ''}
                            {formatSourceExcerptAnchorLabel(normalizedExcerpt)}
                          </span>
                          <button
                            type="button"
                            className="wb-excerpt-origin-link"
                            data-excerpt-view-origin=""
                            onClick={(event) => {
                              event.stopPropagation();
                              handleOpenExcerptOrigin(event.currentTarget.getRootNode() as ShadowRoot | Document);
                            }}
                          >
                            {copy.viewOrigin}
                          </button>
                        </>
                      ) : null}
                      {!isChartExcerpt && normalizedExcerpt.persistedPath ? (
                        <span className="wb-pdf-mode-tag" data-excerpt-persistence="persisted">
                          {locale === 'en' ? `Saved: ${normalizedExcerpt.persistedPath}` : `已落盘：${normalizedExcerpt.persistedPath}`}
                        </span>
                      ) : !isChartExcerpt && (!boundWorkspaceId || normalizedExcerpt.persistenceStatus === 'unbound') ? (
                        <span className="wb-pdf-mode-tag" data-excerpt-persistence="unbound">
                          {locale === 'en' ? 'Unbound workspace; not written to .phytory/materials/' : '尚未绑定工作区，未写入 .phytory/materials/'}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="wb-link-body">
                  {editingAlias && capabilities.canEditDisplayAlias ? (
                    <input
                      ref={aliasInputRef}
                      type="text"
                      className="wb-node-alias-input nodrag nopan"
                      data-node-alias-input={id}
                      aria-label={copy.editAliasAria}
                      placeholder={data.linkTitle || data.linkUrl || copy.untitledLink}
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
                        if (isImeComposing(event, aliasComposingRef.current)) return;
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
                    <div
                      className={`wb-link-title${capabilities.canEditDisplayAlias ? ' is-editable' : ''}`}
                      data-node-display-title={id}
                      data-has-display-alias={aliasTitle ? 'true' : 'false'}
                      title={capabilities.canEditDisplayAlias
                        ? copy.doubleClickAliasHint(displayTitle)
                        : displayTitle}
                      onDoubleClick={(event) => {
                        if (!capabilities.canEditDisplayAlias) return;
                        event.stopPropagation();
                        startAliasEdit();
                      }}
                    >
                      {displayTitle}
                    </div>
                  )}
                  {aliasTitle && data.linkTitle && data.linkTitle !== aliasTitle ? (
                    <div className="wb-node-alias-origin" data-alias-original-title="">
                      {copy.originalTitle(data.linkTitle)}
                    </div>
                  ) : null}
                  {data.linkUrl !== '' ? <div className="wb-link-url">{data.linkUrl}</div> : null}
                  {data.question !== '' ? <div className="wb-link-note">{data.question}</div> : null}
                </div>
              )}
            </div>
          )}

          {fallbackSnapshotModal && fallbackPortalTarget ? createPortal(
            <div
              className="wb-root wb-research-pdf-modal nodrag nopan"
              role="dialog"
              aria-modal="true"
              aria-label={copy.snapshotDialogAria}
              onClick={(event) => {
                if (event.target === event.currentTarget) setFallbackSnapshotModal(null);
              }}
            >
              <div className="wb-research-pdf-panel">
                <div className="wb-research-pdf-controls">
                  <strong>{fallbackSnapshotModal.filename} · {fallbackSnapshotModal.anchorLabel}</strong>
                  <button type="button" className="wb-toolbar-btn" onClick={() => setFallbackSnapshotModal(null)}>{copy.close}</button>
                </div>
                <p className="wb-research-pdf-note">{copy.snapshotFallbackNote}</p>
                {fallbackSnapshotModal.image ? (
                  <img
                    src={fallbackSnapshotModal.image}
                    alt={`${fallbackSnapshotModal.filename} ${fallbackSnapshotModal.anchorLabel}`}
                    className="wb-material-img"
                  />
                ) : (
                  <blockquote className="wb-reader-snapshot-quote">{fallbackSnapshotModal.text}</blockquote>
                )}
              </div>
            </div>,
            fallbackPortalTarget,
          ) : null}
        </>
      )}
      {kind !== 'file' ? (
        <CardFullscreenModal
          open={fullscreen}
          title={`${badgeLabel} · ${displayTitle}`}
          root={fullscreenRoot}
          returnFocusTo={fullscreenReturnFocusRef}
          onClose={() => setFullscreen(false)}
          headerActions={(
            <button
              type="button"
              className="wb-toolbar-btn"
              data-fullscreen-open-drawer=""
              aria-label={getCanvasCopy(locale).fullscreen.openDetailsAria}
              onClick={() => {
                fullscreenReturnFocusRef.current = null;
                setFullscreen(false);
                useWorkbench.getState().select(id);
                emitOpenDrawer({ nodeId: id, tab: 'content' });
              }}
            >
              {getCanvasCopy(locale).fullscreen.openDetails}
            </button>
          )}
        >
          {isChartExcerpt ? (
            <div style={{ display: 'grid', gap: 10 }}>
              {excerptCharts.length > 1 ? (
                <div className="wb-chart-viewer-bar">
                  <div className="wb-chart-viewer-nav">
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      disabled={safeChartIndex <= 0}
                      onClick={() => setActiveChartIndex((prev) => Math.max(0, prev - 1))}
                    >
                      {copy.prevChart}
                    </button>
                    <span className="wb-chart-viewer-count">{safeChartIndex + 1} / {excerptCharts.length}</span>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      disabled={safeChartIndex >= excerptCharts.length - 1}
                      onClick={() => setActiveChartIndex((prev) => Math.min(excerptCharts.length - 1, prev + 1))}
                    >
                      {copy.nextChart}
                    </button>
                  </div>
                </div>
              ) : null}
              <AnalysisChartList
                ownerId={`${id}:fullscreen-${safeChartIndex}`}
                nodeId={id}
                charts={[excerptCharts[safeChartIndex]]}
                variant="fullscreen"
              />
            </div>
          ) : isImageExcerpt && typeof normalizedExcerpt?.image === 'string' ? (
            <img className="wb-fullscreen-img" src={normalizedExcerpt.image} alt={badgeLabel} />
          ) : isStickyNote && capabilities.canEditStickyNote ? (
            <textarea
              className="wb-sticky-input wb-sticky-input--full"
              aria-label={copy.fullscreenNoteAria}
              rows={14}
              defaultValue={data.question}
              onCompositionStart={() => { noteComposingRef.current = true; }}
              onCompositionEnd={() => { noteComposingRef.current = false; }}
              onBlur={(event) => finishEditingNote(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (submitsBranchKey({
                  key: event.key,
                  shiftKey: event.shiftKey,
                  isComposing: event.nativeEvent.isComposing || noteComposingRef.current,
                  keyCode: event.nativeEvent.keyCode,
                })) {
                  event.preventDefault();
                  finishEditingNote(event.currentTarget.value);
                  setFullscreen(false);
                }
              }}
            />
          ) : (
            <pre className="wb-fullscreen-text">{data.question || title}</pre>
          )}
        </CardFullscreenModal>
      ) : null}
    </div>
  );
}
