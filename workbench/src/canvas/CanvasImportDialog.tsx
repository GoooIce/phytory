import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  captureDataTransferDrop,
  extractDropMaterialBatches,
  type DropMaterialBatch,
} from '../lib/canvas-material-import.ts';
import {
  listWorkspaceTree,
  searchWorkspaceFiles,
  type WorkspaceTreeEntry,
} from '../lib/host-bridge.ts';
import { importBatchToCanvas, normalizeImportBatches } from '../lib/materials/import-batch.ts';
import { formatByteSize } from '../lib/materials/workspace-match.ts';
import {
  mountWorkspaceReferences,
  type ExternalImportConfirmationNeed,
  type WorkspaceReferenceTarget,
} from '../lib/materials/workspace-reference.ts';
import { useWorkbench } from '../store.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import { isClickOutsideDialog } from './CardFullscreenModal.tsx';

export { importBatchToCanvas } from '../lib/materials/import-batch.ts';

export type ImportDialogTab = 'workspace' | 'external';

export function ImportBoundaryConfirmView({
  need,
  workspaceBound,
  busy,
  onDecision,
}: {
  need: ExternalImportConfirmationNeed;
  workspaceBound: boolean;
  busy?: boolean;
  onDecision: (confirmed: boolean) => void;
}) {
  const locale = useWorkbench((state) => state.locale);
  const en = locale === 'en';
  const copy = getCanvasCopy(locale).importDialog;
  const destination = workspaceBound ? copy.boundaryDestBound : copy.boundaryDestUnbound;
  return (
    <div className="wb-import-boundary" data-import-boundary-confirm="" role="alertdialog" aria-label={copy.boundaryAria}>
      <div className="wb-import-boundary-title">{copy.boundaryTitle}</div>
      <p className="wb-import-boundary-desc">
        {en ? (
          <>
            About to import <strong className="font-mono tabular-nums">{need.fileCount}</strong> external files totaling{' '}
            <strong className="font-mono tabular-nums">{formatByteSize(need.totalBytes)}</strong>
            {need.largestFileName ? (
              <>
                {' '}(largest file <code className="wb-inline-code">{need.largestFileName}</code> ·{' '}
                <span className="font-mono tabular-nums">{formatByteSize(need.largestFileBytes)}</span>)
              </>
            ) : null}
            .
          </>
        ) : (
          <>
            即将导入 <strong className="font-mono tabular-nums">{need.fileCount}</strong> 个外部文件，总计{' '}
            <strong className="font-mono tabular-nums">{formatByteSize(need.totalBytes)}</strong>
            {need.largestFileName ? (
              <>
                （最大单文件 <code className="wb-inline-code">{need.largestFileName}</code> ·{' '}
                <span className="font-mono tabular-nums">{formatByteSize(need.largestFileBytes)}</span>）
              </>
            ) : null}
            。
          </>
        )}
      </p>
      <p className="wb-import-boundary-meta">{copy.boundaryDestLabel}{destination}</p>
      <p className="wb-import-boundary-meta">{copy.boundaryCancelNote}</p>
      <div className="wb-import-actions">
        <button
          type="button"
          className="wb-toolbar-btn"
          disabled={busy}
          data-boundary-cancel=""
          onClick={() => onDecision(false)}
        >
          {copy.boundaryCancel}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--primary"
          disabled={busy}
          data-boundary-confirm=""
          onClick={() => onDecision(true)}
        >
          {copy.boundaryConfirm}
        </button>
      </div>
    </div>
  );
}

/** Standalone modal boundary confirmation used for direct canvas stage drops exceeding safety thresholds. */
export function ImportBoundaryConfirmDialog({
  need,
  workspaceBound,
  root,
  onDecision,
}: {
  need: ExternalImportConfirmationNeed | null;
  workspaceBound: boolean;
  root: ShadowRoot | Document | null;
  onDecision: (confirmed: boolean) => void;
}) {
  const theme = useWorkbench(state => state.theme);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale).importDialog;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closingProgrammaticallyRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!need || !dialog) return;
    closingProgrammaticallyRef.current = false;
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    return () => {
      if (dialog.open) {
        closingProgrammaticallyRef.current = true;
        dialog.close();
      }
    };
  }, [need, root]);

  if (!need) return null;

  const dialogNode = (
    <dialog
      ref={dialogRef}
      open={!root}
      className="wb-root wb-confirm nodrag nopan nowheel"
      data-theme={theme}
      aria-label={copy.boundaryAria}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        onDecision(false);
      }}
      onClose={() => {
        if (closingProgrammaticallyRef.current) {
          closingProgrammaticallyRef.current = false;
          return;
        }
        onDecision(false);
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && isClickOutsideDialog(event, event.currentTarget.getBoundingClientRect())) {
          onDecision(false);
        }
      }}
    >
      <ImportBoundaryConfirmView need={need} workspaceBound={workspaceBound} onDecision={onDecision} />
    </dialog>
  );

  if (!root) return dialogNode;
  const target = root instanceof Document ? root.body : root;
  return createPortal(dialogNode, target);
}

