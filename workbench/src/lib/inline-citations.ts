// Pure deterministic short-code index builder, prompt legend formatter,
// and two-tier inline claim citation parser/verifier (ADR-0012 §3 / Ticket #112).

import type { CanvasMaterialPreview } from './canvas-material-import.ts';
import { findMountedWorkspacePathNode } from './canvas-mention-autocomplete.ts';
import { formatDshFileMention } from './materials/mention.ts';
import {
  parseSafeMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
  type MarkdownListBlock,
} from './materials/safe-markdown.ts';
import type { MaterialEntry, MaterialKind, SourceExcerptAnchor, SourceExcerptFormat } from './materials/types.ts';
import { validateWorkspacePathDraft } from './materials/workspace-match.ts';
import { buildCanvasContextTopology, type CarriedSessionAncestors } from './canvas-context-topology.ts';
import { nodeDisplayTitle, type WorkbenchEdge, type WorkbenchNode } from './model.ts';
import type {
  ShortCodeEntry,
  ShortCodeStructuralBounds,
  ToolReadReceiptEntry,
  ToolReadReceiptRange,
  TurnInlineMentionSnapshot,
  TurnInputNodeSnapshot,
  TurnProvenanceSnapshot,
  TurnToolReadReceipt,
} from './provenance-types.ts';
import { formatSourceExcerptAnchorLabel, readSourceExcerptProvenance } from './research-excerpt.ts';
import type { ResearchMaterialSnapshot } from './research-material-snapshot.ts';
import {
  commandEntryReferencesWorkspacePath,
  hasVerifiedFileRead,
  hasVerifiedMemoryRead,
  normalizeReceiptWorkspacePath,
} from './tool-read-receipt.ts';

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function inferSourceFormat(
  materialKind?: MaterialKind | string,
  filenameOrPath?: string,
): SourceExcerptFormat | undefined {
  if (materialKind === 'pdf') return 'pdf';
  if (materialKind === 'markdown') return 'md';
  if (materialKind === 'text' || materialKind === 'code') return 'txt';
  if (materialKind === 'html') return 'html';
  if (materialKind === 'docx') return 'docx';
  if (materialKind === 'pptx') return 'pptx';
  const name = (filenameOrPath ?? '').trim().toLowerCase();
  if (name.endsWith('.pdf')) return 'pdf';
  if (name.endsWith('.md') || name.endsWith('.markdown')) return 'md';
  if (name.endsWith('.html') || name.endsWith('.htm')) return 'html';
  if (name.endsWith('.docx')) return 'docx';
  if (name.endsWith('.pptx')) return 'pptx';
  if (/\.(txt|csv|tsv|json|yaml|yml|toml|py|ts|tsx|js|jsx|r|sh|sql|log)$/.test(name)) return 'txt';
  return undefined;
}

function activeFolderEntryOf(node: WorkbenchNode | undefined): MaterialEntry | undefined {
  if (!node) return undefined;
  const entryId = node.data.reader?.entryId;
  if (!entryId || !Array.isArray(node.data.entries)) return undefined;
  return (node.data.entries as MaterialEntry[]).find(item => item.id === entryId);
}

function extractNodeBounds(
  node: WorkbenchNode | undefined,
  material?: Extract<ResearchMaterialSnapshot, { kind: 'file-ref' }>,
): ShortCodeStructuralBounds | undefined {
  const entry = activeFolderEntryOf(node);
  const preview = node?.data.materialPreview as CanvasMaterialPreview | undefined;
  const pageCount = positiveInt(material?.pageCount ?? entry?.pageCount ?? node?.data.pageCount ?? preview?.pageCount);
  const lineCount = positiveInt(entry?.lineCount ?? node?.data.lineCount ?? preview?.lineCount);
  const slideCount = positiveInt(entry?.slideCount ?? node?.data.slideCount ?? preview?.slideCount);
  if (pageCount === undefined && lineCount === undefined && slideCount === undefined) return undefined;
  return {
    ...(pageCount !== undefined ? { pageCount } : {}),
    ...(lineCount !== undefined ? { lineCount } : {}),
    ...(slideCount !== undefined ? { slideCount } : {}),
  };
}

function cleanShortLabel(raw: string, maxLen = 88): string {
  const firstLine = raw.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? '';
  if (!firstLine) return '';
  return firstLine.length > maxLen ? `${firstLine.slice(0, maxLen - 1)}…` : firstLine;
}

export interface BuildShortCodeIndexInput {
  inputNodes: readonly TurnInputNodeSnapshot[];
  materials: readonly ResearchMaterialSnapshot[];
  inlineWorkspaceMentions: readonly TurnInlineMentionSnapshot[];
  nodes: readonly WorkbenchNode[];
}

export interface BuildShortCodeIndexResult {
  shortCodeIndex: ShortCodeEntry[];
  nodeCodeById: Map<string, string>;
  mentionCodeByPath: Map<string, string>;
}

/**
 * Assign deterministic compact short codes for a turn's frozen inputs:
 * - `N1`, `N2`... : upstream canvas Thought / Note / Link nodes (carried parent first, then output citations)
 * - `S1`, `S2`... : wired Reference Source files/folders (with frozen structural bounds & fileVersion)
 * - `E1`, `E2`... : wired Source Excerpts (with pre-bound anchor & originating sourceNodeId)
 * - `M1`, `M2`... : inline `@path` workspace mentions not already assigned an `S*` code
 */
