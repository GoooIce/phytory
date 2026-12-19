// Pure deterministic Tool-Read Receipt extractor over dsh JSONL session logs.
// Never mutates state, never grants verified read status to failed/denied calls,
// and strictly isolates receipts to the requested turn in carried sessions.

import {
  sanitizeToolReadReceipt,
  type ToolReadReceiptEntry,
  type ToolReadReceiptKind,
  type ToolReadReceiptProvenance,
  type ToolReadReceiptRange,
  type ToolReadReceiptTimeRange,
  type TurnToolReadReceipt,
} from './provenance-types.ts';
import {
  parseSessionJsonl,
  type ParsedSession,
  type SessionScreenInkSnapshot,
  type SessionTool,
  type SessionToolResultSupplement,
  type SessionTurn,
} from './session-turns.ts';

export {
  sanitizeToolReadReceipt,
  type ToolReadReceiptEntry,
  type ToolReadReceiptKind,
  type ToolReadReceiptProvenance,
  type ToolReadReceiptRange,
  type ToolReadReceiptTimeRange,
  type TurnToolReadReceipt,
};

export interface ExtractToolReadReceiptOptions {
  sessionId?: string;
  /** Pre-decoded ParsedSession from createSessionLogDecoder / parseSessionJsonl. */
  parsed?: ParsedSession | null;
  /** Exact parsed SessionTurn when already matched by observeExecution / syncDshTurnFromSession. */
  turn?: SessionTurn | null;
  /** Durable admission identity (`user/message.source.rpcId`). */
  requestId?: string;
  /** 1-based harness turn number (`turn/start.data.turn`). */
  turnNumber?: number | null;
  /** Zero-based turn index inside parsed.turns. */
  turnIndex?: number | null;
  /** Sequence boundary fallback (`turn.endSeq` / `dshTurnSeq`). */
  endSeq?: number | null;
  /** Fallback workspace root directory when session header omits `cwd`. */
  workspaceRoot?: string | null;
  /** Deterministic extraction timestamp override (defaults to current ISO time). */
  extractedAt?: string;
}

const FILE_READ_TOOLS = new Set<string>([
  'read',
  'read_image',
  'read_file',
  'view_file',
  'view',
  'cat',
  'fs_read',
  'open_file',
  'read_workspace_file',
  'read_pdf',
  'read_document',
  'inspect_file',
  'get_file_content',
]);

const ARTIFACT_WRITE_TOOLS = new Set<string>([
  'write',
  'edit',
  'write_file',
  'edit_file',
  'create_file',
  'replace_file_content',
  'multi_replace_file_content',
  'patch_file',
  'apply_patch',
  'save_file',
  'fs_write',
  'fs_edit',
  'apply_domain_doc_update',
]);

const COMMAND_TOOLS = new Set<string>([
  'bash',
  'pwsh',
  'shell',
  'run_command',
  'exec',
  'execute_command',
  'python',
  'run_python',
  'run_script',
  'execute_script',
  'sh',
  'terminal_send',
]);

const SCRIPT_CODE_TOOLS = new Set<string>([
  'python',
  'run_python',
  'run_script',
  'execute_script',
]);

/** Shell commands that only inspect directory listings, file metadata, or mutate paths without reading file contents. */
const NON_CONTENT_READ_COMMANDS = new Set<string>([
  'ls',
  'll',
  'la',
  'dir',
  'tree',
  'find',
  'fd',
  'locate',
  'which',
  'whereis',
  'type',
  'stat',
  'du',
  'df',
  'mkdir',
  'rmdir',
  'rm',
  'unlink',
  'touch',
  'chmod',
  'chown',
  'chgrp',
  'ln',
  'mv',
  'cp',
  'pwd',
  'cd',
  'echo',
  'printf',
  'true',
  'false',
  'test',
  '[',
]);

const SHELL_WRAPPER_COMMANDS = new Set<string>(['env', 'time', 'nice', 'nohup', 'command']);

const EVIDENCE_TOOLS = new Set<string>([
  'submit_answer',
  'submit_evidence',
  'record_evidence',
]);

const MEMORY_READ_TOOLS = new Set<string>([
  'timeline_memory_search',
  'timeline_memory_query',
  'timeline_memory_get_frame',
  'timeline_memory_read_frame',
  'timeline_memory_get_entry',
  'read_timeline_memory',
  'search_timeline_memory',
]);

const SCREEN_INK_SNAPSHOT_TOOLS = new Set<string>([
  'screen_ink_snapshot',
  'screen_ink_read_snapshot',
  'screen_ink_capture',
  'read_screen_ink_snapshot',
]);

const MCP_TOOL_NAME_RE = /^mcp__([A-Za-z0-9_-]{1,32})__(.+)$/;

function parseMcpToolIdentity(rawName: string): { mcpServer: string; mcpTool: string } | null {
  const trimmed = rawName.trim().replace(/^tool:/i, '');
  const match = MCP_TOOL_NAME_RE.exec(trimmed);
  if (!match) return null;
  return { mcpServer: match[1], mcpTool: match[2] };
}

const MAX_SUMMARY_CHARS = 160;
const MAX_ERROR_CHARS = 120;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function collapseWhitespace(value: string, maxLen: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function normalizePosixSegments(input: string): string {
  const isAbs = input.startsWith('/');
  const out: string[] = [];
  for (const seg of input.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') {
        out.pop();
      } else if (!isAbs) {
        out.push('..');
      }
      continue;
    }
    out.push(seg);
  }
  return isAbs ? `/${out.join('/')}` : out.join('/');
}

/**
 * Normalize a tool path into a clean workspace-relative POSIX path when it falls inside `workspaceRoot`,
 * or a normalized POSIX path otherwise. Never throws on empty or malformed strings.
 */
