export declare const OFFLINE_SANDBOX_API_BASE: '/thoughtdag/api/phytory/sandbox';
export declare const OFFLINE_SANDBOX_CHANNEL: 'phytory-offline-sandbox/1';
export declare const OFFLINE_SANDBOX_IFRAME_ATTR: 'allow-scripts';
export declare const OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT: 'sandbox:external-link-request';
export declare const OFFLINE_SANDBOX_CSP: string;

export type WhitelistedSandboxMessageType =
  | 'audit:select-candidate'
  | 'teach:navigate-local'
  | 'teach:submit-quiz-summary';

export declare const WHITELISTED_SANDBOX_MESSAGE_TYPES: readonly WhitelistedSandboxMessageType[];

export interface AuditSelectCandidateMessage {
  channel: 'phytory-offline-sandbox/1';
  type: 'audit:select-candidate';
  reportId: string;
  candidateId: string;
  title: string;
  summary?: string;
  severity: 'high' | 'medium' | 'low';
  domain: 'code' | 'pipeline';
  files: string[];
  vocabularyTags: Array<'module' | 'interface' | 'depth' | 'seam' | 'adapter' | 'leverage' | 'locality'>;
}

export interface TeachNavigateLocalMessage {
  channel: 'phytory-offline-sandbox/1';
  type: 'teach:navigate-local';
  trackSlug: string;
  targetPath: string;
  anchor?: string;
}

export interface TeachSubmitQuizSummaryMessage {
  channel: 'phytory-offline-sandbox/1';
  type: 'teach:submit-quiz-summary';
  trackSlug: string;
  lessonId: string;
  score: number;
  total: number;
  masteredTerms: string[];
  missedTopics: string[];
  completedAt?: string;
}

export type WhitelistedSandboxMessage =
  | AuditSelectCandidateMessage
  | TeachNavigateLocalMessage
  | TeachSubmitQuizSummaryMessage;

export type SandboxMessageValidationResult =
  | { ok: true; message: WhitelistedSandboxMessage }
  | { ok: false; reason: string };

export type SandboxExternalLinkValidationResult =
  | { ok: true; url: string; hostname: string; label: string }
  | { ok: false; reason: string; error?: string };

export declare function validateExternalLinkUrl(
  rawUrl: unknown,
): { ok: true; url: string; hostname: string } | { ok: false; error: string };

export declare function validateSandboxPostMessage(raw: unknown): SandboxMessageValidationResult;

export declare function validateSandboxExternalLinkRequest(
  raw: unknown,
  expectedNonce: string,
): SandboxExternalLinkValidationResult;

export declare function isExternalCdnUrl(url: unknown): boolean;

export declare function stripExternalCdnTags(rawHtml: string): { html: string; strippedCount: number };
