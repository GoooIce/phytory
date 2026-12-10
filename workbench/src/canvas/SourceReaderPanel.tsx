import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { isClickOutsideDialog } from './CardFullscreenModal.tsx';
import { shouldDismissInspectorOnEscape } from '../lib/a11y.ts';
import { getCanvasCopy, localizeMaterialKindLabel, localizeSourceOrigin } from '../lib/canvas-i18n.ts';
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import type { MaterialsHost } from '../lib/materials/host.ts';
import {
  applyFolderEntryPatch,
  applyReferenceSourcePatch,
  diffReferenceSourceNodePatch,
  probeFolderEntryInWorkspace,
  readReferenceSourceMetadata,
  reconcileWorkspaceReferences,
} from '../lib/materials/reference-lifecycle.ts';
import { defaultMaterialRegistry } from '../lib/materials/registry.ts';
import {
  detachFolderEntryToCard,
  openSourceWithSystemApp,
  replaceImportedCopySource,
  resolveSourceTargetDescriptor,
} from '../lib/materials/source-loader.ts';
import type {
  MaterialEntry,
  MaterialKind,
  MaterialPdfHighlight,
  MaterialReferenceMetadata,
  MaterialSourceOrigin,
  MaterialViewMode,
  SourceExcerptAnchor,
  SourceExcerptFormat,
  SourceHighlightTarget,
  SourceReaderCardMemory,
  SourceReaderDegradationReport,
  SourceReaderPluginContext,
} from '../lib/materials/types.ts';
import { formatByteSize } from '../lib/materials/workspace-match.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import { resolveNodeActionCapabilities } from '../lib/node-action-policy.ts';
import {
  excerptSourceText,
  formatSourceExcerptAnchorLabel,
} from '../lib/research-excerpt.ts';
import { useWorkbench, type SourceReaderMode } from '../store.ts';
import { renderMaterialPreview } from './materials/plugin-views.tsx';
import { SourceDegradationCard } from './materials/SourceDegradationCard.tsx';
import { WorkspacePathRelocatePicker } from './WorkspacePathRelocateDialog.tsx';

export interface SourceVersionDriftState {
  drifted: boolean;
  expectedVersion?: string;
  liveVersion?: string;
}

/** Pure drift check comparing a frozen excerpt's `fileVersion` against the live file fingerprint. */
export function computeSourceVersionDrift(input: {
  highlight?: SourceHighlightTarget | null;
  liveFileVersion?: string;
  nodeFileVersion?: string;
}): SourceVersionDriftState {
  const expected = input.highlight?.fileVersion?.trim() || undefined;
  const live = input.liveFileVersion?.trim() || input.nodeFileVersion?.trim() || undefined;
  if (!expected || !live) {
    return { drifted: false, expectedVersion: expected, liveVersion: live };
  }
  return {
    drifted: expected !== live,
    expectedVersion: expected,
    liveVersion: live,
  };
}

export function resolveSourceOriginLabel(
  origin: MaterialSourceOrigin | undefined,
  workspacePathStatus?: WorkbenchNode['data']['workspacePathStatus'],
  locale: 'zh' | 'en' = 'zh',
): string {
  return localizeSourceOrigin(origin, workspacePathStatus, locale);
}

interface ErrorBoundaryProps {
  resetKey: string;
  fallback: (error: Error, reset: () => void) => ReactNode;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

class SourceReaderErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error !== null) {
      this.setState({ error: null });
    }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error is rendered honestly via SourceDegradationCard.
  }

  override render(): ReactNode {
    if (this.state.error) {
      return this.props.fallback(this.state.error, () => this.setState({ error: null }));
    }
    return this.props.children;
  }
}

export interface SourceReaderPanelProps {
  node: WorkbenchNode;
  mode: SourceReaderMode;
  highlight: SourceHighlightTarget | null;
  width?: number;
  overlay?: boolean;
  projectId?: string | null;
  readOnly?: boolean;
  workspaceId?: string | null;
  host?: MaterialsHost;
  root?: ShadowRoot | Document | null;
  onWidthChange?: (width: number) => void;
  onToggleExpand?: () => void;
  onSetMode: (mode: SourceReaderMode) => void;
  onClose: () => void;
  onClearHighlight: () => void;
}