export function normalizeReceiptWorkspacePath(
  rawPath: string | null | undefined,
  workspaceRoot?: string | null,
): string | undefined {
  if (typeof rawPath !== 'string') return undefined;
  let cleaned = rawPath.trim();
  if (!cleaned) return undefined;
  cleaned = cleaned.replace(/\\/g, '/');
  cleaned = normalizePosixSegments(cleaned);
  if (!cleaned || cleaned === '.') return undefined;

  if (typeof workspaceRoot === 'string' && workspaceRoot.trim()) {
    const normRoot = normalizePosixSegments(workspaceRoot.trim().replace(/\\/g, '/')).replace(/\/+$/, '');
    if (normRoot && cleaned.startsWith(`${normRoot}/`)) {
      cleaned = cleaned.slice(normRoot.length + 1);
    }
  }

  cleaned = cleaned.replace(/^\.\//, '').replace(/\/+$/, '');
  return cleaned || undefined;
}

function canonicalToolName(rawName: string): string {
  const lower = rawName.trim().toLowerCase();
  if (lower.startsWith('tool:')) return lower.slice(5);
  const lastColon = lower.lastIndexOf(':');
  if (lastColon >= 0 && lastColon < lower.length - 1) {
    return lower.slice(lastColon + 1);
  }
  return lower;
}

function firstStringArg(record: Record<string, unknown> | null, keys: readonly string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function extractPathFromReadText(resultText: string): string | undefined {
  const match = resultText.match(/<path>([^<\n]+)<\/path>/);
  return match?.[1]?.trim() || undefined;
}

function extractObservedLineBoundsFromMetaOrText(
  meta: Record<string, unknown> | null,
  resultText: string,
): ToolReadReceiptRange | undefined {
  if (meta && Array.isArray(meta.lines) && meta.lines.length > 0) {
    const first = positiveInt(asRecord(meta.lines[0])?.number);
    const last = positiveInt(asRecord(meta.lines[meta.lines.length - 1])?.number);
    if (first !== undefined && last !== undefined && last >= first) {
      return { start: first, end: last };
    }
  }
  const showing = resultText.match(/Showing lines\s+(\d+)\s*[-–]\s*(\d+)/i);
  if (showing) {
    const start = Number(showing[1]);
    const end = Number(showing[2]);
    if (Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start) {
      return { start, end };
    }
  }
  const numberedLines: number[] = [];
  for (const line of resultText.split('\n')) {
    const m = line.match(/^\s*(\d+):\s/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 1) numberedLines.push(n);
    }
  }
  if (numberedLines.length > 0) {
    const start = numberedLines[0];
    const end = numberedLines[numberedLines.length - 1];
    if (end >= start) return { start, end };
  }
  return undefined;
}

function extractLineRange(
  args: Record<string, unknown> | null,
  meta: Record<string, unknown> | null,
  resultText: string,
): ToolReadReceiptRange | undefined {
  // 1. Explicit start/end line parameters (`read_file`, `view_file`)
  const explicitStart = positiveInt(args?.start_line ?? args?.startLine ?? args?.StartLine ?? args?.from_line);
  const explicitEnd = positiveInt(args?.end_line ?? args?.endLine ?? args?.EndLine ?? args?.to_line);
  if (explicitStart !== undefined) {
    const end = explicitEnd !== undefined && explicitEnd >= explicitStart ? explicitEnd : explicitStart;
    return { start: explicitStart, end };
  }

  // 2. `str_replace_editor` `view_range: [start, end]`
  if (Array.isArray(args?.view_range) && args.view_range.length >= 2) {
    const start = positiveInt(args.view_range[0]);
    const rawEnd = args.view_range[1];
    if (start !== undefined) {
      if (typeof rawEnd === 'number' && Number.isInteger(rawEnd) && rawEnd >= start) {
        return { start, end: rawEnd };
      }
      if (rawEnd === -1) {
        const observed = extractObservedLineBoundsFromMetaOrText(meta, resultText);
        if (observed && observed.end >= start) return { start, end: observed.end };
      }
    }
  }

  // 3. `dsh` `read` tool `offset` + `limit`, tightened by observed `meta.lines` or rendered lines
  const offset = positiveInt(args?.offset);
  const limit = positiveInt(args?.limit);
  if (offset !== undefined || limit !== undefined) {
    const start = offset ?? 1;
    const requestedEnd = limit !== undefined ? start + limit - 1 : undefined;
    const observed = extractObservedLineBoundsFromMetaOrText(meta, resultText);
    if (observed && observed.start >= start) {
      const end = requestedEnd !== undefined ? Math.min(requestedEnd, observed.end) : observed.end;
      if (end >= start) return { start: observed.start, end };
    }
    if (requestedEnd !== undefined && requestedEnd >= start) {
      return { start, end: requestedEnd };
    }
  }

  // 4. Explicit partial window reported by `meta` or `(Showing lines X-Y ...)`
  const showing = resultText.match(/Showing lines\s+(\d+)\s*[-–]\s*(\d+)/i);
  if (showing) {
    const start = Number(showing[1]);
    const end = Number(showing[2]);
    if (Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start) {
      return { start, end };
    }
  }
  if (meta && Array.isArray(meta.lines) && meta.lines.length > 0 && typeof meta.totalLines === 'number') {
    const first = positiveInt(asRecord(meta.lines[0])?.number);
    const last = positiveInt(asRecord(meta.lines[meta.lines.length - 1])?.number);
    if (first !== undefined && last !== undefined && last >= first && (first > 1 || last < meta.totalLines)) {
      return { start: first, end: last };
    }
  }

  return undefined;
}

function extractPageRange(args: Record<string, unknown> | null): ToolReadReceiptRange | undefined {
  if (!args) return undefined;
  const single = positiveInt(args.page ?? args.slide ?? args.slide_number ?? args.slideNumber);
  if (single !== undefined) return { start: single, end: single };

  const start = positiveInt(args.start_page ?? args.startPage ?? args.from_page ?? args.start_slide ?? args.startSlide);
  const end = positiveInt(args.end_page ?? args.endPage ?? args.to_page ?? args.end_slide ?? args.endSlide);
  if (start !== undefined) {
    return { start, end: end !== undefined && end >= start ? end : start };
  }

  const pages = args.pages;
  if (typeof pages === 'string') {
    const m = pages.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (m) {
      const s = Number(m[1]);
      const e = m[2] ? Number(m[2]) : s;
      if (Number.isInteger(s) && Number.isInteger(e) && s >= 1 && e >= s) return { start: s, end: e };
    }
  } else if (Array.isArray(pages)) {
    const nums = pages.filter((v): v is number => positiveInt(v) !== undefined).sort((a, b) => a - b);
    if (nums.length > 0) return { start: nums[0], end: nums[nums.length - 1] };
  } else {
    const obj = asRecord(pages);
    if (obj) {
      const s = positiveInt(obj.start);
      const e = positiveInt(obj.end);
      if (s !== undefined) return { start: s, end: e !== undefined && e >= s ? e : s };
    }
  }
  return undefined;
}

type RawToolResultSupplement = SessionToolResultSupplement;

function supplementForTool(
  tool: SessionTool,
  parsed: ParsedSession,
): RawToolResultSupplement | undefined {
  const fromMap = tool.callId ? parsed.toolSupplementsByCallId?.[tool.callId] : undefined;
  if (
    tool.resultMeta !== undefined
    || tool.resultError !== undefined
    || tool.resultIsError !== undefined
  ) {
    return {
      meta: tool.resultMeta ?? fromMap?.meta ?? null,
      error: tool.resultError !== undefined ? tool.resultError : fromMap?.error,
      isError: Boolean(tool.resultIsError ?? fromMap?.isError),
    };
  }
  return fromMap;
}

function extractErrorDetail(
  resultText: string,
  supplement: RawToolResultSupplement | undefined,
  denied: boolean,
): string | undefined {
  if (denied) return '审批已拒绝';
  const errRec = asRecord(supplement?.error);
  if (typeof errRec?.message === 'string' && errRec.message.trim()) {
    return collapseWhitespace(errRec.message, MAX_ERROR_CHARS);
  }
  if (typeof supplement?.error === 'string' && supplement.error.trim()) {
    return collapseWhitespace(supplement.error, MAX_ERROR_CHARS);
  }
  const metaExit = supplement?.meta?.exitCode;
  if (typeof metaExit === 'number' && metaExit !== 0) {
    return `exit code ${metaExit}`;
  }
  const exitMatch = resultText.match(/\[exit code:\s*(-?[1-9]\d*)\]/i);
  if (exitMatch) return `exit code ${exitMatch[1]}`;
  const firstLine = resultText.split('\n').map(l => l.trim()).find(Boolean);
  return firstLine ? collapseWhitespace(firstLine, MAX_ERROR_CHARS) : undefined;
}

function isSafeWorkspaceRelativeReceiptPath(normalized: string | undefined): normalized is string {
  if (!normalized) return false;
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false;
  const segments = normalized.split('/');
  return !segments.some(seg => !seg || seg === '.' || seg === '..');
}

function synthesizeFormaCommandSummary(
  args: Record<string, unknown> | null,
  resultJson: Record<string, unknown> | null,
): string | undefined {
  const fromResult = firstStringArg(resultJson, ['command']);
  if (fromResult) return collapseWhitespace(fromResult, MAX_SUMMARY_CHARS);
  const subcommand = firstStringArg(resultJson, ['subcommand', 'action'])
    ?? firstStringArg(args, ['subcommand', 'action']);
  if (!subcommand) return undefined;
  const parts = ['forma', subcommand];
  const file = firstStringArg(args, ['file']);
  const out = firstStringArg(args, ['out']);
  const render = firstStringArg(args, ['render']);
  const draw = firstStringArg(args, ['draw']);
  if (out) parts.push('--out', out);
  if (render) parts.push('--render', render);
  if (draw) parts.push('--draw', draw);
  if (file) parts.push(file);
  return collapseWhitespace(parts.join(' '), MAX_SUMMARY_CHARS);
}

interface ClassifiedToolContext {
  tool: SessionTool;
  canonical: string;
  id: string;
  args: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  resultJson: Record<string, unknown> | null;
  workspaceRoot: string | null;
  supplement: RawToolResultSupplement | undefined;
  denied: boolean;
  baseError: boolean;
}

function buildClassifiedToolContext(
  tool: SessionTool,
  index: number,
  workspaceRoot: string | null,
  supplement: RawToolResultSupplement | undefined,
  denied: boolean,
): ClassifiedToolContext {
  const canonical = canonicalToolName(tool.name);
  return {
    tool,
    canonical,
    id: tool.callId || `tool-${index + 1}-${canonical}`,
    args: parseJsonObject(tool.call),
    meta: supplement?.meta ?? null,
    resultJson: parseJsonObject(tool.result),
    workspaceRoot,
    supplement,
    denied,
    baseError: Boolean(
      denied
      || tool.resultMessage?.isError === true
      || (tool.resultMessage as Record<string, unknown> | undefined)?.is_error === true
      || supplement?.isError === true,
    ),
  };
}

function classifyFormaToolEntries(ctx: ClassifiedToolContext): ToolReadReceiptEntry[] {
  const { tool, id, args, meta, resultJson, workspaceRoot, supplement, denied, baseError } = ctx;
  const exitCodeMeta = typeof meta?.exitCode === 'number' ? meta.exitCode : undefined;
  const exitCodeResult = typeof resultJson?.exitCode === 'number' ? resultJson.exitCode : undefined;
  // Fail closed when output is non-JSON/malformed or does not explicitly confirm `ok: true`
  const isFormaError = Boolean(
    baseError
    || resultJson === null
    || resultJson.ok !== true
    || (exitCodeMeta !== undefined && exitCodeMeta !== 0)
    || (exitCodeResult !== undefined && exitCodeResult !== 0)
    || (typeof resultJson.error === 'string' && resultJson.error.trim() !== ''),
  );
  const status: 'ok' | 'error' = isFormaError ? 'error' : 'ok';
  const summary = synthesizeFormaCommandSummary(args, resultJson);
  const errorDetail = status === 'error'
    ? (denied
        ? '审批已拒绝'
        : (typeof resultJson?.error === 'string' && resultJson.error.trim()
            ? collapseWhitespace(resultJson.error, MAX_ERROR_CHARS)
            : extractErrorDetail(tool.result, supplement, denied) ?? 'Invalid run_forma result'))
    : undefined;

  const entries: ToolReadReceiptEntry[] = [
    {
      id,
      kind: 'command',
      tool: tool.name,
      status,
      ...(summary ? { summary } : {}),
      ...(errorDetail ? { errorDetail } : {}),
    },
  ];

  if (status !== 'ok' || !resultJson) {
    return entries;
  }

  const seenReads = new Set<string>();
  const addRead = (rawPath: unknown) => {
    if (typeof rawPath !== 'string') return;
    const normalized = normalizeReceiptWorkspacePath(rawPath, workspaceRoot);
    if (!isSafeWorkspaceRelativeReceiptPath(normalized) || seenReads.has(normalized)) return;
    seenReads.add(normalized);
    entries.push({
      id: `${id}:read:${seenReads.size}`,
      kind: 'file-read',
      tool: tool.name,
      status: 'ok',
      path: normalized,
    });
  };

  if (Array.isArray(resultJson.readFiles)) {
    for (const item of resultJson.readFiles) addRead(item);
  }
  addRead(resultJson.inspectedPath);

  const seenArtifacts = new Set<string>();
  const addArtifact = (rawPath: unknown) => {
    if (typeof rawPath !== 'string') return;
    const normalized = normalizeReceiptWorkspacePath(rawPath, workspaceRoot);
    if (!isSafeWorkspaceRelativeReceiptPath(normalized) || seenArtifacts.has(normalized)) return;
    seenArtifacts.add(normalized);
    entries.push({
      id: `${id}:artifact:${seenArtifacts.size}`,
      kind: 'artifact-write',
      tool: tool.name,
      status: 'ok',
      path: normalized,
    });
  };

  if (Array.isArray(resultJson.artifacts)) {
    for (const item of resultJson.artifacts) {
      if (typeof item === 'string') addArtifact(item);
      else addArtifact(asRecord(item)?.path);
    }
  }
  if (Array.isArray(resultJson.exportedPaths)) {
    for (const item of resultJson.exportedPaths) addArtifact(item);
  }

  return entries;
}

function classifyToolEntries(
  tool: SessionTool,
  index: number,
  workspaceRoot: string | null,
  supplement: RawToolResultSupplement | undefined,
  denied: boolean,
): ToolReadReceiptEntry[] {
  const ctx = buildClassifiedToolContext(tool, index, workspaceRoot, supplement, denied);
  if (ctx.canonical === 'run_forma') {
    return classifyFormaToolEntries(ctx);
  }
  const single = classifyToolEntry(ctx);
  return single ? [single] : [];
}

function collectUniqueStrings(sources: unknown[], limit = 64): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val: unknown) => {
    if (typeof val !== 'string') return;
    const clean = val.trim();
    if (!clean || seen.has(clean) || out.length >= limit) return;
    seen.add(clean);
    out.push(clean);
  };
  for (const src of sources) {
    if (Array.isArray(src)) {
      for (const item of src) push(item);
    } else {
      push(src);
    }
  }
  return out;
}

