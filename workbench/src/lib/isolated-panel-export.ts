export interface IsolatedPanelImageExportResult {
  ok: boolean;
  filename: string;
  error?: string;
}

export interface IsolatedPanelExportImageResultMessage {
  type: 'phytory:export-image-result';
  panelId: string;
  ok: boolean;
  filename: string;
  error?: string;
  readOnly: true;
}

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const BASE64_BODY_RE = /^[A-Za-z0-9+/=]+$/;

export function decodePngDataUrlToBytes(dataUrl: string): Uint8Array | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return null;
  }
  const base64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
  if (base64.length < 16 || !BASE64_BODY_RE.test(base64)) {
    return null;
  }
  try {
    if (typeof atob === 'function') {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    if (typeof Buffer === 'function') {
      return new Uint8Array(Buffer.from(base64, 'base64'));
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Host-mediated safe PNG download for sandboxed isolated panels (`sandbox="allow-scripts"`).
 * Decodes validated base64 PNG data into a Blob, triggers a host anchor download, and revokes the URL.
 */
export function exportIsolatedPanelPngDataUrl(
  filename: string,
  dataUrl: string,
): IsolatedPanelImageExportResult {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { ok: false, filename, error: 'Browser download API is unavailable' };
  }
  const bytes = decodePngDataUrlToBytes(dataUrl);
  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, filename, error: 'Invalid PNG base64 data URL' };
  }
  let objectUrl: string | null = null;
  let anchor: HTMLAnchorElement | null = null;
  try {
    const blob = new Blob([bytes as BlobPart], { type: 'image/png' });
    objectUrl = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    const hostContainer = document.body ?? document.documentElement;
    hostContainer?.appendChild?.(anchor);
    anchor.click();
    return { ok: true, filename };
  } catch (caught) {
    return {
      ok: false,
      filename,
      error: caught instanceof Error ? caught.message : String(caught),
    };
  } finally {
    anchor?.remove?.();
    if (objectUrl && typeof URL.revokeObjectURL === 'function') {
      const toRevoke = objectUrl;
      if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
        window.setTimeout(() => URL.revokeObjectURL(toRevoke), 1000);
      } else {
        URL.revokeObjectURL(toRevoke);
      }
    }
  }
}

export function buildIsolatedPanelExportImageResultMessage(
  panelId: string,
  result: IsolatedPanelImageExportResult,
): IsolatedPanelExportImageResultMessage {
  return {
    type: 'phytory:export-image-result',
    panelId,
    ok: result.ok,
    filename: result.filename,
    ...(result.error ? { error: result.error } : {}),
    readOnly: true,
  };
}
