import { useRef } from 'react';
import { useStore as useReactFlowStore } from '@xyflow/react';
import { pickZoomTier, type ZoomTier } from './zoom.ts';

/** The current semantic zoom tier. Re-renders only when the tier changes. */
export function useZoomTier(): ZoomTier {
  const current = useRef<ZoomTier>('work');
  return useReactFlowStore((state) => {
    current.current = pickZoomTier(state.transform[2], current.current);
    return current.current;
  });
}