function extractReceiptTimeRange(
  args: Record<string, unknown> | null,
  resultJson: Record<string, unknown> | null,
): ToolReadReceiptTimeRange | undefined {
  const resRange = asRecord(resultJson?.timeRange);
  const argRange = asRecord(args?.timeRange);
  const start = firstStringArg(resRange, ['start', 'from', 'since'])
    ?? firstStringArg(resultJson, ['startTime', 'from', 'since', 'capturedAt', 'timestamp'])
    ?? firstStringArg(argRange, ['start', 'from', 'since'])
    ?? firstStringArg(args, ['startTime', 'from', 'since']);
  const end = firstStringArg(resRange, ['end', 'to', 'until'])
    ?? firstStringArg(resultJson, ['endTime', 'to', 'until', 'capturedAt', 'timestamp'])
    ?? firstStringArg(argRange, ['end', 'to', 'until'])
    ?? firstStringArg(args, ['endTime', 'to', 'until']);
  if (!start && !end) return undefined;
  return {
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  };
}

function formatTimeRangeCompact(range: ToolReadReceiptTimeRange | undefined): string {
  if (!range) return '';
  if (range.start && range.end && range.start !== range.end) {
    return `${range.start}..${range.end}`;
  }
  return range.start ?? range.end ?? '';
}

