/**
 * Pure layout geometry, keyboard resize step solver, and localStorage persistence
 * for the Session Mode Exploration Stage / Chat Pane splitter and normal-mode
 * chat pane collapse state (ADR-0037 #278).
 *
 * Guarantees Exploration Stage always remains noticeably wider than the right Chat Pane
 * across both wide desktop (1440×900) and narrow desktop (1024×768) viewports.
 */

export const SESSION_CHAT_WIDTH_STORAGE_KEY = 'thoughtdag.workbench.sessionChatWidth';
export const SESSION_CHAT_COLLAPSED_STORAGE_KEY = 'thoughtdag.workbench.sessionChatCollapsed';

export const DEFAULT_SESSION_CHAT_WIDTH = 380;
export const DEFAULT_NARROW_SESSION_CHAT_WIDTH = 340;
export const MIN_SESSION_CHAT_WIDTH = 280;
export const ABSOLUTE_MAX_SESSION_CHAT_WIDTH = 560;
export const SESSION_SPLITTER_WIDTH = 8;
export const MAX_CHAT_WIDTH_RATIO = 0.44;
export const KEYBOARD_RESIZE_STEP_PX = 24;
export const KEYBOARD_RESIZE_LARGE_STEP_PX = 64;

export interface SessionChatWidthBounds {
  readonly minChatWidth: number;
  readonly maxChatWidth: number;
  readonly defaultChatWidth: number;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function resolveDefaultStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch { /* ignore restricted storage access */ }
  return null;
}

export function computeSessionChatWidthBounds(
  containerWidth?: number | null,
): SessionChatWidthBounds {
  if (typeof containerWidth === 'number' && Number.isFinite(containerWidth) && containerWidth > 0) {
    const available = Math.max(0, containerWidth - SESSION_SPLITTER_WIDTH);
    const ratioCap = Math.floor(available * MAX_CHAT_WIDTH_RATIO);
    const maxChatWidth = Math.max(
      220,
      Math.min(ABSOLUTE_MAX_SESSION_CHAT_WIDTH, ratioCap),
    );
    const minChatWidth = Math.min(MIN_SESSION_CHAT_WIDTH, maxChatWidth);
    const baseDefault = containerWidth <= 1040
      ? DEFAULT_NARROW_SESSION_CHAT_WIDTH
      : DEFAULT_SESSION_CHAT_WIDTH;
    const defaultChatWidth = Math.max(minChatWidth, Math.min(baseDefault, maxChatWidth));
    return {
      minChatWidth,
      maxChatWidth,
      defaultChatWidth,
    };
  }
  return {
    minChatWidth: MIN_SESSION_CHAT_WIDTH,
    maxChatWidth: ABSOLUTE_MAX_SESSION_CHAT_WIDTH,
    defaultChatWidth: DEFAULT_SESSION_CHAT_WIDTH,
  };
}

export function clampSessionChatWidth(
  rawWidth: number,
  containerWidth?: number | null,
): number {
  const bounds = computeSessionChatWidthBounds(containerWidth);
  if (!Number.isFinite(rawWidth)) return bounds.defaultChatWidth;
  return Math.round(Math.max(bounds.minChatWidth, Math.min(rawWidth, bounds.maxChatWidth)));
}

export function resolveSessionSplitterKeyWidth(
  key: string,
  currentWidth: number,
  containerWidth?: number | null,
  options?: { shiftKey?: boolean },
): number | null {
  const bounds = computeSessionChatWidthBounds(containerWidth);
  const step = options?.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP_PX : KEYBOARD_RESIZE_STEP_PX;
  if (key === 'ArrowLeft') {
    return clampSessionChatWidth(currentWidth + step, containerWidth);
  }
  if (key === 'ArrowRight') {
    return clampSessionChatWidth(currentWidth - step, containerWidth);
  }
  if (key === 'Home') {
    return bounds.minChatWidth;
  }
  if (key === 'End') {
    return bounds.maxChatWidth;
  }
  if (key === 'Enter') {
    return bounds.defaultChatWidth;
  }
  return null;
}

export function readPersistedSessionChatWidth(storage?: StorageLike | null): number | null {
  const store = resolveDefaultStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(SESSION_CHAT_WIDTH_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.round(Math.max(200, Math.min(parsed, ABSOLUTE_MAX_SESSION_CHAT_WIDTH)));
  } catch {
    return null;
  }
}

export function writePersistedSessionChatWidth(width: number, storage?: StorageLike | null): void {
  if (!Number.isFinite(width) || width <= 0) return;
  const store = resolveDefaultStorage(storage);
  if (!store) return;
  try {
    store.setItem(SESSION_CHAT_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch { /* ignore quota/privacy errors */ }
}

export function readPersistedSessionChatCollapsed(storage?: StorageLike | null): boolean {
  const store = resolveDefaultStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(SESSION_CHAT_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writePersistedSessionChatCollapsed(
  collapsed: boolean,
  storage?: StorageLike | null,
): void {
  const store = resolveDefaultStorage(storage);
  if (!store) return;
  try {
    store.setItem(SESSION_CHAT_COLLAPSED_STORAGE_KEY, collapsed ? 'true' : 'false');
  } catch { /* ignore quota/privacy errors */ }
}
