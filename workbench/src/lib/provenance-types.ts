import type {
  FrozenTableCitation,
  MaterialKind,
  MaterialStructuralRange,
  SourceExcerptAnchor,
  SourceExcerptFormat,
  WorkspacePathStatus,
} from './materials/types.ts';
import type { ContextPassMode, StepKind } from './model.ts';
import type { ResearchMaterialSnapshot } from './research-material-snapshot.ts';

export type ShortCodeTargetKind = 'node' | 'source' | 'excerpt' | 'mention';

export interface ShortCodeStructuralBounds {
  pageCount?: number;
  lineCount?: number;
  slideCount?: number;
}

export interface ShortCodeEntry {
  code: string;
  kind: ShortCodeTargetKind;
  nodeId?: string;
  label: string;
  workspacePath?: string;
  companionCachePath?: string;
  /** Structural bounds frozen at send time for anchor validation. */
  bounds?: ShortCodeStructuralBounds;
  /** Pre-bound excerpt anchor when kind === 'excerpt'. */
  excerptAnchor?: SourceExcerptAnchor;
  /** Originating Reference Source node ID when kind === 'excerpt'. */
  sourceNodeId?: string;
  /** Folder child entry ID when referencing a folder entry or excerpt. */
  entryId?: string;
  /** Frozen source version fingerprint/hash. */
  fileVersion?: string;
  /** Normalized source format hint for reader navigation. */
  sourceKind?: SourceExcerptFormat;
  /** True when the workspace path refers to a directory. */
  isDirectory?: boolean;
}

export interface TurnInputNodeSnapshot {
  nodeId: string;
  passMode: ContextPassMode;
  shortCode?: string;
  title: string;
  kind?: StepKind;
  fileVersion?: string;
  artifactPaths?: string[];
  excerptSourceNodeId?: string;
}

export interface TurnInlineMentionSnapshot {
  path: string;
  isDirectory: boolean;
  shortCode?: string;
  mountedNodeId?: string;
  fileVersion?: string;
}

export interface TurnProvenanceSnapshot {
  version: 1;
  capturedAt: string;
  carryParentNodeId?: string;
  carryParentSessionId?: string;
  strategyKind: 'continue' | 'fork' | 'create';
  nodes: TurnInputNodeSnapshot[];
  materials: ResearchMaterialSnapshot[];
  inlineWorkspaceMentions: TurnInlineMentionSnapshot[];
  /** Deterministic short-code index entries frozen at send time (Slice 3 / #112). */
  shortCodeIndex?: ShortCodeEntry[];
}

export type ToolReadReceiptKind =
  | 'file-read'
  | 'command'
  | 'evidence'
  | 'artifact-write'
  | 'mcp-read'
  | 'memory-read'
  | 'screen-ink-snapshot';

export type ToolReadReceiptProvenance =
  | 'workspace'
  | 'external/not_evidence'
  | 'desktop-timeline-memory'
  | 'screen-ink';

export interface ToolReadReceiptRange {
  start: number;
  end: number;
}

export interface ToolReadReceiptTimeRange {
  start?: string;
  end?: string;
}

export interface ToolReadReceiptEntry {
  id: string;
  kind: ToolReadReceiptKind;
  tool: string;
  status: 'ok' | 'error';
  /** Normalized workspace-relative path when kind is file-read or artifact-write */
  path?: string;
  /** Optional 1-based inclusive line range actually read by tool */
  lineRange?: ToolReadReceiptRange;
  /** Optional 1-based inclusive page/slide range read by tool */
  pageRange?: ToolReadReceiptRange;
  /** Concise command/script/evidence/MCP/memory/screen-ink summary */
  summary?: string;
  /** Evidence record ID when kind === 'evidence' */
  evidenceRecordId?: string;
  /** Provenance classification; MCP external calls are strictly 'external/not_evidence' (ADR-0019). */
  provenance?: ToolReadReceiptProvenance;
  /** Parsed MCP serverName when kind === 'mcp-read' */
  mcpServer?: string;
  /** Parsed raw MCP tool name when kind === 'mcp-read' */
  mcpTool?: string;
  /** Application names covered by Desktop Timeline Memory or Screen Ink reads (ADR-0040 / ADR-0041) */
  apps?: string[];
  /** Query or capture ISO time range for Desktop Timeline Memory or Screen Ink snapshots */
  timeRange?: ToolReadReceiptTimeRange;
  /** Matched or read Desktop Timeline Memory record IDs */
  memoryEntryIds?: string[];
  /** Matched or read sparse keyframe IDs */
  keyframeIds?: string[];
  /** Screen Ink composite snapshot ID when kind === 'screen-ink-snapshot' */
  snapshotId?: string;
  /** Screen Ink snapshot source descriptor (e.g. 'user-ink-composite' or display/window source) */
  snapshotSource?: string;
  /** Concise failure diagnostic when status === 'error' */
  errorDetail?: string;
}