export function buildShortCodeIndex(input: BuildShortCodeIndexInput): BuildShortCodeIndexResult {
  const liveById = new Map(input.nodes.map(node => [node.id, node]));
  const materialByNodeId = new Map<string, ResearchMaterialSnapshot>();
  for (const mat of input.materials) {
    if (!materialByNodeId.has(mat.nodeId)) {
      materialByNodeId.set(mat.nodeId, mat);
    }
  }

  const nodeEntries: ShortCodeEntry[] = [];
  const sourceEntries: ShortCodeEntry[] = [];
  const excerptEntries: ShortCodeEntry[] = [];
  const mentionEntries: ShortCodeEntry[] = [];

  const nodeCodeById = new Map<string, string>();
  const mentionCodeByPath = new Map<string, string>();
  const sourceCodeByNormPath = new Map<string, string>();
  const seenSourceNodeIds = new Set<string>();
  const seenExcerptNodeIds = new Set<string>();

  const registerSource = (
    nodeId: string,
    liveNode: WorkbenchNode | undefined,
    mat: Extract<ResearchMaterialSnapshot, { kind: 'file-ref' | 'unavailable' }> | undefined,
    fallbackTitle: string,
    fallbackVersion?: string,
  ) => {
    if (seenSourceNodeIds.has(nodeId)) return;
    seenSourceNodeIds.add(nodeId);
    const code = `S${sourceEntries.length + 1}`;
    const fileRef = mat?.kind === 'file-ref' ? mat : undefined;
    const preview = liveNode?.data.materialPreview as CanvasMaterialPreview | undefined;
    const rawPath = fileRef?.resolvedPath
      || (typeof liveNode?.data.workspacePath === 'string' ? liveNode.data.workspacePath.trim() : '');
    const workspacePath = normalizeReceiptWorkspacePath(rawPath);
    const rawCache = (typeof liveNode?.data.companionCachePath === 'string' && liveNode.data.companionCachePath.trim())
      || (typeof preview?.companionCachePath === 'string' && preview.companionCachePath.trim())
      || undefined;
    const companionCachePath = normalizeReceiptWorkspacePath(rawCache);
    const isDirectory = fileRef?.isDirectory === true
      || preview?.kind === 'folder'
      || Array.isArray(liveNode?.data.entries);
    const bounds = extractNodeBounds(liveNode, fileRef);
    const fileVersion = fileRef?.version ?? fallbackVersion ?? (typeof liveNode?.data.fileVersion === 'string' && liveNode.data.fileVersion.trim() ? liveNode.data.fileVersion.trim() : undefined);
    const alias = nodeDisplayTitle(liveNode?.data);
    const label = cleanShortLabel(alias || mat?.name || fallbackTitle || workspacePath || nodeId);
    const sourceKind = inferSourceFormat(fileRef?.materialKind ?? preview?.kind, label || workspacePath);
    const entryId = liveNode?.data.reader?.entryId || undefined;

    sourceEntries.push({
      code,
      kind: 'source',
      nodeId,
      label: label || code,
      ...(workspacePath ? { workspacePath } : {}),
      ...(companionCachePath ? { companionCachePath } : {}),
      ...(bounds ? { bounds } : {}),
      ...(entryId ? { entryId } : {}),
      ...(fileVersion ? { fileVersion } : {}),
      ...(sourceKind ? { sourceKind } : {}),
      ...(isDirectory ? { isDirectory: true } : {}),
    });
    nodeCodeById.set(nodeId, code);
    if (workspacePath && !sourceCodeByNormPath.has(workspacePath)) {
      sourceCodeByNormPath.set(workspacePath, code);
    }
  };

  const registerExcerpt = (
    nodeId: string,
    liveNode: WorkbenchNode | undefined,
    mat: Extract<ResearchMaterialSnapshot, { kind: 'excerpt' }> | undefined,
    fallbackTitle: string,
  ) => {
    if (seenExcerptNodeIds.has(nodeId)) return;
    seenExcerptNodeIds.add(nodeId);
    const code = `E${excerptEntries.length + 1}`;
    const rawProv = mat?.provenance ?? liveNode?.data.researchExcerpt;
    const normalized = readSourceExcerptProvenance(rawProv);
    const anchor: SourceExcerptAnchor | undefined = normalized && Object.keys(normalized.anchor).length > 0
      ? {
          ...normalized.anchor,
          ...(normalized.anchor.quote && normalized.anchor.quote.length > 240
            ? { quote: `${normalized.anchor.quote.slice(0, 240)}…` }
            : {}),
        }
      : undefined;
    const anchorSummary = normalized ? formatSourceExcerptAnchorLabel(normalized) : '';
    const originNode = normalized?.sourceNodeId ? liveById.get(normalized.sourceNodeId) : undefined;
    const alias = nodeDisplayTitle(liveNode?.data);
    const labelParts = [
      normalized?.filename || originNode?.data.question.split('\n')[0]?.trim() || '',
      anchorSummary,
    ].filter(Boolean);
    const label = cleanShortLabel(alias || labelParts.join(' · ') || mat?.text || fallbackTitle || nodeId);
    const persistedPath = normalizeReceiptWorkspacePath(mat?.persistedPath ?? normalized?.persistedPath);
    const originPath = normalizeReceiptWorkspacePath(originNode?.data.workspacePath);
    const workspacePath = persistedPath ?? originPath;
    const fileVersion = normalized?.fileVersion
      ?? (typeof originNode?.data.fileVersion === 'string' && originNode.data.fileVersion.trim() ? originNode.data.fileVersion.trim() : undefined);

    excerptEntries.push({
      code,
      kind: 'excerpt',
      nodeId,
      label: label || code,
      ...(workspacePath ? { workspacePath } : {}),
      ...(anchor ? { excerptAnchor: anchor } : {}),
      ...(normalized?.sourceNodeId ? { sourceNodeId: normalized.sourceNodeId } : {}),
      ...(normalized?.entryId ? { entryId: normalized.entryId } : {}),
      ...(fileVersion ? { fileVersion } : {}),
      ...(normalized?.sourceKind ? { sourceKind: normalized.sourceKind } : {}),
    });
    nodeCodeById.set(nodeId, code);
  };

  // 1. Classify inputNodes in deterministic order
  for (const snap of input.inputNodes) {
    const liveNode = liveById.get(snap.nodeId);
    const mat = materialByNodeId.get(snap.nodeId);
    const isExcerpt = mat?.kind === 'excerpt'
      || Boolean(snap.excerptSourceNodeId)
      || Boolean(liveNode?.data.researchExcerpt);
    const isFileSource = !isExcerpt && (
      mat?.kind === 'file-ref'
      || mat?.kind === 'unavailable'
      || snap.kind === 'file'
      || liveNode?.data.kind === 'file'
    );

    if (isExcerpt) {
      registerExcerpt(
        snap.nodeId,
        liveNode,
        mat?.kind === 'excerpt' ? mat : undefined,
        snap.title,
      );
      continue;
    }

    if (isFileSource) {
      registerSource(
        snap.nodeId,
        liveNode,
        mat,
        snap.title,
        snap.fileVersion,
      );
      continue;
    }

    // Thought Node / Sticky Note / Link Card
    const code = `N${nodeEntries.length + 1}`;
    const label = cleanShortLabel(snap.title || snap.nodeId);
    nodeEntries.push({
      code,
      kind: 'node',
      nodeId: snap.nodeId,
      label: label || code,
    });
    nodeCodeById.set(snap.nodeId, code);
  }

  // 2. Include any materials present in `materials` that weren't in `inputNodes`
  for (const mat of input.materials) {
    const liveNode = liveById.get(mat.nodeId);
    if (mat.kind === 'excerpt') {
      registerExcerpt(mat.nodeId, liveNode, mat, mat.text);
    } else {
      registerSource(mat.nodeId, liveNode, mat, mat.name, mat.kind === 'file-ref' ? mat.version : undefined);
    }
  }

  // 3. Inline workspace `@path` mentions (reuse existing `S*` code when pointing to an already-wired source!)
  const seenMentionPaths = new Set<string>();
  for (const mention of input.inlineWorkspaceMentions) {
    const normPath = normalizeReceiptWorkspacePath(mention.path);
    if (!normPath) continue;

    const existingSourceCode = (mention.mountedNodeId ? nodeCodeById.get(mention.mountedNodeId) : undefined)
      ?? sourceCodeByNormPath.get(normPath);
    if (existingSourceCode && existingSourceCode.startsWith('S')) {
      mentionCodeByPath.set(mention.path, existingSourceCode);
      continue;
    }
    if (seenMentionPaths.has(normPath)) continue;
    seenMentionPaths.add(normPath);

    const code = `M${mentionEntries.length + 1}`;
    const mountedNode = mention.mountedNodeId ? liveById.get(mention.mountedNodeId) : undefined;
    const preview = mountedNode?.data.materialPreview as CanvasMaterialPreview | undefined;
    const bounds = extractNodeBounds(mountedNode);
    const fileVersion = mention.fileVersion
      ?? (typeof mountedNode?.data.fileVersion === 'string' && mountedNode.data.fileVersion.trim()
        ? mountedNode.data.fileVersion.trim()
        : undefined);
    const rawCache = (typeof mountedNode?.data.companionCachePath === 'string' && mountedNode.data.companionCachePath.trim())
      || (typeof preview?.companionCachePath === 'string' && preview.companionCachePath.trim())
      || undefined;
    const companionCachePath = normalizeReceiptWorkspacePath(rawCache);
    const sourceKind = inferSourceFormat(preview?.kind, normPath);

    mentionEntries.push({
      code,
      kind: 'mention',
      ...(mountedNode ? { nodeId: mountedNode.id } : {}),
      label: normPath,
      workspacePath: normPath,
      ...(companionCachePath ? { companionCachePath } : {}),
      ...(bounds ? { bounds } : {}),
      ...(fileVersion ? { fileVersion } : {}),
      ...(sourceKind ? { sourceKind } : {}),
      ...(mention.isDirectory ? { isDirectory: true } : {}),
    });
    mentionCodeByPath.set(mention.path, code);
  }

  return {
    shortCodeIndex: [
      ...nodeEntries,
      ...sourceEntries,
      ...excerptEntries,
      ...mentionEntries,
    ],
    nodeCodeById,
    mentionCodeByPath,
  };
}

