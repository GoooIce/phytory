import { useWorkbench } from '../store.ts';
import { defaultMaterialsHost, type WorkspaceTreeEntry } from './host-bridge.ts';
import type { MaterialsHost } from './materials/host.ts';
import { formatDshFileMention } from './materials/mention.ts';
import { formatByteSize, validateWorkspacePathDraft } from './materials/workspace-match.ts';
import { mountWorkspaceReferences } from './materials/workspace-reference.ts';
import { mentionTitle, type WorkbenchNode } from './model.ts';
import { formatSourceExcerptAnchorLabel, readSourceExcerptProvenance } from './research-excerpt.ts';
import type { WorkbenchLocale } from './settings.ts';

export interface MentionQueryMatch {
  start: number;
  end: number;
  query: string;
}

export type CanvasMentionCategory = 'reference-source' | 'excerpt' | 'note' | 'turn' | 'link';

export interface CanvasMentionCandidate {
  source: 'canvas';
  nodeId: string;
  category: CanvasMentionCategory;
  categoryLabel: string;
  title: string;
  insertText: string;
  subtitle?: string;
  workspacePath?: string;
  status?: 'missing' | 'local-preview' | 'matched';
}

export interface WorkspaceMentionCandidate {
  source: 'workspace';
  path: string;
  name: string;
  kind: 'file' | 'directory';
  size: number;
  sizeLabel?: string;
  insertText: string;
  mountedNodeId: string | null;
}

export type MentionAutocompleteOption = CanvasMentionCandidate | WorkspaceMentionCandidate;

export interface MentionedWorkspacePath {
  path: string;
  isDirectory: boolean;
  rawMention: string;
}