export interface TurnToolReadReceipt {
  version: 1;
  sessionId: string;
  turn?: number;
  extractedAt: string;
  entries: ToolReadReceiptEntry[];
}

const VALID_STEP_KINDS = new Set<string>(['thought', 'note', 'link', 'file', 'frame', 'human', 'prompt']);
const VALID_PATH_STATUSES = new Set<string>(['matched', 'ambiguous', 'unmatched', 'missing']);
const MAX_EXCERPT_SNIPPET_CHARS = 1200;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function sanitizeFrozenTable(raw: unknown): FrozenTableCitation | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const nodeId = nonEmptyString(rec.nodeId);
  const name = nonEmptyString(rec.name);
  if (!nodeId || !name) return undefined;
  const fieldPositions = Array.isArray(rec.fieldPositions)
    ? rec.fieldPositions.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0)
    : [];
  const header = Array.isArray(rec.header)
    ? rec.header.filter((v): v is string => typeof v === 'string')
    : [];
  const rowCount = typeof rec.rowCount === 'number' && Number.isFinite(rec.rowCount) && rec.rowCount >= 0
    ? rec.rowCount
    : 0;
  const entryId = nonEmptyString(rec.entryId);
  const sheetName = nonEmptyString(rec.sheetName);
  return {
    nodeId,
    ...(entryId ? { entryId } : {}),
    name,
    ...(sheetName ? { sheetName } : {}),
    fieldPositions,
    header,
    rowCount,
  };
}

function sanitizeStructuralRange(raw: unknown): MaterialStructuralRange | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const pageRanges = Array.isArray(rec.pageRanges)
    ? rec.pageRanges
        .map(item => asRecord(item))
        .filter((item): item is Record<string, unknown> =>
          item !== null
          && typeof item.start === 'number' && Number.isInteger(item.start) && item.start >= 1
          && typeof item.end === 'number' && Number.isInteger(item.end) && item.end >= item.start,
        )
        .map(item => ({ start: item.start as number, end: item.end as number }))
    : undefined;
  const activeSheet = nonEmptyString(rec.activeSheet);
  if ((!pageRanges || pageRanges.length === 0) && !activeSheet) return undefined;
  return {
    ...(pageRanges && pageRanges.length > 0 ? { pageRanges } : {}),
    ...(activeSheet ? { activeSheet } : {}),
  };
}

function sanitizeExcerptProvenance(raw: unknown): Record<string, unknown> {
  const rec = asRecord(raw);
  if (!rec) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    // Never cache raw base64 images or full document text inside the graph provenance snapshot.
    if (key === 'image' || key === 'rows' || key === 'content' || key === 'body') continue;
    if (typeof value === 'string' && value.startsWith('data:image/')) continue;
    if (key === 'snapshotText' && typeof value === 'string') {
      out[key] = value.length > MAX_EXCERPT_SNIPPET_CHARS
        ? `${value.slice(0, MAX_EXCERPT_SNIPPET_CHARS)}…`
        : value;
      continue;
    }
    if (key === 'anchor') {
      const anchorRec = asRecord(value);
      if (anchorRec) {
        const cleanAnchor: Record<string, unknown> = {};
        for (const [ak, av] of Object.entries(anchorRec)) {
          if (typeof av === 'string' && av.startsWith('data:image/')) continue;
          cleanAnchor[ak] = structuredClone(av);
        }
        out.anchor = cleanAnchor;
      }
      continue;
    }
    out[key] = structuredClone(value);
  }
  return out;
}