function formatBoundsHint(bounds?: ShortCodeStructuralBounds): string {
  if (!bounds) return '';
  const parts: string[] = [];
  if (typeof bounds.pageCount === 'number' && bounds.pageCount > 0) parts.push(`共 ${bounds.pageCount} 页`);
  if (typeof bounds.slideCount === 'number' && bounds.slideCount > 0) parts.push(`共 ${bounds.slideCount} 页幻灯片`);
  if (typeof bounds.lineCount === 'number' && bounds.lineCount > 0) parts.push(`共 ${bounds.lineCount} 行`);
  return parts.join(' · ');
}

function formatWorkspacePointer(path?: string, isDirectory?: boolean): string {
  if (!path) return '';
  try {
    return formatDshFileMention(path, isDirectory === true);
  } catch {
    return `@${path}${isDirectory ? '/' : ''}`;
  }
}

/**
 * Format a compact, deterministic short-code legend block for prompt injection.
 * Returns empty string when there are no upstream sources or inline mentions (zero overhead on root turns).
 */
export function formatShortCodeLegendPrompt(
  shortCodeIndex: readonly ShortCodeEntry[] | undefined,
  inputNodes?: readonly TurnInputNodeSnapshot[],
): string {
  if (!shortCodeIndex || shortCodeIndex.length === 0) return '';
  const passModeByNodeId = new Map<string, TurnInputNodeSnapshot['passMode']>();
  if (inputNodes) {
    for (const item of inputNodes) {
      passModeByNodeId.set(item.nodeId, item.passMode);
    }
  }

  const lines: string[] = [
    '[本轮引用短码索引；可在正文中对关键结论标注对应短码（如 [N1]、[S1]、[S1:p3]、[S1:L10-20]、[S1:s2]、[E1]、[M1]），请勿编造未实读的页码、行号或文件]',
  ];

  for (const entry of shortCodeIndex) {
    const boundsHint = formatBoundsHint(entry.bounds);
    const pointer = formatWorkspacePointer(entry.workspacePath, entry.isDirectory);
    if (entry.kind === 'node') {
      const passMode = entry.nodeId ? passModeByNodeId.get(entry.nodeId) : undefined;
      const roleLabel = passMode === 'session-carry' ? '上游节点（延续会话）' : '上游节点（输出引用）';
      lines.push(`- [${entry.code}] ${roleLabel}：${entry.label}`);
    } else if (entry.kind === 'source') {
      const detail = [pointer, boundsHint].filter(Boolean).join(' · ');
      lines.push(`- [${entry.code}] 引用资料：${entry.label}${detail ? ` (${detail})` : ''}`);
    } else if (entry.kind === 'excerpt') {
      lines.push(`- [${entry.code}] 资料摘录：${entry.label}`);
    } else {
      const detail = [boundsHint].filter(Boolean).join(' · ');
      lines.push(`- [${entry.code}] 工作区路径：${pointer || entry.label}${detail ? ` (${detail})` : ''}`);
    }
  }

  return lines.join('\n');
}

/**
 * Append the compact short-code legend block to a turn prompt when sources exist;
 * returns `promptText` completely untouched when `shortCodeIndex` is empty.
 */
export function appendShortCodeLegendToPrompt(
  promptText: string,
  shortCodeIndex: readonly ShortCodeEntry[] | undefined,
  inputNodes?: readonly TurnInputNodeSnapshot[],
): string {
  const legend = formatShortCodeLegendPrompt(shortCodeIndex, inputNodes);
  if (!legend) return promptText;
  return `${promptText}\n\n${legend}`;
}

// ---------------------------------------------------------------------------
// Slice 3B: Two-Tier Inline Claim Citation Parsing, AST Extraction & Verification
// ---------------------------------------------------------------------------

export type InlineCitationTier = 'verified' | 'self-annotated';
export type InlineCitationTargetKind = 'node' | 'source' | 'excerpt' | 'mention' | 'path' | 'memory' | 'unknown';

export interface ResolvedInlineCitation {
  /** Exact raw token as it appears in prose (e.g. `[S1:p3]`, `[N1]`, `@data/exp.csv`). */
  raw: string;
  /** Compact label rendered inside the citation pill. */
  displayLabel: string;
  /** Referenced short code when token uses `[CODE...]` syntax. */
  code?: string;
  /** Semantic target kind. */
  targetKind: InlineCitationTargetKind;
  /** Strict two-tier verification classification. */
  tier: InlineCitationTier;
  /** Hover / a11y explanation of verification basis or unverified reason. */
  reason: string;
  /** Resolved canvas node ID (upstream node, Reference Source card, or Excerpt card). */
  targetNodeId?: string;
  /** Originating Reference Source node ID when citing a Source Excerpt `[E*]`. */
  sourceNodeId?: string;
  /** Folder child entry ID when applicable. */
  entryId?: string;
  /** Normalized workspace-relative path when citing a file / mention / `@path`. */
  targetPath?: string;
  /** Frozen file version when known. */
  fileVersion?: string;
  /** Source format hint for Source Reader navigation. */
  sourceKind?: SourceExcerptFormat;
  /** Validated structural anchor for Source Reader jump-back. */
  anchor?: SourceExcerptAnchor;
}

export interface InlineCitationContext {
  provenance?: TurnProvenanceSnapshot;
  toolReadReceipt?: TurnToolReadReceipt;
  /** Optional ancestor tool-read receipts collected along the uninterrupted `session-carry` chain (stopping at `output-citation` cuts). */
  carriedAncestorReceipts?: readonly TurnToolReadReceipt[];
  /** Optional ancestor frozen provenances along the uninterrupted `session-carry` chain (fallback for inherited S/E/M short codes). */
  carriedAncestorProvenances?: readonly TurnProvenanceSnapshot[];
  /** Live canvas nodes used solely to locate mounted Reference Source cards for verified paths (never to grant verification). */
  nodes?: readonly WorkbenchNode[];
  workspaceRoot?: string | null;
  /** True while the assistant turn is still streaming and tool-read receipts have not been finalized yet. */
  isStreaming?: boolean;
}

export type { CarriedSessionAncestors };

/**
 * Walk uninterrupted `session-carry` ancestors nearest-first from `nodeId`, strictly stopping
 * at any `output-citation` boundary (ADR-0012 §2). Used to verify citations in carried follow-up
 * turns while keeping each node's persisted `toolReadReceipt` strictly per-turn.
 */
