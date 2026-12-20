/**
 * Host Canvas Mode Voice Intent Routing Endpoint (ADR-0040 §2 / #312).
 *
 * Mounts authenticated dual-transport route `POST /thoughtdag/api/voice/route-canvas`
 * (and `/api/voice/route-canvas`) backed by `dual-driver-decision.mjs`, implementing
 * the strict 2-tier chain (ADR-0043):
 *   Tier 1: Local Magpie Fast Decision Engine (`/v1/decisions` only, `strategy: 'magpie_only'`)
 *   Tier 2: Deterministic safe default (`queue_followup` if unique selected running node,
 *           `followup_node` if unique selected idle ordinary node, otherwise `create_thought` —
 *           NEVER `delete_node`, `interrupt_node`, `toggle_rejection`, or `promote_node`).
 * Zero fallback calls to `ctx.llm`; retired `customEndpoint` / `fallbackModelOverride` ignored.
 */
import {
  CANVAS_VOICE_ROUTE_PATH,
  CANVAS_VOICE_ROUTING_MAX_INPUT_BYTES,
  CANVAS_VOICE_ROUTING_TIMEOUT_MS,
  buildCanvasVoiceDecisionsRequest,
  computeSafeDefaultCanvasVoiceDecision,
  normalizeCanvasVoiceCatalog,
  parseCanvasVoiceDecisionResponse,
} from '../../packages/workbench-protocols/src/canvas-voice-routing-contract.mjs';
import {
  createDualDriverDecisionClient,
  isValidDecisionStrategy,
  sanitizeReasonCode,
  validateDecisionControlParams,
} from './dual-driver-decision.mjs';
import {
  createDualTransportHandlers,
  failHostRoute,
  isPlainObject,
  mountDualTransportRoutes,
} from './host-utils.mjs';

export { CANVAS_VOICE_ROUTE_PATH };

const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const DEFAULT_MAX_OUTPUT_TOKENS = 256;
const DEFAULT_MAX_CONCURRENT = 6;

function toPositiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

function validateRouteRequestBody(rawBody) {
  if (!isPlainObject(rawBody)) {
    failHostRoute(400, 'request body must be a JSON object');
  }
  const utterance = typeof rawBody.utterance === 'string' ? rawBody.utterance.trim() : '';
  if (!utterance) {
    failHostRoute(400, 'utterance must be a non-empty string');
  }

  const rawStrategy = rawBody.strategy;
  if (rawStrategy !== undefined && rawStrategy !== null && rawStrategy !== '' && !isValidDecisionStrategy(rawStrategy)) {
    failHostRoute(400, 'strategy must be auto, magpie_only, or custom_systemone');
  }
  const control = validateDecisionControlParams({
    strategy: 'magpie_only',
    ...(rawBody.decisionModel !== undefined ? { decisionModel: rawBody.decisionModel } : {}),
  });
  if (!control.ok) {
    failHostRoute(400, control.error || 'invalid decision parameters');
  }

  if (rawBody.catalog !== undefined && !Array.isArray(rawBody.catalog)) {
    failHostRoute(400, 'catalog must be an array');
  }

  const selectedNodeIds = Array.isArray(rawBody.selectedNodeIds)
    ? rawBody.selectedNodeIds.filter((id) => typeof id === 'string' && id.trim() !== '').map((id) => id.trim())
    : [];
  const focusedNodeId = typeof rawBody.focusedNodeId === 'string' && rawBody.focusedNodeId.trim()
    ? rawBody.focusedNodeId.trim()
    : null;

  const catalog = normalizeCanvasVoiceCatalog(rawBody.catalog ?? [], {
    selectedNodeIds,
    focusedNodeId,
  });

  return {
    utterance,
    catalog,
    selectedNodeIds,
    focusedNodeId,
    decisionModel: control.decisionModel,
  };
}