function extractScreenInkAttachmentEntry(
  snapshot: SessionScreenInkSnapshot,
  index: number,
): ToolReadReceiptEntry {
  const timeRange = snapshot.capturedAt
    ? { start: snapshot.capturedAt, end: snapshot.capturedAt }
    : undefined;
  const keyframeIds = snapshot.keyframeId ? [snapshot.keyframeId] : undefined;
  const summaryParts = [
    snapshot.apps && snapshot.apps.length > 0 ? snapshot.apps.join(', ') : '',
    snapshot.source ?? '',
    snapshot.snapshotId,
    snapshot.capturedAt ?? '',
  ].filter(Boolean);
  return {
    id: `screen-ink-attachment-${index + 1}-${snapshot.snapshotId}`,
    kind: 'screen-ink-snapshot',
    tool: 'screen_ink_snapshot',
    status: 'ok',
    provenance: 'screen-ink',
    snapshotId: snapshot.snapshotId,
    ...(snapshot.source ? { snapshotSource: snapshot.source } : {}),
    ...(snapshot.apps && snapshot.apps.length > 0 ? { apps: [...snapshot.apps] } : {}),
    ...(timeRange ? { timeRange } : {}),
    ...(keyframeIds ? { keyframeIds } : {}),
    summary: collapseWhitespace(summaryParts.join(' · '), MAX_SUMMARY_CHARS) || snapshot.snapshotId,
  };
}

