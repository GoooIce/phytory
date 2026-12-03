export type TitleSource = 'fallback' | 'auto' | 'user';
export type TitleLanguage = 'zh' | 'en';
export type NodeTitlePrefixCategory = 'core' | 'extended' | 'proper-noun';

export interface CanvasTitleAutoState {
  evaluatedNodeCount?: number;
  lastFingerprint?: string;
  evaluatedAt?: string;
  confirmationSkips?: number;
}

export interface TitleSafetyResult {
  ok: boolean;
  reasons: string[];
}

export interface ValidateCanvasTitleOptions {
  language?: TitleLanguage | 'auto';
}

export interface CanvasTitleValidationResult {
  ok: boolean;
  language: TitleLanguage;
  reasons: string[];
  length: number;
  inPreferredLength: boolean;
  subject: string;
  goal: string;
}

export interface ValidateNodeTitlePrefixOptions {
  language?: TitleLanguage;
  properNouns?: readonly string[];
}

export interface NodeTitlePrefixValidationResult {
  ok: boolean;
  category: NodeTitlePrefixCategory | null;
  reason: string | null;
}

export interface ValidateNodeTitleOptions {
  language?: TitleLanguage | 'auto';
  properNouns?: readonly string[];
}

export interface NodeTitleValidationResult {
  ok: boolean;
  language: TitleLanguage;
  reasons: string[];
  length: number;
  explanationLength: number;
  inPreferredExplanationLength: boolean;
  prefix: string;
  prefixCategory: NodeTitlePrefixCategory | null;
  explanation: string;
}

export interface FormatReplayTitleOptions {
  existingTitles?: readonly string[];
  premiseDiff?: string;
  language?: TitleLanguage;
  maxLength?: number;
}

export interface DetectTitleLanguageOptions {
  previousLanguage?: TitleLanguage;
  fallback?: TitleLanguage;
  allowSingleTurnSwitch?: boolean;
}

export interface BuildFallbackNodeTitleOptions {
  language?: TitleLanguage;
  redundantPrefixes?: readonly string[];
}

export interface BuildFallbackCanvasTitleInput {
  question?: string;
  workspaceName?: string;
  language?: TitleLanguage;
}

export interface BuildFallbackCanvasTitleOptions {
  workspaceName?: string;
  language?: TitleLanguage;
  emptyFallback?: string;
}

export declare const DEFAULT_CANVAS_TITLE: '未命名画布';
export declare const TITLE_SOURCES: readonly TitleSource[];

export declare const CANVAS_TITLE_LIMITS: Readonly<{
  zhPreferredMin: 10;
  zhPreferredMax: 26;
  zhMax: 48;
  enMax: 48;
}>;

export declare const NODE_TITLE_LIMITS: Readonly<{
  zhPrefixMin: 2;
  zhPrefixMax: 4;
  zhExplanationPreferredMin: 4;
  zhExplanationPreferredMax: 15;
  zhMax: 32;
  enMax: 60;
}>;

export declare const CORE_NODE_ROOT_GROUPS: Readonly<{
  exploration: readonly string[];
  analysis: readonly string[];
  design: readonly string[];
  execution: readonly string[];
}>;

export declare const CORE_NODE_ROOTS_ZH: readonly string[];
export declare const CORE_NODE_ROOTS_EN: readonly string[];
export declare const BANNED_NODE_PREFIXES_ZH: readonly string[];
export declare const BANNED_NODE_PREFIXES_EN: readonly string[];

export declare function codePointLength(value: string): number;
export declare function sliceCodePoints(value: string, maxLength: number): string;
export declare function isValidTitleSource(value: unknown): value is TitleSource;

export declare function validateTitleSafety(title: unknown): TitleSafetyResult;
export declare function validateCanvasTitle(title: unknown, options?: ValidateCanvasTitleOptions): CanvasTitleValidationResult;
export declare function validateNodeTitlePrefix(prefix: unknown, options?: ValidateNodeTitlePrefixOptions): NodeTitlePrefixValidationResult;
export declare function validateNodeTitle(title: unknown, options?: ValidateNodeTitleOptions): NodeTitleValidationResult;

export declare function parseReplayTitleVersion(title: string): { stem: string; version: number };
export declare function nextReplayVersionSuffix(baseTitle: string, existingSiblingTitles?: readonly string[]): string;
export declare function formatReplayTitle(baseTitle: string, options?: FormatReplayTitleOptions): string;

export declare function isConfirmationOnlyTurn(input: unknown): boolean;
export declare function detectTitleLanguage(
  inputs: string | readonly string[],
  options?: DetectTitleLanguageOptions,
): TitleLanguage;
export declare function deduplicateTitlePrefix(text: string, redundantPrefixes?: readonly string[]): string;

export declare function buildFallbackNodeTitle(
  rawQuestion: string,
  options?: BuildFallbackNodeTitleOptions,
): string;
export declare function buildFallbackCanvasTitle(
  input: string | BuildFallbackCanvasTitleInput,
  options?: BuildFallbackCanvasTitleOptions,
): string;