const MENTION_TRIGGER_RE = /@([^\s@「」"'\n]*)$/;
const EMAIL_PRECEDING_CHAR_RE = /[A-Za-z0-9._%+-]/;

/**
 * Detect an active `@query` trigger immediately before `cursorPos`.
 * Ignores email addresses (e.g. `user@lab.edu`), already-closed `@「title」` or `@"path"`,
 * and never triggers inside `/slash` skill commands.
 */
export function detectMentionQuery(text: string, cursorPos: number): MentionQueryMatch | null {
  const clampedEnd = Math.max(0, Math.min(cursorPos, text.length));
  const prefix = text.slice(0, clampedEnd);
  const match = MENTION_TRIGGER_RE.exec(prefix);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = clampedEnd - query.length - 1;
  if (start < 0 || text[start] !== '@') return null;
  if (start > 0 && EMAIL_PRECEDING_CHAR_RE.test(text[start - 1])) {
    return null;
  }
  return { start, end: clampedEnd, query };
}

/** Replace the matched `@query` span with `<insertText> ` and return next text & caret position. */
export function applyMentionSelection(
  text: string,
  match: { start: number; end: number },
  insertText: string,
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  const hasTrailingSpace = after.startsWith(' ');
  const inserted = `${insertText}${hasTrailingSpace ? '' : ' '}`;
  const nextText = `${before}${inserted}${after}`;
  const nextCursor = before.length + insertText.length + 1;
  return { nextText, nextCursor };
}

function sanitizeMentionTitle(raw: string, locale: WorkbenchLocale = 'zh'): string {
  const cleaned = raw
    .replaceAll('」', '')
    .replaceAll('「', '')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || (locale === 'en' ? 'Untitled node' : '未命名节点')).slice(0, 80);
}

const CATEGORY_RANK: Record<CanvasMentionCategory, number> = {
  'reference-source': 0,
  excerpt: 1,
  note: 2,
  turn: 3,
  link: 4,
};

const CATEGORY_LABEL: Record<CanvasMentionCategory, { zh: string; en: string }> = {
  'reference-source': { zh: '引用资料', en: 'Source' },
  excerpt: { zh: '资料摘录', en: 'Excerpt' },
  note: { zh: '便签', en: 'Note' },
  turn: { zh: '对话', en: 'Thought' },
  link: { zh: '链接', en: 'Link' },
};

export function localizeMentionCategoryLabel(
  category: CanvasMentionCategory,
  locale: WorkbenchLocale = 'zh',
): string {
  const entry = CATEGORY_LABEL[category];
  return locale === 'en' ? entry.en : entry.zh;
}

function classifyCanvasMentionNode(node: WorkbenchNode): CanvasMentionCategory | null {
  if (node.data.archived || node.data.kind === 'frame' || node.data.canvasResearchView !== undefined || node.data.sessionCopyRemoved === true) {
    return null;
  }
  if (node.data.kind === 'file') return 'reference-source';
  if (node.data.researchExcerpt && typeof node.data.researchExcerpt === 'object') return 'excerpt';
  if (node.data.kind === 'note') return 'note';
  if (node.data.kind === 'link') return 'link';
  if (node.data.kind === 'thought') {
    if (!node.data.question.trim() && !node.data.response.trim()) return null;
    return 'turn';
  }
  return null;
}

/** Collect matching existing canvas nodes (reference sources, excerpts, notes, turns) for `@` autocomplete. */
export function collectCanvasMentionItems(
  nodes: readonly WorkbenchNode[],
  query: string,
  options: { excludeNodeId?: string; limit?: number; locale?: WorkbenchLocale } = {},
): CanvasMentionCandidate[] {
  const needle = query.trim().toLowerCase();
  const limit = options.limit ?? 20;
  const locale = options.locale ?? 'zh';
  const isEn = locale === 'en';
  const results: Array<{ item: CanvasMentionCandidate; prefixHit: boolean }> = [];

  for (const node of nodes) {
    if (options.excludeNodeId && node.id === options.excludeNodeId) continue;
    const category = classifyCanvasMentionNode(node);
    if (!category) continue;

    const title = sanitizeMentionTitle(mentionTitle(node), locale);
    const wsPath = typeof node.data.workspacePath === 'string' && node.data.workspacePath.trim()
      ? node.data.workspacePath.trim()
      : undefined;

    let subtitle: string | undefined;
    let status: CanvasMentionCandidate['status'];
    let searchBlob = `${title} ${node.data.question} ${node.data.summary ?? ''}`;

    if (category === 'reference-source') {
      if (node.data.workspacePathStatus === 'missing') {
        status = 'missing';
        subtitle = wsPath
          ? (isEn ? `Missing path · @${wsPath}` : `路径失效 · @${wsPath}`)
          : (isEn ? 'Missing path' : '路径失效');
      } else if (!wsPath) {
        status = 'local-preview';
        subtitle = isEn ? 'Local preview only' : '仅本地预览';
      } else {
        status = 'matched';
        subtitle = `@${wsPath}`;
      }
      if (wsPath) searchBlob += ` ${wsPath}`;
    } else if (category === 'excerpt') {
      const prov = readSourceExcerptProvenance(node.data.researchExcerpt);
      if (prov) {
        const anchor = formatSourceExcerptAnchorLabel(prov, locale);
        subtitle = prov.filename ? `${prov.filename} · ${anchor}` : anchor;
        searchBlob += ` ${prov.filename ?? ''} ${anchor}`;
      }
    } else if (category === 'turn') {
      const snippet = (node.data.summary || node.data.response || '').replace(/\s+/g, ' ').trim();
      if (snippet) subtitle = snippet.slice(0, 48);
    } else if (category === 'link' && node.data.linkUrl) {
      subtitle = node.data.linkUrl;
      searchBlob += ` ${node.data.linkUrl}`;
    }

    if (needle && !searchBlob.toLowerCase().includes(needle)) {
      continue;
    }

    const prefixHit = needle.length > 0 && (
      title.toLowerCase().startsWith(needle)
      || (wsPath?.toLowerCase().startsWith(needle) ?? false)
    );

    results.push({
      prefixHit,
      item: {
        source: 'canvas',
        nodeId: node.id,
        category,
        categoryLabel: localizeMentionCategoryLabel(category, locale),
        title,
        insertText: `@「${title}」`,
        ...(subtitle ? { subtitle } : {}),
        ...(wsPath ? { workspacePath: wsPath } : {}),
        ...(status ? { status } : {}),
      },
    });
  }

  results.sort((a, b) => {
    if (a.prefixHit !== b.prefixHit) return a.prefixHit ? -1 : 1;
    const rankDiff = CATEGORY_RANK[a.item.category] - CATEGORY_RANK[b.item.category];
    if (rankDiff !== 0) return rankDiff;
    return a.item.title.localeCompare(b.item.title);
  });

  return results.slice(0, limit).map(entry => entry.item);
}

function normalizePathKey(raw: string): string {
  return raw.trim().replaceAll('\\', '/').replace(/\/+$/, '');
}

/** Find an existing non-archived canvas Reference Source card mounted for `targetPath`. */
export function findMountedWorkspacePathNode(
  nodes: readonly WorkbenchNode[],
  targetPath: string,
): WorkbenchNode | undefined {
  const key = normalizePathKey(targetPath);
  if (!key) return undefined;
  return nodes.find(node => {
    if (node.data.archived || node.data.kind !== 'file') return false;
    const nodePath = typeof node.data.workspacePath === 'string' ? normalizePathKey(node.data.workspacePath) : '';
    return nodePath === key;
  });
}

/** Map workspace search entries to `@path` autocomplete options, flagging already-mounted cards. */
export function buildWorkspaceMentionItems(
  entries: readonly WorkspaceTreeEntry[],
  canvasNodes: readonly WorkbenchNode[],
  limit = 20,
): WorkspaceMentionCandidate[] {
  const out: WorkspaceMentionCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (out.length >= limit) break;
    const normPath = normalizePathKey(entry.path);
    if (!normPath || seen.has(`${entry.kind}:${normPath}`)) continue;
    seen.add(`${entry.kind}:${normPath}`);
    let insertText: string;
    try {
      insertText = formatDshFileMention(normPath, entry.kind === 'directory');
    } catch {
      continue;
    }
    const mounted = findMountedWorkspacePathNode(canvasNodes, normPath);
    out.push({
      source: 'workspace',
      path: normPath,
      name: entry.name,
      kind: entry.kind,
      size: entry.size,
      ...(entry.kind === 'file' ? { sizeLabel: formatByteSize(entry.size) } : {}),
      insertText,
      mountedNodeId: mounted?.id ?? null,
    });
  }
  return out;
}

