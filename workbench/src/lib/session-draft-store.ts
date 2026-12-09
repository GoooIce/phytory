/**
 * Lightweight in-memory store for Session Mode composer draft text.
 *
 * Scoped per `(workspaceId, sessionId)` so unsent drafts survive Presentation Mode
 * toggles and Canvas ⇄ Session transitions without relying on test-only `initialDraft`
 * props or persisting transient input to localStorage.
 */
import { useSyncExternalStore } from 'react';

const draftsByScope = new Map<string, string>();
const listeners = new Set<() => void>();

export function sessionDraftScopeKey(
  workspaceId: string | null | undefined,
  sessionId?: string | null,
): string {
  const ws = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : '__unbound__';
  const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : '__new__';
  return `${ws}::${sid}`;
}

function emitDraftChange(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* subscriber owns errors */
    }
  }
}

export function getSessionComposerDraft(
  workspaceId: string | null | undefined,
  sessionId?: string | null,
): string {
  return draftsByScope.get(sessionDraftScopeKey(workspaceId, sessionId)) ?? '';
}

export function setSessionComposerDraft(
  workspaceId: string | null | undefined,
  sessionId: string | null | undefined,
  nextValue: string,
): void {
  const key = sessionDraftScopeKey(workspaceId, sessionId);
  const normalized = typeof nextValue === 'string' ? nextValue : '';
  const prev = draftsByScope.get(key) ?? '';
  if (prev === normalized) return;
  if (normalized === '') draftsByScope.delete(key);
  else draftsByScope.set(key, normalized);
  emitDraftChange();
}

export function clearSessionComposerDraft(
  workspaceId: string | null | undefined,
  sessionId?: string | null,
): void {
  setSessionComposerDraft(workspaceId, sessionId, '');
}

export function resetSessionComposerDrafts(): void {
  if (draftsByScope.size === 0) return;
  draftsByScope.clear();
  emitDraftChange();
}

export function subscribeSessionComposerDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSessionComposerDraft(
  workspaceId: string | null | undefined,
  sessionId?: string | null,
): string {
  return useSyncExternalStore(
    subscribeSessionComposerDrafts,
    () => getSessionComposerDraft(workspaceId, sessionId),
    () => getSessionComposerDraft(workspaceId, sessionId),
  );
}