export function SourceReaderPanel({
  node,
  mode,
  highlight,
  width = 480,
  overlay = false,
  projectId: projectIdProp,
  readOnly: readOnlyProp,
  workspaceId,
  host = defaultMaterialsHost,
  root,
  onWidthChange,
  onToggleExpand,
  onSetMode,
  onClose,
  onClearHighlight,
}: SourceReaderPanelProps) {
  const theme = useWorkbench((state) => state.theme);
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).sourceReader;
  const storeReadOnly = useWorkbench((state) => state.readOnly);
  const presentation = useWorkbench((state) => state.presentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const storeProjectId = useWorkbench((state) => (state.source === 'project' && !state.readOnly ? state.projectId : null));
  const projectId = projectIdProp !== undefined ? projectIdProp : storeProjectId;
  const notify = useWorkbench((state) => state.notify);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const rememberSourceReaderState = useWorkbench((state) => state.rememberSourceReaderState);
  const storedMemory = useWorkbench((state) => state.sourceReaderMemory[node.id]);

  const [resizing, setResizing] = useState(false);
  const [liveFileVersion, setLiveFileVersion] = useState<string | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [degradation, setDegradation] = useState<SourceReaderDegradationReport | null>(null);
  const [showingSnapshot, setShowingSnapshot] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [relocatingPath, setRelocatingPath] = useState(false);

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const fullscreenDialogRef = useRef<HTMLDialogElement | null>(null);
  const closingFullscreenProgrammaticallyRef = useRef(false);
  const fullscreenToggleRef = useRef<HTMLButtonElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const prevModeRef = useRef<SourceReaderMode>(mode);

  const expanded = width >= 620;
  const nodeMeta = useMemo(() => readReferenceSourceMetadata(node), [node]);
  const isFolder = nodeMeta.isFolder;
  const folderEntries = nodeMeta.entries;

  const activeEntryId = isFolder
    ? (storedMemory?.entryId !== undefined ? storedMemory.entryId : (node.data.reader?.entryId ?? null))
    : null;
  const activeEntry = activeEntryId
    ? folderEntries.find((item) => item.id === activeEntryId)
    : undefined;

  const targetDescriptor = useMemo(
    () => resolveSourceTargetDescriptor({ node, entry: activeEntry, workspaceId }),
    [node, activeEntry, workspaceId],
  );
  const activeMeta = useMemo(
    () => (activeEntry ? readReferenceSourceMetadata(node, activeEntry) : nodeMeta),
    [node, activeEntry, nodeMeta],
  );

  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(node, {
      readOnly: Boolean(readOnlyProp || storeReadOnly),
      presentation,
      switchingProject,
      projectId,
      workspaceId,
      sourceTarget: {
        isFolder,
        hasActiveEntry: Boolean(activeEntry),
        sourceOrigin: targetDescriptor.sourceOrigin,
        hasWorkspacePath: targetDescriptor.hasWorkspacePath,
        handleId: targetDescriptor.handleId,
        degradationCode: degradation?.code ?? null,
      },
    }),
    [
      node,
      readOnlyProp,
      storeReadOnly,
      presentation,
      switchingProject,
      projectId,
      workspaceId,
      isFolder,
      activeEntry,
      targetDescriptor.sourceOrigin,
      targetDescriptor.hasWorkspacePath,
      targetDescriptor.handleId,
      degradation?.code,
    ],
  );
  const readOnly = !capabilities.canMutateNode;
  const canRefreshMetadataRef = useRef(capabilities.canRefreshSourceMetadata);
  useEffect(() => {
    canRefreshMetadataRef.current = capabilities.canRefreshSourceMetadata;
  }, [capabilities.canRefreshSourceMetadata]);

  const resolvedPlugin = useMemo(
    () => defaultMaterialRegistry.resolve({
      name: targetDescriptor.name,
      mimeType: targetDescriptor.mimeType,
      isDirectory: isFolder && !activeEntry,
      kindHint: isFolder && !activeEntry ? 'folder' : activeMeta.kind,
      node: activeEntry ? undefined : node,
      entry: activeEntry,
    }),
    [targetDescriptor.name, targetDescriptor.mimeType, isFolder, activeEntry, activeMeta.kind, node],
  );

  const effectiveLiveVersion = liveFileVersion ?? targetDescriptor.fileVersion;
  const driftState = useMemo(
    () => computeSourceVersionDrift({
      highlight,
      liveFileVersion: effectiveLiveVersion,
      nodeFileVersion: activeEntry?.fileVersion ?? node.data.fileVersion,
    }),
    [highlight, effectiveLiveVersion, activeEntry?.fileVersion, node.data.fileVersion],
  );

  // Reset per-open transient state when switching cards or active folder entry.
  useEffect(() => {
    setLiveFileVersion(undefined);
    setDegradation(null);
    setShowingSnapshot(false);
    setRelocatingPath(false);
  }, [node.id, activeEntry?.id, reloadNonce]);

  // Reset snapshot view whenever highlight changes.
  useEffect(() => {
    setShowingSnapshot(false);
  }, [highlight?.nonce, highlight?.excerptNodeId]);

  // Restore remembered scroll position when switching cards or folder entries.
  useEffect(() => {
    const el = scrollBodyRef.current;
    if (!el) return;
    const targetScroll = storedMemory?.scrollTop ?? node.data.reader?.scrollTop ?? 0;
    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(() => {
        if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = targetScroll;
      });
      return () => cancelAnimationFrame(frame);
    }
    el.scrollTop = targetScroll;
    return undefined;
    // Only restore on card / entry / mode transitions, not on every scroll tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id, activeEntry?.id, mode]);

  // Cleanup pending scroll rAF on unmount.
  useEffect(() => () => {
    if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRafRef.current);
    }
  }, []);

  // Manage fullscreen <dialog> modal lifecycle & focus restoration back to drawer toggle button.
  useEffect(() => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = mode;

    if (mode === 'fullscreen') {
      const dialog = fullscreenDialogRef.current;
      closingFullscreenProgrammaticallyRef.current = false;
      if (dialog && !dialog.open) {
        try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
      }
      return () => {
        if (dialog?.open) {
          closingFullscreenProgrammaticallyRef.current = true;
          dialog.close();
        }
      };
    }

    if (prevMode === 'fullscreen' && mode === 'drawer') {
      const targetBtn = fullscreenToggleRef.current;
      if (targetBtn && targetBtn.isConnected && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => targetBtn.focus({ preventScroll: true }));
      }
    }
    return undefined;
  }, [mode, root]);

  // Esc in drawer mode closes reader cleanly when not typing in an input or nested dialog.
  useEffect(() => {
    if (mode !== 'drawer') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldDismissInspectorOnEscape(event, root ?? null)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, onClose, root]);

  // Live workspace disk probe & refresh when opening a workspace-ref or disk-backed imported-copy.
  useEffect(() => {
    if (!workspaceId || !targetDescriptor.hasWorkspacePath) return undefined;
    let disposed = false;
    setRefreshing(true);

    void (async () => {
      try {
        if (activeEntry) {
          const entryRes = await probeFolderEntryInWorkspace(node, activeEntry, workspaceId, host);
          if (disposed || !entryRes.ok) return;
          if (!entryRes.exists) {
            setDegradation({
              code: 'missing',
              message: '工作区原文件已移动、重命名或删除，路径已失效。',
            });
            return;
          }
          if (entryRes.liveFileVersion) setLiveFileVersion(entryRes.liveFileVersion);
          if (canRefreshMetadataRef.current && Object.keys(entryRes.patch).length > 0) {
            updateNodeData(node.id, entryRes.patch, false);
          }
          return;
        }

        const report = await reconcileWorkspaceReferences({
          nodes: [node],
          workspaceId,
          targetNodeIds: [node.id],
          includeHash: true,
          refreshFolders: true,
          host,
        });
        if (disposed || !report.ok) return;
        const result = report.results[0];
        if (!result) return;
        if (!result.exists) {
          setDegradation({
            code: 'missing',
            message: '工作区原文件已移动、重命名或删除，路径已失效。',
          });
          if (canRefreshMetadataRef.current && Object.keys(result.patch).length > 0) {
            updateNodeData(node.id, result.patch, false);
          }
          return;
        }
        if (result.liveFileVersion) setLiveFileVersion(result.liveFileVersion);
        if (canRefreshMetadataRef.current && Object.keys(result.patch).length > 0) {
          updateNodeData(node.id, result.patch, false);
        }
      } catch {
        // Keep reader usable if stat endpoint is unavailable.
      } finally {
        if (!disposed) setRefreshing(false);
      }
    })();

    return () => {
      disposed = true;
    };
    // Only re-probe when node, activeEntry, workspaceId, workspacePath, or reloadNonce changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id, activeEntry?.id, workspaceId, targetDescriptor.resolvedPath, targetDescriptor.hasWorkspacePath, reloadNonce, host]);

  const handleSelectEntry = useCallback((entryId: string | null) => {
    rememberSourceReaderState(node.id, { entryId, scrollTop: 0 }, capabilities.canPersistReaderMemory);
  }, [node.id, capabilities.canPersistReaderMemory, rememberSourceReaderState]);

  const handleUpdateReaderMemory = useCallback((patch: Partial<SourceReaderCardMemory>, persistToNode = false) => {
    rememberSourceReaderState(node.id, patch, persistToNode && capabilities.canPersistReaderMemory);
  }, [node.id, capabilities.canPersistReaderMemory, rememberSourceReaderState]);

  const handleRefreshMetadata = useCallback((patch: Partial<MaterialReferenceMetadata>) => {
    if (patch.fileVersion) {
      setLiveFileVersion(patch.fileVersion);
    }
    if (!capabilities.canRefreshSourceMetadata) return;
    if (activeEntry) {
      const nextNode = applyFolderEntryPatch(node, activeEntry.id, patch);
      const nodePatch = diffReferenceSourceNodePatch(node, nextNode);
      if (Object.keys(nodePatch).length > 0) {
        updateNodeData(node.id, nodePatch, false);
      }
      return;
    }
    const nextNode = applyReferenceSourcePatch(node, patch);
    const nodePatch = diffReferenceSourceNodePatch(node, nextNode);
    if (Object.keys(nodePatch).length > 0) {
      updateNodeData(node.id, nodePatch, false);
    }
  }, [capabilities.canRefreshSourceMetadata, activeEntry, node, updateNodeData]);

  const handleDetachFolderEntry = useCallback((entry: MaterialEntry) => {
    if (!projectId || !capabilities.canDetachFolderEntry) return;
    try {
      const res = detachFolderEntryToCard(projectId, node.id, entry.id);
      notify('success', `已拆出独立引用资料卡：${res.title}`);
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    }
  }, [projectId, capabilities.canDetachFolderEntry, node.id, notify]);

  const handleOpenSystemApp = useCallback(async (entryOverride?: MaterialEntry) => {
    if (!capabilities.canOpenSourceWithSystemApp) return;
    const res = await openSourceWithSystemApp({
      node,
      entry: entryOverride ?? activeEntry,
      workspaceId,
    });
    if (!res.ok) {
      notify('error', res.error || '未能用系统默认应用打开文件');
    } else if (res.via === 'download') {
      notify('info', '当前为本地预览副本，已触发文件下载');
    } else {
      notify('success', '已调用系统默认应用打开原文件');
    }
  }, [capabilities.canOpenSourceWithSystemApp, node, activeEntry, workspaceId, notify]);

  const handleCreateTextExcerpt = useCallback((capture: {
    sourceKind: SourceExcerptFormat;
    text: string;
    anchor: SourceExcerptAnchor;
  }): string | null => {
    if (!projectId || !capabilities.canCreateSourceExcerpt) {
      notify('error', '当前画布为只读模式，无法创建资料摘录');
      return null;
    }
    const version = effectiveLiveVersion || 'unknown';
    try {
      const excerptId = excerptSourceText(projectId, node.id, {
        sourceKind: capture.sourceKind,
        filename: targetDescriptor.name,
        fileVersion: version,
        text: capture.text,
        ...(activeEntry ? { entryId: activeEntry.id } : {}),
        anchor: capture.anchor,
      });
      notify('success', `已生成资料摘录：${targetDescriptor.name}`);
      return excerptId;
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
      return null;
    }
  }, [projectId, capabilities.canCreateSourceExcerpt, effectiveLiveVersion, node.id, targetDescriptor.name, activeEntry, notify]);

  const handleReplaceFile = async (file: File) => {
    if (!projectId || !capabilities.canReplaceSourceCopy || replacing) return;
    setReplacing(true);
    try {
      const res = await replaceImportedCopySource(projectId, node.id, file, { workspaceId });
      setLiveFileVersion(res.fileVersion);
      setDegradation(null);
      setReloadNonce((n) => n + 1);
      notify('success', `已替换为新版文件：${res.name}（既有资料摘录快照保持不变）`);
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    } finally {
      setReplacing(false);
    }
  };

  const readerContext = useMemo<SourceReaderPluginContext>(() => ({
    readerMode: mode,
    workspaceId,
    liveFileVersion: effectiveLiveVersion,
    versionDrifted: driftState.drifted,
    sourceHighlight: highlight,
    readerMemory: storedMemory,
    onUpdateReaderMemory: handleUpdateReaderMemory,
    onRefreshMetadata: handleRefreshMetadata,
    onDetachFolderEntry: capabilities.canDetachFolderEntry ? handleDetachFolderEntry : undefined,
    onOpenSystemApp: capabilities.canOpenSourceWithSystemApp ? handleOpenSystemApp : undefined,
    onReportDegradation: (failure) => setDegradation(failure),
    onCreateTextExcerpt: capabilities.canCreateSourceExcerpt ? handleCreateTextExcerpt : undefined,
  }), [
    mode,
    workspaceId,
    effectiveLiveVersion,
    driftState.drifted,
    highlight,
    storedMemory,
    handleUpdateReaderMemory,
    handleRefreshMetadata,
    capabilities.canDetachFolderEntry,
    capabilities.canOpenSourceWithSystemApp,
    capabilities.canCreateSourceExcerpt,
    handleDetachFolderEntry,
    handleOpenSystemApp,
    handleCreateTextExcerpt,
  ]);

  const pdfHighlight = useMemo<MaterialPdfHighlight | null>(() => {
    if (!highlight || typeof highlight.anchor.page !== 'number') return null;
    return {
      ...(highlight.entryId ? { entryId: highlight.entryId } : {}),
      page: highlight.anchor.page,
      ...(highlight.anchor.rects ? { rects: highlight.anchor.rects } : {}),
      ...(highlight.fileVersion ? { fileVersion: highlight.fileVersion } : {}),
      ...(highlight.filename ? { filename: highlight.filename } : {}),
      ...(highlight.image ? { image: highlight.image } : {}),
    };
  }, [highlight]);

  const viewMode: MaterialViewMode = mode === 'fullscreen' ? 'fullscreen' : 'expanded';
  const originLabel = resolveSourceOriginLabel(targetDescriptor.sourceOrigin, node.data.workspacePathStatus, locale);
  const pluginBadgeLabel = localizeMaterialKindLabel(resolvedPlugin.kind, resolvedPlugin.label, locale);

  const renderChildEntry = (entry: MaterialEntry, options?: { viewMode?: MaterialViewMode; paused?: boolean }) => {
    const childKind = defaultMaterialRegistry.classify({
      name: entry.name,
      mimeType: entry.mimeType,
      kindHint: entry.kind,
      entry,
    });
    return renderMaterialPreview(childKind, {
      nodeId: node.id,
      node,
      viewMode: options?.viewMode ?? viewMode,
      ...(options?.paused !== undefined ? { paused: options.paused } : {}),
      entry,
      readOnly,
      projectId,
      workspaceId,
      onNotify: notify,
      pdfHighlight,
      sourceHighlight: highlight,
      readerContext,
    });
  };

  const renderReaderBody = () => {
    if (showingSnapshot && highlight) {
      const anchorText = formatSourceExcerptAnchorLabel({
        kind: highlight.image ? 'pdf-image' : 'source-text',
        sourceKind: highlight.sourceKind,
        filename: highlight.filename,
        fileVersion: highlight.fileVersion,
        anchor: highlight.anchor,
      });
      return (
        <section className="wb-reader-snapshot-panel" data-reader-snapshot-panel="" aria-label={copy.snapshotTitle}>
          <div className="wb-reader-snapshot-head">
            <div>
              <strong>{copy.snapshotTitle}</strong>
              <span className="wb-source-chip wb-tabular">
                {highlight.filename ?? targetDescriptor.name} · {anchorText}
              </span>
            </div>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-reader-exit-snapshot=""
              onClick={() => setShowingSnapshot(false)}
            >
              {copy.backToLive}
            </button>
          </div>
          {highlight.fileVersion ? (
            <div className="wb-reader-snapshot-version wb-tabular">
              {copy.snapshotFingerprint(highlight.fileVersion.slice(0, 16))}
            </div>
          ) : null}
          {highlight.image ? (
            <div className="wb-excerpt-image-frame">
              <img
                src={highlight.image}
                alt={locale === 'en'
                  ? `Excerpt from ${highlight.filename ?? targetDescriptor.name} ${anchorText}`
                  : `摘自 ${highlight.filename ?? targetDescriptor.name} ${anchorText}`}
                className="wb-material-img"
              />
            </div>
          ) : (
            <blockquote className="wb-reader-snapshot-quote">
              {highlight.snapshotText || highlight.anchor.quote || copy.snapshotEmpty}
            </blockquote>
          )}
        </section>
      );
    }

    if (degradation) {
      return (
        <div className="wb-reader-degradation-wrap">
          <SourceDegradationCard
            title={targetDescriptor.name}
            formatLabel={resolvedPlugin.label}
            size={targetDescriptor.size}
            code={degradation.code}
            reason={degradation.message}
            legacyFormat={degradation.legacyFormat}
            resolvedPath={targetDescriptor.hasWorkspacePath ? targetDescriptor.resolvedPath : undefined}
            canOpenSystemApp={capabilities.canOpenSourceWithSystemApp}
            handleId={targetDescriptor.handleId}
            onOpenSystemApp={capabilities.canOpenSourceWithSystemApp ? () => handleOpenSystemApp() : undefined}
            onRetry={() => {
              setDegradation(null);
              setReloadNonce((n) => n + 1);
            }}
            onRelocatePath={capabilities.canRelocateSourcePath && degradation.code === 'missing' ? () => {
              setRelocatingPath(true);
            } : undefined}
          />
          {relocatingPath ? (
            <div className="wb-reader-relocate-box" data-reader-relocate-form="">
              <WorkspacePathRelocatePicker
                node={node}
                workspaceId={workspaceId}
                projectId={projectId}
                readOnly={!capabilities.canRelocateSourcePath}
                compact
                onSuccess={() => {
                  setRelocatingPath(false);
                  setDegradation(null);
                  setReloadNonce((n) => n + 1);
                }}
                onCancel={() => setRelocatingPath(false)}
              />
            </div>
          ) : null}
        </div>
      );
    }

    const activePlugin = isFolder && !activeEntry
      ? defaultMaterialRegistry.resolve({ name: targetDescriptor.name, isDirectory: true, kindHint: 'folder', node })
      : resolvedPlugin;
    const activeKind: MaterialKind = isFolder && !activeEntry
      ? 'folder'
      : defaultMaterialRegistry.classify({
          name: targetDescriptor.name,
          mimeType: targetDescriptor.mimeType,
          isDirectory: false,
          kindHint: activeMeta.kind,
          node: activeEntry ? undefined : node,
          entry: activeEntry,
        });

    return (
      <SourceReaderErrorBoundary
        resetKey={`${node.id}:${activeEntry?.id ?? 'root'}:${reloadNonce}`}
        fallback={(error, reset) => (
          <SourceDegradationCard
            title={targetDescriptor.name}
            formatLabel={activePlugin.label}
            size={targetDescriptor.size}
            code="corrupted"
            reason={error.message || '解析该引用资料时发生异常，已安全降级。'}
            resolvedPath={targetDescriptor.hasWorkspacePath ? targetDescriptor.resolvedPath : undefined}
            canOpenSystemApp={capabilities.canOpenSourceWithSystemApp}
            handleId={targetDescriptor.handleId}
            onOpenSystemApp={capabilities.canOpenSourceWithSystemApp ? () => handleOpenSystemApp() : undefined}
            onRetry={() => {
              reset();
              setReloadNonce((n) => n + 1);
            }}
          />
        )}
      >
        <div key={`${node.id}:${activeEntry?.id ?? 'root'}:${reloadNonce}`}>
          {renderMaterialPreview(activeKind, {
            nodeId: node.id,
            node,
            viewMode,
            ...(isFolder && activeEntry ? { entry: activeEntry } : {}),
            ...(isFolder ? { entries: folderEntries } : {}),
            readOnly,
            projectId,
            workspaceId,
            onSelectEntry: handleSelectEntry,
            renderChildEntry,
            onNotify: notify,
            pdfHighlight,
            sourceHighlight: highlight,
            readerContext,
          })}
        </div>
      </SourceReaderErrorBoundary>
    );
  };

  const handleBodyScroll = () => {
    const el = scrollBodyRef.current;
    if (!el) return;
    const top = Math.max(0, Math.round(el.scrollTop));
    if (typeof requestAnimationFrame !== 'function') {
      rememberSourceReaderState(node.id, { scrollTop: top }, false);
      return;
    }
    if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      rememberSourceReaderState(node.id, { scrollTop: top }, false);
    });
  };

  const headerAndContent = (
    <>
      <header className="wb-source-reader-head">
        <div className="wb-source-reader-title-group">
          <span className="wb-source-badge">{pluginBadgeLabel}</span>
          <strong className="wb-source-reader-title" title={activeEntry ? activeEntry.path : targetDescriptor.name}>
            {activeEntry ? activeEntry.path : targetDescriptor.name}
          </strong>
          <span
            className={`wb-source-origin-chip is-${node.data.workspacePathStatus === 'missing' ? 'missing' : targetDescriptor.sourceOrigin}`}
            data-reader-origin={targetDescriptor.sourceOrigin}
          >
            {originLabel}
          </span>
          {typeof targetDescriptor.size === 'number' ? (
            <span className="wb-source-meta-inline wb-tabular">{formatByteSize(targetDescriptor.size)}</span>
          ) : null}
          {refreshing ? <span className="wb-source-meta-inline">{copy.syncing}</span> : null}
        </div>
        <div className="wb-source-reader-actions">
          {isFolder && activeEntry ? (
            <>
              <button
                type="button"
                className="wb-toolbar-btn"
                data-reader-folder-back=""
                onClick={() => handleSelectEntry(null)}
              >
                {copy.backToFolder}
              </button>
              {capabilities.canDetachFolderEntry ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-reader-detach-entry=""
                  onClick={() => handleDetachFolderEntry(activeEntry)}
                >
                  {copy.detachEntry}
                </button>
              ) : null}
            </>
          ) : null}
          {capabilities.canReplaceSourceCopy ? (
            <label
              className="wb-toolbar-btn wb-reader-file-label"
              data-reader-replace-file=""
              aria-label={copy.replaceFile}
            >
              {replacing ? copy.replacing : copy.replaceFile}
              <input
                type="file"
                disabled={replacing}
                aria-label={copy.replaceFile}
                className="wb-sr-file-input"
                onChange={(event) => {
                  const nextFile = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (nextFile) void handleReplaceFile(nextFile);
                }}
              />
            </label>
          ) : null}
          {capabilities.canOpenSourceWithSystemApp ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-reader-open-system=""
              onClick={() => { void handleOpenSystemApp(); }}
            >
              {copy.openSystemApp}
            </button>
          ) : null}
          {mode === 'drawer' && onToggleExpand ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-expand=""
              aria-expanded={expanded}
              onClick={onToggleExpand}
            >
              {expanded ? copy.narrow : copy.widen}
            </button>
          ) : null}
          <button
            ref={fullscreenToggleRef}
            type="button"
            className="wb-toolbar-btn"
            data-reader-toggle-fullscreen=""
            aria-label={mode === 'fullscreen' ? copy.fullscreenAriaExit : copy.fullscreenAriaOpen}
            onClick={() => onSetMode(mode === 'fullscreen' ? 'drawer' : 'fullscreen')}
          >
            {mode === 'fullscreen' ? copy.exitFullscreen : copy.fullscreen}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-reader-close=""
            aria-label={copy.closeAria}
            onClick={onClose}
          >
            {copy.close}
          </button>
        </div>
      </header>

      {targetDescriptor.hasWorkspacePath ? (
        <div className="wb-source-reader-subbar">
          <code className="wb-source-reader-path">@{targetDescriptor.resolvedPath}</code>
          <div className="wb-source-reader-actions">
            {capabilities.canRelocateSourcePath && node.data.workspacePathStatus === 'missing' ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-reader-subbar-relocate=""
                onClick={() => {
                  setDegradation({
                    code: 'missing',
                    message: copy.missingMessage,
                  });
                  setRelocatingPath(true);
                }}
              >
                {copy.relocatePath}
              </button>
            ) : null}
            {effectiveLiveVersion ? (
              <span className="wb-source-meta-inline wb-tabular" title={effectiveLiveVersion}>
                {copy.hashPrefix} {effectiveLiveVersion.slice(0, 10)}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {driftState.drifted && highlight ? (
        <div className="wb-reader-drift-banner" role="status" data-reader-version-drift="">
          <span className="wb-reader-drift-text">{copy.driftBanner}</span>
          <div className="wb-reader-drift-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              data-reader-view-snapshot=""
              onClick={() => setShowingSnapshot((prev) => !prev)}
            >
              {showingSnapshot ? copy.backToLive : copy.viewSnapshot}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={onClearHighlight}
            >
              {copy.dismiss}
            </button>
          </div>
        </div>
      ) : highlight ? (
        <div className="wb-reader-highlight-bar" data-reader-highlight-bar="">
          <span>
            {copy.locatedPrefix}{formatSourceExcerptAnchorLabel({
              kind: highlight.image ? 'pdf-image' : 'source-text',
              sourceKind: highlight.sourceKind,
              filename: highlight.filename,
              fileVersion: highlight.fileVersion,
              anchor: highlight.anchor,
            })}
          </span>
          <button type="button" className="wb-toolbar-btn" onClick={onClearHighlight}>
            {copy.clearHighlight}
          </button>
        </div>
      ) : null}

      <div
        ref={scrollBodyRef}
        className="wb-source-reader-body"
        data-source-reader-body=""
        onScroll={handleBodyScroll}
      >
        {renderReaderBody()}
      </div>
    </>
  );

  if (mode === 'fullscreen') {
    const dialogNode = (
      <dialog
        ref={fullscreenDialogRef}
        open={!root}
        className="wb-root wb-card-fullscreen-dialog wb-source-reader-fullscreen nodrag nopan nowheel"
        data-source-reader=""
        data-source-reader-mode="fullscreen"
        data-reader-node={node.id}
        data-card-fullscreen-dialog=""
        data-theme={theme}
        aria-label={copy.fullscreenAria(targetDescriptor.name)}
        {...({ closedby: 'any' } as Record<string, string>)}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onSetMode('drawer');
        }}
        onClose={() => {
          if (closingFullscreenProgrammaticallyRef.current) {
            closingFullscreenProgrammaticallyRef.current = false;
            return;
          }
          if (mode === 'fullscreen') onSetMode('drawer');
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && isClickOutsideDialog(event, event.currentTarget.getBoundingClientRect())) {
            onSetMode('drawer');
          }
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSetMode('drawer');
          }
        }}
      >
        <div className="wb-card-fullscreen-inner wb-source-reader-fullscreen-inner">
          {headerAndContent}
        </div>
      </dialog>
    );
    if (!root) return dialogNode;
    const portalTarget = root instanceof Document ? root.body : root;
    return createPortal(dialogNode, portalTarget);
  }

  return (
    <aside
      className={`wb-right-drawer wb-source-reader nodrag nopan${expanded ? ' is-expanded' : ''}${resizing ? ' is-resizing' : ''}${overlay ? ' is-overlay' : ''}`}
      data-source-reader=""
      data-source-reader-mode="drawer"
      data-reader-overlay={overlay ? 'true' : 'false'}
      data-reader-node={node.id}
      style={overlay ? undefined : { flexBasis: width, width }}
      aria-label={copy.aria(targetDescriptor.name)}
    >
      {onWidthChange ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={copy.resizerAria}
          aria-valuemin={360}
          aria-valuemax={960}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          className="wb-right-drawer-resizer"
          data-drawer-resizer=""
          title={copy.resizerTitle}
          onDoubleClick={() => onToggleExpand?.()}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              onWidthChange(width + 48);
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              onWidthChange(width - 48);
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onToggleExpand?.();
            }
          }}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const startX = event.clientX;
            const startWidth = width;
            setResizing(true);
            const onMove = (moveEvent: PointerEvent) => {
              onWidthChange(startWidth + (startX - moveEvent.clientX));
            };
            const onUp = () => {
              setResizing(false);
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              window.removeEventListener('pointercancel', onUp);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
          }}
        />
      ) : null}
      {headerAndContent}
    </aside>
  );
}