export function collectCarriedSessionAncestors(
  nodeId: string,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): CarriedSessionAncestors {
  if (!nodeId) return { receipts: [], provenances: [] };
  const carried = buildCanvasContextTopology(nodes, edges).getCarriedSessionAncestors(nodeId);
  return { receipts: carried.receipts, provenances: carried.provenances };
}

export type InlineCitationSegment =
  | { type: 'text'; text: string }
  | { type: 'citation'; citation: ResolvedInlineCitation };

interface ParsedSubAnchor {
  kind: 'page' | 'line' | 'slide';
  start: number;
  end?: number;
  validRange: boolean;
}

const SELF_ANNOTATED_PREFIX = '模型自注 · 未经工具实读核验';
const EMAIL_PRECEDING_CHAR_RE = /[A-Za-z0-9._%+-]/;
const PLAUSIBLE_BARE_PATH_RE = /(?:\/|\.[A-Za-z0-9_-]{1,12}$)/;

// Combined left-to-right token scanner for `[CODE(:anchor)?]`, `@"path"(:anchor)?`, and `@path(:anchor)?`.
const COMBINED_CITATION_SCAN_RE = new RegExp(
  [
    // Branch 1: short-code citation `[N1]`, `[S1:p3]`, `[S1:L10-25]`, `[S1:s4]`, `[S1:slide2]`, `[E1]`, `[M1]`
    String.raw`\[([NSEM][1-9]\d*)(?::(p\.?|page|L|l|line|s\.?|slide)(\d+)(?:[-–](?:L|l|p\.?|s\.?)?(\d+))?)?\]`,
    // Branch 2: quoted workspace mention `@"path with spaces.pdf"` (+ optional sub-anchor)
    String.raw`@"([^"\n]+)"(?::(p\.?|page|L|l|line|s\.?|slide)(\d+)(?:[-–](?:L|l|p\.?|s\.?)?(\d+))?)?`,
    // Branch 3: bare workspace mention `@dir/file.ext` (+ optional sub-anchor)
    String.raw`@([^\s@「」"'\n,，、。；;：:！？!?（）()[\]【】《》<>]+)(?::(p\.?|page|L|l|line|s\.?|slide)(\d+)(?:[-–](?:L|l|p\.?|s\.?)?(\d+))?)?`,
    // Branch 4: Desktop Timeline Memory entry or keyframe citation `[TM:<entryId>]` / `[KF:<keyframeId>]`
    String.raw`\[(TM|KF):([A-Za-z0-9][A-Za-z0-9._-]{0,127})\]`,
  ].join('|'),
  'g',
);

function parseSubAnchor(
  kindToken: string | undefined,
  startToken: string | undefined,
  endToken: string | undefined,
): ParsedSubAnchor | undefined {
  if (!kindToken || startToken === undefined) return undefined;
  const lower = kindToken.toLowerCase();
  const kind: ParsedSubAnchor['kind'] = lower.startsWith('p')
    ? 'page'
    : lower.startsWith('l')
      ? 'line'
      : 'slide';
  const start = Number(startToken);
  const end = endToken !== undefined ? Number(endToken) : undefined;
  const validRange = Number.isInteger(start)
    && start >= 1
    && (end === undefined || (Number.isInteger(end) && end >= start));
  return { kind, start, ...(end !== undefined ? { end } : {}), validRange };
}

function isRangeCoveredByIntervals(
  ranges: readonly ToolReadReceiptRange[],
  targetStart: number,
  targetEnd: number,
): boolean {
  if (ranges.length === 0) return false;
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: ToolReadReceiptRange[] = [];
  for (const current of sorted) {
    const last = merged[merged.length - 1];
    if (last && current.start <= last.end + 1) {
      last.end = Math.max(last.end, current.end);
    } else {
      merged.push({ start: current.start, end: current.end });
    }
  }
  return merged.some(iv => targetStart >= iv.start && targetEnd <= iv.end);
}

function formatSubAnchorNote(sub: ParsedSubAnchor): string {
  const end = sub.end ?? sub.start;
  if (sub.kind === 'page') {
    return end > sub.start ? `第 ${sub.start}–${end} 页` : `第 ${sub.start} 页`;
  }
  if (sub.kind === 'slide') {
    return end > sub.start ? `第 ${sub.start}–${end} 页幻灯片` : `第 ${sub.start} 页幻灯片`;
  }
  return end > sub.start ? `L${sub.start}–L${end}` : `L${sub.start}`;
}

function toSourceAnchor(sub: ParsedSubAnchor): SourceExcerptAnchor {
  if (sub.kind === 'page') return { page: sub.start };
  if (sub.kind === 'slide') return { slideNumber: sub.start };
  return { startLine: sub.start, endLine: sub.end ?? sub.start };
}

interface MatchedReceiptReads {
  okFileReads: ToolReadReceiptEntry[];
  okCommandReads: ToolReadReceiptEntry[];
  errReads: ToolReadReceiptEntry[];
}

function collectMatchingReceiptReads(
  receipt: TurnToolReadReceipt | undefined,
  candidatePaths: readonly string[],
  isDirectory: boolean,
  workspaceRoot?: string | null,
): MatchedReceiptReads {
  const okFileReads: ToolReadReceiptEntry[] = [];
  const okCommandReads: ToolReadReceiptEntry[] = [];
  const errReads: ToolReadReceiptEntry[] = [];
  if (!receipt || !Array.isArray(receipt.entries) || receipt.entries.length === 0 || candidatePaths.length === 0) {
    return { okFileReads, okCommandReads, errReads };
  }
  const normalizedTargets = candidatePaths
    .map(p => normalizeReceiptWorkspacePath(p, workspaceRoot))
    .filter((p): p is string => Boolean(p));
  if (normalizedTargets.length === 0) return { okFileReads, okCommandReads, errReads };

  for (const entry of receipt.entries) {
    if (entry.kind === 'file-read' && entry.path) {
      const entryPath = normalizeReceiptWorkspacePath(entry.path, workspaceRoot);
      if (!entryPath) continue;
      const matched = normalizedTargets.some(target => (
        entryPath === target || (isDirectory && entryPath.startsWith(`${target}/`))
      ));
      if (!matched) continue;
      if (entry.status === 'ok') okFileReads.push(entry);
      else errReads.push(entry);
      continue;
    }
    if (entry.kind === 'command' && entry.summary) {
      const matched = normalizedTargets.some(target => (
        commandEntryReferencesWorkspacePath(entry, target, { workspaceRoot, isDirectory })
      ));
      if (!matched) continue;
      if (entry.status === 'ok') okCommandReads.push(entry);
      else errReads.push(entry);
    }
  }
  return { okFileReads, okCommandReads, errReads };
}

