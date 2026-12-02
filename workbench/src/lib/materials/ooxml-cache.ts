import { readSourceCache, writeSourceCache } from '../host-bridge.ts';

const SHA256_RE = /^[a-f0-9]{64}$/i;
const MAX_COMPANION_MARKDOWN_BYTES = 8 * 1024 * 1024;

export interface SyncCompanionCacheInput {
  workspaceId?: string | null;
  sourceSha256?: string | null;
  sourcePath?: string;
  format: 'docx' | 'pptx';
  markdown: string;
  readCacheFn?: typeof readSourceCache;
  writeCacheFn?: typeof writeSourceCache;
}

export interface SyncCompanionCacheResult {
  synced: boolean;
  cacheHit: boolean;
  rebuilt: boolean;
  relativePath?: string;
  sha256?: string;
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_RE.test(value.trim());
}

function boundCompanionMarkdown(markdown: string, maxBytes = MAX_COMPANION_MARKDOWN_BYTES): string {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(markdown);
  if (encoded.byteLength <= maxBytes) return markdown;
  const notice = '\n\n<!-- 已按伴生文本缓存安全上限截断 -->\n';
  const budget = Math.max(1024, maxBytes - encoder.encode(notice).byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return `${decoder.decode(encoded.subarray(0, budget)).trimEnd()}${notice}`;
}

/**
 * Sync extracted structured Markdown for `.docx` / `.pptx` into `.phytory/runtime/source-cache/<sha256>.md`.
 * - Keyed by source `sha256`; stale or missing entries are automatically rebuilt.
 * - Strictly non-throwing: returns `{ synced: false }` when canvas is unbound or host cache is unavailable.
 */
export async function syncCompanionMarkdownCache(
  input: SyncCompanionCacheInput,
): Promise<SyncCompanionCacheResult> {
  const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : '';
  if (!workspaceId || !isValidSha256Hex(input.sourceSha256)) {
    return { synced: false, cacheHit: false, rebuilt: false };
  }
  const sha256 = input.sourceSha256.trim().toLowerCase();
  const sourcePath = typeof input.sourcePath === 'string' && input.sourcePath.trim()
    ? input.sourcePath.trim()
    : undefined;

  const readFn = input.readCacheFn ?? readSourceCache;
  const writeFn = input.writeCacheFn ?? writeSourceCache;

  try {
    const existing = await readFn({
      workspaceId,
      sha256,
      ...(sourcePath ? { sourcePath } : {}),
    });
    if (existing.ok && existing.hit && !existing.stale && existing.relativePath) {
      return {
        synced: true,
        cacheHit: true,
        rebuilt: false,
        relativePath: existing.relativePath,
        sha256,
      };
    }

    const content = boundCompanionMarkdown(input.markdown);
    let written = await writeFn({
      workspaceId,
      sourceSha256: sha256,
      ...(sourcePath ? { sourcePath } : {}),
      content,
      format: input.format,
    });
    if (!written.ok && sourcePath && (written.status === 404 || written.status === 400)) {
      written = await writeFn({
        workspaceId,
        sourceSha256: sha256,
        content,
        format: input.format,
      });
    }
    if (written.ok && written.relativePath) {
      return {
        synced: true,
        cacheHit: false,
        rebuilt: true,
        relativePath: written.relativePath,
        sha256,
      };
    }
    return { synced: false, cacheHit: false, rebuilt: false };
  } catch {
    return { synced: false, cacheHit: false, rebuilt: false };
  }
}
