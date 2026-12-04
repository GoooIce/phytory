// Browser navigation only. Canvas undo history remains in history.ts.
// This namespace contains reading pointers/filters, never evidence or auth.
import { normalizeWorkbenchRoute, parseReading, type WorkbenchReading, type WorkbenchRoute } from './ui-slice.ts';

const HISTORY_KEY = 'genieyumi.workbench.reading.v1';

export interface ReadingHistorySnapshot {
  route: WorkbenchRoute;
  reading: WorkbenchReading;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Safe projection shared by local restoration and browser navigation. */
export function readingHistorySnapshot(value: unknown): ReadingHistorySnapshot {
  const source = object(value);
  return {
    route: normalizeWorkbenchRoute(source?.route) ?? 'canvas',
    reading: parseReading(source?.reading),
  };
}

export function readReadingHistory(value: unknown): ReadingHistorySnapshot | null {
  const entry = object(object(value)?.[HISTORY_KEY]);
  return normalizeWorkbenchRoute(entry?.route) !== null ? readingHistorySnapshot(entry) : null;
}

/** Resolve a document entry independently of subsequent popstate navigation. */
export function initialReadingHistory(hostState: unknown, saved: unknown, navigationType: string): ReadingHistorySnapshot {
  if (navigationType === 'reload' || navigationType === 'back_forward') {
    const entry = readReadingHistory(hostState);
    if (entry !== null) return entry;
  }
  return { ...readingHistorySnapshot(saved), route: 'canvas' };
}

/** Leave non-object host states untouched: there is no safe namespace to add. */
export function withReadingHistory(
  hostState: unknown,
  snapshot: ReadingHistorySnapshot,
): Record<string, unknown> | null {
  if (hostState !== null && hostState !== undefined && object(hostState) === null) return null;
  return { ...object(hostState), [HISTORY_KEY]: readingHistorySnapshot(snapshot) };
}

export interface ReadingHistoryPort {
  readonly state: unknown;
  pushState: (state: unknown, unused: string) => void;
  replaceState: (state: unknown, unused: string) => void;
}

function activeReading(snapshot: ReadingHistorySnapshot) {
  return snapshot.route === 'session' ? snapshot.reading.session : undefined;
}

/** Route/object/filter changes are steps; view initialization replaces the
 * existing step. No URL is supplied, so the dsh auth query/hash stay untouched. */
export function syncReadingHistory(
  history: ReadingHistoryPort,
  previous: ReadingHistorySnapshot | null,
  next: ReadingHistorySnapshot,
): void {
  if (previous !== null && JSON.stringify(previous) === JSON.stringify(next)) return;
  const state = withReadingHistory(history.state, next);
  if (state === null) return;
  const push = previous !== null && (previous.route !== next.route
    || activeReading(previous) !== undefined
      && JSON.stringify(activeReading(previous)) !== JSON.stringify(activeReading(next)));
  if (push) history.pushState(state, '');
  else history.replaceState(state, '');
}

/** Store patch for a recognized browser entry. Transient requests must not
 * replay over a restored object; readingRestore also refreshes mounted readers. */
export function restoreReadingHistory(hostState: unknown, restoreCounter: number) {
  const snapshot = readReadingHistory(hostState);
  if (snapshot === null) return null;
  return {
    ...snapshot,
    readingRestore: restoreCounter + 1,
    focusRequest: null,
    menu: null,
  };
}
