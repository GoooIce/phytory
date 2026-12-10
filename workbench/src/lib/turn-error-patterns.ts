/**
 * Single source of truth for HTTP, timeout, rate-limit, network/transport,
 * geo-routing, and authentication error classification patterns shared between
 * user-facing turn recovery (`canvas-i18n.ts`) and model health tracking (`dsh-model-health.ts`).
 */

export const TIMEOUT_ERROR_RE = /\b504\b|gateway\s*timeout|timed?\s*out|etimedout|deadline\s*exceeded|超时/i;

export const RATE_LIMIT_ERROR_RE = /\b429\b|rate[_\s-]*limit|too\s+many\s+requests|rpm|tpm|quota|throttl|限流|频率/i;

export const NETWORK_ERROR_RE = /\b(?:502|503)\b|failed\s+to\s+fetch|fetch\s+failed|econn(?:refused|reset|aborted)?|enotfound|enetunreach|socket(?:\s+hang\s+up)?|network\s*(?:error|down|unreachable)|offline|断网|网络|连接失败|无法连接/i;

export const TRANSPORT_ERROR_RE = /\btransport\b|\bnetwork\b|econn|socket|timeout/i;

export const GEO_REGION_ERROR_RE = /outside europe|region|geo|unavailable in your|hosted outside/i;

export const AUTH_ERROR_RE = /\b401\b|\b403\b|unauthorized|forbidden|auth|credential/i;
