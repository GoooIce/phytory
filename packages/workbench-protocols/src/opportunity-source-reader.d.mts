/** Host-only bounded acquisition. Native protocol owns scope, identity and persistence. */
export interface SourceBudget {
  reserveHttpRequest(url: string): void;
  consumeBodyBytes(count: number): void;
  remainingMs(): number;
}
export interface SourceReaderAdapters {
  now(): Date;
  resolvePublicAddresses(hostname: string, signal: AbortSignal): Promise<readonly string[]>;
  requestPinned(input: { url: string; addresses: readonly string[]; signal: AbortSignal }): Promise<{
    status: number;
    headers: Readonly<Record<string, string>>;
    body: AsyncIterable<Uint8Array>;
    close(): Promise<void>;
  }>;
  sha256(bytes: Uint8Array): Promise<string>;
}
export interface SourceReaderConfig {
  policyVersion: string;
  allowedSchemes: readonly string[];
  allowedPorts: readonly number[];
  allowedContentTypes: readonly string[];
  maxUrlChars: number;
  maxRedirects: number;
  maxBodyBytesPerResponse: number;
  maxTextUtf16Units: number;
  timeoutMs: number;
  extractorVersion: string;
  adapters?: SourceReaderAdapters;
}
export interface SourceSnapshot {
  kind: 'source-snapshot.v1';
  requestedUrl: string;
  resolvedUrl: string;
  fetchedAt: string;
  httpStatus: number;
  contentType: string | null;
  charset: string | null;
  title: string | null;
  sourceVersion: { kind: string; value: string } | null;
  redirects: { from: string; to: string; status: number }[];
  capture: {
    bodyComplete: boolean;
    bytesRetained: number;
    rawBodySha256: string | null;
    extractionComplete: boolean;
    textSha256: string;
    extractor: string;
    limitations: string[];
  };
  text: string;
}
export interface SourceFailure {
  code: 'invalid_url' | 'blocked_destination' | 'proxy_unavailable' | 'unsupported_type' |
    'http_error' | 'timeout' | 'cancelled' | 'budget_exhausted' | 'read_error' | 'extraction_error';
  message: string;
  httpStatus: number | null;
  retryable: boolean;
}
export type ReadSourceResult = { ok: true; snapshot: SourceSnapshot } | { ok: false; failure: SourceFailure };
export interface ReadSourceRequest { sourceUrl: string; signal: AbortSignal; budget: SourceBudget }
export function createSourceReader(config: SourceReaderConfig): {
  read(request: ReadSourceRequest): Promise<ReadSourceResult>;
};
/** Code-only HTTPS/DNS seams; no option permits private destinations or disabled TLS. */
export function createBuiltinSourceAdapters(options?: {
  lookup?: typeof import('node:dns/promises').lookup;
  request?: typeof import('node:https').request;
  now?: () => Date;
  proxyEnvironment?: Readonly<Record<string, string | undefined>> | (() => Readonly<Record<string, string | undefined>>);
}): SourceReaderAdapters;
