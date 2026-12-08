import type { RedactionCategory } from './redaction.mjs';

export type LocalRedactionCategory =
  | RedactionCategory
  | 'person-name'
  | 'gov-or-case-id'
  | 'phone'
  | 'email'
  | 'institution-header'
  | 'image-overlay-tag'
  | 'custom-term'
  | 'raw-media';

export interface LocalRedactionMatch {
  readonly category: LocalRedactionCategory;
  readonly count: number;
  readonly labelZh: string;
  readonly labelEn: string;
}

export interface LocalRedactionWiredSource {
  readonly nodeId?: string;
  readonly title?: string;
  readonly name?: string;
  readonly path?: string;
  readonly workspacePath?: string;
  readonly persistedPath?: string;
  readonly mention?: string;
  readonly mimeType?: string;
  readonly kind?: string;
  readonly materialKind?: string;
  readonly excerptKind?: string;
}

export interface BlockedLocalAttachment {
  readonly source: 'inline-mention' | 'wired-source';
  readonly nodeId?: string;
  readonly path: string;
  readonly displayName: string;
  readonly extension: string;
  readonly placeholder: string;
  readonly reason: string;
}

export interface EvaluateLocalRedactionGateInput {
  readonly text: string;
  readonly workspacePath?: string | null;
  readonly wiredSources?: readonly LocalRedactionWiredSource[];
  readonly inlineMentions?: readonly string[];
  readonly extraTerms?: readonly string[];
}

export interface LocalRedactionGateResult {
  readonly schemaVersion: 1;
  readonly originalText: string;
  readonly redactedText: string;
  readonly changed: boolean;
  readonly redactedCount: number;
  readonly matches: readonly LocalRedactionMatch[];
  readonly blockedAttachments: readonly BlockedLocalAttachment[];
  readonly blockedSourceNodeIds: readonly string[];
  readonly attachments: readonly never[];
  readonly appliedExtraTerms: readonly string[];
  readonly summaryZh: string;
  readonly summaryEn: string;
}

export interface BlockedRawMediaCheck {
  readonly blocked: boolean;
  readonly extension: string | null;
  readonly reason: string | null;
}

export interface AudienceExportMediaOptions {
  readonly includeRedactedMedia?: boolean;
}

export interface AudienceExportMediaPolicy {
  readonly includeRedactedMedia: boolean;
  readonly includeRawUnredactedMedia: false;
}

export interface AudienceExportMediaItem {
  readonly id?: string;
  readonly path?: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly kind?: string;
  readonly redacted?: boolean;
}

export declare const LOCAL_REDACTION_GATE_SCHEMA_VERSION: 1;
export declare const LOCAL_REDACTION_PLACEHOLDERS: Readonly<Record<Exclude<LocalRedactionCategory, 'raw-media'>, string>>;
export declare const LOCAL_REDACTION_CATEGORY_META: Readonly<
  Record<LocalRedactionCategory, { readonly labelZh: string; readonly labelEn: string }>
>;
export declare const BLOCKED_RAW_MEDIA_EXTENSIONS: ReadonlySet<string>;
export declare const DEFAULT_AUDIENCE_EXPORT_OPTIONS: Readonly<{ readonly includeRedactedMedia: false }>;

export declare class LocalRedactionGateError extends Error {
  readonly code: 'LOCAL_REDACTION_GATE_UNCONFIRMED' | 'LOCAL_REDACTION_GATE_ATTACHMENTS_FORBIDDEN';
  constructor(
    code: 'LOCAL_REDACTION_GATE_UNCONFIRMED' | 'LOCAL_REDACTION_GATE_ATTACHMENTS_FORBIDDEN',
    message: string,
  );
}

export declare function formatLocalMediaOmittedPlaceholder(ext: string): string;
export declare function isBlockedRawMediaPath(
  pathOrName: string,
  mimeType?: string,
  kindHint?: string,
): BlockedRawMediaCheck;
export declare function formatLocalRedactionCategoryLabel(
  category: LocalRedactionCategory,
  locale?: 'zh' | 'en',
): string;
export declare function evaluateLocalRedactionGate(
  input?: EvaluateLocalRedactionGateInput,
): LocalRedactionGateResult;
export declare function assertRedactionGateConfirmed(input?: {
  required?: boolean;
  confirmed?: boolean;
  attachments?: readonly unknown[];
}): void;
export declare function resolveAudienceExportMediaPolicy(
  options?: AudienceExportMediaOptions,
): AudienceExportMediaPolicy;
export declare function filterAudienceExportMedia<T extends AudienceExportMediaItem>(
  items?: readonly T[],
  options?: AudienceExportMediaOptions,
): {
  readonly policy: AudienceExportMediaPolicy;
  readonly included: T[];
  readonly excluded: T[];
};
