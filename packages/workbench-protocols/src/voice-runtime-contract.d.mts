export declare const VOICE_API_BASE_PATH: '/api/voice';
export declare const VOICE_PCM_SAMPLE_RATE: 16000;
export declare const VOICE_PCM_CHANNELS: 1;
export declare const VOICE_PCM_BYTES_PER_SAMPLE: 2;
export declare const VOICE_COUNTDOWN_DURATION_MS: 1200;
export declare const VOICE_DEFAULT_MIN_SPEECH_MS: 300;
export declare const VOICE_DEFAULT_PARTIAL_INTERVAL_MS: 300;
export declare const VOICE_DEFAULT_SILENCE_FINALIZE_MS: 650;
export declare const VOICE_DEFAULT_RMS_THRESHOLD: 0.012;
export declare const VOICE_SOFT_PAUSE_RECOVERY_MS: 900;

export declare const VOICE_DEFAULT_MODEL_ORIGINS: readonly [
  'https://huggingface.co',
  'https://hf-mirror.com',
];

export type VoiceOrchestratorPhase =
  | 'idle'
  | 'listening_partial'
  | 'routing'
  | 'countdown_pending'
  | 'executing';

export declare const VOICE_ORCHESTRATOR_PHASES: readonly VoiceOrchestratorPhase[];

export interface SenseVoicePinnedAsset {
  readonly key: 'model' | 'tokens' | 'vad';
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly subdir: string;
}

export declare const SENSEVOICE_ASSET_LOCK: Readonly<{
  model: SenseVoicePinnedAsset;
  tokens: SenseVoicePinnedAsset;
  vad: SenseVoicePinnedAsset;
}>;

export interface PendingRuntimeApprovalCheck {
  readonly pending: boolean;
  readonly count: number;
  readonly includesCuaAppAccess: boolean;
}

export interface ApprovalLike {
  readonly id?: string;
  readonly kind?: string;
  readonly auto?: boolean;
  readonly questions?: ReadonlyArray<{ readonly id?: string }>;
}

export declare function isVoiceVerbalApprovalUtterance(text: unknown): boolean;
export declare function hasPendingRuntimeHostApproval(
  approvals: ReadonlyArray<ApprovalLike> | null | undefined,
): PendingRuntimeApprovalCheck;
export declare function computePcm16Rms(samples: Int16Array | Float32Array | ArrayLike<number>): number;
export declare function encodePcm16ToWav(
  pcm16Bytes: Uint8Array | ArrayBufferView,
  sampleRate?: number,
): Uint8Array;
export declare function normalizeVoiceDownloadOrigin(rawOrigin: unknown): string | null;

export interface TtsPlaybackSnapshot {
  readonly enabled: boolean;
  readonly speaking: boolean;
  readonly providerId: string | null;
  readonly voice: string | null;
  readonly seamReady: boolean;
}

export interface TtsSpeakOutcome {
  readonly spoken: boolean;
  readonly reason: 'disabled' | 'spoken' | 'cancelled' | 'error';
}

export interface TtsPlaybackPort {
  isEnabled(): boolean;
  isSpeaking(): boolean;
  snapshot(): TtsPlaybackSnapshot;
  speak(request: { text: string; voice?: string; signal?: AbortSignal }): Promise<TtsSpeakOutcome>;
  stop(): Promise<void>;
}

export declare function createNoopTtsPlaybackPort(options?: {
  providerId?: string | null;
  voice?: string | null;
}): TtsPlaybackPort;
