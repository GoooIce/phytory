export declare const PERMISSION_GUIDE_URL: 'phytory-app://shell/permission-guide.html';
export declare const PERMISSION_GUIDE_PATHNAME: '/permission-guide.html';

export declare const PERMISSION_GUIDE_OVERLAY_CHANNELS: Readonly<{
  STATE_PUSH: 'phytory:permission-guide-overlay:state';
  READY: 'phytory:permission-guide-overlay:ready';
  START_DRAG: 'phytory:permission-guide-overlay:start-drag';
  REVEAL_IN_FINDER: 'phytory:permission-guide-overlay:reveal-in-finder';
  FOCUS_MAIN: 'phytory:permission-guide-overlay:focus-main';
  CLOSE: 'phytory:permission-guide-overlay:close';
}>;

export type PermissionGuideTarget = 'accessibility' | 'screen';
export type PermissionGuidePlacement = 'right' | 'left' | 'bottom' | 'top' | 'fallback';
export type PermissionGuideTheme = 'archival-light' | 'precision-dark' | 'command-dark';
export type PermissionGuideLocale = 'zh' | 'en';

export interface PermissionGuideRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PermissionGuideBounds extends PermissionGuideRect {
  readonly placement: PermissionGuidePlacement;
}

export interface PermissionGuideState {
  readonly target: PermissionGuideTarget;
  readonly locale: PermissionGuideLocale;
  readonly theme: PermissionGuideTheme;
  readonly placement: PermissionGuidePlacement;
  readonly appName: string;
  readonly draggable: boolean;
  readonly granted: boolean;
  readonly showRevealInFinder: boolean;
}

export interface NormalizedPermissionSettingsOpenRequest {
  readonly target: string;
  readonly locale: PermissionGuideLocale | null;
  readonly theme: PermissionGuideTheme | null;
  readonly showDragGuide: boolean;
}

export declare const PERMISSION_GUIDE_TARGETS: readonly PermissionGuideTarget[];
export declare const PERMISSION_GUIDE_PLACEMENTS: readonly PermissionGuidePlacement[];
export declare const PERMISSION_GUIDE_THEMES: readonly PermissionGuideTheme[];
export declare const PERMISSION_GUIDE_DEFAULT_WIDTH: 286;
export declare const PERMISSION_GUIDE_DEFAULT_HEIGHT: 308;
export declare const PERMISSION_GUIDE_EDGE_GAP: 10;
export declare const PERMISSION_GUIDE_WORKAREA_INSET: 12;

export declare function isPermissionGuideTarget(value: unknown): value is PermissionGuideTarget;
export declare function normalizePermissionGuideTheme(raw: unknown): PermissionGuideTheme;
export declare function normalizePermissionGuideLocale(raw: unknown): PermissionGuideLocale;
export declare function normalizePermissionGuidePlacement(raw: unknown): PermissionGuidePlacement;
export declare function normalizePermissionSettingsOpenRequest(
  rawTarget: unknown,
  rawOptions?: unknown,
): NormalizedPermissionSettingsOpenRequest | null;
export declare function resolveMacAppBundlePath(execPath: unknown): string | null;
export declare function computePermissionGuideBounds(options?: {
  settingsBounds?: PermissionGuideRect | null;
  displays?: ReadonlyArray<{
    bounds?: PermissionGuideRect;
    workArea?: PermissionGuideRect;
    primary?: boolean;
  }>;
  panelSize?: { width?: number; height?: number };
  gap?: number;
  inset?: number;
}): PermissionGuideBounds;
export declare function createPermissionGuideState(raw?: Partial<PermissionGuideState>): PermissionGuideState;