function validateFileAnchorAndReceipts(input: {
  candidatePaths: readonly string[];
  isDirectory: boolean;
  bounds?: ShortCodeStructuralBounds;
  sourceKind?: SourceExcerptFormat;
  subAnchor?: ParsedSubAnchor;
  inProvenance: boolean;
  wiredMaterialSnapshot?: boolean;
  context: InlineCitationContext;
}): { verified: true; reason: string; anchor?: SourceExcerptAnchor } | { verified: false; reason: string } {
  const {
    candidatePaths,
    isDirectory,
    bounds,
    sourceKind,
    subAnchor,
    inProvenance,
    wiredMaterialSnapshot = false,
    context,
  } = input;

  const current = collectMatchingReceiptReads(
    context.toolReadReceipt,
    candidatePaths,
    isDirectory,
    context.workspaceRoot,
  );
  const verifiedFileViaHelper = candidatePaths.some(p => hasVerifiedFileRead(context.toolReadReceipt, p, context.workspaceRoot));
  const hasCurrentFileRead = current.okFileReads.length > 0 || verifiedFileViaHelper;
  const hasCurrentCommandRead = current.okCommandReads.length > 0;
  const hasCurrentOkRead = hasCurrentFileRead || hasCurrentCommandRead;

  const ancestorOkFileReads: ToolReadReceiptEntry[] = [];
  const ancestorOkCommandReads: ToolReadReceiptEntry[] = [];
  if (Array.isArray(context.carriedAncestorReceipts)) {
    for (const ancestorReceipt of context.carriedAncestorReceipts) {
      const matched = collectMatchingReceiptReads(
        ancestorReceipt,
        candidatePaths,
        isDirectory,
        context.workspaceRoot,
      );
      ancestorOkFileReads.push(...matched.okFileReads);
      ancestorOkCommandReads.push(...matched.okCommandReads);
    }
  }
  const hasAncestorOkRead = ancestorOkFileReads.length > 0 || ancestorOkCommandReads.length > 0;

  // Any failed/denied read in this turn without a succeeding read in this turn downgrades to self-annotated.
  if (!hasCurrentOkRead && current.errReads.length > 0) {
    return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（工具读取失败或被拒绝）` };
  }

  let readOriginLabel: string | null = null;
  if (hasCurrentFileRead) {
    readOriginLabel = '宿主工具实读';
  } else if (hasCurrentCommandRead) {
    readOriginLabel = '宿主脚本实读';
  } else if (hasAncestorOkRead) {
    readOriginLabel = '延续会话上游实读';
  }

  if (!readOriginLabel) {
    if (!subAnchor && wiredMaterialSnapshot) {
      return { verified: true, reason: '已核验：本轮输入快照已挂接（结构骨架）' };
    }
    if (context.isStreaming) {
      return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（生成中，待回合完成后按工具实读回执核验）` };
    }
    if (inProvenance) {
      return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（本轮工具未实读该文件）` };
    }
    return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（未命中本轮输入快照与工具实读回执）` };
  }

  if (!subAnchor) {
    return { verified: true, reason: `已核验：${readOriginLabel}` };
  }

  if (!subAnchor.validRange) {
    const label = subAnchor.kind === 'page' ? '页码范围无效' : subAnchor.kind === 'slide' ? '幻灯片页号无效' : '行号范围无效';
    return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（${label}）` };
  }

  const targetEnd = subAnchor.end ?? subAnchor.start;

  // 1. Check frozen structural bounds
  if (subAnchor.kind === 'page') {
    const limit = bounds?.pageCount ?? (sourceKind === 'pptx' ? bounds?.slideCount : undefined);
    if (typeof limit === 'number' && limit > 0 && targetEnd > limit) {
      return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（页码超出文档总页数 ${limit}）` };
    }
  } else if (subAnchor.kind === 'slide') {
    const limit = bounds?.slideCount ?? bounds?.pageCount;
    if (typeof limit === 'number' && limit > 0 && targetEnd > limit) {
      return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（幻灯片页号超出总页数 ${limit}）` };
    }
  } else if (subAnchor.kind === 'line') {
    const limit = bounds?.lineCount;
    if (typeof limit === 'number' && limit > 0 && targetEnd > limit) {
      return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（行号超出文档总行数 ${limit}）` };
    }
  }

  // 2. Check partial read window coverage when only sub-range file-reads exist (no whole-file read or script read)
  const combinedOkFileReads = [...current.okFileReads, ...ancestorOkFileReads];
  const hasOkScriptRead = hasCurrentCommandRead || ancestorOkCommandReads.length > 0;
  if (!hasOkScriptRead && combinedOkFileReads.length > 0) {
    if (subAnchor.kind === 'line') {
      const hasWholeFileRead = combinedOkFileReads.some(r => r.lineRange === undefined);
      if (!hasWholeFileRead) {
        const readLineRanges = combinedOkFileReads
          .map(r => r.lineRange)
          .filter((r): r is ToolReadReceiptRange => r !== undefined);
        if (!isRangeCoveredByIntervals(readLineRanges, subAnchor.start, targetEnd)) {
          return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（引用行号未在工具实读范围内）` };
        }
      }
    } else if (subAnchor.kind === 'page' || subAnchor.kind === 'slide') {
      const hasWholePageRead = combinedOkFileReads.some(r => r.pageRange === undefined);
      if (!hasWholePageRead) {
        const readPageRanges = combinedOkFileReads
          .map(r => r.pageRange)
          .filter((r): r is ToolReadReceiptRange => r !== undefined);
        if (!isRangeCoveredByIntervals(readPageRanges, subAnchor.start, targetEnd)) {
          return { verified: false, reason: `${SELF_ANNOTATED_PREFIX}（引用页码未在工具实读范围内）` };
        }
      }
    }
  }

  return {
    verified: true,
    reason: `已核验：${readOriginLabel}（${formatSubAnchorNote(subAnchor)}）`,
    anchor: toSourceAnchor(subAnchor),
  };
}

function findShortCodeEntryInProvenance(
  code: string,
  provenance: TurnProvenanceSnapshot | undefined,
): ShortCodeEntry | undefined {
  if (!provenance) return undefined;
  const direct = provenance.shortCodeIndex?.find(entry => entry.code === code);
  if (direct) return direct;
  // Backwards fallback if a handcrafted snapshot populated `shortCode` on nodes/mentions without `shortCodeIndex`
  const nodeHit = provenance.nodes.find(n => n.shortCode === code);
  if (nodeHit) {
    return {
      code,
      kind: nodeHit.kind === 'file' ? 'source' : (nodeHit.excerptSourceNodeId ? 'excerpt' : 'node'),
      nodeId: nodeHit.nodeId,
      label: nodeHit.title,
      ...(nodeHit.fileVersion ? { fileVersion: nodeHit.fileVersion } : {}),
      ...(nodeHit.excerptSourceNodeId ? { sourceNodeId: nodeHit.excerptSourceNodeId } : {}),
    };
  }
  const mentionHit = provenance.inlineWorkspaceMentions.find(m => m.shortCode === code);
  if (mentionHit) {
    return {
      code,
      kind: 'mention',
      ...(mentionHit.mountedNodeId ? { nodeId: mentionHit.mountedNodeId } : {}),
      label: mentionHit.path,
      workspacePath: mentionHit.path,
      ...(mentionHit.fileVersion ? { fileVersion: mentionHit.fileVersion } : {}),
      ...(mentionHit.isDirectory ? { isDirectory: true } : {}),
    };
  }
  return undefined;
}

function findShortCodeEntry(
  code: string,
  context: InlineCitationContext,
): { entry: ShortCodeEntry; originProvenance: TurnProvenanceSnapshot | undefined; inherited: boolean } | undefined {
  const direct = findShortCodeEntryInProvenance(code, context.provenance);
  if (direct) {
    return { entry: direct, originProvenance: context.provenance, inherited: false };
  }
  // In a Session Carry follow-up, if the current turn did not assign any short codes with this
  // S/E/M prefix, resolve inherited source/excerpt/mention short codes from nearest carried ancestor.
  const prefix = code[0];
  if (
    (prefix === 'S' || prefix === 'E' || prefix === 'M')
    && Array.isArray(context.carriedAncestorProvenances)
    && context.carriedAncestorProvenances.length > 0
  ) {
    const currentHasPrefix = Boolean(
      context.provenance?.shortCodeIndex?.some(item => item.code.startsWith(prefix))
      || context.provenance?.nodes.some(item => item.shortCode?.startsWith(prefix))
      || context.provenance?.inlineWorkspaceMentions.some(item => item.shortCode?.startsWith(prefix)),
    );
    if (!currentHasPrefix) {
      for (const ancestorProv of context.carriedAncestorProvenances) {
        const hit = findShortCodeEntryInProvenance(code, ancestorProv);
        if (hit && hit.kind !== 'node') {
          return { entry: hit, originProvenance: ancestorProv, inherited: true };
        }
      }
    }
  }
  return undefined;
}

function resolveShortCodeToken(
  raw: string,
  code: string,
  subAnchor: ParsedSubAnchor | undefined,
  context: InlineCitationContext,
): ResolvedInlineCitation {
  const matched = findShortCodeEntry(code, context);
  if (!matched) {
    return {
      raw,
      displayLabel: raw,
      code,
      targetKind: 'unknown',
      tier: 'self-annotated',
      reason: `${SELF_ANNOTATED_PREFIX}（未注册短码 ${code}）`,
    };
  }
  const { entry, originProvenance } = matched;
  const provenance = originProvenance ?? context.provenance;

  if (entry.kind === 'node') {
    const nodeSnap = entry.nodeId
      ? provenance?.nodes.find(n => n.nodeId === entry.nodeId)
      : undefined;
    if (!nodeSnap) {
      return {
        raw,
        displayLabel: raw,
        code,
        targetKind: 'node',
        tier: 'self-annotated',
        reason: `${SELF_ANNOTATED_PREFIX}（未命中本轮上游节点输入快照）`,
      };
    }
    if (subAnchor) {
      return {
        raw,
        displayLabel: raw,
        code,
        targetKind: 'node',
        tier: 'self-annotated',
        reason: `${SELF_ANNOTATED_PREFIX}（上游节点不支持页码/行号锚点）`,
      };
    }
    const modeNote = nodeSnap.passMode === 'session-carry' ? '延续会话' : '输出引用';
    return {
      raw,
      displayLabel: raw,
      code,
      targetKind: 'node',
      tier: 'verified',
      reason: `已核验：本轮输入快照（${modeNote}：${entry.label}）`,
      targetNodeId: nodeSnap.nodeId,
    };
  }

  if (entry.kind === 'excerpt') {
    const excerptMat = entry.nodeId
      ? provenance?.materials.find(m => m.kind === 'excerpt' && m.nodeId === entry.nodeId)
      : undefined;
    const nodeSnap = entry.nodeId
      ? provenance?.nodes.find(n => n.nodeId === entry.nodeId)
      : undefined;
    if (!excerptMat && !nodeSnap) {
      return {
        raw,
        displayLabel: raw,
        code,
        targetKind: 'excerpt',
        tier: 'self-annotated',
        reason: `${SELF_ANNOTATED_PREFIX}（未命中本轮资料摘录快照）`,
      };
    }
    if (subAnchor) {
      const a = entry.excerptAnchor;
      const matchesBound = Boolean(
        subAnchor.validRange
        && ((subAnchor.kind === 'page' && a?.page === subAnchor.start && (subAnchor.end === undefined || subAnchor.end === a.page))
          || (subAnchor.kind === 'slide' && a?.slideNumber === subAnchor.start && (subAnchor.end === undefined || subAnchor.end === a.slideNumber))
          || (subAnchor.kind === 'line' && a?.startLine === subAnchor.start && (a.endLine ?? a.startLine) === (subAnchor.end ?? subAnchor.start))),
      );
      if (!matchesBound) {
        return {
          raw,
          displayLabel: raw,
          code,
          targetKind: 'excerpt',
          tier: 'self-annotated',
          reason: `${SELF_ANNOTATED_PREFIX}（摘录锚点与冻结出处不一致）`,
        };
      }
    }
    return {
      raw,
      displayLabel: raw,
      code,
      targetKind: 'excerpt',
      tier: 'verified',
      reason: `已核验：本轮输入快照（资料摘录：${entry.label}）`,
      ...(entry.nodeId ? { targetNodeId: entry.nodeId } : {}),
      ...(entry.sourceNodeId ? { sourceNodeId: entry.sourceNodeId } : {}),
      ...(entry.entryId ? { entryId: entry.entryId } : {}),
      ...(entry.workspacePath ? { targetPath: entry.workspacePath } : {}),
      ...(entry.fileVersion ? { fileVersion: entry.fileVersion } : {}),
      ...(entry.sourceKind ? { sourceKind: entry.sourceKind } : {}),
      ...(entry.excerptAnchor ? { anchor: entry.excerptAnchor } : {}),
    };
  }

  // entry.kind === 'source' | 'mention'
  const candidatePaths = [entry.workspacePath, entry.companionCachePath].filter((p): p is string => Boolean(p));
  const liveMounted = !entry.nodeId && entry.workspacePath && context.nodes
    ? findMountedWorkspacePathNode(context.nodes, entry.workspacePath)
    : undefined;
  const resolvedNodeId = entry.nodeId ?? liveMounted?.id;
  const wiredMaterialSnapshot = entry.kind === 'source'
    && Boolean(
      entry.nodeId
      && provenance?.materials.some(m => m.kind === 'file-ref' && m.nodeId === entry.nodeId),
    );

  const check = validateFileAnchorAndReceipts({
    candidatePaths,
    isDirectory: entry.isDirectory === true,
    bounds: entry.bounds,
    sourceKind: entry.sourceKind,
    subAnchor,
    inProvenance: true,
    wiredMaterialSnapshot,
    context,
  });

  if (!check.verified) {
    return {
      raw,
      displayLabel: raw,
      code,
      targetKind: entry.kind,
      tier: 'self-annotated',
      reason: check.reason,
      ...(entry.workspacePath ? { targetPath: entry.workspacePath } : {}),
    };
  }

  return {
    raw,
    displayLabel: raw,
    code,
    targetKind: entry.kind,
    tier: 'verified',
    reason: check.reason,
    ...(resolvedNodeId ? { targetNodeId: resolvedNodeId } : {}),
    ...(entry.entryId ? { entryId: entry.entryId } : {}),
    ...(entry.workspacePath ? { targetPath: entry.workspacePath } : {}),
    ...(entry.fileVersion ? { fileVersion: entry.fileVersion } : {}),
    ...(entry.sourceKind ? { sourceKind: entry.sourceKind } : {}),
    ...(check.anchor ? { anchor: check.anchor } : {}),
  };
}

function collectKnownWorkspacePaths(context: InlineCitationContext): Set<string> {
  const known = new Set<string>();
  const add = (raw?: string) => {
    const norm = normalizeReceiptWorkspacePath(raw, context.workspaceRoot);
    if (norm) known.add(norm);
  };
  const allProvenances = [
    ...(context.provenance ? [context.provenance] : []),
    ...(context.carriedAncestorProvenances ?? []),
  ];
  for (const prov of allProvenances) {
    for (const entry of prov.shortCodeIndex ?? []) {
      add(entry.workspacePath);
      add(entry.companionCachePath);
    }
    for (const mention of prov.inlineWorkspaceMentions ?? []) {
      add(mention.path);
    }
    for (const mat of prov.materials ?? []) {
      if (mat.kind === 'file-ref') add(mat.resolvedPath);
      if (mat.kind === 'excerpt') add(mat.persistedPath);
    }
  }
  const allReceipts = [
    ...(context.toolReadReceipt ? [context.toolReadReceipt] : []),
    ...(context.carriedAncestorReceipts ?? []),
  ];
  for (const rec of allReceipts) {
    for (const entry of rec.entries ?? []) {
      if (entry.kind === 'file-read') add(entry.path);
    }
  }
  return known;
}

function resolveMemoryReceiptToken(
  raw: string,
  prefix: 'TM' | 'KF',
  targetId: string,
  context: InlineCitationContext,
): ResolvedInlineCitation {
  const filter = prefix === 'TM' ? { entryId: targetId } : { keyframeId: targetId };
  const findVerifiedReceiptEntry = (receipt: TurnToolReadReceipt | undefined): ToolReadReceiptEntry | undefined => {
    if (!receipt || !hasVerifiedMemoryRead(receipt, filter)) return undefined;
    return receipt.entries.find(entry => (
      entry.kind === 'memory-read'
      && entry.status === 'ok'
      && (prefix === 'TM'
        ? (entry.memoryEntryIds ?? []).includes(targetId)
        : (entry.keyframeIds ?? []).includes(targetId))
    ));
  };

  const directHit = findVerifiedReceiptEntry(context.toolReadReceipt);
  const ancestorHit = !directHit && Array.isArray(context.carriedAncestorReceipts)
    ? context.carriedAncestorReceipts.map(findVerifiedReceiptEntry).find((item): item is ToolReadReceiptEntry => Boolean(item))
    : undefined;
  const hit = directHit ?? ancestorHit;

  if (hit) {
    const scopeLabel = directHit ? '本轮实读回执' : '延续会话上游实读回执';
    const appDetail = hit.apps && hit.apps.length > 0 ? ` · ${hit.apps.join('、')}` : '';
    const kindLabel = prefix === 'TM' ? '桌面时间轴记忆条目' : '桌面时间轴关键帧';
    return {
      raw,
      displayLabel: raw,
      code: `${prefix}:${targetId}`,
      targetKind: 'memory',
      tier: 'verified',
      reason: `已核验：${scopeLabel}（${kindLabel}${appDetail}）`,
      entryId: targetId,
    };
  }

  const label = prefix === 'TM' ? `时间轴条目 ${targetId}` : `关键帧 ${targetId}`;
  const reason = context.isStreaming && !context.toolReadReceipt
    ? `${SELF_ANNOTATED_PREFIX}（本轮实读回执尚未生成）`
    : `${SELF_ANNOTATED_PREFIX}（实读回执未命中${label}或读取已被策略阻断）`;
  return {
    raw,
    displayLabel: raw,
    code: `${prefix}:${targetId}`,
    targetKind: 'memory',
    tier: 'self-annotated',
    reason,
    entryId: targetId,
  };
}

function resolveWorkspacePathToken(
  raw: string,
  rawPath: string,
  isDirectory: boolean,
  subAnchor: ParsedSubAnchor | undefined,
  context: InlineCitationContext,
): ResolvedInlineCitation | null {
  const validated = validateWorkspacePathDraft(rawPath);
  if (!validated.valid || !validated.normalized) return null;
  const normPath = normalizeReceiptWorkspacePath(validated.normalized, context.workspaceRoot) ?? validated.normalized;

  // Look up matching ShortCodeEntry across current turn and carried ancestors (for frozen bounds, companionCachePath, fileVersion, mounted nodeId)
  const searchProvenances = [
    ...(context.provenance ? [context.provenance] : []),
    ...(context.carriedAncestorProvenances ?? []),
  ];
  let matchedEntry: ShortCodeEntry | undefined;
  for (const prov of searchProvenances) {
    matchedEntry = prov.shortCodeIndex?.find(entry => (
      (entry.kind === 'source' || entry.kind === 'mention')
      && (
        (entry.workspacePath && normalizeReceiptWorkspacePath(entry.workspacePath, context.workspaceRoot) === normPath)
        || (entry.companionCachePath && normalizeReceiptWorkspacePath(entry.companionCachePath, context.workspaceRoot) === normPath)
      )
    ));
    if (matchedEntry) break;
  }
  const inProvenance = Boolean(
    matchedEntry
    || context.provenance?.inlineWorkspaceMentions.some(
      m => normalizeReceiptWorkspacePath(m.path, context.workspaceRoot) === normPath,
    )
    || context.provenance?.materials.some(
      m => (m.kind === 'file-ref' && normalizeReceiptWorkspacePath(m.resolvedPath, context.workspaceRoot) === normPath)
        || (m.kind === 'excerpt' && normalizeReceiptWorkspacePath(m.persistedPath, context.workspaceRoot) === normPath),
    ),
  );

  const liveMounted = context.nodes ? findMountedWorkspacePathNode(context.nodes, normPath) : undefined;
  const liveBounds = !matchedEntry?.bounds && liveMounted ? extractNodeBounds(liveMounted) : undefined;
  const effectiveBounds = matchedEntry?.bounds ?? liveBounds;
  const effectiveSourceKind = matchedEntry?.sourceKind
    ?? inferSourceFormat((liveMounted?.data.materialPreview as CanvasMaterialPreview | undefined)?.kind, normPath);
  const candidatePaths = [
    normPath,
    ...(matchedEntry?.workspacePath ? [matchedEntry.workspacePath] : []),
    ...(matchedEntry?.companionCachePath ? [matchedEntry.companionCachePath] : []),
  ];

  const check = validateFileAnchorAndReceipts({
    candidatePaths,
    isDirectory: isDirectory || matchedEntry?.isDirectory === true,
    bounds: effectiveBounds,
    sourceKind: effectiveSourceKind,
    subAnchor,
    inProvenance,
    context,
  });

  if (!check.verified) {
    return {
      raw,
      displayLabel: raw,
      ...(matchedEntry?.code ? { code: matchedEntry.code } : {}),
      targetKind: 'path',
      tier: 'self-annotated',
      reason: check.reason,
      targetPath: normPath,
    };
  }

  const targetNodeId = matchedEntry?.nodeId ?? liveMounted?.id;
  const fileVersion = matchedEntry?.fileVersion
    ?? (typeof liveMounted?.data.fileVersion === 'string' && liveMounted.data.fileVersion.trim()
      ? liveMounted.data.fileVersion.trim()
      : undefined);

  return {
    raw,
    displayLabel: raw,
    ...(matchedEntry?.code ? { code: matchedEntry.code } : {}),
    targetKind: 'path',
    tier: 'verified',
    reason: check.reason,
    ...(targetNodeId ? { targetNodeId } : {}),
    ...(matchedEntry?.entryId ? { entryId: matchedEntry.entryId } : {}),
    targetPath: normPath,
    ...(fileVersion ? { fileVersion } : {}),
    ...(effectiveSourceKind ? { sourceKind: effectiveSourceKind } : {}),
    ...(check.anchor ? { anchor: check.anchor } : {}),
  };
}

/**
 * Split a plain prose string (already outside code, math, links, and footnotes) into text and
 * resolved inline citation tokens (`[N1]`, `[S1:p3]`, `[S1:L10-20]`, `[S1:s2]`, `[E1]`, `[M1]`, `@path`).
 * Incomplete trailing tokens (e.g. during live streaming) stay plain text cleanly.
 */
export function tokenizeInlineCitations(
  text: string,
  context: InlineCitationContext,
): InlineCitationSegment[] {
  if (!text || (!text.includes('[') && !text.includes('@'))) {
    return text ? [{ type: 'text', text }] : [];
  }

  const knownPaths = text.includes('@') ? collectKnownWorkspacePaths(context) : undefined;
  const segments: InlineCitationSegment[] = [];
  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.type === 'text') prev.text += chunk;
    else segments.push({ type: 'text', text: chunk });
  };

  let cursor = 0;
  COMBINED_CITATION_SCAN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = COMBINED_CITATION_SCAN_RE.exec(text)) !== null) {
    const startIdx = match.index;
    let endIdx = startIdx + match[0].length;

    // Branch 1: `[CODE(:anchor)?]`
    if (match[1]) {
      const code = match[1];
      const subAnchor = parseSubAnchor(match[2], match[3], match[4]);
      const resolved = resolveShortCodeToken(match[0], code, subAnchor, context);
      if (startIdx > cursor) pushText(text.slice(cursor, startIdx));
      segments.push({ type: 'citation', citation: resolved });
      cursor = endIdx;
      continue;
    }

    // Branch 4: `[TM:<entryId>]` / `[KF:<keyframeId>]`
    if (match[13] && match[14]) {
      const prefix = match[13] as 'TM' | 'KF';
      const resolved = resolveMemoryReceiptToken(match[0], prefix, match[14], context);
      if (startIdx > cursor) pushText(text.slice(cursor, startIdx));
      segments.push({ type: 'citation', citation: resolved });
      cursor = endIdx;
      continue;
    }

    // Branch 2 & 3: `@"path"` or `@path`
    if (startIdx > 0 && EMAIL_PRECEDING_CHAR_RE.test(text[startIdx - 1])) {
      continue;
    }

    const isQuoted = match[5] !== undefined;
    let rawPath = isQuoted ? match[5] : (match[9] ?? '');
    const subAnchor = isQuoted
      ? parseSubAnchor(match[6], match[7], match[8])
      : parseSubAnchor(match[10], match[11], match[12]);
    let rawToken = match[0];

    // Strip sentence-ending trailing dots on bare `@path` when no sub-anchor follows
    if (!isQuoted && !subAnchor) {
      let strippedDots = 0;
      while (rawPath.length > 1 && rawPath.endsWith('.')) {
        rawPath = rawPath.slice(0, -1);
        strippedDots += 1;
      }
      if (strippedDots > 0) {
        rawToken = rawToken.slice(0, rawToken.length - strippedDots);
        endIdx -= strippedDots;
      }
    }

    const isDirectory = rawPath.endsWith('/');
    const trimmedPath = isDirectory ? rawPath.replace(/\/+$/, '') : rawPath.trim();
    if (!trimmedPath) continue;

    if (!isQuoted && !isDirectory && !PLAUSIBLE_BARE_PATH_RE.test(trimmedPath)) {
      if (!knownPaths || !knownPaths.has(trimmedPath)) {
        continue;
      }
    }

    const resolved = resolveWorkspacePathToken(rawToken, trimmedPath, isDirectory, subAnchor, context);
    if (!resolved) continue;

    if (startIdx > cursor) pushText(text.slice(cursor, startIdx));
    segments.push({ type: 'citation', citation: resolved });
    cursor = endIdx;
  }

  if (cursor < text.length) pushText(text.slice(cursor));
  return segments;
}

/**
 * Resolve a single standalone inline citation token (`[N1]`, `[S1:p3]`, `[S1:L10-20]`, `[E1]`, `@path`).
 * Returns `null` if the string is not a valid citation token.
 */
export function resolveInlineCitation(
  rawToken: string,
  context: InlineCitationContext,
): ResolvedInlineCitation | null {
  const trimmed = rawToken.trim();
  if (!trimmed) return null;
  const segments = tokenizeInlineCitations(trimmed, context);
  if (segments.length === 1 && segments[0].type === 'citation') {
    return segments[0].citation;
  }
  return null;
}

function walkMarkdownInlinesForCitations(
  inlines: readonly MarkdownInline[],
  context: InlineCitationContext,
  out: ResolvedInlineCitation[],
): void {
  for (const node of inlines) {
    switch (node.type) {
      case 'text': {
        for (const seg of tokenizeInlineCitations(node.text, context)) {
          if (seg.type === 'citation') out.push(seg.citation);
        }
        break;
      }
      case 'strong':
      case 'em':
      case 'del':
      case 'sup':
      case 'sub':
        walkMarkdownInlinesForCitations(node.children, context, out);
        break;
      // Strictly immune AST nodes: NEVER extract citations inside code, math, links, footnotes, or images!
      case 'code':
      case 'math':
      case 'link':
      case 'rel-path':
      case 'footnote-ref':
      case 'image-alt':
      case 'br':
        break;
    }
  }
}

function walkMarkdownListForCitations(
  list: MarkdownListBlock,
  context: InlineCitationContext,
  out: ResolvedInlineCitation[],
): void {
  for (const item of list.items) {
    walkMarkdownInlinesForCitations(item.children, context, out);
    if (item.sublists) {
      for (const sub of item.sublists) {
        walkMarkdownListForCitations(sub, context, out);
      }
    }
  }
}

function walkMarkdownBlocksForCitations(
  blocks: readonly MarkdownBlock[],
  context: InlineCitationContext,
  out: ResolvedInlineCitation[],
): void {
  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
      case 'paragraph':
        walkMarkdownInlinesForCitations(block.children, context, out);
        break;
      case 'blockquote':
        walkMarkdownBlocksForCitations(block.blocks, context, out);
        break;
      case 'list':
        walkMarkdownListForCitations(block, context, out);
        break;
      case 'table':
        for (const cell of block.headers) walkMarkdownInlinesForCitations(cell, context, out);
        for (const row of block.rows) {
          for (const cell of row) walkMarkdownInlinesForCitations(cell, context, out);
        }
        break;
      case 'footnotes':
        for (const fn of block.items) walkMarkdownBlocksForCitations(fn.blocks, context, out);
        break;
      // Strictly immune block nodes: fenced code blocks, math blocks, and hr
      case 'code':
      case 'math-block':
      case 'hr':
        break;
    }
  }
}

/**
 * Extract all inline citations from Markdown prose via the safe Markdown AST,
 * strictly ignoring inline code, fenced code blocks, math, links, footnotes, and images.
 */
export function extractInlineCitations(
  markdownText: string,
  context: InlineCitationContext,
): ResolvedInlineCitation[] {
  if (!markdownText || (!markdownText.includes('[') && !markdownText.includes('@'))) return [];
  const blocks = parseSafeMarkdown(markdownText);
  const out: ResolvedInlineCitation[] = [];
  walkMarkdownBlocksForCitations(blocks, context, out);
  return out;
}

