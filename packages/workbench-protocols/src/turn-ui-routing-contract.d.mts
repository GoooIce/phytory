export type TurnUiModality = 'prose' | 'phytory_ui' | 'artifact';
export type TurnUiPlacement = 'inline' | 'stage';
export type TurnUiTargetMode = 'new' | 'edit';
export type TurnUiSurface = 'phytory_ui' | 'artifact';

export interface ActiveStageViewInput {
  readonly viewId: string;
  readonly artifactId?: string;
  readonly title: string;
  readonly surface: TurnUiSurface;
  readonly focused?: boolean;
  readonly cited?: boolean;
}

export interface ActiveStageViewSummary {
  readonly viewId: string;
  readonly artifactId?: string;
  readonly title: string;
  readonly surface: TurnUiSurface;
  readonly focused: boolean;
  readonly cited?: boolean;
}

export type TurnUiTarget =
  | { readonly mode: 'new' }
  | { readonly mode: 'edit'; readonly viewId: string; readonly artifactId?: string };

export interface TurnUiRoutingDecision {
  readonly modality: TurnUiModality;
  readonly placement: TurnUiPlacement;
  readonly target: TurnUiTarget;
  readonly reasonCode: string;
}

export declare const TURN_UI_MODALITIES: readonly TurnUiModality[];
export declare const TURN_UI_PLACEMENTS: readonly TurnUiPlacement[];
export declare const TURN_UI_TARGET_MODES: readonly TurnUiTargetMode[];
export declare const TURN_UI_SURFACES: readonly TurnUiSurface[];
export declare const TURN_UI_HINT_SOURCE_KIND: 'phytory-turn-ui-hint';
export declare const TURN_UI_ROUTING_TIMEOUT_MS: 2500;
export declare const TURN_UI_ROUTING_MAX_INPUT_BYTES: number;
export declare const TURN_UI_MAX_ACTIVE_STAGE_VIEWS: 16;
export declare const TURN_UI_MAX_TITLE_CHARS: 120;

export declare function isValidTurnUiModality(value: unknown): value is TurnUiModality;
export declare function isValidTurnUiPlacement(value: unknown): value is TurnUiPlacement;
export declare function isValidTurnUiSurface(value: unknown): value is TurnUiSurface;
export declare function deriveTurnUiPlacement(modality: TurnUiModality): TurnUiPlacement;

export declare function normalizeActiveStageViews(
  rawViews: unknown,
  options?: {
    focusedStageViewId?: string | null;
    citedStageViewId?: string | null;
    preferredTargetViewId?: string | null;
  },
): ActiveStageViewSummary[];

export declare function normalizeTurnUiRoutingDecision(
  raw: unknown,
  activeStageViews?: readonly ActiveStageViewInput[],
): TurnUiRoutingDecision | null;

export declare function buildTurnUiDecisionsRequest(params: {
  model: string;
  prompt: string;
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  citedStageViewId?: string | null;
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildTurnUiSystemOneRequest(params: {
  model: string;
  prompt: string;
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  citedStageViewId?: string | null;
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildTurnUiLlmPrompt(params: {
  prompt: string;
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  citedStageViewId?: string | null;
  maxInputBytes?: number;
}): { system: string; userPrompt: string };

export declare function parseTurnUiDecisionResponse(
  payload: unknown,
  activeStageViews?: readonly ActiveStageViewInput[],
): { ok: true; value: TurnUiRoutingDecision } | { ok: false; reason_code: string };

export declare function parseTurnUiLlmResponse(
  parsedObj: unknown,
  activeStageViews?: readonly ActiveStageViewInput[],
): { ok: true; value: TurnUiRoutingDecision } | { ok: false; reason_code: string };

export declare function renderTurnUiHint(
  decision: TurnUiRoutingDecision,
  activeViewMeta?: Partial<ActiveStageViewInput> | null,
  options?: { sessionSandboxRoot?: string | null },
): string;
