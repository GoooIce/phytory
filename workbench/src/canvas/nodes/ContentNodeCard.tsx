import { NodePorts } from '../NodePorts.tsx';
import { NodeResizer } from '@xyflow/react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { noteText, type StepKind, type WorkbenchNode } from '../../lib/model.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { ZoomText } from '../ZoomText.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { KIND_LABEL } from '../node-meta.ts';
import type { WorkbenchCardProps } from '../types.ts';
import { readLocalPdfReference } from '../../lib/research-pdf.ts';
import { readResearchFileReference } from '../../lib/research-file.ts';
import { CardFullscreenModal } from '../CardFullscreenModal.tsx';
import { commitNoteEdit, readNoteVersion } from '../../lib/canvas-notes.ts';
import { readMaterialPreview } from '../../lib/canvas-material-import.ts';
import { openBranchDraft, submitsBranchKey } from '../../lib/canvas-branch-references.ts';
import { defaultMaterialRegistry } from '../../lib/materials/registry.ts';
import type { MaterialEntry, MaterialPdfHighlight, MaterialViewMode } from '../../lib/materials/types.ts';
import { validateWorkspacePathDraft } from '../../lib/materials/workspace-match.ts';
import { inheritedCanvasWorkspace } from '../../lib/canvas-workspace-selection.ts';
import { ensureBuiltinMaterialViewsRegistered } from '../materials/plugin-views.tsx';
import { AnalysisChartList } from '../../figures/AnalysisChartSurface.tsx';
import {
  analysisChartTitle,
  extractSingleChartToCanvasNode,
  readAnswerChartExcerpt,
} from '../../lib/figures/chart-node-projection.ts';

function contentKind(kind: StepKind): 'note' | 'file' | 'link' | null {
  if (kind === 'note' || kind === 'file' || kind === 'link') return kind;
  return null;
}

const CONTENT_ICON: Record<'note' | 'file' | 'link', IconName> = {
  note: 'sticky',
  file: 'paperclip',
  link: 'link',
};

// The same text wraps at the same width in the work and map tiers.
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