function classifyToolEntry(ctx: ClassifiedToolContext): ToolReadReceiptEntry | null {
  const { tool, canonical, id, args, meta, resultJson, workspaceRoot, supplement, denied, baseError } = ctx;

  // `str_replace_editor`: branch on `command` (`view` -> file-read, mutations -> artifact-write)
  const mcpIdentity = parseMcpToolIdentity(tool.name);
  let kind: ToolReadReceiptKind | null = null;
  if (mcpIdentity !== null) {
    kind = 'mcp-read';
  } else if (MEMORY_READ_TOOLS.has(canonical)) {
    kind = 'memory-read';
  } else if (SCREEN_INK_SNAPSHOT_TOOLS.has(canonical)) {
    kind = 'screen-ink-snapshot';
  } else if (canonical === 'str_replace_editor') {
    const cmd = typeof args?.command === 'string' ? args.command.trim().toLowerCase() : '';
    if (cmd === 'view') kind = 'file-read';
    else if (cmd === 'create' || cmd === 'str_replace' || cmd === 'insert') kind = 'artifact-write';
  } else if (FILE_READ_TOOLS.has(canonical)) {
    kind = 'file-read';
  } else if (ARTIFACT_WRITE_TOOLS.has(canonical)) {
    kind = 'artifact-write';
  } else if (COMMAND_TOOLS.has(canonical)) {
    kind = 'command';
  } else if (EVIDENCE_TOOLS.has(canonical)) {
    kind = 'evidence';
  }

  if (kind === null) return null;

  if (kind === 'memory-read') {
    const isMemoryError = Boolean(
      baseError
      || resultJson?.ok === false
      || resultJson?.denied === true
      || resultJson?.policyDecision === 'deny'
      || (typeof resultJson?.error === 'string' && resultJson.error.trim() !== ''),
    );
    const status: 'ok' | 'error' = isMemoryError ? 'error' : 'ok';
    const resultEntries = Array.isArray(resultJson?.entries) ? resultJson.entries : [];
    const resultFrames = Array.isArray(resultJson?.frames) ? resultJson.frames : [];
    const apps = collectUniqueStrings([
      resultJson?.apps,
      resultEntries.map(item => firstStringArg(asRecord(item), ['appName', 'app'])),
      resultFrames.map(item => firstStringArg(asRecord(item), ['appName', 'app'])),
      resultJson?.appName,
      resultJson?.app,
      args?.apps,
      args?.appName,
      args?.app,
    ]);
    const memoryEntryIds = collectUniqueStrings([
      resultJson?.entryIds,
      resultJson?.memoryEntryIds,
      resultEntries.map(item => firstStringArg(asRecord(item), ['id', 'entryId'])),
      resultJson?.entryId,
      resultJson?.id,
      args?.entryIds,
      args?.entryId,
    ]);
    const keyframeIds = collectUniqueStrings([
      resultJson?.keyframeIds,
      resultFrames.map(item => firstStringArg(asRecord(item), ['keyframeId', 'id'])),
      resultEntries.map(item => firstStringArg(asRecord(item), ['keyframeId'])),
      resultJson?.keyframeId,
      args?.keyframeIds,
      args?.keyframeId,
      args?.frameId,
    ]);
    const timeRange = extractReceiptTimeRange(args, resultJson);
    const summaryParts = [
      apps.length > 0 ? apps.join(', ') : '',
      formatTimeRangeCompact(timeRange),
      memoryEntryIds.length > 0 ? `${memoryEntryIds.length} entries` : '',
      keyframeIds.length > 0 ? `${keyframeIds.length} frames` : '',
    ].filter(Boolean);
    const summary = collapseWhitespace(summaryParts.join(' · '), MAX_SUMMARY_CHARS) || canonical;
    const errorDetail = status === 'error'
      ? (typeof resultJson?.error === 'string' && resultJson.error.trim()
          ? collapseWhitespace(resultJson.error, MAX_ERROR_CHARS)
          : extractErrorDetail(tool.result, supplement, denied))
      : undefined;
    return {
      id,
      kind: 'memory-read',
      tool: tool.name,
      status,
      provenance: 'desktop-timeline-memory',
      ...(apps.length > 0 ? { apps } : {}),
      ...(timeRange ? { timeRange } : {}),
      ...(memoryEntryIds.length > 0 ? { memoryEntryIds } : {}),
      ...(keyframeIds.length > 0 ? { keyframeIds } : {}),
      summary,
      ...(errorDetail ? { errorDetail } : {}),
    };
  }

  if (kind === 'screen-ink-snapshot') {
    const isInkError = Boolean(
      baseError
      || resultJson?.ok === false
      || resultJson?.denied === true
      || resultJson?.policyDecision === 'deny'
      || (typeof resultJson?.error === 'string' && resultJson.error.trim() !== ''),
    );
    const status: 'ok' | 'error' = isInkError ? 'error' : 'ok';
    const snapshotId = firstStringArg(resultJson, ['snapshotId', 'id'])
      ?? firstStringArg(args, ['snapshotId', 'id']);
    const snapshotSource = firstStringArg(resultJson, ['snapshotSource', 'source'])
      ?? firstStringArg(args, ['snapshotSource', 'source']);
    const apps = collectUniqueStrings([
      resultJson?.apps,
      resultJson?.appName,
      resultJson?.app,
      args?.apps,
      args?.appName,
      args?.app,
    ]);
    const keyframeIds = collectUniqueStrings([
      resultJson?.keyframeIds,
      resultJson?.keyframeId,
      args?.keyframeIds,
      args?.keyframeId,
    ]);
    const timeRange = extractReceiptTimeRange(args, resultJson);
    const summaryParts = [
      apps.length > 0 ? apps.join(', ') : '',
      snapshotSource ?? '',
      snapshotId ?? '',
      formatTimeRangeCompact(timeRange),
    ].filter(Boolean);
    const summary = collapseWhitespace(summaryParts.join(' · '), MAX_SUMMARY_CHARS) || canonical;
    const errorDetail = status === 'error'
      ? (typeof resultJson?.error === 'string' && resultJson.error.trim()
          ? collapseWhitespace(resultJson.error, MAX_ERROR_CHARS)
          : extractErrorDetail(tool.result, supplement, denied))
      : undefined;
    return {
      id,
      kind: 'screen-ink-snapshot',
      tool: tool.name,
      status,
      provenance: 'screen-ink',
      ...(snapshotId ? { snapshotId } : {}),
      ...(snapshotSource ? { snapshotSource } : {}),
      ...(apps.length > 0 ? { apps } : {}),
      ...(timeRange ? { timeRange } : {}),
      ...(keyframeIds.length > 0 ? { keyframeIds } : {}),
      summary,
      ...(errorDetail ? { errorDetail } : {}),
    };
  }

  if (kind === 'mcp-read' && mcpIdentity !== null) {
    const isMcpError = Boolean(
      baseError
      || resultJson?.isError === true
      || resultJson?.ok === false
      || (typeof resultJson?.error === 'string' && resultJson.error.trim() !== ''),
    );
    const status: 'ok' | 'error' = isMcpError ? 'error' : 'ok';
    const rawQuery = firstStringArg(args, ['query', 'term', 'q', 'id', 'accession', 'symbol', 'keyword', 'action', 'input'])
      ?? firstStringArg(resultJson, ['query', 'source']);
    const rawSource = firstStringArg(resultJson, ['source']);
    const itemCount = Array.isArray(resultJson?.items) ? resultJson.items.length : undefined;
    const summaryParts = [
      rawSource && rawSource !== mcpIdentity.mcpServer ? rawSource : `${mcpIdentity.mcpServer}.${mcpIdentity.mcpTool}`,
      rawQuery ? `"${collapseWhitespace(rawQuery, 80)}"` : '',
      itemCount !== undefined ? `(${itemCount} items)` : '',
    ].filter(Boolean);
    const summary = collapseWhitespace(summaryParts.join(' '), MAX_SUMMARY_CHARS) || `${mcpIdentity.mcpServer}.${mcpIdentity.mcpTool}`;
    const errorDetail = status === 'error'
      ? (typeof resultJson?.error === 'string' && resultJson.error.trim()
          ? collapseWhitespace(resultJson.error, MAX_ERROR_CHARS)
          : extractErrorDetail(tool.result, supplement, denied))
      : undefined;
    return {
      id,
      kind: 'mcp-read',
      tool: tool.name,
      status,
      provenance: 'external/not_evidence',
      mcpServer: mcpIdentity.mcpServer,
      mcpTool: mcpIdentity.mcpTool,
      summary,
      ...(errorDetail ? { errorDetail } : {}),
    };
  }

  if (kind === 'file-read') {
    const rawPath = firstStringArg(args, ['file_path', 'path', 'filepath', 'target_file', 'file', 'filename', 'AbsolutePath', 'Path'])
      ?? firstStringArg(meta, ['path'])
      ?? extractPathFromReadText(tool.result);
    const path = normalizeReceiptWorkspacePath(rawPath, workspaceRoot);
    const lineRange = extractLineRange(args, meta, tool.result);
    const pageRange = extractPageRange(args);
    const status: 'ok' | 'error' = baseError ? 'error' : 'ok';
    const errorDetail = status === 'error' ? extractErrorDetail(tool.result, supplement, denied) : undefined;
    return {
      id,
      kind,
      tool: tool.name,
      status,
      ...(path ? { path } : {}),
      ...(lineRange ? { lineRange } : {}),
      ...(pageRange ? { pageRange } : {}),
      ...(errorDetail ? { errorDetail } : {}),
    };
  }

  if (kind === 'artifact-write') {
    const receiptRec = asRecord(resultJson?.receipt);
    const rawPath = firstStringArg(args, ['file_path', 'path', 'filepath', 'target_file', 'output_path', 'workspace_path', 'relativePath'])
      ?? firstStringArg(meta, ['path'])
      ?? firstStringArg(receiptRec, ['relativePath', 'path'])
      ?? firstStringArg(resultJson, ['relativePath', 'path']);
    const path = normalizeReceiptWorkspacePath(rawPath, workspaceRoot);
    const status: 'ok' | 'error' = baseError ? 'error' : 'ok';
    const errorDetail = status === 'error' ? extractErrorDetail(tool.result, supplement, denied) : undefined;
    return {
      id,
      kind,
      tool: tool.name,
      status,
      ...(path ? { path } : {}),
      ...(errorDetail ? { errorDetail } : {}),
    };
  }

  if (kind === 'command') {
    const rawCommand = firstStringArg(args, ['command', 'cmd', 'script', 'code', 'input'])
      ?? firstStringArg(args, ['description']);
    const summary = rawCommand ? collapseWhitespace(rawCommand, MAX_SUMMARY_CHARS) : undefined;
    const exitCodeMeta = typeof meta?.exitCode === 'number' ? meta.exitCode : undefined;
    const exitCodeResult = typeof resultJson?.exitCode === 'number' ? resultJson.exitCode : undefined;
    const nonZeroMarker = /\[exit code:\s*(-?[1-9]\d*)\]|\[timed out\]|\[aborted\]/i.test(tool.result);
    const isCmdError = Boolean(
      baseError
      || (exitCodeMeta !== undefined && exitCodeMeta !== 0)
      || (exitCodeResult !== undefined && exitCodeResult !== 0)
      || nonZeroMarker,
    );
    const status: 'ok' | 'error' = isCmdError ? 'error' : 'ok';
    const errorDetail = status === 'error' ? extractErrorDetail(tool.result, supplement, denied) : undefined;
    return {
      id,
      kind,
      tool: tool.name,
      status,
      ...(summary ? { summary } : {}),
      ...(errorDetail ? { errorDetail } : {}),
    };
  }

  // kind === 'evidence'
  const resultRecord = asRecord(resultJson?.record);
  const rejected = Boolean(
    baseError
    || resultJson?.ok === false
    || resultJson?.accepted === false
    || resultJson?.rejected === true
    || (typeof resultJson?.error === 'string' && resultJson.error.trim() !== ''),
  );
  const status: 'ok' | 'error' = rejected ? 'error' : 'ok';
  const evidenceRecordId = firstStringArg(resultRecord, ['id'])
    ?? firstStringArg(resultJson, ['id', 'evidence_id', 'recordId'])
    ?? (status === 'ok' ? tool.callId : undefined);
  const rawSummary = firstStringArg(resultRecord, ['summary', 'finding'])
    ?? firstStringArg(resultJson, ['summary', 'finding', 'claim'])
    ?? firstStringArg(args, ['summary', 'finding', 'claim']);
  const summary = rawSummary ? collapseWhitespace(rawSummary, MAX_SUMMARY_CHARS) : undefined;
  const errorDetail = status === 'error'
    ? (typeof resultJson?.error === 'string' && resultJson.error.trim()
        ? collapseWhitespace(resultJson.error, MAX_ERROR_CHARS)
        : extractErrorDetail(tool.result, supplement, denied))
    : undefined;
  return {
    id,
    kind,
    tool: tool.name,
    status,
    ...(evidenceRecordId ? { evidenceRecordId } : {}),
    ...(summary ? { summary } : {}),
    ...(errorDetail ? { errorDetail } : {}),
  };
}