export function sanitizeMaterialSnapshotForProvenance(raw: unknown): ResearchMaterialSnapshot | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const kind = rec.kind;
  const nodeId = nonEmptyString(rec.nodeId);
  if (!nodeId) return undefined;

  if (kind === 'file-ref') {
    const name = typeof rec.name === 'string' ? rec.name : '';
    const mention = typeof rec.mention === 'string' ? rec.mention : '';
    const summary = typeof rec.summary === 'string' ? rec.summary : '';
    const resolvedPath = typeof rec.resolvedPath === 'string' ? rec.resolvedPath : '';
    const pathStatus: WorkspacePathStatus = VALID_PATH_STATUSES.has(String(rec.pathStatus))
      ? (rec.pathStatus as WorkspacePathStatus)
      : 'matched';
    const isDirectory = rec.isDirectory === true;
    const selectedColumns = Array.isArray(rec.selectedColumns)
      ? rec.selectedColumns.filter((v): v is string => typeof v === 'string')
      : [];
    const materialKind = nonEmptyString(rec.materialKind) as MaterialKind | undefined;
    const frozenTable = sanitizeFrozenTable(rec.frozenTable);
    const frozenTables = Array.isArray(rec.frozenTables)
      ? rec.frozenTables.map(sanitizeFrozenTable).filter((v): v is FrozenTableCitation => v !== undefined)
      : undefined;
    const structuralRange = sanitizeStructuralRange(rec.structuralRange);
    const pageCount = typeof rec.pageCount === 'number' && Number.isFinite(rec.pageCount) && rec.pageCount > 0
      ? rec.pageCount
      : undefined;
    const version = nonEmptyString(rec.version);
    const entryCount = typeof rec.entryCount === 'number' && Number.isFinite(rec.entryCount) && rec.entryCount >= 0
      ? rec.entryCount
      : undefined;
    return {
      kind: 'file-ref',
      nodeId,
      name,
      mention,
      summary,
      resolvedPath,
      pathStatus,
      isDirectory,
      selectedColumns,
      ...(materialKind ? { materialKind } : {}),
      ...(frozenTable ? { frozenTable } : {}),
      ...(frozenTables && frozenTables.length > 0 ? { frozenTables } : {}),
      ...(structuralRange ? { structuralRange } : {}),
      ...(pageCount !== undefined ? { pageCount } : {}),
      ...(version ? { version } : {}),
      ...(entryCount !== undefined ? { entryCount } : {}),
    };
  }

  if (kind === 'unavailable') {
    const name = typeof rec.name === 'string' ? rec.name : '';
    const explanation = typeof rec.explanation === 'string' ? rec.explanation : '';
    const mention = nonEmptyString(rec.mention);
    const selectedColumns = Array.isArray(rec.selectedColumns)
      ? rec.selectedColumns.filter((v): v is string => typeof v === 'string')
      : [];
    return {
      kind: 'unavailable',
      nodeId,
      name,
      ...(mention ? { mention } : {}),
      explanation,
      selectedColumns,
    };
  }

  if (kind === 'excerpt') {
    const rawText = typeof rec.text === 'string' ? rec.text : '';
    const text = rawText.length > MAX_EXCERPT_SNIPPET_CHARS
      ? `${rawText.slice(0, MAX_EXCERPT_SNIPPET_CHARS)}…`
      : rawText;
    const persistedPath = nonEmptyString(rec.persistedPath);
    const mention = nonEmptyString(rec.mention);
    return {
      kind: 'excerpt',
      nodeId,
      text,
      provenance: sanitizeExcerptProvenance(rec.provenance),
      ...(persistedPath ? { persistedPath } : {}),
      ...(mention ? { mention } : {}),
    };
  }

  return undefined;
}

