import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { nodeDisplayTitle, type WorkbenchNode } from '../lib/model.ts';
import { useWorkbench } from '../store.ts';
import { isImeComposing } from '../lib/a11y.ts';
import { getCanvasCopy, localizeStepKind } from '../lib/canvas-i18n.ts';
import { KIND_LABEL } from './node-meta.ts';
import { isClickOutsideDialog } from './CardFullscreenModal.tsx';

export interface CanvasQuickSearchProps {
  open: boolean;
  root: ShadowRoot | Document | null;
  onClose: () => void;
  onNewNode: () => void;
  onNewNote?: () => void;
  onNewFrame?: () => void;
  onImport: () => void;
}

export interface CanvasQuickSearchNodeItem {
  id: string;
  label: string;
  meta: string;
  haystack: string;
  run: () => void;
}

export function buildCanvasQuickSearchNodeItems(
  nodes: readonly WorkbenchNode[],
  onSelectNode: (nodeId: string) => void,
  locale: 'zh' | 'en' = 'zh',
): CanvasQuickSearchNodeItem[] {
  return nodes
    .filter(node => !node.data.archived && node.data.sessionCopyRemoved !== true)
    .map(node => {
      const semanticTitle = nodeDisplayTitle(node.data);
      const fallbackRaw = node.data.question || node.data.summary || node.data.response || node.id;
      const label = (semanticTitle ?? fallbackRaw).split('\n')[0].slice(0, 72);
      const kind = locale === 'en'
        ? localizeStepKind(node.data.kind, 'en')
        : (KIND_LABEL[node.data.kind] ?? node.data.kind);
      const haystack = `${label} ${node.data.question} ${node.data.response} ${node.data.summary} ${node.id}`.toLowerCase();
      return {
        id: `node:${node.id}`,
        label,
        meta: kind,
        haystack,
        run: () => onSelectNode(node.id),
      };
    });
}

export function buildCanvasQuickSearchCommands({
  readOnly,
  locale = 'zh',
  onClose,
  onNewNode,
  onNewNote,
  onNewFrame,
  onImport,
  autoLayoutGraph,
  requestFit,
}: {
  readOnly: boolean;
  locale?: 'zh' | 'en';
  onClose: () => void;
  onNewNode: () => void;
  onNewNote?: () => void;
  onNewFrame?: () => void;
  onImport: () => void;
  autoLayoutGraph: () => void;
  requestFit: () => void;
}) {
  const copy = getCanvasCopy(locale).quickSearch;
  return [
    ...(!readOnly ? [
      { id: 'cmd:new', label: copy.cmdNewNode, meta: copy.metaCommand, run: () => { onClose(); onNewNode(); } },
      { id: 'cmd:note', label: copy.cmdNewNote, meta: copy.metaCommand, run: () => { onClose(); onNewNote?.(); } },
      { id: 'cmd:frame', label: copy.cmdNewFrame, meta: copy.metaCommand, run: () => { onClose(); onNewFrame?.(); } },
      { id: 'cmd:import', label: copy.cmdAddSources, meta: copy.metaCommand, run: () => { onClose(); onImport(); } },
      { id: 'cmd:layout', label: copy.cmdAutoLayout, meta: copy.metaCommand, run: () => { onClose(); autoLayoutGraph(); } },
    ] : []),
    { id: 'cmd:fit', label: copy.cmdFitView, meta: copy.metaShortcutF, run: () => { onClose(); requestFit(); } },
  ];
}

export function CanvasQuickSearch({
  open,
  root,
  onClose,
  onNewNode,
  onNewNote,
  onNewFrame,
  onImport,
}: CanvasQuickSearchProps) {
  const theme = useWorkbench(state => state.theme);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale).quickSearch;
  const nodes = useWorkbench(state => state.nodes);
  const readOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const focusNode = useWorkbench(state => state.focusNode);
  const autoLayoutGraph = useWorkbench(state => state.autoLayoutGraph);
  const requestFit = useWorkbench(state => state.requestFit);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closingProgrammaticallyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    closingProgrammaticallyRef.current = false;
    setQuery('');
    setActiveIndex(0);
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      if (dialog.open) {
        closingProgrammaticallyRef.current = true;
        dialog.close();
      }
    };
  }, [open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const commands = buildCanvasQuickSearchCommands({
      readOnly,
      locale,
      onClose,
      onNewNode,
      onNewNote,
      onNewFrame,
      onImport,
      autoLayoutGraph,
      requestFit,
    });
    const nodeItems = buildCanvasQuickSearchNodeItems(nodes, (nodeId) => {
      onClose();
      focusNode(nodeId);
    }, locale);
    const matchedNodes = q
      ? nodeItems.filter(item => item.haystack.includes(q))
      : nodeItems.slice(0, 12);
    const matchedCommands = q
      ? commands.filter(item => `${item.label} ${item.meta}`.toLowerCase().includes(q))
      : commands;
    return [...matchedNodes, ...matchedCommands];
  }, [query, nodes, readOnly, locale, onClose, onNewNode, onNewNote, onNewFrame, onImport, autoLayoutGraph, requestFit, focusNode]);

  if (!open || !root) return null;
  const target = root instanceof Document ? root.body : root;

  return createPortal(
    <dialog
      ref={dialogRef}
      className="wb-root wb-quick-search-dialog nodrag nopan nowheel"
      data-canvas-quick-search=""
      data-theme={theme}
      aria-label={copy.dialogAria}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClose={() => {
        if (closingProgrammaticallyRef.current) {
          closingProgrammaticallyRef.current = false;
          return;
        }
        if (open) onClose();
      }}
      onClick={event => {
        if (event.target === event.currentTarget && isClickOutsideDialog(event, event.currentTarget.getBoundingClientRect())) {
          onClose();
        }
      }}
      onKeyDown={event => {
        event.stopPropagation();
        if (isImeComposing(event)) return;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setActiveIndex(idx => (items.length ? (idx + 1) % items.length : 0));
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          setActiveIndex(idx => (items.length ? (idx - 1 + items.length) % items.length : 0));
        } else if (event.key === 'Enter' && items.length > 0) {
          event.preventDefault();
          items[Math.min(activeIndex, items.length - 1)]?.run();
        }
      }}
    >
      <div className="wb-quick-search-input-wrap">
        <input
          ref={inputRef}
          type="search"
          className="wb-quick-search-input"
          data-canvas-quick-search-input=""
          placeholder={copy.placeholder}
          value={query}
          onChange={event => { setQuery(event.target.value); setActiveIndex(0); }}
        />
        <button type="button" className="wb-toolbar-btn" onClick={onClose}>{copy.close}</button>
      </div>
      <div className="wb-quick-search-list" role="listbox" aria-label={copy.listAria}>
        {items.length === 0 ? (
          <div className="wb-quick-search-item"><span>{copy.empty}</span></div>
        ) : items.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            className={`wb-quick-search-item${idx === activeIndex ? ' is-active' : ''}`}
            onClick={item.run}
          >
            <span>{item.label}</span>
            <span className="wb-quick-search-meta">{item.meta}</span>
          </button>
        ))}
      </div>
    </dialog>,
    target,
  );
}