export interface CanvasImportDialogContentProps {
  activeTab: ImportDialogTab;
  onSelectTab: (tab: ImportDialogTab) => void;
  workspaceId: string | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  treePath: string;
  treeEntries: WorkspaceTreeEntry[];
  treeLoading: boolean;
  treeTruncated: boolean;
  searchQuery: string;
  onSearchChange: (next: string) => void;
  onNavigateDir: (dirPath: string) => void;
  selectedMap: Map<string, WorkspaceReferenceTarget>;
  onToggleSelect: (entry: WorkspaceTreeEntry) => void;
  onSubmitWorkspaceRefs: () => void;
  onBindWorkspace: () => void;
  dragOver: boolean;
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave: () => void;
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void;
  onChooseFiles: () => void;
  onChooseFolder: () => void;
  pendingBoundary: ExternalImportConfirmationNeed | null;
  onConfirmBoundaryDecision: (confirmed: boolean) => void;
}

export function CanvasImportDialogContent({
  activeTab,
  onSelectTab,
  workspaceId,
  busy,
  error,
  onClose,
  treePath,
  treeEntries,
  treeLoading,
  treeTruncated,
  searchQuery,
  onSearchChange,
  onNavigateDir,
  selectedMap,
  onToggleSelect,
  onSubmitWorkspaceRefs,
  onBindWorkspace,
  dragOver,
  onDragOver,
  onDragLeave,
  onDrop,
  onChooseFiles,
  onChooseFolder,
  pendingBoundary,
  onConfirmBoundaryDecision,
}: CanvasImportDialogContentProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).importDialog;
  const breadcrumbs = treePath ? treePath.split('/').filter(Boolean) : [];
  const isSearching = searchQuery.trim().length > 0;

  return (
    <>
      <header className="wb-import-dialog-head">
        <strong>{copy.title}</strong>
        <button type="button" className="wb-toolbar-btn" disabled={busy} onClick={onClose} aria-label={copy.closeAria}>
          {copy.close}
        </button>
      </header>

      <div className="wb-import-tabs" role="tablist" aria-label={copy.tabsAria}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'workspace'}
          className={`wb-import-tab${activeTab === 'workspace' ? ' is-active' : ''}`}
          data-import-tab="workspace"
          disabled={busy}
          onClick={() => onSelectTab('workspace')}
        >
          {copy.tabWorkspace}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'external'}
          className={`wb-import-tab${activeTab === 'external' ? ' is-active' : ''}`}
          data-import-tab="external"
          disabled={busy}
          onClick={() => onSelectTab('external')}
        >
          {copy.tabExternal}
        </button>
      </div>

      {activeTab === 'workspace' ? (
        workspaceId ? (
          <div className="wb-workspace-picker" data-workspace-ref-panel="">
            <div className="wb-workspace-picker-search">
              <input
                type="search"
                className="wb-dsh-input wb-workspace-picker-input"
                data-workspace-tree-search=""
                value={searchQuery}
                disabled={busy}
                placeholder={copy.searchPlaceholder}
                aria-label={copy.searchAria}
                onChange={(event) => onSearchChange(event.currentTarget.value)}
              />
            </div>

            {!isSearching ? (
              <nav className="wb-workspace-breadcrumbs" aria-label={copy.breadcrumbsAria}>
                <button
                  type="button"
                  className="wb-workspace-crumb"
                  disabled={busy || breadcrumbs.length === 0}
                  onClick={() => onNavigateDir('')}
                >
                  {copy.rootDir}
                </button>
                {breadcrumbs.map((seg, idx) => {
                  const target = breadcrumbs.slice(0, idx + 1).join('/');
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <span key={target} className="wb-workspace-crumb-seg">
                      <span aria-hidden="true">/</span>
                      <button
                        type="button"
                        className="wb-workspace-crumb"
                        disabled={busy || isLast}
                        onClick={() => onNavigateDir(target)}
                      >
                        {seg}
                      </button>
                    </span>
                  );
                })}
              </nav>
            ) : null}

            <div className="wb-workspace-tree-list" data-workspace-tree-list="" role="list">
              {treeLoading ? (
                <p className="wb-workspace-tree-empty" role="status">{copy.loadingTree}</p>
              ) : treeEntries.length === 0 ? (
                <p className="wb-workspace-tree-empty">
                  {isSearching ? copy.emptySearch : copy.emptyDir}
                </p>
              ) : (
                treeEntries.map((entry) => {
                  const checked = selectedMap.has(entry.path);
                  return (
                    <div
                      key={entry.path}
                      role="listitem"
                      className={`wb-workspace-tree-row${checked ? ' is-selected' : ''}`}
                      data-workspace-entry-path={entry.path}
                    >
                      <label className="wb-workspace-tree-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          aria-label={locale === 'en' ? `Select ${entry.path}` : `选择 ${entry.path}`}
                          onChange={() => onToggleSelect(entry)}
                        />
                        <span className="wb-workspace-tree-kind">{entry.kind === 'directory' ? copy.kindDir : copy.kindFile}</span>
                        <span className="wb-workspace-tree-name" title={entry.path}>
                          {isSearching ? entry.path : entry.name}
                        </span>
                      </label>
                      <div className="wb-workspace-tree-right">
                        {entry.kind === 'file' ? (
                          <span className="wb-workspace-tree-size">{formatByteSize(entry.size)}</span>
                        ) : (
                          <button
                            type="button"
                            className="wb-toolbar-btn"
                            disabled={busy}
                            data-workspace-enter-dir={entry.path}
                            onClick={() => onNavigateDir(entry.path)}
                          >
                            {copy.enterDir}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {treeTruncated ? (
              <p className="wb-workspace-tree-note">{copy.truncatedNote}</p>
            ) : null}

            <footer className="wb-workspace-picker-foot">
              <span className="wb-workspace-picker-count">
                {copy.selectedPrefix}<strong className="font-mono tabular-nums">{selectedMap.size}</strong>{copy.selectedSuffix}
              </span>
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                disabled={busy || selectedMap.size === 0}
                data-workspace-ref-submit=""
                onClick={onSubmitWorkspaceRefs}
              >
                {busy ? copy.addingToCanvas : copy.addToCanvas}
              </button>
            </footer>
          </div>
        ) : (
          <div className="wb-workspace-unbound-guide" data-workspace-unbound-guide="">
            <p className="wb-workspace-unbound-title">{copy.unboundTitle}</p>
            <p className="wb-workspace-unbound-desc">
              {copy.unboundDesc}
            </p>
            <div className="wb-import-actions">
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                disabled={busy}
                data-import-bind-workspace=""
                onClick={onBindWorkspace}
              >
                {copy.bindWorkspace}
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                disabled={busy}
                onClick={() => onSelectTab('external')}
              >
                {copy.importExternalFirst}
              </button>
            </div>
          </div>
        )
      ) : pendingBoundary ? (
        <ImportBoundaryConfirmView
          need={pendingBoundary}
          workspaceBound={Boolean(workspaceId)}
          busy={busy}
          onDecision={onConfirmBoundaryDecision}
        />
      ) : (
        <div
          className={`wb-import-dropzone${dragOver ? ' is-drag-over' : ''}`}
          data-import-dropzone=""
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <p role="status" aria-live="polite">
            {busy ? copy.importingStatus : copy.dropzonePrompt}
          </p>
          <p className="wb-import-hint">
            {workspaceId ? copy.dropzoneBoundHint : copy.dropzoneUnboundHint}
          </p>
          <p className="wb-import-hint">
            {copy.dropzoneLimitsHint}
          </p>
          <div className="wb-import-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy}
              data-import-choose-files=""
              onClick={onChooseFiles}
            >
              {copy.chooseFiles}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-import-choose-folder=""
              onClick={onChooseFolder}
            >
              {copy.chooseFolder}
            </button>
          </div>
        </div>
      )}

      {error ? <p role="alert" className="wb-import-error">{error}</p> : null}
    </>
  );
}

/** Dual-entry Reference Source modal: Workspace Reference browser/search + Controlled External Import. */
export function CanvasImportDialog({
  open,
  position,
  root,
  workspaceId: propWorkspaceId,
  onClose,
}: {
  open: boolean;
  position: { x: number; y: number };
  root: ShadowRoot | Document | null;
  workspaceId?: string | null;
  onClose: () => void;
}) {
  const theme = useWorkbench(state => state.theme);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale).importDialog;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closingProgrammaticallyRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const storeWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const workspaceId = propWorkspaceId !== undefined ? propWorkspaceId : storeWorkspaceId;
  const readOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const projectId = useWorkbench(state => (state.source === 'project' && !state.readOnly && !state.presentation && !state.switchingProject ? state.projectId : null));

  const [activeTab, setActiveTab] = useState<ImportDialogTab>(workspaceId ? 'workspace' : 'external');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [treePath, setTreePath] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [treeEntries, setTreeEntries] = useState<WorkspaceTreeEntry[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeTruncated, setTreeTruncated] = useState(false);
  const [selectedMap, setSelectedMap] = useState<Map<string, WorkspaceReferenceTarget>>(() => new Map());

  const [pendingBoundary, setPendingBoundary] = useState<{
    need: ExternalImportConfirmationNeed;
    resolve: (confirmed: boolean) => void;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(workspaceId ? 'workspace' : 'external');
    setError(null);
    setTreePath('');
    setSearchQuery('');
    setSelectedMap(new Map());
    setPendingBoundary(null);
  }, [open, workspaceId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    closingProgrammaticallyRef.current = false;
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    return () => {
      if (dialog.open) {
        closingProgrammaticallyRef.current = true;
        dialog.close();
      }
    };
  }, [open]);

  // Load workspace directory tree or search results without requiring any active dsh session.
  useEffect(() => {
    if (!open || readOnly || activeTab !== 'workspace' || !workspaceId) return;
    let cancelled = false;
    const trimmed = searchQuery.trim();
    const timer = setTimeout(() => {
      setTreeLoading(true);
      setError(null);
      const promise = trimmed
        ? searchWorkspaceFiles(workspaceId, trimmed, { limit: 150 }).then(res => ({
            ok: res.ok,
            entries: res.items,
            truncated: res.truncated,
            error: res.error,
          }))
        : listWorkspaceTree(workspaceId, { path: treePath, depth: 1, limit: 500 }).then(res => ({
            ok: res.ok,
            entries: res.entries,
            truncated: res.truncated,
            error: res.error,
          }));
      void promise.then((res) => {
        if (cancelled) return;
        setTreeLoading(false);
        if (!res.ok) {
          setTreeEntries([]);
          setTreeTruncated(false);
          setError(res.error ?? '读取工作区目录失败');
          return;
        }
        setTreeEntries(res.entries);
        setTreeTruncated(res.truncated);
      });
    }, trimmed ? 120 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, readOnly, activeTab, workspaceId, treePath, searchQuery]);

  const requestBoundaryConfirm = useCallback((need: ExternalImportConfirmationNeed) => (
    new Promise<boolean>((resolve) => {
      setPendingBoundary({ need, resolve });
    })
  ), []);

  const handleBoundaryDecision = useCallback((confirmed: boolean) => {
    setPendingBoundary((current) => {
      current?.resolve(confirmed);
      return null;
    });
  }, []);

  if (!open || !root || readOnly) return null;
  const target = root instanceof Document ? root.body : root;

  const runImport = async (batches: DropMaterialBatch[]) => {
    if (busy || readOnly) return;
    if (batches.length === 0) {
      setError('没有读到可导入文件（已自动跳过 .git、node_modules、.venv 与 .DS_Store）。空文件夹可直接拖入。');
      setDragOver(false);
      return;
    }
    if (!projectId) {
      setError('请先打开或新建一个画布，再添加引用资料。');
      setDragOver(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await importBatchToCanvas(batches, projectId, position, {
        layout: 'spread',
        workspaceId: workspaceId ?? undefined,
        onConfirmBoundary: requestBoundaryConfirm,
      });
      if (result.cancelled) {
        return;
      }
      const state = useWorkbench.getState();
      if (result.firstId) state.focusNode(result.firstId);
      const label = result.count === 1 ? `已添加引用资料 · ${result.label}` : `已添加引用资料 · ${result.count} 个项目`;
      state.notify('success', label);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
      setDragOver(false);
      setPendingBoundary(null);
    }
  };

  const handleFiles = async (fileList: FileList | null) => {
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0) {
      setError('没有读到文件。空文件夹可以直接拖到这里。');
      return;
    }
    await runImport(normalizeImportBatches(files));
  };

  const handleToggleSelect = (entry: WorkspaceTreeEntry) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(entry.path)) {
        next.delete(entry.path);
      } else {
        next.set(entry.path, {
          path: entry.path,
          kind: entry.kind,
          size: entry.size,
          name: entry.name,
        });
      }
      return next;
    });
  };

  const handleSubmitWorkspaceRefs = async () => {
    if (busy || readOnly || !workspaceId || selectedMap.size === 0) return;
    if (!projectId) {
      setError('请先打开或新建一个画布，再添加引用资料。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await mountWorkspaceReferences(
        projectId,
        workspaceId,
        [...selectedMap.values()],
        position,
        { layout: 'spread' },
      );
      const state = useWorkbench.getState();
      if (result.firstId) state.focusNode(result.firstId);
      state.notify(
        'success',
        result.count === 1 ? `已引用工作区资料 · ${result.label}` : `已引用工作区资料 · ${result.count} 个项目`,
      );
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const handleBindWorkspace = () => {
    if (readOnly) return;
    onClose();
    useWorkbench.getState().openWorkspaceInitPrompt({
      mode: 'onboarding',
      command: 'workspace-onboarding',
      reason: '绑定本地工作区后，可直接零拷贝引用目录内文件或文件夹。',
    });
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      className="wb-root wb-import-dialog nodrag nopan nowheel"
      data-canvas-import-dialog=""
      data-theme={theme}
      aria-label={copy.title}
      {...({ closedby: busy || pendingBoundary ? 'none' : 'any' } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        if (pendingBoundary) {
          handleBoundaryDecision(false);
          return;
        }
        if (!busy) onClose();
      }}
      onClose={() => {
        if (closingProgrammaticallyRef.current) {
          closingProgrammaticallyRef.current = false;
          return;
        }
        if (pendingBoundary) {
          handleBoundaryDecision(false);
          return;
        }
        if (!busy && open) onClose();
      }}
      onClick={(event) => {
        if (
          event.target === event.currentTarget
          && !busy
          && !pendingBoundary
          && isClickOutsideDialog(event, event.currentTarget.getBoundingClientRect())
        ) {
          onClose();
        }
      }}
    >
      <CanvasImportDialogContent
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setError(null);
          setActiveTab(tab);
        }}
        workspaceId={workspaceId ?? null}
        busy={busy}
        error={error}
        onClose={() => {
          if (pendingBoundary) handleBoundaryDecision(false);
          onClose();
        }}
        treePath={treePath}
        treeEntries={treeEntries}
        treeLoading={treeLoading}
        treeTruncated={treeTruncated}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onNavigateDir={(dirPath) => {
          setSearchQuery('');
          setTreePath(dirPath);
        }}
        selectedMap={selectedMap}
        onToggleSelect={handleToggleSelect}
        onSubmitWorkspaceRefs={() => void handleSubmitWorkspaceRefs()}
        onBindWorkspace={handleBindWorkspace}
        dragOver={dragOver}
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          const captured = captureDataTransferDrop(event.dataTransfer);
          void extractDropMaterialBatches(captured)
            .then(batches => runImport(batches))
            .catch(caught => {
              setError(caught instanceof Error ? caught.message : String(caught));
              setDragOver(false);
            });
        }}
        onChooseFiles={() => fileRef.current?.click()}
        onChooseFolder={() => folderRef.current?.click()}
        pendingBoundary={pendingBoundary?.need ?? null}
        onConfirmBoundaryDecision={handleBoundaryDecision}
      />
      <input
        ref={fileRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => {
          void handleFiles(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
      <input
        ref={folderRef}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        style={{ display: 'none' }}
        onChange={(event) => {
          void handleFiles(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
    </dialog>,
    target,
  );
}
