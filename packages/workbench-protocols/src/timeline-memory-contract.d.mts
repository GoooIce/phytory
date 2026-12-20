export declare const TIMELINE_MEMORY_SEARCH_TOOL_NAME: 'timeline_memory_search';
export declare const TIMELINE_MEMORY_GET_FRAME_TOOL_NAME: 'timeline_memory_get_frame';
export declare const TIMELINE_MEMORY_ROUTE_BASE: '/api/timeline-memory';

export declare const DEFAULT_TIMELINE_RETENTION_DAYS: 7;
export declare const MIN_TIMELINE_RETENTION_DAYS: 1;
export declare const MAX_TIMELINE_RETENTION_DAYS: 90;
export declare const DEFAULT_TIMELINE_MAX_BYTES: number;
export declare const MIN_TIMELINE_MAX_BYTES: number;
export declare const MAX_TIMELINE_MAX_BYTES: number;
export declare const DEFAULT_TIMELINE_CAPTURE_INTERVAL_MS: number;
export declare const DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD: number;
export declare const DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH: number;
export declare const DEFAULT_TIMELINE_MAX_FRAME_BYTES: number;
export declare const DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO: number;
export declare const DEFAULT_TIMELINE_SEARCH_LIMIT: number;
export declare const MAX_TIMELINE_SEARCH_LIMIT: number;
export declare const DEFAULT_TIMELINE_SNIPPET_CHARS: number;

export type TimelineTextSource = 'ax' | 'uia' | 'ocr' | 'ax+ocr' | 'uia+ocr';
export type TimelineClearScope = 'all' | 'app' | 'time-range';

export declare const TIMELINE_TEXT_SOURCES: readonly TimelineTextSource[];
export declare const TIMELINE_CLEAR_SCOPES: readonly TimelineClearScope[];
export declare const TIMELINE_MEMORY_SAFE_ID_RE: RegExp;

export interface TimelineAppIdentity {
  readonly appId: string;
  readonly appName: string;
}

export interface TimelineSelectableApp extends TimelineAppIdentity {
  readonly running?: boolean;
  readonly installed?: boolean;
}

export interface TimelineAppUsageStats extends TimelineAppIdentity {
  readonly entryCount: number;
  readonly keyframeCount: number;
  readonly totalBytes: number;
}

export interface TimelineMemoryStats {
  readonly entryCount: number;
  readonly keyframeCount: number;
  readonly dbBytes: number;
  readonly keyframeBytes: number;
  readonly totalBytes: number;
  readonly retentionDays: number;
  readonly maxBytes: number;
  readonly oldestCapturedAt: string | null;
  readonly newestCapturedAt: string | null;
  readonly apps: readonly TimelineAppUsageStats[];
}

export interface TimelineMemoryStatusSnapshot {
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly safeMode: boolean;
  readonly capturing: boolean;
  readonly timelineMemoryDirConfigured: boolean;
  readonly platform: string;
  readonly whitelist: readonly string[];
  readonly retentionDays: number;
  readonly maxBytes: number;
  readonly stats: TimelineMemoryStats;
}

export interface NormalizedTimelineQuery {
  readonly query: string;
  readonly apps: readonly string[];
  readonly startTimeMs?: number;
  readonly startTimeIso?: string;
  readonly endTimeMs?: number;
  readonly endTimeIso?: string;
  readonly limit: number;
}

export type TimelineClearRequest =
  | { readonly scope: 'all' }
  | { readonly scope: 'app'; readonly appName: string }
  | {
      readonly scope: 'time-range';
      readonly startTimeMs?: number;
      readonly startTimeIso?: string;
      readonly endTimeMs?: number;
      readonly endTimeIso?: string;
    };

export interface TimelineMemorySearchEntry {
  readonly id: string;
  readonly citation: string;
  readonly appName: string;
  readonly appId?: string;
  readonly windowTitle?: string;
  readonly capturedAt?: string;
  readonly textSource?: TimelineTextSource | string;
  readonly snippet?: string;
  readonly keyframeId?: string;
  readonly keyframeCitation?: string;
}

export interface TimelineMemoryReceiptPayload {
  readonly ok: true;
  readonly apps: readonly string[];
  readonly timeRange?: { readonly start?: string; readonly end?: string };
  readonly entryIds: readonly string[];
  readonly keyframeIds: readonly string[];
  readonly entries: readonly TimelineMemorySearchEntry[];
  readonly totalMatched: number;
}

export declare function isValidTimelineSafeId(value: unknown): value is string;
export declare function isValidTimelineTextSource(value: unknown): value is TimelineTextSource;
export declare function normalizeTimelineAppIdentity(raw: unknown): TimelineAppIdentity | null;
export declare function matchesTimelineAppWhitelist(
  appInfo: unknown,
  whitelist: readonly string[] | null | undefined,
): boolean;
export declare function computeLumaGridDifference(
  prevGrid: ArrayLike<number> | null | undefined,
  nextGrid: ArrayLike<number> | null | undefined,
): number;
export declare function computeByteFingerprintDiff(
  prevBytes: ArrayLike<number> | null | undefined,
  nextBytes: ArrayLike<number> | null | undefined,
  sampleBins?: number,
): number;
export declare function normalizeTimelineQuery(
  raw: unknown,
): { ok: true; value: NormalizedTimelineQuery } | { ok: false; error: string };
export declare function normalizeTimelineClearRequest(
  raw: unknown,
): { ok: true; value: TimelineClearRequest } | { ok: false; error: string };
export declare function formatTimelineMemorySnippet(
  rawText: unknown,
  query?: string,
  maxChars?: number,
): string;
export declare function buildTimelineMemoryReceiptPayload(input?: {
  entries?: readonly Record<string, unknown>[];
  queryTimeRange?: { start?: string; end?: string };
  totalMatched?: number;
}): TimelineMemoryReceiptPayload;
