import { parseUiSlice, serializeUiSlice, type WorkbenchViewport } from './ui-slice.ts';
import type { ZoomTier } from './zoom.ts';

export interface CanvasView {
  selectedId: string | null;
  selectedIds: string[];
  viewport: WorkbenchViewport;
  restoredViewport: boolean;
  zoomTier?: ZoomTier;
}

/** Local reading positions, scoped to project identity. No graph or host data. */
export class CanvasViewHistory {
  private readonly views = new Map<string, CanvasView>();
  private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>;
  constructor(storage?: Pick<Storage, 'getItem' | 'setItem'>) { this.storage = storage; }

  remember(projectId: string, view: CanvasView): void {
    const raw = serializeUiSlice({
      route: 'canvas',
      selectedId: view.selectedId,
      selectedIds: view.selectedIds,
      viewport: view.viewport,
      ...(view.zoomTier === undefined ? {} : { zoomTier: view.zoomTier }),
    });
    const { slice, restoredViewport } = parseUiSlice(raw);
    const saved: CanvasView = {
      selectedId: slice.selectedId,
      selectedIds: slice.selectedIds,
      viewport: slice.viewport,
      restoredViewport: view.restoredViewport && restoredViewport,
      ...(slice.zoomTier === undefined ? {} : { zoomTier: slice.zoomTier }),
    };
    this.views.set(projectId, saved);
    try {
      (this.storage ?? window.localStorage).setItem(this.key(projectId), JSON.stringify({ projectId, ...saved }));
    } catch { /* Page-local recovery still works when storage is unavailable. */ }
  }

  restore(projectId: string, nodes: ReadonlyArray<{ id: string }>): CanvasView | null {
    let view = this.views.get(projectId);
    if (!view) {
      try {
        const raw = (this.storage ?? window.localStorage).getItem(this.key(projectId));
        if (!raw || JSON.parse(raw).projectId !== projectId) return null;
        const parsed = parseUiSlice(raw);
        view = {
          selectedId: parsed.slice.selectedId,
          selectedIds: parsed.slice.selectedIds,
          viewport: parsed.slice.viewport,
          restoredViewport: parsed.restoredViewport && JSON.parse(raw).restoredViewport === true,
          ...(parsed.slice.zoomTier === undefined ? {} : { zoomTier: parsed.slice.zoomTier }),
        };
      } catch { return null; }
    }
    const selectedIds = view.selectedIds.filter(id => nodes.some(node => node.id === id));
    return {
      ...view,
      viewport: { ...view.viewport },
      selectedIds,
      selectedId: view.selectedId && selectedIds.includes(view.selectedId) ? view.selectedId : selectedIds[0] ?? null,
    };
  }

  private key(projectId: string): string { return `thoughtdag.workbench.view:${encodeURIComponent(projectId)}`; }
}
