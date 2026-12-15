export interface DecisionChoiceEntry {
  readonly value: string;
  readonly description: string;
}

export declare const STRICT_REASON_CODE_RE: RegExp;
export declare const SAFE_REASON_CHAR_RE: RegExp;
export declare const CONTROL_CHAR_GLOBAL_RE: RegExp;

export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export declare function utf8ByteLength(text: string): number;
export declare function sanitizeDecisionText(value: unknown, maxChars?: number): string;
export declare function sanitizeDecisionReasonCode(
  raw: unknown,
  options?: { fallback?: string; coerce?: boolean },
): string;
export declare function escapeXmlAttr(value: unknown): string;
export declare function escapeXmlText(value: unknown): string;
export declare function buildBoundedJsonString(
  builder: (promptLimit: number) => string,
  maxBytes?: number,
  options?: {
    defaultMaxBytes?: number;
    initialPromptLimit?: number;
    minPromptLimit?: number;
  },
): string;
export declare function choicesToCriteriaMap(entries: readonly DecisionChoiceEntry[]): Record<string, string>;
export declare function extractAnswersMap(payload: unknown): Map<string, unknown> | null;
export declare function extractProbability(entry: unknown): number | null;
export declare function extractChoice(
  entry: unknown,
  options?: { emptyChoice?: string | null },
): { choice: string; score: number | null } | null;
export declare function extractChoiceValue(entry: unknown): string | null;
