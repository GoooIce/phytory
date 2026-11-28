import { sha256 } from '@noble/hashes/sha2.js';

/** The navigation authenticates first; subsequent URLs contain no userinfo. */
export function cleanInvitationUrl(href: string): string {
  const url = new URL(href);
  url.username = '';
  url.password = '';
  return url.href;
}

/** RFC 4122 UUIDs use the browser CSPRNG even on ordinary LAN HTTP. */
export function installUuidFallback(provider: Crypto = globalThis.crypto): void {
  if (typeof provider.randomUUID === 'function') return;
  Object.defineProperty(provider, 'randomUUID', { configurable: true, writable: true, value: () => {
    const bytes = provider.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 15) | 64;
    bytes[8] = (bytes[8]! & 63) | 128;
    const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } });
}

/** The same UTF-8 SHA-256 bytes with or without secure-context WebCrypto. */
export async function contentSha256(text: string, provider = globalThis.crypto): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = provider?.subtle ? new Uint8Array(await provider.subtle.digest('SHA-256', bytes)) : sha256(bytes);
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const field = document.createElement('textarea');
  field.value = text; field.readOnly = true;
  field.style.cssText = 'position:fixed;left:-9999px;top:0';
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('复制失败；请手动复制。');
  } finally { field.remove(); (active as HTMLElement | null)?.focus?.({ preventScroll: true }); }
}
