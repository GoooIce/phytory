/**
 * Project-wide local data policy seams (ADR-0041).
 *
 * Zero-dependency isomorphic ESM module defining three pluggable seams with
 * side-effect-free allow-first / plaintext defaults:
 *   1. `ReadPolicyHook`    - defaults to `{ decision: 'allow' }`
 *   2. `StorageCodec`      - defaults to identity plaintext text/bytes codec
 *   3. `CaptureFilterHook` - defaults to `{ decision: 'keep' }`
 *
 * All new local read paths, non-secret local stores (e.g. Desktop Timeline Memory),
 * and capture pipelines depend on these seams so stricter access gates, encryption
 * at rest, or capture redaction can be injected without rewriting callers.
 */

export const READ_POLICY_DECISIONS = Object.freeze(['allow', 'deny', 'ask']);
export const CAPTURE_FILTER_DECISIONS = Object.freeze(['keep', 'drop', 'redact']);

const READ_POLICY_DECISION_SET = new Set(READ_POLICY_DECISIONS);
const CAPTURE_FILTER_DECISION_SET = new Set(CAPTURE_FILTER_DECISIONS);

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  throw new TypeError('StorageCodec bytes payload must be a Uint8Array, ArrayBufferView, or ArrayBuffer');
}

function normalizeOptionalString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** Default allow-first ReadPolicyHook (ADR-0041 §1 & §3). */
export const DEFAULT_READ_POLICY_HOOK = Object.freeze({
  evaluate() {
    return Object.freeze({ decision: 'allow' });
  },
});

/** Default zero-overhead plaintext StorageCodec (ADR-0041 §2 & §3). */
export const PLAINTEXT_STORAGE_CODEC = Object.freeze({
  codecId: 'plaintext-v1',
  encodeText(plaintext) {
    return typeof plaintext === 'string' ? plaintext : String(plaintext ?? '');
  },
  decodeText(stored) {
    return typeof stored === 'string' ? stored : String(stored ?? '');
  },
  encodeBytes(plaintext) {
    return toUint8Array(plaintext);
  },
  decodeBytes(stored) {
    return toUint8Array(stored);
  },
});

export const DEFAULT_STORAGE_CODEC = PLAINTEXT_STORAGE_CODEC;

/** Default allow-all CaptureFilterHook within explicit whitelist (ADR-0041 §3). */
export const DEFAULT_CAPTURE_FILTER_HOOK = Object.freeze({
  filter(candidate) {
    if (candidate && typeof candidate === 'object' && Object.hasOwn(candidate, 'text')) {
      return Object.freeze({ decision: 'keep', text: candidate.text });
    }
    return Object.freeze({ decision: 'keep' });
  },
});

/**
 * Evaluate a ReadPolicyHook against a read context.
 * Defaults to `DEFAULT_READ_POLICY_HOOK` (`allow`); custom hooks fail closed (`deny`)
 * when they throw or return a malformed verdict.
 */
export async function evaluateReadPolicy(hook, context) {
  const activeHook = hook ?? DEFAULT_READ_POLICY_HOOK;
  const fn = typeof activeHook === 'function' ? activeHook : activeHook?.evaluate;
  if (typeof fn !== 'function') {
    return Object.freeze({ decision: 'deny', reason: 'invalid_read_policy_hook' });
  }
  try {
    const raw = await fn.call(activeHook, context);
    const decision = raw && typeof raw === 'object' ? raw.decision : undefined;
    if (typeof decision !== 'string' || !READ_POLICY_DECISION_SET.has(decision)) {
      return Object.freeze({ decision: 'deny', reason: 'invalid_read_policy_verdict' });
    }
    const reason = normalizeOptionalString(raw.reason);
    const policyId = normalizeOptionalString(raw.policyId);
    return Object.freeze({
      decision,
      ...(reason ? { reason } : {}),
      ...(policyId ? { policyId } : {}),
    });
  } catch {
    return Object.freeze({ decision: 'deny', reason: 'read_policy_error' });
  }
}

/**
 * Resolve and validate a StorageCodec, defaulting to `PLAINTEXT_STORAGE_CODEC`.
 */
export function resolveStorageCodec(codec) {
  if (codec === undefined || codec === null) {
    return PLAINTEXT_STORAGE_CODEC;
  }
  if (
    typeof codec !== 'object'
    || typeof codec.codecId !== 'string'
    || codec.codecId.trim() === ''
    || typeof codec.encodeText !== 'function'
    || typeof codec.decodeText !== 'function'
    || typeof codec.encodeBytes !== 'function'
    || typeof codec.decodeBytes !== 'function'
  ) {
    throw new TypeError('StorageCodec must provide codecId, encodeText, decodeText, encodeBytes, and decodeBytes');
  }
  return codec;
}

/**
 * Apply a CaptureFilterHook to a capture candidate.
 * Defaults to `DEFAULT_CAPTURE_FILTER_HOOK` (`keep`); custom hooks fail closed (`drop`)
 * when they throw or return a malformed verdict.
 */
export async function applyCaptureFilter(hook, candidate) {
  const activeHook = hook ?? DEFAULT_CAPTURE_FILTER_HOOK;
  const fn = typeof activeHook === 'function' ? activeHook : activeHook?.filter;
  if (typeof fn !== 'function') {
    return Object.freeze({ decision: 'drop', reason: 'invalid_capture_filter_hook' });
  }
  try {
    const raw = await fn.call(activeHook, candidate);
    const decision = raw && typeof raw === 'object' ? raw.decision : undefined;
    if (typeof decision !== 'string' || !CAPTURE_FILTER_DECISION_SET.has(decision)) {
      return Object.freeze({ decision: 'drop', reason: 'invalid_capture_filter_verdict' });
    }
    const reason = normalizeOptionalString(raw.reason);
    const ruleId = normalizeOptionalString(raw.ruleId);
    const hasDropKeyframe = Object.hasOwn(raw, 'dropKeyframe') && raw.dropKeyframe !== undefined;
    if (hasDropKeyframe && typeof raw.dropKeyframe !== 'boolean') {
      return Object.freeze({ decision: 'drop', reason: 'invalid_capture_filter_verdict' });
    }
    const hasText = Object.hasOwn(raw, 'text');
    const fallbackText = decision === 'keep' && candidate && typeof candidate === 'object' && Object.hasOwn(candidate, 'text')
      ? candidate.text
      : undefined;
    return Object.freeze({
      decision,
      ...(hasText ? { text: raw.text } : (fallbackText !== undefined ? { text: fallbackText } : {})),
      ...(hasDropKeyframe ? { dropKeyframe: raw.dropKeyframe } : {}),
      ...(reason ? { reason } : {}),
      ...(ruleId ? { ruleId } : {}),
    });
  } catch {
    return Object.freeze({ decision: 'drop', reason: 'capture_filter_error' });
  }
}

/**
 * Assemble a frozen bundle of all three ADR-0041 policy seams with safe defaults.
 */
export function createLocalDataPolicySeams({
  readPolicy = DEFAULT_READ_POLICY_HOOK,
  storageCodec = PLAINTEXT_STORAGE_CODEC,
  captureFilter = DEFAULT_CAPTURE_FILTER_HOOK,
} = {}) {
  return Object.freeze({
    readPolicy: readPolicy ?? DEFAULT_READ_POLICY_HOOK,
    storageCodec: resolveStorageCodec(storageCodec),
    captureFilter: captureFilter ?? DEFAULT_CAPTURE_FILTER_HOOK,
  });
}
