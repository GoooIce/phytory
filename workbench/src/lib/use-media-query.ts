import { useSyncExternalStore } from 'react';

const QUERIES = new Map<string, MediaQueryList>();

/** Tiny media-query hook for the mobile evidence reader and inspector dock. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      QUERIES.set(query, list);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => QUERIES.get(query)?.matches ?? window.matchMedia(query).matches,
    () => false,
  );
}
