export type ReadPolicyDecision = 'allow' | 'deny' | 'ask';
export type CaptureFilterDecision = 'keep' | 'drop' | 'redact';

export declare const READ_POLICY_DECISIONS: readonly ReadPolicyDecision[];
export declare const CAPTURE_FILTER_DECISIONS: readonly CaptureFilterDecision[];

export interface ReadPolicyTimeRange {
  readonly start?: string | number | null;
  readonly end?: string | number | null;
}

export interface ReadPolicyContext {
  readonly sourceKind: string;
  readonly action?: string;
  readonly tool?: string;
  readonly appId?: string | null;
  readonly appName?: string | null;
  readonly apps?: readonly string[];
  readonly query?: string;
  readonly keyframeId?: string | null;
  readonly displayId?: string | null;
  readonly resourceId?: string | null;
  readonly resourcePath?: string | null;
  readonly timeRange?: ReadPolicyTimeRange | null;
  readonly capturedAt?: string | number | null;
  readonly strokeCount?: number;
  readonly sessionId?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ReadPolicyVerdict {
  readonly decision: ReadPolicyDecision;
  readonly reason?: string;
  readonly policyId?: string;
}

export type ReadPolicyEvaluator = (
  context: ReadPolicyContext,
) => ReadPolicyVerdict | Promise<ReadPolicyVerdict>;

export interface ReadPolicyHook {
  readonly evaluate: ReadPolicyEvaluator;
}

export interface StorageCodecContext {
  readonly purpose?: string;
  readonly resourceId?: string;
}

export interface StorageCodec {
  readonly codecId: string;
  readonly encodeText: (plaintext: string, context?: StorageCodecContext) => string | Promise<string>;
  readonly decodeText: (stored: string, context?: StorageCodecContext) => string | Promise<string>;
  readonly encodeBytes: (plaintext: Uint8Array, context?: StorageCodecContext) => Uint8Array | Promise<Uint8Array>;
  readonly decodeBytes: (stored: Uint8Array, context?: StorageCodecContext) => Uint8Array | Promise<Uint8Array>;
}

export interface CaptureFilterCandidate {
  readonly sourceKind?: string;
  readonly appId?: string | null;
  readonly appName?: string | null;
  readonly windowTitle?: string | null;
  readonly text?: string | null;
  readonly textSource?: string;
  readonly hasKeyframe?: boolean;
  readonly frameMeta?: Readonly<Record<string, unknown>> | null;
  readonly capturedAt?: string | number | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface CaptureFilterVerdict {
  readonly decision: CaptureFilterDecision;
  readonly text?: string | null;
  readonly dropKeyframe?: boolean;
  readonly reason?: string;
  readonly ruleId?: string;
}

export type CaptureFilterEvaluator = (
  candidate: CaptureFilterCandidate,
) => CaptureFilterVerdict | Promise<CaptureFilterVerdict>;

export interface CaptureFilterHook {
  readonly filter: CaptureFilterEvaluator;
}

export interface LocalDataPolicySeams {
  readonly readPolicy: ReadPolicyHook | ReadPolicyEvaluator;
  readonly storageCodec: StorageCodec;
  readonly captureFilter: CaptureFilterHook | CaptureFilterEvaluator;
}

export interface CreateLocalDataPolicySeamsOptions {
  readonly readPolicy?: ReadPolicyHook | ReadPolicyEvaluator | null;
  readonly storageCodec?: StorageCodec | null;
  readonly captureFilter?: CaptureFilterHook | CaptureFilterEvaluator | null;
}

export declare const DEFAULT_READ_POLICY_HOOK: ReadPolicyHook;
export declare const PLAINTEXT_STORAGE_CODEC: StorageCodec;
export declare const DEFAULT_STORAGE_CODEC: StorageCodec;
export declare const DEFAULT_CAPTURE_FILTER_HOOK: CaptureFilterHook;

export declare function evaluateReadPolicy(
  hook: ReadPolicyHook | ReadPolicyEvaluator | null | undefined,
  context: ReadPolicyContext,
): Promise<ReadPolicyVerdict>;

export declare function resolveStorageCodec(
  codec: StorageCodec | null | undefined,
): StorageCodec;

export declare function applyCaptureFilter(
  hook: CaptureFilterHook | CaptureFilterEvaluator | null | undefined,
  candidate: CaptureFilterCandidate,
): Promise<CaptureFilterVerdict>;

export declare function createLocalDataPolicySeams(
  options?: CreateLocalDataPolicySeamsOptions,
): LocalDataPolicySeams;
