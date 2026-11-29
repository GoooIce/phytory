import { useEffect, useRef } from 'react';
import { useStore as useReactFlowStore } from '@xyflow/react';
import { useWorkbench } from '../store.ts';
import { computeNextZoomTier, normalizeLegacyZoomTier, type ZoomTier } from './zoom.ts';

/** The current semantic zoom tier. Re-renders only when the tier changes. */
export function useZoomTier(): ZoomTier {
  const projectId = useWorkbench((state) => state.projectId);
  const source = useWorkbench((state) => state.source);
  const current = useRef<ZoomTier>(normalizeLegacyZoomTier(useWorkbench.getState().zoomTier));
  useEffect(() => {
    current.current = normalizeLegacyZoomTier(useWorkbench.getState().zoomTier);
  }, [projectId, source]);
  return useReactFlowStore((state) => {
    current.current = computeNextZoomTier(current.current, state.transform[2]);
    return current.current;
  });
}
