// Small, read-only timing surface for the performance acceptance suite. It
// records only timestamps in the page; it is not persisted and not sent to the
// host.

export interface WorkbenchPerf {
  loadStart?: number;
  mountStart?: number;
  mounted?: number;
  cameraReady?: number;
}

declare global {
  interface Window {
    __workbenchPerf?: WorkbenchPerf;
  }
}

export function workbenchPerf(): WorkbenchPerf {
  if (window.__workbenchPerf === undefined) window.__workbenchPerf = {};
  return window.__workbenchPerf;
}