function resolveTargetTurn(
  parsedTurns: readonly SessionTurn[],
  options: ExtractToolReadReceiptOptions,
): SessionTurn | null {
  if (options.turn !== undefined) {
    return options.turn;
  }
  if (typeof options.requestId === 'string' && options.requestId.trim()) {
    return parsedTurns.find(t => t.requestId === options.requestId!.trim()) ?? null;
  }
  if (typeof options.turnNumber === 'number' && Number.isInteger(options.turnNumber)) {
    return parsedTurns.find(t => t.turn === options.turnNumber) ?? null;
  }
  if (typeof options.endSeq === 'number' && Number.isInteger(options.endSeq)) {
    const exact = parsedTurns.find(t => t.endSeq === options.endSeq);
    if (exact) return exact;
    return parsedTurns.find(
      t => typeof t.startSeq === 'number'
        && options.endSeq! >= t.startSeq
        && (t.endSeq === undefined || options.endSeq! <= t.endSeq),
    ) ?? null;
  }
  if (typeof options.turnIndex === 'number' && Number.isInteger(options.turnIndex)) {
    return parsedTurns[options.turnIndex] ?? null;
  }
  return parsedTurns.at(-1) ?? null;
}

/**
 * Extract deterministic host Tool-Read Receipts for a single turn from a `dsh` JSONL session log.
 * Resilient to empty, missing, or partially corrupted JSONL logs; never attributes an earlier turn's
 * reads to a later carried turn; never marks errored or approval-denied calls as verified (`status: 'ok'`).
 */
