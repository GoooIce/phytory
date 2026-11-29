export const REDACTED_PLACEHOLDER: '<REDACTED>';

export type RedactionCategory = 'secret' | 'auth-header' | 'private-network' | 'local-path';

export interface RedactionMatch {
  category: RedactionCategory;
  count: number;
}

export interface RedactionOptions {
  workspacePath?: string;
}

export interface TextRedactionResult {
  text: string;
  redactedCount: number;
  matches: RedactionMatch[];
}

export interface ValueRedactionResult<T> {
  value: T;
  redactedCount: number;
  matches: RedactionMatch[];
}

export function redactSensitiveText(input: string, options?: RedactionOptions): TextRedactionResult;
export function hasSensitiveContent(input: string, options?: RedactionOptions): boolean;
export function redactSensitiveValue<T>(value: T, options?: RedactionOptions): ValueRedactionResult<T>;
