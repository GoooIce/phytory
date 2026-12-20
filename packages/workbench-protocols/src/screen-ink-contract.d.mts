export const SCREEN_INK_API_BASE_PATH = '/thoughtdag/api/screen-ink';
export const SCREEN_INK_ANNOTATE_TOOL_NAME = 'screen_ink_annotate';
export const SCREEN_INK_CLEAR_TOOL_NAME = 'screen_ink_clear';
export const SCREEN_INK_ATTACHMENT_KIND = 'screen-ink-snapshot';
export const SCREEN_INK_OVERLAY_URL = 'phytory-app://shell/screen-ink.html';

export type ScreenInkPrimitiveKind =
  | 'highlight_box'
  | 'circle'
  | 'arrow'
  | 'spotlight_dim'
  | 'short_label';

export type ScreenInkDrawTool = 'pen' | 'rect' | 'arrow';
export type ScreenInkSemanticColor = 'accent' | 'warn' | 'danger' | 'info' | 'ok';
export type ScreenInkTheme = 'archival-light' | 'precision-dark' | 'command-dark';
export type ScreenInkCoordinateSpace = 'normalized' | 'window' | 'display' | 'screen';

export declare const SCREEN_INK_PRIMITIVE_KINDS: readonly ScreenInkPrimitiveKind[];
export declare const SCREEN_INK_DRAW_TOOLS: readonly ScreenInkDrawTool[];
export declare const SCREEN_INK_SEMANTIC_COLORS: readonly ScreenInkSemanticColor[];
export declare const SCREEN_INK_THEMES: readonly ScreenInkTheme[];

export declare const SCREEN_INK_DEFAULT_TTL_MS: number;
export declare const SCREEN_INK_MIN_TTL_MS: number;
export declare const SCREEN_INK_MAX_TTL_MS: number;
export declare const SCREEN_INK_MAX_PRIMITIVES: number;
export declare const SCREEN_INK_MAX_STROKES: number;
export declare const SCREEN_INK_MAX_POINTS_PER_STROKE: number;
export declare const SCREEN_INK_MAX_SNAPSHOT_BYTES: number;

export declare const SCREEN_INK_OVERLAY_CHANNELS: Readonly<{
  STATE_PUSH: 'phytory:screen-ink-overlay:state';
  READY: 'phytory:screen-ink-overlay:ready';
  CANCEL: 'phytory:screen-ink-overlay:cancel';
  SUBMIT: 'phytory:screen-ink-overlay:submit';
}>;

export interface ScreenInkThemePalette {
  readonly accent: string;
  readonly warn: string;
  readonly danger: string;
  readonly info: string;
  readonly ok: string;
  readonly toolbarBg: string;
  readonly toolbarInk: string;
  readonly toolbarMuted: string;
  readonly toolbarBorder: string;
  readonly toolbarActiveBg: string;
  readonly toolbarActiveInk: string;
  readonly badgeBg: string;
  readonly badgeInk: string;
  readonly scrim: string;
}

export declare const SCREEN_INK_THEME_PALETTES: Readonly<Record<ScreenInkTheme, ScreenInkThemePalette>>;

export interface ScreenInkRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ScreenInkDisplayDescriptor {
  readonly id: string;
  readonly bounds: ScreenInkRect;
  readonly workArea: ScreenInkRect;
  readonly scaleFactor: number;
  readonly backingSize: Readonly<{ width: number; height: number }>;
  readonly primary: boolean;
}

export type ScreenInkPrimitive =
  | {
      readonly kind: 'highlight_box';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: ScreenInkSemanticColor;
      readonly strokeWidth: number;
      readonly label?: string;
    }
  | {
      readonly kind: 'spotlight_dim';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: ScreenInkSemanticColor;
      readonly strokeWidth: number;
      readonly opacity: number;
      readonly label?: string;
    }
  | {
      readonly kind: 'circle';
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
      readonly color: ScreenInkSemanticColor;
      readonly strokeWidth: number;
      readonly label?: string;
    }
  | {
      readonly kind: 'arrow';
      readonly fromX: number;
      readonly fromY: number;
      readonly toX: number;
      readonly toY: number;
      readonly color: ScreenInkSemanticColor;
      readonly strokeWidth: number;
      readonly label?: string;
    }
  | {
      readonly kind: 'short_label';
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly color: ScreenInkSemanticColor;
    };

export type ScreenInkUserStroke =
  | {
      readonly tool: 'pen';
      readonly color: ScreenInkSemanticColor;
      readonly strokeWidth: number;
      readonly points: readonly Readonly<{ x: number; y: number }>[];
    }
  | {
      readonly tool: 'rect';
      readonly color: ScreenInkSemanticColor;
      readonly strokeWidth: number;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly tool: 'arrow';
      readonly color: ScreenInkSemanticColor;
      readonly strokeWidth: number;
      readonly fromX: number;
      readonly fromY: number;
      readonly toX: number;
      readonly toY: number;
    };

export interface ScreenInkAnnotationBatch {
  readonly sessionId: string | null;
  readonly turnId: string | null;
  readonly displayId: string | null;
  readonly coordinateSpace: ScreenInkCoordinateSpace;
  readonly windowBounds?: ScreenInkRect;
  readonly ttlMs: number;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly primitives: readonly ScreenInkPrimitive[];
}

export interface ScreenInkShortcutValidationResult {
  readonly valid: boolean;
  readonly normalized: string | null;
  readonly reason?: string;
}

export interface ScreenInkSnapshotMetadata {
  readonly snapshotId: string;
  readonly source?: string;
  readonly apps?: readonly string[];
  readonly capturedAt?: string;
  readonly strokeCount?: number;
  readonly keyframeId?: string;
}

export function normalizeScreenInkTheme(raw: unknown): ScreenInkTheme;
export function normalizeScreenInkColor(raw: unknown, fallback?: ScreenInkSemanticColor): ScreenInkSemanticColor;
export function resolveScreenInkPalette(theme: unknown): ScreenInkThemePalette;
export function selectTargetDisplay(
  rawDisplays: readonly Record<string, unknown>[],
  options?: {
    displayId?: string | number | null;
    cursorPoint?: { x: number; y: number } | null;
    windowBounds?: ScreenInkRect | null;
  },
): ScreenInkDisplayDescriptor;
export function projectPrimitiveToDisplay(
  rawPrimitive: Record<string, unknown>,
  context?: {
    displayBounds?: ScreenInkRect;
    scaleFactor?: number;
    coordinateSpace?: ScreenInkCoordinateSpace;
    windowBounds?: ScreenInkRect | null;
  },
): ScreenInkPrimitive | null;
export function normalizeScreenInkAnnotationBatch(
  raw: unknown,
  options?: { now?: number },
): ScreenInkAnnotationBatch;
export function normalizeUserInkStrokes(
  rawStrokes: unknown,
  rawDisplaySize?: { width?: number; height?: number },
): readonly ScreenInkUserStroke[];
export function validateScreenInkShortcut(value: unknown): ScreenInkShortcutValidationResult;
export function buildScreenInkAttachmentFilename(snapshotId: string, mediaType?: string): string;
export function parseScreenInkAttachmentFilename(filename: string): Readonly<{ snapshotId: string; ext: string }> | null;
export function buildScreenInkMetadataMarker(meta: ScreenInkSnapshotMetadata): string;
export function extractScreenInkMetadataMarkers(text: string): ScreenInkSnapshotMetadata[];
export function stripScreenInkMetadataMarkers(text: string): string;
