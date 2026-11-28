import type { CanvasComposerEntry } from '../canvas/canvas-draft-actions.tsx';

export interface SessionCopyVisit {
  projectId: string;
  sessionId: string;
  turn?: number;
  composer?: CanvasComposerEntry;
  draftId?: string;
  caret?: { start: number; end: number };
}
let visit: SessionCopyVisit | null = null;
let returning: SessionCopyVisit | null = null;
let cardReturn: { projectId: string; draftId: string; caret: { start: number; end: number } } | null = null;
export function beginSessionCopyVisit(value: SessionCopyVisit): void { visit = value; }
export function currentSessionCopyVisit(): SessionCopyVisit | null { return visit; }
export function returnFromSessionCopyVisit(): void { returning = visit; visit = null; }
export function takeSessionCopyReturn(): SessionCopyVisit | null { const value = returning; returning = null; return value; }
export function queueCardDraftReturn(value: NonNullable<typeof cardReturn>): void { cardReturn = value; }
export function takeCardDraftReturn(projectId: string, draftId: string): { start: number; end: number } | null {
  if (!cardReturn || cardReturn.projectId !== projectId || cardReturn.draftId !== draftId) return null;
  const caret = cardReturn.caret; cardReturn = null; return caret;
}