export function extractToolReadReceiptFromLog(
  logOrParsed: string | ParsedSession | null | undefined,
  options: ExtractToolReadReceiptOptions = {},
): TurnToolReadReceipt {
  const extractedAt = options.extractedAt ?? new Date().toISOString();
  const parsed: ParsedSession = (typeof logOrParsed === 'object' && logOrParsed !== null)
    ? logOrParsed
    : options.parsed
      ? options.parsed
      : (typeof logOrParsed === 'string' && logOrParsed !== ''
        ? parseSessionJsonl(logOrParsed)
        : { sessionId: null, cwd: null, title: null, turns: [] });
  const sessionId = options.sessionId?.trim() || parsed.sessionId || '';
  const workspaceRoot = options.workspaceRoot ?? parsed.cwd ?? null;
  const targetTurn = resolveTargetTurn(parsed.turns, options);

  if (!targetTurn) {
    return {
      version: 1,
      sessionId,
      ...(typeof options.turnNumber === 'number' ? { turn: options.turnNumber } : {}),
      extractedAt,
      entries: [],
    };
  }

  const deniedCallIds = new Set<string>([
    ...(parsed.deniedCallIds ?? []),
    ...(targetTurn.deniedCallIds ?? []),
  ]);

  const entries: ToolReadReceiptEntry[] = [];
  if (Array.isArray(targetTurn.screenInkSnapshots) && targetTurn.screenInkSnapshots.length > 0) {
    targetTurn.screenInkSnapshots.forEach((snapshot, idx) => {
      entries.push(extractScreenInkAttachmentEntry(snapshot, idx));
    });
  }
  targetTurn.tools.forEach((tool, idx) => {
    const supplement = supplementForTool(tool, parsed);
    const denied = Boolean(tool.denied || (tool.callId && deniedCallIds.has(tool.callId)));
    const classified = classifyToolEntries(tool, idx, workspaceRoot, supplement, denied);
    if (classified.length > 0) entries.push(...classified);
  });

  const turnNumber = typeof targetTurn.turn === 'number'
    ? targetTurn.turn
    : (typeof options.turnNumber === 'number' ? options.turnNumber : undefined);

  return {
    version: 1,
    sessionId,
    ...(turnNumber !== undefined ? { turn: turnNumber } : {}),
    extractedAt,
    entries,
  };
}

/**
 * Return true iff the receipt proves a successful (`status: 'ok'`) `file-read` of `workspacePath`
 * in this turn. Failed or denied reads NEVER qualify.
 */
export function hasVerifiedFileRead(
  receipt: TurnToolReadReceipt | null | undefined,
  workspacePath: string,
  workspaceRoot?: string | null,
): boolean {
  if (!receipt || !Array.isArray(receipt.entries) || receipt.entries.length === 0) return false;
  const target = normalizeReceiptWorkspacePath(workspacePath, workspaceRoot);
  if (!target) return false;
  return receipt.entries.some(
    entry => entry.kind === 'file-read'
      && entry.status === 'ok'
      && entry.path !== undefined
      && normalizeReceiptWorkspacePath(entry.path, workspaceRoot) === target,
  );
}

