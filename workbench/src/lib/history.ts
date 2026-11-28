// Undo/redo snapshots for the workbench canvas. Snapshots are arrays of
// immutable node/edge objects, so a snapshot is O(1) in memory and no
// serialization runs on the interaction path. A caller records ONE snapshot
// before a user-visible action (drag start, resize start, delete, connect,
// layout, text commit) and mutates afterwards.

import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export interface Snapshot {
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
}

export const HISTORY_LIMIT = 50;

export interface HistoryState {
  undoStack: Snapshot[];
  redoStack: Snapshot[];
}

export function emptyHistory(): HistoryState {
  return { undoStack: [], redoStack: [] };
}

function copy(snapshot: Snapshot): Snapshot {
  return { nodes: snapshot.nodes, edges: snapshot.edges };
}

/** Record the state before an action; the redo path is discarded. */
export function recordHistory(history: HistoryState, current: Snapshot, limit = HISTORY_LIMIT): HistoryState {
  const undoStack = [...history.undoStack, copy(current)];
  if (undoStack.length > limit) undoStack.splice(0, undoStack.length - limit);
  return { undoStack, redoStack: [] };
}

/** Return the snapshot to restore, and the stacks after the undo. */
export function undoHistory(history: HistoryState, current: Snapshot, limit = HISTORY_LIMIT): {
  history: HistoryState;
  restore: Snapshot | null;
} {
  if (history.undoStack.length === 0) return { history, restore: null };
  const undoStack = history.undoStack.slice(0, -1);
  const restore = history.undoStack[history.undoStack.length - 1];
  const redoStack = [...history.redoStack, copy(current)];
  if (redoStack.length > limit) redoStack.splice(0, redoStack.length - limit);
  return { history: { undoStack, redoStack }, restore };
}

/** Return the snapshot to restore, and the stacks after the redo. */
export function redoHistory(history: HistoryState, current: Snapshot, limit = HISTORY_LIMIT): {
  history: HistoryState;
  restore: Snapshot | null;
} {
  if (history.redoStack.length === 0) return { history, restore: null };
  const redoStack = history.redoStack.slice(0, -1);
  const restore = history.redoStack[history.redoStack.length - 1];
  const undoStack = [...history.undoStack, copy(current)];
  if (undoStack.length > limit) undoStack.splice(0, undoStack.length - limit);
  return { history: { undoStack, redoStack }, restore };
}

export function canUndo(history: HistoryState): boolean {
  return history.undoStack.length > 0;
}

export function canRedo(history: HistoryState): boolean {
  return history.redoStack.length > 0;
}