export function sanitizeTurnProvenanceSnapshot(raw: unknown): TurnProvenanceSnapshot | undefined {
  const rec = asRecord(raw);
  if (!rec || rec.version !== 1) return undefined;
  const capturedAt = nonEmptyString(rec.capturedAt);
  const strategyKind = rec.strategyKind;
  if (!capturedAt || (strategyKind !== 'continue' && strategyKind !== 'fork' && strategyKind !== 'create')) {
    return undefined;
  }
  if (!Array.isArray(rec.nodes) || !Array.isArray(rec.materials) || !Array.isArray(rec.inlineWorkspaceMentions)) {
    return undefined;
  }

  const nodes: TurnInputNodeSnapshot[] = [];
  for (const item of rec.nodes) {
    const entry = asRecord(item);
    if (!entry) continue;
    const nodeId = nonEmptyString(entry.nodeId);
    const passMode = entry.passMode;
    if (!nodeId || (passMode !== 'session-carry' && passMode !== 'output-citation')) continue;
    const title = typeof entry.title === 'string' ? entry.title : nodeId;
    const shortCode = nonEmptyString(entry.shortCode);
    const kind = typeof entry.kind === 'string' && VALID_STEP_KINDS.has(entry.kind)
      ? (entry.kind as StepKind)
      : undefined;
    const fileVersion = nonEmptyString(entry.fileVersion);
    const artifactPaths = Array.isArray(entry.artifactPaths)
      ? entry.artifactPaths.map(nonEmptyString).filter((v): v is string => v !== undefined)
      : undefined;
    const excerptSourceNodeId = nonEmptyString(entry.excerptSourceNodeId);
    nodes.push({
      nodeId,
      passMode,
      ...(shortCode ? { shortCode } : {}),
      title,
      ...(kind ? { kind } : {}),
      ...(fileVersion ? { fileVersion } : {}),
      ...(artifactPaths && artifactPaths.length > 0 ? { artifactPaths } : {}),
      ...(excerptSourceNodeId ? { excerptSourceNodeId } : {}),
    });
  }

  const materials: ResearchMaterialSnapshot[] = [];
  for (const item of rec.materials) {
    const clean = sanitizeMaterialSnapshotForProvenance(item);
    if (clean) materials.push(clean);
  }

  const inlineWorkspaceMentions: TurnInlineMentionSnapshot[] = [];
  for (const item of rec.inlineWorkspaceMentions) {
    const entry = asRecord(item);
    if (!entry) continue;
    const path = nonEmptyString(entry.path);
    if (!path) continue;
    const isDirectory = entry.isDirectory === true;
    const shortCode = nonEmptyString(entry.shortCode);
    const mountedNodeId = nonEmptyString(entry.mountedNodeId);
    const fileVersion = nonEmptyString(entry.fileVersion);
    inlineWorkspaceMentions.push({
      path,
      isDirectory,
      ...(shortCode ? { shortCode } : {}),
      ...(mountedNodeId ? { mountedNodeId } : {}),
      ...(fileVersion ? { fileVersion } : {}),
    });
  }

  const carryParentNodeId = nonEmptyString(rec.carryParentNodeId);
  const carryParentSessionId = nonEmptyString(rec.carryParentSessionId);
  const shortCodeIndex = Array.isArray(rec.shortCodeIndex)
    ? rec.shortCodeIndex
        .map(sanitizeShortCodeEntry)
        .filter((item): item is ShortCodeEntry => item !== undefined)
    : undefined;

  return {
    version: 1,
    capturedAt,
    ...(carryParentNodeId ? { carryParentNodeId } : {}),
    ...(carryParentSessionId ? { carryParentSessionId } : {}),
    strategyKind,
    nodes,
    materials,
    inlineWorkspaceMentions,
    ...(shortCodeIndex && shortCodeIndex.length > 0 ? { shortCodeIndex } : {}),
  };
}

const VALID_SHORT_CODE_KINDS = new Set<string>(['node', 'source', 'excerpt', 'mention']);
const VALID_SOURCE_FORMATS = new Set<string>(['pdf', 'md', 'txt', 'html', 'docx', 'pptx', 'file']);
const VALID_SHORT_CODE_RE = /^[NSEM][1-9]\d*$/;

function positiveIntOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function sanitizeShortCodeBounds(raw: unknown): ShortCodeStructuralBounds | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const pageCount = positiveIntOrUndefined(rec.pageCount);
  const lineCount = positiveIntOrUndefined(rec.lineCount);
  const slideCount = positiveIntOrUndefined(rec.slideCount);
  if (pageCount === undefined && lineCount === undefined && slideCount === undefined) return undefined;
  return {
    ...(pageCount !== undefined ? { pageCount } : {}),
    ...(lineCount !== undefined ? { lineCount } : {}),
    ...(slideCount !== undefined ? { slideCount } : {}),
  };
}