export function ContentNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const kind = contentKind(data.kind);
  const tier = useZoomTier();
  const cardTier = tier === 'map' && kind !== 'note' ? 'work' : tier;
  const record = useWorkbench((state) => state.record);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const focusNode = useWorkbench((state) => state.focusNode);
  const requestFit = useWorkbench((state) => state.requestFit);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const [pdfRoot, setPdfRoot] = useState<ShadowRoot | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenRoot, setFullscreenRoot] = useState<ShadowRoot | Document | null>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement | null>(null);
  const fileSpaceRef = useRef<HTMLElement | null>(null);
  const fullscreenSpaceRef = useRef<HTMLElement | null>(null);
  const [localEntryId, setLocalEntryId] = useState<string | null | undefined>(undefined);
  const [activePdfHighlight, setActivePdfHighlight] = useState<MaterialPdfHighlight | null>(null);
  const [fallbackImageModal, setFallbackImageModal] = useState<{ filename: string; page: number; image: string } | null>(null);
  const handledHighlightNonceRef = useRef<number>(0);
  const focusRequest = useWorkbench(state => state.focusRequest);
  const [editingWorkspacePath, setEditingWorkspacePath] = useState(false);
  const [workspacePathDraft, setWorkspacePathDraft] = useState('');
  const [workspacePathError, setWorkspacePathError] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [activeChartIndex, setActiveChartIndex] = useState<number>(() => readAnswerChartExcerpt(data.researchExcerpt)?.activeIndex ?? 0);
  const noteComposingRef = useRef(false);
  const readOnly = useWorkbench(state => state.readOnly || state.presentation);
  const sourceNodes = useWorkbench(state => state.nodes);
  const projectId = useWorkbench(state => state.source === 'project' && !state.readOnly ? state.projectId : null);
  const notify = useWorkbench(state => state.notify);

  const syntheticNode = useMemo<WorkbenchNode>(() => ({
    id,
    position: { x: 0, y: 0 },
    data,
  }), [id, data]);

  useEffect(() => {
    if (!expanded && fullscreen && kind === 'file') {
      setFullscreen(false);
    }
  }, [expanded, fullscreen, kind]);

  useEffect(() => {
    if (kind !== 'file' || !fullscreen || !expanded) return;
    fullscreenBtnRef.current?.focus({ preventScroll: true });
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setFullscreen(false);
      requestAnimationFrame(() => fullscreenBtnRef.current?.focus({ preventScroll: true }));
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [kind, fullscreen, expanded]);

  useEffect(() => {
    setLocalEntryId(undefined);
  }, [data.reader?.entryId]);

  useEffect(() => {
    if (kind !== 'file' || !focusRequest || focusRequest.id !== id || !focusRequest.pdfHighlight) return;
    if (focusRequest.nonce === handledHighlightNonceRef.current) return;
    handledHighlightNonceRef.current = focusRequest.nonce;
    const hl = focusRequest.pdfHighlight;
    setExpanded(true);
    setFullscreen(false);
    if (hl.entryId !== undefined) setLocalEntryId(hl.entryId);
    setActivePdfHighlight(hl);
  }, [kind, id, focusRequest]);

  useEffect(() => {
    if (kind !== 'file') return;
    const attach = (element: HTMLElement | null) => {
      if (!element) return () => {};
      const onWheel = (event: WheelEvent) => {
        const target = event.target as HTMLElement | null;
        if (fullscreen || (!event.ctrlKey && !event.metaKey && Boolean(target?.closest(
          '.pdfPaper,.markdownText,.fileList,.csvOverview,.csvTable,.fieldList,.wb-table-preview-wrap,.wb-folder-list,.wb-material-text-preview,.wb-model3d-stage,.wb-db-schema-list,.wb-content-body',
        )))) {
          event.stopPropagation();
        }
      };
      element.addEventListener('wheel', onWheel, { passive: true });
      return () => element.removeEventListener('wheel', onWheel);
    };
    const offInline = attach(fileSpaceRef.current);
    const offFull = attach(fullscreenSpaceRef.current);
    return () => {
      offInline();
      offFull();
    };
  }, [kind, cardTier, expanded, fullscreen]);

  if (kind === null) return null;
  if (kind === 'file') ensureBuiltinMaterialViewsRegistered();
  const pdf = readLocalPdfReference(data.researchFile);
  const researchFile = readResearchFileReference(data.researchFile);
  const materialPreview = readMaterialPreview(data.materialPreview);

  const firstLine = data.question.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
  const title = kind === 'file'
    ? (materialPreview?.title ?? pdf?.name ?? researchFile?.name ?? data.attachmentNames[0] ?? (firstLine || '未命名附件'))
    : kind === 'link'
      ? (data.linkTitle || data.linkUrl || '未命名链接')
      : (firstLine.replace(/^#+\s*/, '') || '便签');
  const noteBody = kind === 'note' ? noteText(data.question) : '';
  const excerpt = data.researchExcerpt && typeof data.researchExcerpt === 'object'
    ? data.researchExcerpt as {
      kind?: unknown;
      sourceNodeId?: unknown;
      entryId?: string;
      filename?: string;
      page?: number;
      fileVersion?: string;
      image?: string;
      persistedPath?: string;
      persistenceStatus?: string;
      rect?: { x: number; y: number; width: number; height: number };
      rects?: Array<{ x: number; y: number; w: number; h: number }>;
    }
    : null;
  const excerptSource = typeof excerpt?.sourceNodeId === 'string' ? sourceNodes.find(node => node.id === excerpt.sourceNodeId) : undefined;
  const chartExcerpt = readAnswerChartExcerpt(data.researchExcerpt);
  const excerptCharts = Array.isArray(data.analysisCharts) ? data.analysisCharts : [];
  const isChartExcerpt = chartExcerpt !== null && excerptCharts.length > 0;
  const safeChartIndex = isChartExcerpt ? Math.max(0, Math.min(excerptCharts.length - 1, activeChartIndex)) : 0;
  const isExcerptCard = excerpt !== null;
  const isStickyNote = kind === 'note' && !isExcerptCard;
  const noteVersion = isStickyNote ? readNoteVersion(data) : 1;
  const noteHistory = isStickyNote && Array.isArray(data.noteHistory)
    ? data.noteHistory as Array<{ version: number; text: string; savedAt?: string }>
    : [];
  const isImageExcerpt = excerpt?.kind === 'pdf-image' || excerpt?.kind === 'answer-image';
  const isTextExcerpt = excerpt?.kind === 'pdf-text' || excerpt?.kind === 'answer-text';
  const boundWorkspaceId = projectId ? inheritedCanvasWorkspace(projectId, [], sourceNodes) : undefined;

  const isFolder = kind === 'file' && (
    materialPreview?.kind === 'folder'
    || (data.researchFile as { kind?: unknown } | undefined)?.kind === 'local-folder'
    || Array.isArray(data.entries)
  );
  const folderEntries: MaterialEntry[] = isFolder
    ? (Array.isArray(data.entries)
        ? data.entries as MaterialEntry[]
        : Array.isArray(materialPreview?.entries)
          ? materialPreview.entries.map((item, idx) => ({
              id: typeof item.id === 'string' && item.id ? item.id : `entry-${idx}`,
              name: typeof item.name === 'string' && item.name ? item.name : (item.path.split('/').pop() ?? item.path),
              path: item.path,
              kind: (typeof item.kind === 'string' ? item.kind : 'file') as MaterialEntry['kind'],
              size: typeof item.size === 'number' ? item.size : 0,
              ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
              ...(typeof item.handleId === 'string' ? { handleId: item.handleId } : {}),
            }))
          : [])
    : [];

  const resolvedPlugin = kind === 'file'
    ? defaultMaterialRegistry.resolve({
        name: title,
        mimeType: researchFile?.mimeType ?? materialPreview?.mimeType,
        isDirectory: isFolder,
        kindHint: isFolder ? 'folder' : pdf ? 'pdf' : undefined,
        node: syntheticNode,
      })
    : null;

  const activeEntryId = isFolder ? (localEntryId !== undefined ? localEntryId : (data.reader?.entryId ?? null)) : null;
  const activeEntry = activeEntryId ? folderEntries.find(item => item.id === activeEntryId) : undefined;

  const selectEntry = (entryId: string | null) => {
    setLocalEntryId(entryId);
    if (activePdfHighlight && activePdfHighlight.entryId !== entryId) {
      setActivePdfHighlight(null);
    }
    if (!readOnly) {
      updateNodeData(id, { reader: { ...(data.reader ?? {}), entryId } });
    }
  };

  const isPdfCard = kind === 'file' && resolvedPlugin?.kind === 'pdf';
  const badgeLabel = isChartExcerpt
    ? (excerptCharts.length > 1 ? '图表查看器' : '图表摘录')
    : isImageExcerpt
      ? '截图摘录'
      : isTextExcerpt
        ? '段落摘录'
        : isStickyNote
          ? '便签'
          : resolvedPlugin
            ? resolvedPlugin.label
            : KIND_LABEL[kind];
  const badgeTone = isExcerptCard || isPdfCard ? 'source' : kind === 'file' ? 'table' : 'note';
  const icon = CONTENT_ICON[kind];
  const displayTitle = isChartExcerpt
    ? analysisChartTitle(excerptCharts[safeChartIndex], safeChartIndex)
    : isFolder && activeEntry
      ? activeEntry.path
      : title;

  const startEditingNote = () => {
    if (readOnly || !isStickyNote) return;
    setNoteDraft(data.question);
    setEditingNote(true);
  };

  const finishEditingNote = (nextText = noteDraft) => {
    setEditingNote(false);
    const state = useWorkbench.getState();
    if (state.readOnly || state.presentation) return;
    const result = commitNoteEdit(state.nodes, state.edges, id, nextText);
    if (!result.changed) return;
    state.record();
    useWorkbench.setState({
      nodes: result.nodes,
      dirty: true,
      revision: state.revision + 1,
    });
    if (result.versionBumped) {
      state.notify('info', '新版便签已叠在原便签上');
    }
  };

  const rootClass = [
    'wb-node',
    'wb-node--content',
    `wb-node--${kind}`,
    kind === 'file' ? 'fileCard' : '',
    `wb-node--${cardTier}`,
    isExcerptCard ? 'wb-node--excerpt' : '',
    isChartExcerpt ? 'wb-node--chart-excerpt' : '',
    isStickyNote && noteVersion > 1 ? 'wb-node--note-stacked' : '',
    isPdfCard ? 'wb-node--pdf' : '',
    selected ? 'is-selected' : '',
  ].filter(Boolean).join(' ');

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (kind === 'file' && !expanded && event.key === 'Enter') {
      event.preventDefault();
      setExpanded(true);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      useWorkbench.getState().select(id);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      const state = useWorkbench.getState();
      if (state.selectedIds.includes(id)) state.deleteSelection();
      else deleteNodes([id]);
    }
  };

  const onCardClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (kind !== 'file' || cardTier !== 'work' || expanded) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.react-flow__handle,.tableMaterial,button,input,textarea,select,label,a,.nodrag')) return;
    event.stopPropagation();
    setExpanded(true);
  };

  const renderChildEntry = (entry: MaterialEntry, options?: { viewMode?: MaterialViewMode; paused?: boolean }) => {
    const childPlugin = defaultMaterialRegistry.resolve({
      name: entry.name,
      mimeType: entry.mimeType,
      kindHint: entry.kind,
      entry,
    });
    return childPlugin.renderPreview({
      nodeId: id,
      node: syntheticNode,
      viewMode: options?.viewMode ?? (fullscreen ? 'fullscreen' : expanded ? 'expanded' : 'compact'),
      ...(options?.paused !== undefined ? { paused: options.paused } : {}),
      entry,
      readOnly,
      projectId,
      onNotify: notify,
      pdfHighlight: activePdfHighlight,
      onAfterExcerptSave: () => setFullscreen(false),
    });
  };

  const renderFileBody = (viewMode: 'compact' | 'expanded' | 'fullscreen', paused = false) => {
    if (!resolvedPlugin) return null;
    const workspaceStatus = data.workspacePathStatus ?? (data.workspacePath ? 'matched' : 'unmatched');
    const candidates = Array.isArray(data.workspacePathCandidates) ? data.workspacePathCandidates : [];
    const datalistId = `wb-ws-candidates-${id}`;
    const commitWorkspacePathDraft = () => {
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

    return (
      <>
        {resolvedPlugin.renderPreview({
          nodeId: id,
          node: syntheticNode,
          viewMode,
          paused,
          ...(isFolder && activeEntry ? { entry: activeEntry } : {}),
          ...(isFolder ? { entries: folderEntries } : {}),
          readOnly,
          projectId,
          onSelectEntry: selectEntry,
          renderChildEntry,
          onNotify: notify,
          pdfHighlight: activePdfHighlight,
          onAfterExcerptSave: () => setFullscreen(false),
        })}
        <div className="wb-workspace-path-bar nodrag nopan" data-workspace-path-status={workspaceStatus}>
          <span className="wb-workspace-path-badge">
            {workspaceStatus === 'matched' && data.workspacePath
              ? `已匹配 @${data.workspacePath}`
              : workspaceStatus === 'ambiguous'
                ? '存在多个同名路径'
                : '未在工作区匹配（使用文件名）'}
          </span>
          {!readOnly ? (
            editingWorkspacePath ? (
              <div className="wb-workspace-path-editor">
                <input
                  type="text"
                  list={datalistId}
                  value={workspacePathDraft}
                  aria-label="工作区相对路径"
                  placeholder="输入工作区相对路径…"
                  onChange={event => {
                    setWorkspacePathDraft(event.currentTarget.value);
                    if (workspacePathError) setWorkspacePathError(null);
                  }}
                  onKeyDown={event => {
                    event.stopPropagation();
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
                    {candidates.map(candidate => <option key={candidate} value={candidate} />)}
                  </datalist>
                ) : null}
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  onClick={commitWorkspacePathDraft}
                >
                  保存
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  onClick={() => {
                    setWorkspacePathError(null);
                    setEditingWorkspacePath(false);
                  }}
                >
                  取消
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-material-ask-btn=""
                  onClick={event => {
                    event.stopPropagation();
                    try { openBranchDraft(id); }
                    catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
                  }}
                >
                  基于此材料提问
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-edit-workspace-path=""
                  onClick={event => {
                    event.stopPropagation();
                    setWorkspacePathError(null);
                    setWorkspacePathDraft(data.workspacePath ?? candidates[0] ?? '');
                    setEditingWorkspacePath(true);
                  }}
                >
                  {data.workspacePath ? '修正路径' : '绑定路径'}
                </button>
              </div>
            )
          ) : null}
          {workspacePathError ? (
            <p role="alert" className="wb-retrieve-error" data-workspace-path-error="">
              {workspacePathError}
            </p>
          ) : null}
        </div>
      </>
    );
  };

  const fullscreenTarget = fullscreenRoot instanceof Document ? fullscreenRoot.body : fullscreenRoot;

  return (
    <div
      className={rootClass}
      style={kind === 'note' ? undefined : MATERIAL_FONT_SIZES}
      data-workbench-node-id={id}
      data-card={id}
      data-kind={resolvedPlugin?.kind ?? kind}
      data-node-kind={kind}
      data-node-tier={tier}
      data-expanded={kind === 'file' ? String(expanded) : undefined}
      role="group"
      tabIndex={kind === 'file' && expanded ? -1 : 0}
      aria-label={`${KIND_LABEL[kind]}：${title}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onCardClick}
      onKeyDown={onKeyDown}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button,input,textarea,a,.nodrag')) return;
        focusNode(id);
      }}
    >
      <NodePorts input={isExcerptCard} />
      {tier === 'work' ? (
        <NodeResizer
          isVisible={selected}
          minWidth={isChartExcerpt ? 380 : 320}
          minHeight={160}
          onResizeStart={record}
          lineClassName="wb-resize-line"
          handleClassName="wb-resize-handle"
        />
      ) : null}
      {tier === 'glyph' ? (
        <div className="wb-glyph drag-handle" data-glyph-node="">
          <span className={`wb-seal is-content is-${kind}`} data-map-seal={kind} aria-hidden="true">
            <Icon name={icon} size={48} />
          </span>
        </div>
      ) : cardTier === 'map' ? (
        <div className="wb-plaque drag-handle">
          <div className="wb-plaque-question wb-plaque-question--content">
            <Icon name={icon} size={13} />
            <span>{title}</span>
          </div>
          <div className="wb-plaque-takeaway">
            <ZoomText topic={title} summary={noteBody} fallback={noteBody} />
          </div>
          <div className="wb-plaque-status">
            <span className="wb-pill wb-pill--material">{badgeLabel}</span>
          </div>
        </div>
      ) : (
        <>
          <div className="wb-node-head drag-handle">
            <span className="wb-node-mark" data-tone={badgeTone} aria-hidden="true">
              {isChartExcerpt ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 3v18h18" />
                  <rect x="7" y="10" width="3" height="7" rx="0.5" />
                  <rect x="12" y="6" width="3" height="11" rx="0.5" />
                  <rect x="17" y="13" width="3" height="4" rx="0.5" />
                </svg>
              ) : isTextExcerpt ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9.5 8H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h3v-3H7v-2h2.5V8Zm9.5 0h-3.5a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h3v-3h-2v-2H19V8Z" />
                </svg>
              ) : isImageExcerpt ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M7 4H4v3M17 4h3v3M7 20H4v-3M17 20h3v-3" />
                </svg>
              ) : isPdfCard ? (
                <Icon name="book" size={16} />
              ) : resolvedPlugin?.kind === 'model3d' ? (
                <Icon name="cube" size={16} />
              ) : resolvedPlugin?.kind === 'database' ? (
                <Icon name="database" size={16} />
              ) : (
                <Icon name={icon} size={16} />
              )}
            </span>
            <span className="wb-node-kind">{badgeLabel}</span>
            {isChartExcerpt && excerptCharts.length > 1 ? (
              <span className="wb-node-token" data-chart-viewer-counter="">{safeChartIndex + 1} / {excerptCharts.length}</span>
            ) : isStickyNote && noteVersion > 1 ? (
              <span className="wb-node-token" data-note-version={noteVersion}>版本 {noteVersion}</span>
            ) : !isExcerptCard && !isPdfCard && !isStickyNote ? (
              <span className="wb-node-token">
                {kind === 'file'
                  ? (isFolder ? `${folderEntries.length} 个文件` : `${data.attachmentNames.length}`)
                  : domainOf(data.linkUrl)}
              </span>
            ) : null}
            <span className="wb-spacer" />
            {kind === 'file' ? (
              <div className="fileActions nodrag nopan">
                {!readOnly ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-material-ask-header-btn=""
                    title="基于此材料新建关联提问"
                    onClick={event => {
                      event.stopPropagation();
                      try { openBranchDraft(id); }
                      catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
                    }}
                  >
                    提问
                  </button>
                ) : null}
                {expanded && isFolder && activeEntry ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-folder-back=""
                    onClick={event => {
                      event.stopPropagation();
                      selectEntry(null);
                    }}
                  >
                    返回目录
                  </button>
                ) : null}
                {!expanded ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-card-expand=""
                    onClick={event => {
                      event.stopPropagation();
                      setExpanded(true);
                    }}
                  >
                    展开
                  </button>
                ) : null}
                <button
                  ref={fullscreenBtnRef}
                  type="button"
                  className="wb-toolbar-btn wb-card-fullscreen-btn"
                  data-card-fullscreen=""
                  aria-label={fullscreen ? '退出全屏' : '全屏查看'}
                  onClick={event => {
                    event.stopPropagation();
                    const root = event.currentTarget.getRootNode() as ShadowRoot | Document;
                    setFullscreenRoot(root);
                    if (!expanded) setExpanded(true);
                    setFullscreen(prev => !prev);
                  }}
                >
                  {fullscreen ? '退出全屏' : '全屏'}
                </button>
                {expanded && !fullscreen ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-card-fit=""
                    onClick={event => {
                      event.stopPropagation();
                      setExpanded(false);
                      requestFit();
                    }}
                  >
                    回到全图
                  </button>
                ) : null}
              </div>
            ) : (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} className="nodrag nopan">
                {isChartExcerpt && !readOnly ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-chart-ask-btn=""
                    title="基于此图表新建关联提问"
                    onClick={event => {
                      event.stopPropagation();
                      try { openBranchDraft(id); }
                      catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
                    }}
                  >
                    提问
                  </button>
                ) : null}
                <button
                  ref={fullscreenBtnRef}
                  type="button"
                  className="wb-toolbar-btn wb-card-fullscreen-btn nodrag nopan"
                  data-card-fullscreen=""
                  aria-label="全屏查看"
                  onClick={event => {
                    event.stopPropagation();
                    setFullscreenRoot(event.currentTarget.getRootNode() as ShadowRoot | Document);
                    setFullscreen(true);
                  }}
                >
                  全屏
                </button>
              </div>
            )}
            <button
              type="button"
              className="wb-icon-btn wb-icon-btn--danger nodrag"
              aria-label="删除节点"
              title="删除节点"
              onClick={(event) => {
                event.stopPropagation();
                deleteNodes([id]);
              }}
            >
              <Icon name="close" />
            </button>
          </div>

          {kind === 'file' ? (
            <section
              ref={fileSpaceRef}
              className="wb-content-body fileSpace wb-file-space nodrag nopan"
              data-content-body=""
              aria-label={displayTitle}
              onKeyDown={event => event.stopPropagation()}
            >
              {expanded && isFolder && activeEntry ? (
                <div className="wb-content-body fileTitle">
                  <strong className="wb-finding">{activeEntry.path}</strong>
                </div>
              ) : null}
              {renderFileBody(expanded ? 'expanded' : 'compact', fullscreen)}
            </section>
          ) : (
            <div
              className="wb-content-body nodrag"
              data-content-body=""
              onWheel={event => {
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
                                onClick={event => {
                                  event.stopPropagation();
                                  setActiveChartIndex(prev => Math.max(0, prev - 1));
                                }}
                              >
                                上一张
                              </button>
                              <span className="wb-chart-viewer-count">{safeChartIndex + 1} / {excerptCharts.length}</span>
                              <button
                                type="button"
                                className="wb-toolbar-btn"
                                data-chart-viewer-next=""
                                disabled={safeChartIndex >= excerptCharts.length - 1}
                                onClick={event => {
                                  event.stopPropagation();
                                  setActiveChartIndex(prev => Math.min(excerptCharts.length - 1, prev + 1));
                                }}
                              >
                                下一张
                              </button>
                            </div>
                            {!readOnly ? (
                              <button
                                type="button"
                                className="wb-toolbar-btn"
                                data-chart-viewer-popout=""
                                onClick={event => {
                                  event.stopPropagation();
                                  const res = extractSingleChartToCanvasNode(
                                    chartExcerpt.sourceNodeId,
                                    safeChartIndex,
                                    excerptCharts,
                                  );
                                  if (res) {
                                    const currentTitle = analysisChartTitle(excerptCharts[safeChartIndex], safeChartIndex);
                                    notify('success', res.created ? `已拆出独立图表卡：${currentTitle}` : `已定位图表卡：${currentTitle}`);
                                  }
                                }}
                              >
                                拆出单图
                              </button>
                            ) : null}
                          </div>
                          <div className="wb-chart-viewer-tabs" role="tablist" aria-label="切换图表">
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
                                  onClick={event => {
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
                          setFullscreenRoot(fullscreenBtnRef.current?.getRootNode() as ShadowRoot | Document ?? document);
                          setFullscreen(true);
                        }}
                      />
                    </div>
                  ) : isImageExcerpt && typeof excerpt?.image === 'string' ? (
                    <div className="wb-excerpt-image-frame">
                      <img src={excerpt.image} alt={excerpt.kind === 'answer-image' ? '摘自回答的图表' : `摘自 ${excerpt.filename ?? 'PDF'} 第 ${excerpt.page ?? '?'} 页`} />
                    </div>
                  ) : isStickyNote ? (
                    editingNote ? (
                      <textarea
                        className="wb-sticky-input nodrag nopan nowheel"
                        data-note-editor={id}
                        aria-label="便签正文"
                        autoFocus
                        rows={4}
                        value={noteDraft}
                        placeholder="写下便签…"
                        onChange={event => setNoteDraft(event.target.value)}
                        onCompositionStart={() => { noteComposingRef.current = true; }}
                        onCompositionEnd={() => { noteComposingRef.current = false; }}
                        onBlur={() => finishEditingNote(noteDraft)}
                        onKeyDown={event => {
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
                    ) : (
                      <button
                        type="button"
                        className="wb-sticky-body nodrag nopan"
                        data-note-body={id}
                        onClick={event => { event.stopPropagation(); startEditingNote(); }}
                      >
                        {data.question.trim() === '' ? '写下便签…' : noteBody}
                      </button>
                    )
                  ) : (
                    <div className={isTextExcerpt ? 'wb-excerpt-quote' : undefined}>
                      {data.question === '' ? '空白笔记' : isTextExcerpt ? data.question : noteBody}
                    </div>
                  )}
                  {noteHistory.length > 0 ? (
                    <details className="wb-note-history nodrag nopan" data-note-history={id}>
                      <summary>已叠放 {noteHistory.length} 个旧版本</summary>
                      {noteHistory.map(entry => (
                        <div key={entry.version} className="wb-note-history-item">
                          <strong>版本 {entry.version}</strong>
                          <p>{entry.text}</p>
                        </div>
                      ))}
                    </details>
                  ) : null}
                  {isExcerptCard ? (
                    <div className="wb-excerpt-origin-bar">
                      {(excerpt?.kind === 'answer-text' || excerpt?.kind === 'answer-image' || excerpt?.kind === 'answer-chart') && typeof excerpt.sourceNodeId === 'string' ? (
                        <button type="button" className="wb-excerpt-origin-link" onClick={() => focusNode(excerpt.sourceNodeId as string)}>
                          摘自回答 ↗
                        </button>
                      ) : null}
                      {chartExcerpt ? (
                        <span className="wb-pdf-mode-tag" data-chart-excerpt-origin={chartExcerpt.origin}>
                          {chartExcerpt.origin === 'auto-intent' ? '意图识别 · 自动引出' : '手动摘出'}
                        </span>
                      ) : null}
                      {(excerpt?.kind === 'pdf-image' || excerpt?.kind === 'pdf-text') && excerpt?.page ? (
                        typeof excerpt.sourceNodeId === 'string' ? (
                          <>
                            <button
                              type="button"
                              className="wb-excerpt-origin-link"
                              onClick={event => {
                                event.stopPropagation();
                                setFullscreen(false);
                                const pageNum = excerpt.page ?? 1;
                                if (excerptSource) {
                                  const rects = excerpt.rects && excerpt.rects.length > 0
                                    ? excerpt.rects
                                    : excerpt.rect
                                      ? [{ x: excerpt.rect.x, y: excerpt.rect.y, w: excerpt.rect.width, h: excerpt.rect.height }]
                                      : undefined;
                                  const key = excerpt.entryId ?? '__root__';
                                  if (!readOnly) {
                                    updateNodeData(excerptSource.id, {
                                      reader: {
                                        ...(excerptSource.data.reader ?? {}),
                                        ...(excerpt.entryId ? { entryId: excerpt.entryId } : {}),
                                        pages: { ...(excerptSource.data.reader?.pages ?? {}), [key]: pageNum },
                                      },
                                    }, false);
                                  }
                                  focusNode(excerptSource.id, {
                                    pdfHighlight: {
                                      ...(excerpt.entryId ? { entryId: excerpt.entryId } : {}),
                                      page: pageNum,
                                      rects,
                                      fileVersion: excerpt.fileVersion,
                                      filename: excerpt.filename,
                                      image: excerpt.image,
                                    },
                                  });
                                } else if (excerpt.image) {
                                  setPdfRoot(event.currentTarget.getRootNode() as ShadowRoot);
                                  setFallbackImageModal({
                                    filename: excerpt.filename ?? 'PDF',
                                    page: pageNum,
                                    image: excerpt.image,
                                  });
                                } else {
                                  notify('info', '原 PDF 材料已不在当前画布上');
                                }
                              }}
                            >
                              摘自 PDF · 第 {excerpt.page} 页 ↗
                            </button>
                            {fallbackImageModal && pdfRoot ? createPortal(
                              <div className="wb-research-pdf-modal nodrag nopan" role="dialog" aria-modal="true" aria-label="摘录截图回看">
                                <div className="wb-research-pdf-panel">
                                  <div className="wb-research-pdf-controls">
                                    <strong>{fallbackImageModal.filename}</strong>
                                    <button type="button" onClick={() => setFallbackImageModal(null)}>关闭</button>
                                  </div>
                                  <p>原版页面不可用，显示当时保存的截图 · {fallbackImageModal.filename} 第 {fallbackImageModal.page} 页</p>
                                  <img src={fallbackImageModal.image} alt={`摘自 ${fallbackImageModal.filename} 第 ${fallbackImageModal.page} 页`} className="wb-material-img" />
                                </div>
                              </div>,
                              pdfRoot,
                            ) : null}
                          </>
                        ) : (
                          <span className="wb-excerpt-origin-link">摘自 PDF · 第 {excerpt.page} 页</span>
                        )
                      ) : null}
                      {!isChartExcerpt && excerpt?.persistedPath ? (
                        <span className="wb-pdf-mode-tag" data-excerpt-persistence="persisted">已落盘：{excerpt.persistedPath}</span>
                      ) : !isChartExcerpt && (!boundWorkspaceId || excerpt?.persistenceStatus === 'unbound') ? (
                        <span className="wb-pdf-mode-tag" data-excerpt-persistence="unbound">尚未绑定工作区，未写入 .phytory/materials/</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="wb-link-body">
                  <div className="wb-link-title">{data.linkTitle || data.linkUrl || '未命名链接'}</div>
                  {data.linkUrl !== '' ? <div className="wb-link-url">{data.linkUrl}</div> : null}
                  {data.question !== '' ? <div className="wb-link-note">{data.question}</div> : null}
                </div>
              )}
            </div>
          )}

          {kind === 'file' && fullscreen && expanded && fullscreenTarget ? createPortal(
            <section
              className="wb-root workspace wb-file-fullscreen fileFullscreen"
              role="dialog"
              aria-modal="true"
              aria-label={`全屏阅读 ${displayTitle}`}
              data-card-fullscreen-dialog=""
            >
              <div className="wb-node-head">
                <span className="wb-node-kind">{badgeLabel}</span>
                <strong className="wb-finding" style={{ marginLeft: 8 }}>{displayTitle}</strong>
                <div className="fileActions nodrag nopan">
                  {isFolder && activeEntry ? (
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-folder-back=""
                      onClick={() => selectEntry(null)}
                    >
                      返回目录
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-card-fit=""
                    onClick={() => {
                      setFullscreen(false);
                      setExpanded(false);
                      requestFit();
                    }}
                  >
                    回到全图
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-card-fullscreen-close=""
                    onClick={() => {
                      setFullscreen(false);
                      requestAnimationFrame(() => fullscreenBtnRef.current?.focus({ preventScroll: true }));
                    }}
                  >
                    退出全屏
                  </button>
                </div>
              </div>
              <section
                ref={fullscreenSpaceRef}
                className="fileSpace wb-file-space nodrag nopan"
                aria-label={displayTitle}
                onKeyDown={event => event.stopPropagation()}
              >
                {renderFileBody('fullscreen')}
              </section>
            </section>,
            fullscreenTarget,
          ) : kind !== 'file' ? (
            <CardFullscreenModal
              open={fullscreen}
              title={`${badgeLabel} · ${displayTitle}`}
              root={fullscreenRoot}
              returnFocusTo={fullscreenBtnRef.current}
              onClose={() => setFullscreen(false)}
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
                          onClick={() => setActiveChartIndex(prev => Math.max(0, prev - 1))}
                        >
                          上一张
                        </button>
                        <span className="wb-chart-viewer-count">{safeChartIndex + 1} / {excerptCharts.length}</span>
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          disabled={safeChartIndex >= excerptCharts.length - 1}
                          onClick={() => setActiveChartIndex(prev => Math.min(excerptCharts.length - 1, prev + 1))}
                        >
                          下一张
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
              ) : isImageExcerpt && typeof excerpt?.image === 'string' ? (
                <img className="wb-fullscreen-img" src={excerpt.image} alt={badgeLabel} />
              ) : isStickyNote && !readOnly ? (
                <textarea
                  className="wb-sticky-input wb-sticky-input--full"
                  aria-label="全屏编辑便签"
                  rows={14}
                  defaultValue={data.question}
                  onCompositionStart={() => { noteComposingRef.current = true; }}
                  onCompositionEnd={() => { noteComposingRef.current = false; }}
                  onBlur={event => finishEditingNote(event.currentTarget.value)}
                  onKeyDown={event => {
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
        </>
      )}
    </div>
  );
}
