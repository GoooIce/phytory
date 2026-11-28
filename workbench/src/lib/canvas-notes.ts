import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export interface NoteEditResult {
  nodes: WorkbenchNode[];
  changed: boolean;
  versionBumped: boolean;
  version: number;
}

/** True when any edge or question draft already references this note card. */
export function isNoteReferenced(noteId: string, nodes: WorkbenchNode[], edges: WorkbenchEdge[]): boolean {
  if (edges.some(edge => edge.source === noteId)) return true;
  return nodes.some(node => {
    const draft = node.data.questionDraft;
    if (!draft) return false;
    return draft.sourceNodeIds.includes(noteId)
      || draft.sourceSnapshots.some(source => source.nodeId === noteId);
  });
}

export function readNoteVersion(data: Record<string, unknown>): number {
  const value = data.noteVersion;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : 1;
}

/** Prototype Vne commit: edit note text in place; if already referenced, bump version & keep prior snapshot. */
export function commitNoteEdit(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
  noteId: string,
  nextText: string,
  now = new Date().toISOString(),
): NoteEditResult {
  const target = nodes.find(node => node.id === noteId);
  if (!target || target.data.kind !== 'note') {
    return { nodes, changed: false, versionBumped: false, version: 1 };
  }
  const previous = target.data.question;
  const currentVersion = readNoteVersion(target.data);
  if (previous === nextText) {
    return { nodes, changed: false, versionBumped: false, version: currentVersion };
  }
  const referenced = previous.trim().length > 0 && isNoteReferenced(noteId, nodes, edges);
  const nextVersion = referenced ? currentVersion + 1 : currentVersion;
  const prevHistory = Array.isArray(target.data.noteHistory) ? target.data.noteHistory : [];
  const nextHistory = referenced
    ? [...prevHistory, { version: currentVersion, text: previous, savedAt: now }]
    : prevHistory;
  const updated = nodes.map(node => node.id !== noteId ? node : {
    ...node,
    data: {
      ...node.data,
      question: nextText,
      modifiedAt: now,
      noteVersion: nextVersion,
      ...(nextHistory.length > 0 ? { noteHistory: nextHistory } : {}),
    },
  });
  return { nodes: updated, changed: true, versionBumped: referenced, version: nextVersion };
}