function sanitizeExcerptAnchorForShortCode(raw: unknown): SourceExcerptAnchor | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const page = positiveIntOrUndefined(rec.page);
  const startLine = positiveIntOrUndefined(rec.startLine);
  const endLineRaw = positiveIntOrUndefined(rec.endLine);
  const endLine = endLineRaw !== undefined && (startLine === undefined || endLineRaw >= startLine)
    ? endLineRaw
    : undefined;
  const slideNumber = positiveIntOrUndefined(rec.slideNumber);
  const blockIndex = typeof rec.blockIndex === 'number' && Number.isInteger(rec.blockIndex) && rec.blockIndex >= 0
    ? rec.blockIndex
    : undefined;
  const headingId = nonEmptyString(rec.headingId);
  const headingText = nonEmptyString(rec.headingText);
  const sectionTitle = nonEmptyString(rec.sectionTitle);
  const quoteRaw = nonEmptyString(rec.quote);
  const quote = quoteRaw && !quoteRaw.startsWith('data:image/')
    ? (quoteRaw.length > 240 ? `${quoteRaw.slice(0, 240)}…` : quoteRaw)
    : undefined;
  const rects = Array.isArray(rec.rects)
    ? rec.rects
        .map(item => asRecord(item))
        .filter((item): item is Record<string, unknown> =>
          item !== null
          && typeof item.x === 'number' && Number.isFinite(item.x)
          && typeof item.y === 'number' && Number.isFinite(item.y)
          && typeof item.w === 'number' && Number.isFinite(item.w)
          && typeof item.h === 'number' && Number.isFinite(item.h),
        )
        .map(item => ({
          x: item.x as number,
          y: item.y as number,
          w: item.w as number,
          h: item.h as number,
        }))
    : undefined;
  const rawRect = asRecord(rec.rect);
  const rect = rawRect
    && typeof rawRect.x === 'number' && Number.isFinite(rawRect.x)
    && typeof rawRect.y === 'number' && Number.isFinite(rawRect.y)
    && typeof rawRect.width === 'number' && Number.isFinite(rawRect.width)
    && typeof rawRect.height === 'number' && Number.isFinite(rawRect.height)
    ? {
        x: rawRect.x,
        y: rawRect.y,
        width: rawRect.width,
        height: rawRect.height,
      }
    : undefined;

  const clean: SourceExcerptAnchor = {
    ...(page !== undefined ? { page } : {}),
    ...(rects && rects.length > 0 ? { rects } : {}),
    ...(rect ? { rect } : {}),
    ...(headingId ? { headingId } : {}),
    ...(headingText ? { headingText } : {}),
    ...(sectionTitle ? { sectionTitle } : {}),
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(slideNumber !== undefined ? { slideNumber } : {}),
    ...(blockIndex !== undefined ? { blockIndex } : {}),
    ...(quote ? { quote } : {}),
  };
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function sanitizeShortCodeEntry(raw: unknown): ShortCodeEntry | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const code = nonEmptyString(rec.code);
  if (!code || !VALID_SHORT_CODE_RE.test(code)) return undefined;
  const kind = typeof rec.kind === 'string' && VALID_SHORT_CODE_KINDS.has(rec.kind)
    ? (rec.kind as ShortCodeTargetKind)
    : undefined;
  const label = nonEmptyString(rec.label);
  if (!kind || !label) return undefined;

  const nodeId = nonEmptyString(rec.nodeId);
  const workspacePath = nonEmptyString(rec.workspacePath);
  const companionCachePath = nonEmptyString(rec.companionCachePath);
  const bounds = sanitizeShortCodeBounds(rec.bounds);
  const excerptAnchor = sanitizeExcerptAnchorForShortCode(rec.excerptAnchor);
  const sourceNodeId = nonEmptyString(rec.sourceNodeId);
  const entryId = nonEmptyString(rec.entryId);
  const fileVersion = nonEmptyString(rec.fileVersion);
  const sourceKind = typeof rec.sourceKind === 'string' && VALID_SOURCE_FORMATS.has(rec.sourceKind)
    ? (rec.sourceKind as SourceExcerptFormat)
    : undefined;
  const isDirectory = rec.isDirectory === true ? true : undefined;

  return {
    code,
    kind,
    ...(nodeId ? { nodeId } : {}),
    label,
    ...(workspacePath ? { workspacePath } : {}),
    ...(companionCachePath ? { companionCachePath } : {}),
    ...(bounds ? { bounds } : {}),
    ...(excerptAnchor ? { excerptAnchor } : {}),
    ...(sourceNodeId ? { sourceNodeId } : {}),
    ...(entryId ? { entryId } : {}),
    ...(fileVersion ? { fileVersion } : {}),
    ...(sourceKind ? { sourceKind } : {}),
    ...(isDirectory ? { isDirectory } : {}),
  };
}

const VALID_RECEIPT_KINDS = new Set<string>([
  'file-read',
  'command',
  'evidence',
  'artifact-write',
  'mcp-read',
  'memory-read',
  'screen-ink-snapshot',
]);
const VALID_RECEIPT_PROVENANCES = new Set<string>([
  'workspace',
  'external/not_evidence',
  'desktop-timeline-memory',
  'screen-ink',
]);