const WORKSPACE_MENTION_SCAN_RE = /@"([^"\n]+)"|@([^\s@「」"'\n,，、。；;：:！？!?（）()[\]【】《》<>]+)/g;
const PLAUSIBLE_BARE_PATH_RE = /(?:\/|\.[A-Za-z0-9_-]{1,12}$)/;

/**
 * Extract deduplicated workspace `@path` / `@"path with spaces"` mentions from draft text.
 * Excludes `@「canvas title」` markers, email addresses, and invalid traversal paths.
 */
export function extractMentionedWorkspacePaths(
  text: string,
  knownWorkspacePaths?: ReadonlySet<string>,
): MentionedWorkspacePath[] {
  if (!text.includes('@')) return [];
  const out: MentionedWorkspacePath[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(WORKSPACE_MENTION_SCAN_RE)) {
    const idx = match.index ?? 0;
    if (idx > 0 && EMAIL_PRECEDING_CHAR_RE.test(text[idx - 1])) {
      continue;
    }
    const quoted = match[1];
    const bare = match[2];
    const raw = (quoted ?? bare ?? '').trim();
    if (!raw) continue;
    const isDirectory = raw.endsWith('/');
    const stripped = isDirectory ? raw.replace(/\/+$/, '') : raw;
    if (!stripped) continue;

    if (!quoted && !isDirectory && !PLAUSIBLE_BARE_PATH_RE.test(stripped)) {
      if (!knownWorkspacePaths || !knownWorkspacePaths.has(stripped)) {
        continue;
      }
    }

    const validated = validateWorkspacePathDraft(stripped);
    if (!validated.valid || !validated.normalized) continue;
    if (seen.has(validated.normalized)) continue;
    seen.add(validated.normalized);
    out.push({
      path: validated.normalized,
      isDirectory,
      rawMention: match[0],
    });
  }

  return out;
}

export type PinWorkspaceMentionResult =
  | { status: 'mounted'; nodeId: string }
  | { status: 'already-mounted'; nodeId: string }
  | { status: 'failed' };

/**
 * Pin a mentioned workspace `@path` onto the canvas as a zero-copy Workspace Reference card.
 * Deduplicates automatically when a card for the same normalized path is already mounted.
 */
export async function pinWorkspaceMentionToCanvas(
  projectId: string,
  workspaceId: string,
  target: { path: string; kind: 'file' | 'directory'; size?: number; name?: string },
  anchorPosition?: { x: number; y: number },
  options?: { host?: MaterialsHost },
): Promise<PinWorkspaceMentionResult> {
  if (!projectId || !workspaceId || !target.path.trim()) {
    return { status: 'failed' };
  }
  const state = useWorkbench.getState();
  if (
    !state.ready
    || state.source !== 'project'
    || !state.projectId
    || state.projectId !== projectId
    || state.readOnly
    || state.presentation
    || state.switchingProject
    || state.projectRecovery !== null
  ) {
    return { status: 'failed' };
  }
  const existing = findMountedWorkspacePathNode(state.nodes, target.path);
  if (existing) {
    state.focusNode(existing.id);
    return { status: 'already-mounted', nodeId: existing.id };
  }

  const origin = anchorPosition ?? { x: 160, y: 120 };
  const mounted = await mountWorkspaceReferences(
    projectId,
    workspaceId,
    [{
      path: target.path,
      kind: target.kind,
      ...(typeof target.size === 'number' ? { size: target.size } : {}),
      ...(target.name ? { name: target.name } : {}),
    }],
    origin,
    { host: options?.host ?? defaultMaterialsHost },
  );
  if (!mounted.firstId) {
    return { status: 'failed' };
  }
  return { status: 'mounted', nodeId: mounted.firstId };
}
