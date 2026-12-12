export declare const PHYTORY_UI_SCHEMA_VERSION: 'phytory-ui/1';
export declare const PHYTORY_UI_FENCE_LANG: 'phytory-ui';
export declare const MAX_PHYTORY_UI_CODE_BYTES: 32768;
export declare const MAX_PHYTORY_UI_NODES: number;
export declare const MAX_PHYTORY_UI_STATE_VARS: 16;
export declare const MAX_PHYTORY_UI_EXPR_DEPTH: 16;
export declare const MAX_PHYTORY_UI_BATCH_ACTIONS: 4;

export declare const BANNED_PHYTORY_UI_CONSTRUCTS: readonly ['Query', 'Mutation'];
export declare const BANNED_PHYTORY_UI_ACTIONS: readonly ['Run', 'OpenUrl'];
export declare const ALLOWED_PHYTORY_UI_ACTIONS: readonly [
  'Set',
  'Reset',
  'StageAction',
  'CiteEntity',
  'PrefillFollowup',
  'ToAssistant',
];
export declare const PROVENANCE_LOCKED_BLOCK_NAMES: readonly string[];

export interface PhytoryUiBlockDescriptor {
  readonly name: string;
  readonly positionalArgs?: readonly string[];
  readonly minArgs: number;
  readonly maxArgs: number;
  readonly childArgIndices?: readonly number[];
  readonly stateVarArgIndices?: readonly number[];
  readonly actionArgIndices?: readonly number[];
  readonly promptDescription?: string;
  readonly provenanceLocked?: boolean;
}

export declare const DEFAULT_PHYTORY_UI_BLOCK_SPECS: readonly PhytoryUiBlockDescriptor[];

export type PhytoryUiSurfaceIntent =
  | { type: 'local_state'; op: 'set' | 'reset'; key: string; value?: unknown }
  | { type: 'stage_action'; actionName: string; params: Record<string, unknown> }
  | { type: 'cite_entity'; entity: { key: string; value: string; label?: string } }
  | { type: 'prefill_followup'; prompt: string; label?: string; downgradedFrom?: 'ToAssistant' };

export interface PhytoryUiStateBinding<T = unknown> {
  stateKey: string;
  value?: T;
}

export interface PhytoryUiExpr {
  kind: 'literal' | 'var' | 'ref' | 'array' | 'object' | 'unary' | 'binary' | 'ternary' | 'action';
  [key: string]: unknown;
}

export interface PhytoryUiParsedBlockNode {
  id: string;
  kind: 'block';
  blockName: string;
  argExprs: PhytoryUiExpr[];
  childRefs: string[];
  line: number;
}

export interface PhytoryUiParsedAliasNode {
  id: string;
  kind: 'alias';
  aliasExpr: PhytoryUiExpr;
  childRefs: string[];
  line: number;
}

export type PhytoryUiParsedNode = PhytoryUiParsedBlockNode | PhytoryUiParsedAliasNode;

export interface PhytoryUiParseOptions {
  isStreaming?: boolean;
  blockSpecs?: readonly PhytoryUiBlockDescriptor[];
  maxNodes?: number;
}

export interface PhytoryUiParseResult {
  ok: boolean;
  phase: 'streaming' | 'ready' | 'failed';
  securityRejected: boolean;
  rootId: string | null;
  initialState: Record<string, unknown>;
  nodes: Map<string, PhytoryUiParsedNode>;
  nodeOrder: string[];
  unresolvedRefs: string[];
  warnings: string[];
  errors: string[];
}

export interface PhytoryUiEvaluatedNode {
  id: string;
  blockName: string;
  props: Record<string, unknown>;
}

export interface PhytoryUiProgramEvaluation {
  ok: boolean;
  phase: 'streaming' | 'ready' | 'failed';
  rootId: string | null;
  state: Record<string, unknown>;
  evaluatedNodes: Map<string, PhytoryUiEvaluatedNode>;
  unresolvedRefs?: string[];
  errors: string[];
}

export interface GenerativeLayoutBlockPayload {
  code: string;
  fallbackMarkdown?: string;
}

export function parsePhytoryUi(rawCode: unknown, options?: PhytoryUiParseOptions): PhytoryUiParseResult;
export function evaluatePhytoryUiExpr(expr: PhytoryUiExpr | null | undefined, state?: Record<string, unknown>): unknown;
export function evaluatePhytoryUiProgram(
  parsed: PhytoryUiParseResult,
  stateOverrides?: Record<string, unknown>,
  options?: { blockSpecs?: readonly PhytoryUiBlockDescriptor[] },
): PhytoryUiProgramEvaluation;
export function validateGenerativeLayoutPayload(
  rawPayload: unknown,
  blockId?: string,
  options?: { blockSpecs?: readonly PhytoryUiBlockDescriptor[]; maxNodes?: number },
): { ok: true; payload: GenerativeLayoutBlockPayload } | { ok: false; error: string };
export function compilePhytoryUiPromptSlice(customSpecs?: readonly PhytoryUiBlockDescriptor[]): string;
