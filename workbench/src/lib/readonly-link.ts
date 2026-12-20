// Read-only share links: the graph travels in the URL hash, never through a
// server. The workbench decodes it at boot and disables every write path.

import { decodeGraph, type WorkbenchEdge, type WorkbenchNode } from './model.ts';

const PREFIX = '#td-view=';
const MAX_LINK_CHARS = 160_000;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): string {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Current-origin read-only link; the host must be reachable for the link to open. */
export function buildReadOnlyLink(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
  locale: 'zh' | 'en' = 'zh',
): string {
  const link = `${location.origin}${location.pathname}${encodeReadOnlyHash(nodes, edges)}`;
  if (link.length > MAX_LINK_CHARS) {
    throw new Error(
      locale === 'en'
        ? `Read-only link is too long (${link.length} chars); export JSON/HTML backup instead.`
        : `只读链接过长（${link.length} 字符）；请改用 JSON/HTML 备份。`,
    );
  }
  return link;
}

export function encodeReadOnlyHash(nodes: WorkbenchNode[], edges: WorkbenchEdge[]): string {
  return `${PREFIX}${toBase64Url(JSON.stringify({ version: 1, state: { nodes, edges } }))}`;
}

export function readOnlyGraphFromHash(hash: string): { nodes: WorkbenchNode[]; edges: WorkbenchEdge[] } | null {
  if (!hash.startsWith(PREFIX)) return null;
  try {
    const raw = JSON.parse(fromBase64Url(hash.slice(PREFIX.length))) as unknown;
    const decoded = decodeGraph(raw);
    if (decoded === null) return null;
    return { nodes: decoded.nodes, edges: decoded.edges };
  } catch {
    return null;
  }
}
