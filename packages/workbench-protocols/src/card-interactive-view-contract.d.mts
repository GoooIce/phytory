export type CardWidgetKind =
  | 'option_matrix'
  | 'action_checklist'
  | 'followup_choices'
  | 'callout';

export type CardViewDecisionStrategy =
  | 'auto'
  | 'magpie_only'
  | 'custom_systemone';

export type CardViewDriver =
  | 'decisions'
  | 'systemone'
  | 'llm'
  | 'fallback';

export type CardViewMode = 'interactive' | 'compact_text';

export type CardRawBlockKind =
  | 'table'
  | 'checklist'
  | 'callout'
  | 'followup_prompt';

export type CardViewBudget = 'empty' | 'direct_text' | 'compact_candidate';

export interface CardCandidateAnchorMatch {
  blockType: 'table' | 'list' | 'blockquote' | 'paragraph';
  blockIndex: number;
  headingText?: string;
  tableHeaders?: string[];
  firstItemText?: string;
  textSnippet: string;
}

export interface CardTableRow {
  key: string;
  cells: string[];
  label: string;
  detail: string;
}

export interface CardTableBlockData {
  columns: string[];
  rows: CardTableRow[];
}

export interface CardChecklistItem {
  index: number;
  text: string;
  ordered: boolean;
}

export interface CardChecklistBlockData {
  items: CardChecklistItem[];
}

export interface CardCalloutBlockData {
  title: string;
  summary: string;
  body: string;
}

export interface CardFollowupChoice {
  key: string;
  label: string;
  draftPrompt: string;
}

export interface CardFollowupPromptBlockData {
  prompt: string;
  choices: CardFollowupChoice[];
}

interface CardCandidateBlockBase {
  id: string;
  anchorId: string;
  title?: string;
  textExcerpt: string;
  compatibleWidgets: readonly CardWidgetKind[];
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  anchorMatch: CardCandidateAnchorMatch;
}

export interface CardTableCandidateBlock extends CardCandidateBlockBase {
  rawKind: 'table';
  data: CardTableBlockData;
}

export interface CardChecklistCandidateBlock extends CardCandidateBlockBase {
  rawKind: 'checklist';
  data: CardChecklistBlockData;
}

export interface CardCalloutCandidateBlock extends CardCandidateBlockBase {
  rawKind: 'callout';
  data: CardCalloutBlockData;
}

export interface CardFollowupCandidateBlock extends CardCandidateBlockBase {
  rawKind: 'followup_prompt';
  data: CardFollowupPromptBlockData;
}

export type CardCandidateBlock =
  | CardTableCandidateBlock
  | CardChecklistCandidateBlock
  | CardCalloutCandidateBlock
  | CardFollowupCandidateBlock;

export interface SlicedCardMarkdown {
  budget: CardViewBudget;
  responseFingerprint: string;
  leadText: string;
  compactPreviewText: string;
  visibleLength: number;
  hasComplexBlocks: boolean;
  blocks: CardCandidateBlock[];
}

export interface CardInteractiveViewSelectedBlock {
  blockId: string;
  widgetKind: CardWidgetKind;
}

export interface CardViewDecision {
  shouldUpgrade: boolean;
  blocks: CardInteractiveViewSelectedBlock[];
}

export interface CardViewTokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface CardViewProtocolRequestOptions {
  model: string;
  question?: string;
  sliced: SlicedCardMarkdown;
  maxInputBytes?: number;
}

export interface CardViewFallbackPromptOptions {
  question?: string;
  sliced: SlicedCardMarkdown;
  maxInputBytes?: number;
}

export interface DecisionsApiChoiceOption {
  value: string;
  description: string;
}

export type DecisionsApiQuestion =
  | {
      type: 'predicate';
      name: 'should_upgrade';
      instructions: string;
    }
  | {
      type: 'choice';
      name: 'primary_block' | 'primary_widget' | 'secondary_block' | 'secondary_widget';
      instructions: string;
      choices: DecisionsApiChoiceOption[];
    };

export interface DecisionsApiRequestPayload {
  model: string;
  input: string;
  questions: DecisionsApiQuestion[];
}

export interface SystemOneRequestPayload {
  model: string;
  state: string;
  questions: {
    should_upgrade: {
      type: 'noul';
      instructions: string;
      criteria: {
        true: string;
        false: string;
      };
    };
    primary_block: {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    };
    primary_widget: {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    };
    secondary_block: {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    };
    secondary_widget: {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    };
  };
}