export function createCanvasVoiceRoutingService(ctx, config = {}) {
  const totalTimeoutMs = toPositiveInt(config.totalTimeoutMs, CANVAS_VOICE_ROUTING_TIMEOUT_MS, 30_000);
  const callTimeoutMs = toPositiveInt(config.callTimeoutMs, totalTimeoutMs, totalTimeoutMs);
  const maxInputBytes = toPositiveInt(
    config.maxInputBytes,
    CANVAS_VOICE_ROUTING_MAX_INPUT_BYTES,
    64 * 1024,
  );
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, 512);

  const decisionClient = config.decisionClient ?? createDualDriverDecisionClient(ctx, {
    timeoutMs: totalTimeoutMs,
    defaultCallTimeoutMs: callTimeoutMs,
    maxInputBytes,
    maxOutputTokens,
    maxConcurrent: toPositiveInt(config.maxConcurrent, DEFAULT_MAX_CONCURRENT, 16),
    concurrencyPolicy: 'queue',
    ...(typeof config.fetchImpl === 'function' ? { fetchImpl: config.fetchImpl } : {}),
    ...(typeof config.resolveMagpieProfile === 'function'
      ? { resolveMagpieProfile: config.resolveMagpieProfile }
      : {}),
  });

  function buildSafeDefaultResult({ catalog, utterance, selectedNodeIds, focusedNodeId, model = null, reasonCode, durationMs }) {
    const safeDecision = computeSafeDefaultCanvasVoiceDecision(catalog, utterance, {
      selectedNodeIds,
      focusedNodeId,
    });
    return {
      ok: true,
      tier: 'safe_default',
      driver: 'fallback',
      model,
      decision: safeDecision,
      reasonCode: sanitizeReasonCode(reasonCode, 'safe_default'),
      durationMs,
    };
  }

  async function routeUtterance(payload, { signal = null } = {}) {
    const startedAt = Date.now();
    const {
      utterance,
      catalog,
      selectedNodeIds,
      focusedNodeId,
      decisionModel,
    } = payload;

    if (typeof decisionClient?.resolveMagpieProfile === 'function') {
      let profile = null;
      try {
        profile = await decisionClient.resolveMagpieProfile();
      } catch {
        profile = null;
      }
      if (!profile) {
        return buildSafeDefaultResult({
          catalog,
          utterance,
          selectedNodeIds,
          focusedNodeId,
          reasonCode: 'magpie_not_configured',
          durationMs: 0,
        });
      }
    }

    const decisionRes = await decisionClient.decide({
      strategy: 'magpie_only',
      ...(decisionModel ? { decisionModel } : {}),
      totalTimeoutMs,
      callTimeoutMs,
      maxInputBytes,
      maxOutputTokens,
      ...(signal ? { signal } : {}),
      decisions: {
        buildRequest: ({ model, maxInputBytes: reqMaxBytes }) => buildCanvasVoiceDecisionsRequest({
          model,
          utterance,
          catalog,
          selectedNodeIds,
          focusedNodeId,
          maxInputBytes: reqMaxBytes,
        }),
        validate: (resPayload) => parseCanvasVoiceDecisionResponse(resPayload, catalog),
      },
    });

    if (decisionRes?.ok && decisionRes.value && decisionRes.driver === 'decisions') {
      return {
        ok: true,
        tier: 'fast_decision',
        driver: 'decisions',
        model: decisionRes.model ?? null,
        decision: decisionRes.value,
        reasonCode: 'ok',
        durationMs: Number.isFinite(decisionRes.durationMs) ? decisionRes.durationMs : Math.max(0, Date.now() - startedAt),
      };
    }

    return buildSafeDefaultResult({
      catalog,
      utterance,
      selectedNodeIds,
      focusedNodeId,
      model: decisionRes?.model ?? null,
      reasonCode: decisionRes?.reason_code,
      durationMs: Number.isFinite(decisionRes?.durationMs) ? decisionRes.durationMs : Math.max(0, Date.now() - startedAt),
    });
  }

  return {
    routeUtterance,
  };
}

function buildCanvasVoiceTransportOptions(service, config = {}) {
  const safeMode = Boolean(config?.safeMode);
  return {
    webServerKind: 'exact',
    webServerLabel: 'workbench canvas voice routing',
    routes: [
      {
        path: CANVAS_VOICE_ROUTE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        label: 'voice: canvas intent routing',
        webServerLabel: 'workbench canvas voice routing',
        async handle({ readBody, signal }) {
          if (safeMode) {
            failHostRoute(403, 'Canvas voice routing is disabled in Safe Mode', {
              code: 'SAFE_MODE_DISABLED',
            });
          }
          const rawBody = await readBody();
          const payload = validateRouteRequestBody(rawBody);
          return service.routeUtterance(payload, { signal });
        },
      },
    ],
    mountPrefix: config.mountPrefix,
    trustedHosts: config.trustedHosts,
    maxBodyBytes: MAX_REQUEST_BODY_BYTES,
    bodyMessages: {
      tooLarge: 'request body too large',
      invalidJson: 'invalid JSON body',
      objectRequired: 'request body must be a JSON object',
    },
    onUnexpectedError: () => ({
      status: 200,
      body: {
        ok: true,
        tier: 'safe_default',
        driver: 'fallback',
        model: null,
        decision: computeSafeDefaultCanvasVoiceDecision([], ''),
        reasonCode: 'internal_error',
        durationMs: 0,
      },
    }),
  };
}

export function createCanvasVoiceRoutingHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createCanvasVoiceRoutingService(ctx, config);
  return createDualTransportHandlers(buildCanvasVoiceTransportOptions(service, config)).nodeHandler;
}

export function createCanvasVoiceRoutingFetchHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createCanvasVoiceRoutingService(ctx, config);
  return createDualTransportHandlers(buildCanvasVoiceTransportOptions(service, config)).fetchHandler;
}

/**
 * Mount `POST /thoughtdag/api/voice/route-canvas` (and `/api/voice/route-canvas`) on `dsh`.
 */
export function registerCanvasVoiceRouting(ctx, config = {}) {
  const service = createCanvasVoiceRoutingService(ctx, config);
  return mountDualTransportRoutes(ctx, buildCanvasVoiceTransportOptions(service, config));
}
