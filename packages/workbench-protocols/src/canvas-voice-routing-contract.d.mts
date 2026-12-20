export const CANVAS_VOICE_ROUTE_PATH: '/api/voice/route-canvas';
export const CANVAS_VOICE_ROUTING_TIMEOUT_MS: number;
export const CANVAS_VOICE_ROUTING_MAX_INPUT_BYTES: number;
export const CANVAS_VOICE_MAX_CATALOG_NODES: number;
export const CANVAS_VOICE_MAX_TITLE_CHARS: number;
export const CANVAS_VOICE_MAX_EXCERPT_CHARS: number;
export const CANVAS_VOICE_MAX_NODE_ID_CHARS: number;

export type CanvasVoiceCommandKind =
  | 'followup_node'
  | 'queue_followup'
  | 'interrupt_node'
  | 'create_thought'
  | 'create_note'
  | 'navigate_or_cite'
  | 'delete_node'
  | 'toggle_rejection'
  | 'promote_node';

export type CanvasVoiceHighImpactCommand =
  | 'delete_node'
  | 'toggle_rejection'
  | 'promote_node'
  | 'interrupt_node';

export type CanvasVoiceCiteMode = 'focus' | 'cite';

export type CanvasVoicePromotionTargetKind = 'triage' | 'decision' | 'fog' | 'context-pointer';

export type CanvasVoiceCatalogNodeKind =
  | 'thought'
  | 'note'
  | 'file'
  | 'link'
  | 'composed_view'
  | 'work_item'
  | 'frame'
  | 'human'
  | 'prompt';

export const CANVAS_VOICE_COMMAND_KINDS: readonly CanvasVoiceCommandKind[];
export const CANVAS_VOICE_HIGH_IMPACT_COMMANDS: readonly CanvasVoiceHighImpactCommand[];
export const CANVAS_VOICE_CITE_MODES: readonly CanvasVoiceCiteMode[];
export const CANVAS_VOICE_PROMOTION_TARGET_KINDS: readonly CanvasVoicePromotionTargetKind[];
export const CANVAS_VOICE_NODE_KINDS: readonly CanvasVoiceCatalogNodeKind[];

export interface RawCanvasVoiceCatalogEntry {
  nodeId?: string;
  id?: string;
  title?: string;
  semanticTitle?: string;
  displayTitle?: string;
  kind?: string;
  excerpt?: string;
  summary?: string;
  running?: boolean;
  selected?: boolean;
  focused?: boolean;
  archived?: boolean;
  rejected?: boolean;
  isComposedView?: boolean;
  sourceNodeId?: string | null;
  hasPendingApproval?: boolean;
}

export interface CanvasVoiceCatalogEntry {
  readonly nodeId: string;
  readonly title: string;
  readonly kind: CanvasVoiceCatalogNodeKind;
  readonly excerpt: string;
  readonly running: boolean;
  readonly selected: boolean;
  readonly focused: boolean;
  readonly rejected: boolean;
  readonly isComposedView?: true;
  readonly sourceNodeId?: string;
  readonly hasPendingApproval?: true;
}

export interface CanvasVoiceRoutingDecision {
  readonly command: CanvasVoiceCommandKind;
  readonly targetNodeId: string | null;
  readonly highImpact: boolean;
  readonly reasonCode: string;
  readonly citeMode?: CanvasVoiceCiteMode;
  readonly promotionTargetKind?: CanvasVoicePromotionTargetKind;
  readonly noteText?: string;
  readonly rejectionReason?: string;
  readonly rejected?: boolean;
}

export interface CanvasVoiceCatalogOptions {
  maxNodes?: number;
  selectedNodeIds?: readonly string[];
  focusedNodeId?: string | null;
}

export interface CanvasVoiceDecisionRequestInput {
  model?: string;
  utterance: string;
  catalog?: readonly RawCanvasVoiceCatalogEntry[];
  selectedNodeIds?: readonly string[];
  focusedNodeId?: string | null;
  maxInputBytes?: number;
}

export type CanvasVoiceParseResult =
  | { readonly ok: true; readonly value: CanvasVoiceRoutingDecision }
  | { readonly ok: false; readonly reason_code: string };

export function isValidCanvasVoiceCommand(value: unknown): value is CanvasVoiceCommandKind;
export function isHighImpactCanvasVoiceCommand(command: unknown): command is CanvasVoiceHighImpactCommand;
export function isReadOnlyCanvasVoiceCommand(
  decision: Pick<CanvasVoiceRoutingDecision, 'command' | 'citeMode'> | null | undefined,
): boolean;

export function normalizeCanvasVoiceCatalog(
  rawNodes: readonly RawCanvasVoiceCatalogEntry[] | null | undefined,
  options?: CanvasVoiceCatalogOptions,
): readonly CanvasVoiceCatalogEntry[];

export function computeSafeDefaultCanvasVoiceDecision(
  catalog: readonly RawCanvasVoiceCatalogEntry[] | null | undefined,
  utterance?: string,
  options?: CanvasVoiceCatalogOptions,
): CanvasVoiceRoutingDecision;

export function normalizeCanvasVoiceDecision(
  raw: unknown,
  catalog?: readonly RawCanvasVoiceCatalogEntry[],
): CanvasVoiceRoutingDecision | null;

export function buildCanvasVoiceDecisionsRequest(input: CanvasVoiceDecisionRequestInput): {
  model: string;
  input: string;
  questions: Array<{
    type: 'choice';
    name: string;
    instructions: string;
    choices: Array<{ value: string; description: string }>;
  }>;
};

export function buildCanvasVoiceSystemOneRequest(input: CanvasVoiceDecisionRequestInput): {
  model: string;
  state: string;
  questions: Record<
    string,
    {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    }
  >;
};

export function buildCanvasVoiceLlmPrompt(input: Omit<CanvasVoiceDecisionRequestInput, 'model'>): {
  system: string;
  userPrompt: string;
};

export function parseCanvasVoiceDecisionResponse(
  payload: unknown,
  catalog?: readonly RawCanvasVoiceCatalogEntry[],
): CanvasVoiceParseResult;

export function parseCanvasVoiceLlmResponse(
  parsedObj: unknown,
  catalog?: readonly RawCanvasVoiceCatalogEntry[],
): CanvasVoiceParseResult;
