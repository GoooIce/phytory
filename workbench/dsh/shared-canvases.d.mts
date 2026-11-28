export const SHARED_CANVASES_PATH: '/api/workbench/canvases';
export const SHARED_CANVASES_WRITE_PATH: '/api/workbench/canvases/commit';
export function createSharedCanvasesHandler(options?: { file?: string; enabled?: boolean }): (request: Request) => Promise<Response>;
export function registerSharedCanvases(ctx: unknown, config?: { sharedCanvases?: boolean; sharedCanvasFile?: string }): void;
