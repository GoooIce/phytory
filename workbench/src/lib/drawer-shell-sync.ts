import { getCanvasCopy, localizeStepKind } from './canvas-i18n.ts';
import { getWorkItemCardCopy } from './canvas-specialty-i18n.ts';
import { savedCanvasView } from './canvas-composed-view.ts';
import { readAnswerChartExcerpt } from './figures/chart-node-projection.ts';
import { nodeDisplayTitle, type WorkbenchNode } from './model.ts';
import { readSourceExcerptProvenance } from './research-excerpt.ts';
import type { WorkbenchLocale } from './settings.ts';
import { resolveThoughtNodeSemanticTitle } from './title-actions.ts';

export const OPEN_CARD_FULLSCREEN_EVENT = 'wb-open-card-fullscreen';

export interface OpenCardFullscreenDetail {
  nodeId: string;
  returnFocusEl?: HTMLElement | null;
}

export type DrawerNodeKindTone = 'thought' | 'work' | 'composed' | 'note' | 'link' | 'frame' | 'other';

export interface DrawerNodeIdentity {
  kindLabel: string;
  title: string;
  kindTone: DrawerNodeKindTone;
}

/**
 * Resolve the inspected node's type badge label and primary title for `CanvasRightDrawer`.
 * Honors explicit display aliases / semantic titles before falling back to structured or body text.
 */
export function resolveDrawerNodeIdentity(
  node: WorkbenchNode,
  locale: WorkbenchLocale = 'zh',
): DrawerNodeIdentity {
  const copy = getCanvasCopy(locale);
  const data = node.data;
  const alias = nodeDisplayTitle(data);

  if (data.workItemProjection?.item) {
    const workCopy = getWorkItemCardCopy(locale);
    const item = data.workItemProjection.item;
    const kindLabel = workCopy.kindLabels[item.kind]
      ?? (locale === 'en' ? 'Work item' : '工作项');
    return {
      kindLabel,
      title: alias ?? (item.title.trim() || item.id),
      kindTone: 'work',
    };
  }

  if (data.canvasResearchView !== undefined) {
    const saved = savedCanvasView(data.canvasResearchView);
    return {
      kindLabel: copy.composed.defaultTitle,
      title: alias ?? (data.question.trim() || data.topic?.trim() || saved?.viewId?.trim() || copy.composed.defaultTitle),
      kindTone: 'composed',
    };
  }

  if (data.kind === 'note') {
    const isChart = readAnswerChartExcerpt(data.researchExcerpt) !== null;
    const isSourceExcerpt = !isChart && (
      readSourceExcerptProvenance(data.researchExcerpt) !== null
      || Boolean(data.researchExcerpt)
    );
    const kindLabel = isChart
      ? (locale === 'en' ? 'Chart excerpt' : '图表摘录')
      : isSourceExcerpt
        ? (locale === 'en' ? 'Excerpt' : '资料摘录')
        : localizeStepKind('note', locale);
    const firstLine = data.question
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '')
      ?.replace(/^#+\s*/, '') ?? '';
    return {
      kindLabel,
      title: alias ?? (firstLine || kindLabel),
      kindTone: 'note',
    };
  }

  if (data.kind === 'link') {
    const kindLabel = localizeStepKind('link', locale);
    return {
      kindLabel,
      title: alias ?? (data.linkTitle?.trim() || data.linkUrl?.trim() || copy.content.untitledLink),
      kindTone: 'link',
    };
  }

  if (data.kind === 'frame') {
    const kindLabel = localizeStepKind('frame', locale);
    return {
      kindLabel,
      title: alias ?? (data.question.trim() || kindLabel),
      kindTone: 'frame',
    };
  }

  if (data.kind === 'thought') {
    const kindLabel = localizeStepKind('thought', locale);
    const resolved = resolveThoughtNodeSemanticTitle(data, copy.drawer.title);
    return {
      kindLabel,
      title: resolved.title,
      kindTone: 'thought',
    };
  }

  const kindLabel = localizeStepKind(data.kind, locale);
  return {
    kindLabel,
    title: alias ?? (data.question.trim() || copy.drawer.title),
    kindTone: 'other',
  };
}

/**
 * Compute whether an open, unpinned right drawer should switch to the newly single-selected node.
 * Returns the next nodeId to inspect, or `null` to keep the current drawer state untouched.
 */
export function resolveDrawerSelectionFollowTarget(params: {
  drawerOpen: boolean;
  pinned: boolean;
  currentDrawerNodeId: string | null;
  selectedIds: readonly string[];
  selectedId: string | null;
  nodes: readonly WorkbenchNode[];
}): string | null {
  const { drawerOpen, pinned, currentDrawerNodeId, selectedIds, selectedId, nodes } = params;
  if (!drawerOpen || pinned) return null;
  if (selectedIds.length !== 1 || !selectedId) return null;
  if (selectedId === currentDrawerNodeId) return null;
  const candidate = nodes.find((node) => node.id === selectedId);
  if (!candidate || candidate.data.archived || candidate.data.kind === 'file') return null;
  return candidate.id;
}

/** Shared delivery-artifact path matcher used by drawer tabs and fullscreen eligibility. */
export function isDeliveryArtifactPath(path: string | undefined): boolean {
  return typeof path === 'string'
    && (path.startsWith('.phytory/artifacts/deliveries/') || path.includes('/deliveries/'));
}

/** Whether node data points to a pinned delivery artifact. */
export function isDeliveryArtifactNodeData(data: WorkbenchNode['data']): boolean {
  return data.phytoryPinnedArtifact?.category === 'deliveries'
    || isDeliveryArtifactPath(data.phytoryPinnedArtifactPath);
}

/**
 * Whether the node's canvas card component mounts a `CardFullscreenModal` that listens
 * to `wb-open-card-fullscreen` (Thought, non-file Content, and Composed View cards).
 */
export function nodeSupportsCardFullscreenModal(node: WorkbenchNode): boolean {
  const data = node.data;
  if (
    data.kind === 'file'
    || data.kind === 'frame'
    || data.kind === 'human'
    || data.kind === 'prompt'
  ) {
    return false;
  }
  if (data.workItemProjection !== undefined || data.workItemParseError !== undefined) {
    return false;
  }
  if (isDeliveryArtifactNodeData(data)) {
    return false;
  }
  if (data.questionDraft && (!data.dshTurnState || data.dshTurnState === 'draft')) {
    return false;
  }
  return true;
}

/** Dispatch the drawer -> card fullscreen bridge event for the target node. */
export function emitOpenCardFullscreen(
  nodeId: string,
  options?: { returnFocusEl?: HTMLElement | null; target?: EventTarget | null },
): void {
  const target = options?.target ?? (typeof window !== 'undefined' ? window : null);
  if (!target) return;
  const detail: OpenCardFullscreenDetail = {
    nodeId,
    ...(options?.returnFocusEl !== undefined ? { returnFocusEl: options.returnFocusEl } : {}),
  };
  target.dispatchEvent(new CustomEvent<OpenCardFullscreenDetail>(OPEN_CARD_FULLSCREEN_EVENT, { detail }));
}
