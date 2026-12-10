import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  searchWorkspaceFiles,
  type WorkspaceTreeEntry,
} from '../lib/host-bridge.ts';
import {
  replaceImportedCopySource,
  resolveSourceTargetDescriptor,
} from '../lib/materials/source-loader.ts';
import { formatByteSize } from '../lib/materials/workspace-match.ts';
import {
  probeWorkspaceReferencePaths,
  relocateWorkspaceReferencePath,
} from '../lib/materials/workspace-reference.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import { getWorkspaceDialogCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';

export interface WorkspacePathRelocatePickerProps {
  node: WorkbenchNode;
  workspaceId?: string | null;
  projectId?: string | null;
  readOnly?: boolean;
  compact?: boolean;
  onSuccess?: (nextPath: string) => void;
  onCancel?: () => void;
}

/**
 * Reusable workspace file relocate picker backed by session-independent `searchWorkspaceFiles`
 * + `statWorkspacePaths` existence/fingerprint validation, with optional re-import replacement
 * for imported copies.
 */
export function WorkspacePathRelocatePicker({
  node,
  workspaceId,
  projectId,
  readOnly = false,
  compact = false,
  onSuccess,
  onCancel,
}: WorkspacePathRelocatePickerProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getWorkspaceDialogCopy(locale).relocate;
  const notify = useWorkbench((state) => state.notify);
  const openWorkspaceInitPrompt = useWorkbench((state) => state.openWorkspaceInitPrompt);
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const storeNodeArchived = useWorkbench((state) => Boolean(state.nodes.find((item) => item.id === node.id)?.data.archived));
  const effectiveReadOnly = Boolean(readOnly || storeBlocked || node.data.archived || storeNodeArchived);
  const desc = resolveSourceTargetDescriptor({ node, workspaceId });
  const initialQuery = node.data.workspacePath ?? desc.name ?? '';

  const [pathDraft, setPathDraft] = useState(initialQuery);
  const [searchResults, setSearchResults] = useState<WorkspaceTreeEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputId = useId();
  const listId = useId();
  const composingRef = useRef(false);

  useEffect(() => {
    setPathDraft(node.data.workspacePath ?? desc.name ?? '');
    setError(null);
    setActiveIndex(0);
  }, [node.id, node.data.workspacePath, desc.name]);

  // Search bound workspace files via session-independent host route.
  useEffect(() => {
    if (!workspaceId) {
      setSearchResults([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    const trimmed = pathDraft.trim();
    const timer = setTimeout(() => {
      setSearching(true);
      void searchWorkspaceFiles(workspaceId, trimmed, {
        limit: 25,
        kind: desc.isFolder ? 'directory' : 'all',
      }).then((res) => {
        if (cancelled) return;
        setSearching(false);
        if (res.ok) {
          setSearchResults(res.items);
          setActiveIndex(0);
        } else {
          setSearchResults([]);
        }
      }).catch(() => {
        if (!cancelled) {
          setSearching(false);
          setSearchResults([]);
        }
      });
    }, trimmed ? 120 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [workspaceId, pathDraft, desc.isFolder]);

  const commitPath = useCallback(async (targetPath: string) => {
    const live = useWorkbench.getState();
    const liveArchived = Boolean(live.nodes.find((item) => item.id === node.id)?.data.archived);
    if (effectiveReadOnly || live.readOnly || live.presentation || live.switchingProject || liveArchived || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await relocateWorkspaceReferencePath(node.id, targetPath, workspaceId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      notify('success', copy.notifyRelocated(result.workspacePath));
      onSuccess?.(result.workspacePath);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }, [effectiveReadOnly, saving, node.id, workspaceId, notify, onSuccess, copy]);

  const handleRecheckOriginal = useCallback(async () => {
    const live = useWorkbench.getState();
    const liveArchived = Boolean(live.nodes.find((item) => item.id === node.id)?.data.archived);
    if (effectiveReadOnly || live.readOnly || live.presentation || live.switchingProject || liveArchived
      || !projectId || !workspaceId || !node.data.workspacePath || checking) return;
    setChecking(true);
    setError(null);
    try {
      const res = await probeWorkspaceReferencePaths(projectId, workspaceId, {
        targetNodeIds: [node.id],
        includeHash: true,
      });
      if (res.ok && res.restoredNodeIds.includes(node.id)) {
        notify('success', copy.notifyRestored(node.data.workspacePath));
        onSuccess?.(node.data.workspacePath);
      } else if (res.ok && res.missingNodeIds.includes(node.id)) {
        setError(copy.errorStillMissing(node.data.workspacePath));
      } else {
        setError(copy.errorVerifyFailed);
      }
    } finally {
      setChecking(false);
    }
  }, [effectiveReadOnly, projectId, workspaceId, node.id, node.data.workspacePath, checking, notify, onSuccess, copy]);

  const handleReplaceFile = async (file: File) => {
    const live = useWorkbench.getState();
    const liveArchived = Boolean(live.nodes.find((item) => item.id === node.id)?.data.archived);
    if (!projectId || effectiveReadOnly || live.readOnly || live.presentation || live.switchingProject || liveArchived || replacing) return;
    setReplacing(true);
    setError(null);
    try {
      const res = await replaceImportedCopySource(projectId, node.id, file, { workspaceId });
      notify('success', copy.notifyReplaced(res.name));
      onSuccess?.(res.workspacePath ?? res.name);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setReplacing(false);
    }
  };

  const canReplaceImportedCopy = !effectiveReadOnly && !desc.isFolder && Boolean(projectId) && desc.sourceOrigin !== 'workspace-ref';
  const safeActiveIndex = searchResults.length > 0 ? Math.max(0, Math.min(activeIndex, searchResults.length - 1)) : -1;

  return (
    <div
      className={`wb-relocate-picker${compact ? ' is-compact' : ''}`}
      data-relocate-picker={node.id}
    >
      {node.data.workspacePath ? (
        <div className="wb-relocate-current">
          <span>{copy.currentPathLabel}</span>
          <code>@{node.data.workspacePath}</code>
          {workspaceId && projectId ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={effectiveReadOnly || checking || saving}
              data-relocate-recheck=""
              onClick={() => void handleRecheckOriginal()}
            >
              {checking ? copy.checkingBtn : copy.recheckBtn}
            </button>
          ) : null}
        </div>
      ) : null}

      {!workspaceId ? (
        <div className="wb-relocate-unbound" role="status">
          <p>{copy.unboundHint}</p>
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-relocate-bind-workspace=""
            disabled={effectiveReadOnly}
            onClick={() => {
              if (effectiveReadOnly) return;
              onCancel?.();
              openWorkspaceInitPrompt({
                mode: 'bind',
                command: 'relocate-source',
                reason: copy.bindReason,
              });
            }}
          >
            {copy.bindWorkspaceBtn}
          </button>
        </div>
      ) : (
        <>
          <div className="wb-relocate-field">
            <label htmlFor={inputId} className="wb-reader-relocate-label">
              {copy.searchLabel}
            </label>
            <input
              id={inputId}
              type="text"
              autoFocus
              value={pathDraft}
              disabled={effectiveReadOnly || saving}
              placeholder={desc.isFolder ? copy.placeholderFolder : copy.placeholderFile}
              data-relocate-input=""
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={searchResults.length > 0}
              aria-controls={searchResults.length > 0 ? listId : undefined}
              aria-activedescendant={safeActiveIndex >= 0 ? `${listId}-opt-${safeActiveIndex}` : undefined}
              onChange={(event) => {
                setPathDraft(event.currentTarget.value);
                if (error) setError(null);
              }}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onKeyDown={(event) => {
                event.stopPropagation();
                const isIme = event.nativeEvent.isComposing || composingRef.current || event.nativeEvent.keyCode === 229;
                if (isIme) return;
                if (event.key === 'ArrowDown' && searchResults.length > 0) {
                  event.preventDefault();
                  setActiveIndex((cur) => (cur + 1) % searchResults.length);
                  return;
                }
                if (event.key === 'ArrowUp' && searchResults.length > 0) {
                  event.preventDefault();
                  setActiveIndex((cur) => (cur - 1 + searchResults.length) % searchResults.length);
                  return;
                }
                if (event.key === 'Enter') {
                  event.preventDefault();
                  const selected = safeActiveIndex >= 0 ? searchResults[safeActiveIndex] : undefined;
                  const exactMatch = searchResults.some((item) => item.path === pathDraft.trim());
                  void commitPath(!exactMatch && selected ? selected.path : pathDraft);
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  onCancel?.();
                }
              }}
            />
          </div>

          <div className="wb-relocate-results-wrap">
            {searching ? (
              <div className="wb-relocate-hint">{copy.searchingHint}</div>
            ) : searchResults.length > 0 ? (
              <div
                id={listId}
                className="wb-relocate-list"
                role="listbox"
                aria-label={copy.resultsAriaLabel}
                data-relocate-results=""
              >
                {searchResults.map((item, idx) => (
                  <button
                    key={`${item.kind}:${item.path}`}
                    id={`${listId}-opt-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={safeActiveIndex === idx}
                    className={`wb-relocate-option${safeActiveIndex === idx ? ' is-active' : ''}`}
                    data-relocate-option={item.path}
                    disabled={effectiveReadOnly || saving}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      if (effectiveReadOnly) return;
                      setPathDraft(item.path);
                      void commitPath(item.path);
                    }}
                  >
                    <span className="wb-relocate-option-kind">{item.kind === 'directory' ? copy.kindDirectory : copy.kindFile}</span>
                    <code className="wb-relocate-option-path">{item.path}</code>
                    {item.kind === 'file' ? (
                      <span className="wb-relocate-option-size wb-tabular">{formatByteSize(item.size)}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : (
              <div className="wb-relocate-hint">{copy.noMatchesHint}</div>
            )}
          </div>

          <div className="wb-reader-relocate-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={effectiveReadOnly || saving || !pathDraft.trim()}
              data-relocate-confirm=""
              onClick={() => void commitPath(pathDraft)}
            >
              {saving ? copy.savingBtn : copy.confirmBtn}
            </button>
            {canReplaceImportedCopy ? (
              <label className="wb-toolbar-btn wb-reader-file-label" data-relocate-replace-file="">
                {replacing ? copy.replacingBtn : copy.replaceFileBtn}
                <input
                  type="file"
                  disabled={effectiveReadOnly || replacing || saving}
                  className="wb-sr-file-input"
                  aria-label={copy.replaceFileBtn}
                  onChange={(event) => {
                    const nextFile = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (nextFile) void handleReplaceFile(nextFile);
                  }}
                />
              </label>
            ) : null}
            {onCancel ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-relocate-cancel=""
                onClick={onCancel}
              >
                {copy.cancelBtn}
              </button>
            ) : null}
          </div>
        </>
      )}

      {error ? (
        <p role="alert" className="wb-retrieve-error" data-relocate-error="">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface WorkspacePathRelocateDialogProps {
  root?: ShadowRoot | Document | null;
  workspaceId?: string | null;
}

/**
 * Native modal `<dialog>` for relocating a missing/unmatched Reference Source card
 * from anywhere on the canvas (card pill or pre-submit gate banner).
 */
export function WorkspacePathRelocateDialog({
  root,
  workspaceId,
}: WorkspacePathRelocateDialogProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getWorkspaceDialogCopy(locale).relocate;
  const relocateNodeId = useWorkbench((state) => state.relocateSourceNodeId);
  const closeSourceRelocateDialog = useWorkbench((state) => state.closeSourceRelocateDialog);
  const readOnly = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const projectId = useWorkbench((state) => (
    state.source === 'project' && !state.readOnly && !state.presentation && !state.switchingProject
      ? state.projectId
      : null
  ));
  const node = useWorkbench((state) => (
    state.relocateSourceNodeId
      ? state.nodes.find((item) => item.id === state.relocateSourceNodeId && !item.data.archived && item.data.kind === 'file')
      : undefined
  ));

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const open = Boolean(relocateNodeId && node);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    return () => {
      if (dialog.open) {
        dialog.returnValue = '';
        dialog.close();
      }
    };
  }, [open, root]);

  if (!open || !node) return null;

  const isPointerOutsideDialog = (event: React.PointerEvent<HTMLDialogElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left
      || event.clientX > rect.right
      || event.clientY < rect.top
      || event.clientY > rect.bottom;
  };

  const dialogNode = (
    <dialog
      ref={dialogRef}
      open={!root}
      className="wb-root wb-relocate-dialog nodrag nopan nowheel"
      aria-labelledby={titleId}
      data-workspace-relocate-dialog={node.id}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        closeSourceRelocateDialog();
      }}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        closeSourceRelocateDialog();
      }}
      onPointerDown={(event) => {
        pressedOutsideRef.current = isPointerOutsideDialog(event);
      }}
      onPointerUp={(event) => {
        if (pressedOutsideRef.current && isPointerOutsideDialog(event)) {
          closeSourceRelocateDialog();
        }
        pressedOutsideRef.current = false;
      }}
    >
      <div className="wb-relocate-dialog-inner" onClick={(event) => event.stopPropagation()}>
        <header className="wb-relocate-dialog-head">
          <h1 id={titleId} className="wb-relocate-dialog-title">
            {copy.dialogTitle}
          </h1>
          <button
            type="button"
            className="wb-toolbar-btn"
            aria-label={copy.dialogCloseAria}
            onClick={closeSourceRelocateDialog}
          >
            {copy.dialogCloseBtn}
          </button>
        </header>
        <p className="wb-relocate-dialog-desc">
          {copy.dialogDescBefore}<code>@path</code>{copy.dialogDescAfter}
        </p>
        <WorkspacePathRelocatePicker
          node={node}
          workspaceId={workspaceId}
          projectId={projectId}
          readOnly={readOnly}
          onSuccess={closeSourceRelocateDialog}
          onCancel={closeSourceRelocateDialog}
        />
      </div>
    </dialog>
  );

  if (!root) return dialogNode;
  const portalTarget = root instanceof Document ? root.body : root;
  return createPortal(dialogNode, portalTarget);
}