function sanitizeReceiptRange(raw: unknown): ToolReadReceiptRange | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  if (typeof rec.start !== 'number' || !Number.isInteger(rec.start) || rec.start < 1) return undefined;
  if (typeof rec.end !== 'number' || !Number.isInteger(rec.end) || rec.end < rec.start) return undefined;
  return { start: rec.start, end: rec.end };
}

function sanitizeReceiptTimeRange(raw: unknown): ToolReadReceiptTimeRange | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const start = nonEmptyString(rec.start);
  const end = nonEmptyString(rec.end);
  if (!start && !end) return undefined;
  return {
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  };
}

function sanitizeUniqueStringList(raw: unknown, limit = 64): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = nonEmptyString(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeToolReadReceipt(raw: unknown): TurnToolReadReceipt | undefined {
  const rec = asRecord(raw);
  if (!rec || rec.version !== 1) return undefined;
  const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : '';
  const extractedAt = nonEmptyString(rec.extractedAt);
  if (!extractedAt || !Array.isArray(rec.entries)) return undefined;

  const turn = typeof rec.turn === 'number' && Number.isInteger(rec.turn) && rec.turn >= 0
    ? rec.turn
    : undefined;

  const entries: ToolReadReceiptEntry[] = [];
  for (const item of rec.entries) {
    const entry = asRecord(item);
    if (!entry) continue;
    const id = nonEmptyString(entry.id);
    const kind = typeof entry.kind === 'string' && VALID_RECEIPT_KINDS.has(entry.kind)
      ? (entry.kind as ToolReadReceiptKind)
      : undefined;
    const tool = nonEmptyString(entry.tool);
    const status = entry.status === 'ok' || entry.status === 'error' ? entry.status : undefined;
    if (!id || !kind || !tool || !status) continue;
    const path = nonEmptyString(entry.path);
    const lineRange = sanitizeReceiptRange(entry.lineRange);
    const pageRange = sanitizeReceiptRange(entry.pageRange);
    const summary = nonEmptyString(entry.summary);
    const evidenceRecordId = nonEmptyString(entry.evidenceRecordId);
    const rawProvenance = typeof entry.provenance === 'string' && VALID_RECEIPT_PROVENANCES.has(entry.provenance)
      ? (entry.provenance as ToolReadReceiptProvenance)
      : undefined;
    const provenance: ToolReadReceiptProvenance | undefined = kind === 'mcp-read'
      ? 'external/not_evidence'
      : kind === 'memory-read'
        ? (rawProvenance ?? 'desktop-timeline-memory')
        : kind === 'screen-ink-snapshot'
          ? (rawProvenance ?? 'screen-ink')
          : rawProvenance;
    const mcpServer = nonEmptyString(entry.mcpServer);
    const mcpTool = nonEmptyString(entry.mcpTool);
    const apps = sanitizeUniqueStringList(entry.apps);
    const timeRange = sanitizeReceiptTimeRange(entry.timeRange);
    const memoryEntryIds = sanitizeUniqueStringList(entry.memoryEntryIds);
    const keyframeIds = sanitizeUniqueStringList(entry.keyframeIds);
    const snapshotId = nonEmptyString(entry.snapshotId);
    const snapshotSource = nonEmptyString(entry.snapshotSource);
    const errorDetail = nonEmptyString(entry.errorDetail);
    entries.push({
      id,
      kind,
      tool,
      status,
      ...(path ? { path } : {}),
      ...(lineRange ? { lineRange } : {}),
      ...(pageRange ? { pageRange } : {}),
      ...(summary ? { summary } : {}),
      ...(evidenceRecordId ? { evidenceRecordId } : {}),
      ...(provenance ? { provenance } : {}),
      ...(mcpServer ? { mcpServer } : {}),
      ...(mcpTool ? { mcpTool } : {}),
      ...(apps ? { apps } : {}),
      ...(timeRange ? { timeRange } : {}),
      ...(memoryEntryIds ? { memoryEntryIds } : {}),
      ...(keyframeIds ? { keyframeIds } : {}),
      ...(snapshotId ? { snapshotId } : {}),
      ...(snapshotSource ? { snapshotSource } : {}),
      ...(errorDetail ? { errorDetail } : {}),
    });
  }

  return {
    version: 1,
    sessionId,
    ...(turn !== undefined ? { turn } : {}),
    extractedAt,
    entries,
  };
}