function splitShellCommandSegments(summary: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < summary.length; i += 1) {
    const ch = summary[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && quote === '"' && i + 1 < summary.length) {
        i += 1;
        current += summary[i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';' || ch === '\n') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    if ((ch === '&' && summary[i + 1] === '&') || (ch === '|' && summary[i + 1] === '|')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function extractLeadingShellCommand(segment: string): string | null {
  const tokens = segment.trim().split(/\s+/);
  for (const raw of tokens) {
    const token = raw.replace(/^['"]+|['"]+$/g, '');
    if (!token) continue;
    // Skip env assignments like FOO=1
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
    const base = token.split(/[\\/]/).pop()?.toLowerCase() ?? '';
    if (!base) continue;
    if (SHELL_WRAPPER_COMMANDS.has(base)) continue;
    return base;
  }
  return null;
}

function collectCandidatePathTokensFromText(text: string, out: Set<string>, depth = 0): void {
  if (!text || depth > 2) return;
  // 1. Quoted string literals (supports spaces in filenames and inner Python string literals)
  const quoteRe = /'([^'\n]+)'|"([^"\n]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = quoteRe.exec(text)) !== null) {
    const inner = (match[1] ?? match[2] ?? '').trim();
    if (!inner) continue;
    out.add(inner.replace(/^@/, ''));
    if (inner.includes("'") || inner.includes('"') || /\s/.test(inner)) {
      collectCandidatePathTokensFromText(inner, out, depth + 1);
    }
  }
  // 2. Delimiter-bounded unquoted tokens (handles `--input=path`, `open(path)`, bare args)
  for (const piece of text.split(/[\s=(),;<>|"'`{}[\]]+/)) {
    const cleaned = piece.trim().replace(/^@/, '');
    if (!cleaned || cleaned.startsWith('-')) continue;
    out.add(cleaned);
  }
}

/**
 * Return true iff a `command` receipt entry (`bash`/`python`/script) explicitly references
 * `targetPath` as a normalized path token in `entry.summary` inside a content-reading command
 * (never an unrelated substring or directory-only listing like `ls` / `find` / `stat` / `echo`).
 */
export function commandEntryReferencesWorkspacePath(
  entry: Pick<ToolReadReceiptEntry, 'kind' | 'tool' | 'summary'>,
  targetPath: string,
  options?: { workspaceRoot?: string | null; isDirectory?: boolean },
): boolean {
  if (entry.kind !== 'command' || typeof entry.summary !== 'string' || !entry.summary.trim()) {
    return false;
  }
  const canonical = canonicalToolName(entry.tool);
  // `run_forma` emits explicit `file-read` entries for inspected/read workspace inputs;
  // its `command.summary` contains `--out`/`--render`/`--draw` write paths and must never grant read credit.
  if (canonical === 'run_forma') {
    return false;
  }
  const workspaceRoot = options?.workspaceRoot;
  const isDirectory = options?.isDirectory === true;
  const normalizedTarget = normalizeReceiptWorkspacePath(targetPath, workspaceRoot);
  if (!normalizedTarget) return false;

  const isDirectScriptTool = SCRIPT_CODE_TOOLS.has(canonical);
  const segments = isDirectScriptTool ? [entry.summary] : splitShellCommandSegments(entry.summary);

  for (const segment of segments) {
    if (!isDirectScriptTool) {
      const lead = extractLeadingShellCommand(segment);
      if (!lead || NON_CONTENT_READ_COMMANDS.has(lead)) continue;
    }
    const candidates = new Set<string>();
    collectCandidatePathTokensFromText(segment, candidates);
    for (const rawToken of candidates) {
      const normToken = normalizeReceiptWorkspacePath(rawToken, workspaceRoot);
      if (!normToken) continue;
      if (normToken === normalizedTarget && !isDirectory) {
        return true;
      }
      if (isDirectory && normToken.startsWith(`${normalizedTarget}/`)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Return true iff the receipt proves a successful (`status: 'ok'`) script/command read
 * referencing `workspacePath` as an explicit path token. Failed/non-zero commands NEVER qualify.
 */
export function hasVerifiedCommandFileRead(
  receipt: TurnToolReadReceipt | null | undefined,
  workspacePath: string,
  workspaceRoot?: string | null,
  isDirectory = false,
): boolean {
  if (!receipt || !Array.isArray(receipt.entries) || receipt.entries.length === 0) return false;
  return receipt.entries.some(
    entry => entry.kind === 'command'
      && entry.status === 'ok'
      && commandEntryReferencesWorkspacePath(entry, workspacePath, { workspaceRoot, isDirectory }),
  );
}

/**
 * Return true iff the receipt proves a successful (`status: 'ok'`) Desktop Timeline Memory read
 * matching the optional appName / entryId / keyframeId criteria. Denied/errored reads NEVER qualify.
 */
export function hasVerifiedMemoryRead(
  receipt: TurnToolReadReceipt | null | undefined,
  filter: { appName?: string; entryId?: string; keyframeId?: string } = {},
): boolean {
  if (!receipt || !Array.isArray(receipt.entries) || receipt.entries.length === 0) return false;
  const appTarget = typeof filter.appName === 'string' && filter.appName.trim() ? filter.appName.trim().toLowerCase() : null;
  const entryTarget = typeof filter.entryId === 'string' && filter.entryId.trim() ? filter.entryId.trim() : null;
  const frameTarget = typeof filter.keyframeId === 'string' && filter.keyframeId.trim() ? filter.keyframeId.trim() : null;
  return receipt.entries.some((entry) => {
    if (entry.kind !== 'memory-read' || entry.status !== 'ok') return false;
    if (appTarget && !(entry.apps ?? []).some(a => a.trim().toLowerCase() === appTarget)) return false;
    if (entryTarget && !(entry.memoryEntryIds ?? []).includes(entryTarget)) return false;
    if (frameTarget && !(entry.keyframeIds ?? []).includes(frameTarget)) return false;
    return true;
  });
}

/**
 * Return true iff the receipt proves a successful (`status: 'ok'`) Screen Ink composite snapshot
 * (optionally matching a specific `snapshotId`).
 */
export function hasVerifiedScreenInkSnapshot(
  receipt: TurnToolReadReceipt | null | undefined,
  snapshotId?: string,
): boolean {
  if (!receipt || !Array.isArray(receipt.entries) || receipt.entries.length === 0) return false;
  const targetId = typeof snapshotId === 'string' && snapshotId.trim() ? snapshotId.trim() : null;
  return receipt.entries.some(
    entry => entry.kind === 'screen-ink-snapshot'
      && entry.status === 'ok'
      && (targetId === null || entry.snapshotId === targetId),
  );
}