export interface ParseDecisionProtocolOptions {
  upgradeThreshold?: number;
}

export type ParseDecisionProtocolResult =
  | {
      ok: true;
      decision: CardViewDecision;
      upgradeProbability: number;
      usage: CardViewTokenUsage;
      reason: null;
    }
  | {
      ok: false;
      decision: null;
      upgradeProbability: number | null;
      usage: CardViewTokenUsage;
      reason: string;
    };

export interface FallbackLlmDecisionPrompt {
  system: string;
  userPrompt: string;
}

export type ParseFallbackLlmDecisionResult =
  | {
      ok: true;
      decision: CardViewDecision;
      reason: null;
    }
  | {
      ok: false;
      decision: null;
      reason: string;
    };

export interface CardInteractiveViewLocalState {
  selectedOptionKeys?: string[];
  checkedStepIndices?: number[];
  expandedCalloutIds?: string[];
}

export interface CardInteractiveViewRecord {
  version: 1;
  mode: CardViewMode;
  responseFingerprint: string;
  selectedBlocks: CardInteractiveViewSelectedBlock[];
  driver: CardViewDriver;
  model?: string;
  decidedAt?: string;
  localState?: CardInteractiveViewLocalState;
}

export declare const CARD_INTERACTIVE_WIDGET_KINDS: readonly CardWidgetKind[];
export declare const CARD_VIEW_MAX_BLOCKS: 2;
export declare const CARD_VIEW_SHORT_TEXT_MAX_CHARS: 240;
export declare const CARD_VIEW_MAX_CANDIDATE_BLOCKS: 16;
export declare const CARD_VIEW_DEFAULT_UPGRADE_THRESHOLD: 0.55;
export declare const CARD_VIEW_DEFAULT_MAX_INPUT_BYTES: 12288;
export declare const CARD_VIEW_DECISION_STRATEGIES: readonly CardViewDecisionStrategy[];
export declare const CARD_VIEW_DRIVERS: readonly CardViewDriver[];
export declare const CARD_VIEW_MODES: readonly CardViewMode[];
export declare const CARD_VIEW_RAW_BLOCK_KINDS: readonly CardRawBlockKind[];
export declare const CARD_VIEW_WIDGET_COMPATIBILITY: Readonly<Record<CardRawBlockKind, readonly CardWidgetKind[]>>;

export declare function utf8ByteLength(text: string): number;
export declare function isValidCardWidgetKind(value: unknown): value is CardWidgetKind;
export declare function isValidCardViewMode(value: unknown): value is CardViewMode;
export declare function isValidCardViewDriver(value: unknown): value is CardViewDriver;
export declare function isValidCardViewDecisionStrategy(value: unknown): value is CardViewDecisionStrategy;

export declare function computeCardViewResponseFingerprint(response: unknown): string;
export declare function sliceMarkdownForCardView(markdown: unknown): SlicedCardMarkdown;
export declare function validateCardViewDecision(decision: unknown, sliced: SlicedCardMarkdown): CardViewDecision | null;
export declare function detectCardViewPromptInjection(rawText: unknown): boolean;

export declare function buildDecisionsApiRequest(options: CardViewProtocolRequestOptions): DecisionsApiRequestPayload;
export declare function parseDecisionsApiResponse(
  payload: unknown,
  sliced: SlicedCardMarkdown,
  options?: ParseDecisionProtocolOptions,
): ParseDecisionProtocolResult;

export declare function buildSystemOneRequest(options: CardViewProtocolRequestOptions): SystemOneRequestPayload;
export declare function parseSystemOneResponse(
  payload: unknown,
  sliced: SlicedCardMarkdown,
  options?: ParseDecisionProtocolOptions,
): ParseDecisionProtocolResult;

export declare function buildFallbackLlmDecisionPrompt(options: CardViewFallbackPromptOptions): FallbackLlmDecisionPrompt;
export declare function parseFallbackLlmDecisionText(
  rawText: unknown,
  sliced: SlicedCardMarkdown,
): ParseFallbackLlmDecisionResult;

export declare function isCardInteractiveViewAllowedForNode(data: unknown): boolean;
export declare function normalizeCardInteractiveViewRecord(raw: unknown): CardInteractiveViewRecord | undefined;
