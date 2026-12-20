import type { DesktopVoiceSubmitMode } from './desktop-ipc-contract.mjs';

export declare const FLOATING_SUBTITLE_URL: 'phytory-app://shell/subtitle-bar.html';
export declare const FLOATING_SUBTITLE_PATHNAME: '/subtitle-bar.html';

export declare const FLOATING_SUBTITLE_OVERLAY_CHANNELS: Readonly<{
  STATE_PUSH: 'phytory:subtitle-bar-overlay:state';
  READY: 'phytory:subtitle-bar-overlay:ready';
  ACTION: 'phytory:subtitle-bar-overlay:action';
}>;

export type FloatingSubtitleActionKind =
  | 'cancel-countdown'
  | 'send-now'
  | 'toggle-submit-mode'
  | 'mute-voice'
  | 'switch-session'
  | 'override-target-node'
  | 'override-create-thought'
  | 'override-create-note'
  | 'start-screen-ink'
  | 'focus-main-window'
  | 'dismiss-notices';

export declare const FLOATING_SUBTITLE_ACTION_KINDS: readonly FloatingSubtitleActionKind[];

export type FloatingSubtitleTheme = 'archival-light' | 'precision-dark' | 'command-dark';
export declare const FLOATING_SUBTITLE_THEMES: readonly FloatingSubtitleTheme[];

export declare const FLOATING_SUBTITLE_DEFAULT_WIDTH: number;
export declare const FLOATING_SUBTITLE_MIN_WIDTH: number;
export declare const FLOATING_SUBTITLE_MIN_HEIGHT: number;
export declare const FLOATING_SUBTITLE_MAX_HEIGHT: number;
export declare const FLOATING_SUBTITLE_MARGIN_BOTTOM: number;
export declare const FLOATING_SUBTITLE_MARGIN_X: number;

export interface FloatingSubtitleVisibilityInput {
  readonly safeMode?: boolean;
  readonly surface?: string;
  readonly voiceCapabilityEnabled?: boolean;
  readonly voiceListeningActive?: boolean;
  readonly mainWindowFocused?: boolean;
  readonly mainWindowVisible?: boolean;
  readonly screenInkCapturing?: boolean;
  readonly timelineMemoryEnabled?: boolean;
  readonly cuaEnabled?: boolean;
}

export interface FloatingSubtitleVisibilityResult {
  readonly visible: boolean;
  readonly reason: string;
}

export interface FloatingSubtitleCountdownAction {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly targetLabel: string | null;
  readonly targetNodeId: string | null;
  readonly text: string;
  readonly highImpact: boolean;
}

export interface FloatingSubtitleApprovalBlocked {
  readonly approvalCount: number;
  readonly includesCuaAppAccess: boolean;
  readonly verbalApprovalAttempt: boolean;
}

export interface FloatingSubtitleCanvasTarget {
  readonly nodeId: string;
  readonly title: string;
}

export interface FloatingSubtitleSessionTarget {
  readonly id: string;
  readonly title: string;
}

export interface FloatingSubtitleBarState {
  readonly listening: boolean;
  readonly mode: 'session' | 'canvas';
  readonly phase: 'idle' | 'listening_partial' | 'routing' | 'countdown_pending' | 'executing';
  readonly submitMode: DesktopVoiceSubmitMode;
  readonly boundTargetLabel: string;
  readonly boundSessionId: string | null;
  readonly availableSessions: readonly FloatingSubtitleSessionTarget[];
  readonly providerId: string;
  readonly partialText: string;
  readonly finalText: string | null;
  readonly countdownAction: FloatingSubtitleCountdownAction | null;
  readonly countdownTotalMs: number;
  readonly countdownRemainingMs: number;
  readonly countdownStartedAt: number | null;
  readonly softPaused: boolean;
  readonly hasInterruptNotice: boolean;
  readonly approvalBlocked: FloatingSubtitleApprovalBlocked | null;
  readonly pendingApprovalCount: number;
  readonly pendingApprovalIncludesCua: boolean;
  readonly pendingInkCount: number;
  readonly screenInkActive: boolean;
  readonly canvasTargets: readonly FloatingSubtitleCanvasTarget[];
  readonly error: string | null;
  readonly theme: FloatingSubtitleTheme;
  readonly locale: 'zh' | 'en';
}

export type FloatingSubtitleAction =
  | Readonly<{ kind: Exclude<FloatingSubtitleActionKind, 'override-target-node' | 'switch-session'> }>
  | Readonly<{ kind: 'override-target-node'; nodeId: string }>
  | Readonly<{ kind: 'switch-session'; sessionId: string }>;

export type FloatingSubtitleMainEvent =
  | Readonly<{ type: 'visibility-changed'; visible: boolean; reason: string }>
  | Readonly<{ type: 'action'; action: FloatingSubtitleAction }>;

export interface FloatingSubtitleBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export declare function normalizeFloatingSubtitleTheme(raw: unknown): FloatingSubtitleTheme;
export declare function normalizeFloatingSubtitleLocale(raw: unknown): 'zh' | 'en';
export declare function evaluateFloatingSubtitleVisibility(
  input?: FloatingSubtitleVisibilityInput,
): FloatingSubtitleVisibilityResult;
export declare function createDefaultSubtitleBarState(options?: {
  theme?: FloatingSubtitleTheme;
  locale?: 'zh' | 'en';
}): FloatingSubtitleBarState;
export declare function normalizeSubtitleBarSyncPayload(
  raw: unknown,
  fallbackState?: FloatingSubtitleBarState | null,
): FloatingSubtitleBarState;
export declare function normalizeFloatingSubtitleAction(raw: unknown): FloatingSubtitleAction | null;
export declare function estimateFloatingSubtitleHeight(state: unknown): number;
export declare function computeFloatingSubtitleBounds(
  display: {
    bounds?: { x: number; y: number; width: number; height: number };
    workArea?: { x: number; y: number; width: number; height: number };
  } | null | undefined,
  options?: { width?: number; height?: number; marginX?: number; marginBottom?: number },
): FloatingSubtitleBounds;
