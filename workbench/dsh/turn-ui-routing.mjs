/**
 * Pre-turn `System One` Turn UI Routing orchestrator & unbound session artifact
 * sandbox initializer (ADR-0034 Clause 4, Ticket #251).
 *
 * Extracted from `dynamic-skill-mounting.mjs` so dynamic skill recall and pre-turn
 * UI modality routing each live in a single-responsibility module while still
 * sharing one parallel `decideBatch` RTT within the `<= 2,500ms` fail-open budget.
 */
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  buildSessionArtifactScopeId,
  parseSessionArtifactScopeId,
} from '../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  TURN_UI_HINT_SOURCE_KIND,
  TURN_UI_ROUTING_MAX_INPUT_BYTES,
  TURN_UI_ROUTING_TIMEOUT_MS,
  buildTurnUiDecisionsRequest,
  buildTurnUiLlmPrompt,
  buildTurnUiSystemOneRequest,
  normalizeActiveStageViews,
  parseTurnUiDecisionResponse,
  parseTurnUiLlmResponse,
  renderTurnUiHint,
} from '../../packages/workbench-protocols/src/turn-ui-routing-contract.mjs';
import { createDecisionBudget } from './dual-driver-decision.mjs';
import { safeService } from './host-utils.mjs';

export { TURN_UI_HINT_SOURCE_KIND, TURN_UI_ROUTING_TIMEOUT_MS };

function toPositiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

function resolveBoundWorkspaceId(ctx, { workspaceId = null, sessionId = null } = {}) {
  if (typeof workspaceId === 'string' && workspaceId.trim()) {
    return workspaceId.trim();
  }
  if (!sessionId) return null;
  const sessions = safeService(ctx, 'sessions');
  const sessionProjections = safeService(ctx, 'sessionProjections') ?? safeService(ctx?.root, 'sessionProjections');
  const session = typeof sessions?.get === 'function' ? sessions.get(sessionId) : null;
  if (session && typeof session.workspaceId === 'string' && session.workspaceId.trim()) {
    return session.workspaceId.trim();
  }
  if (session && typeof sessionProjections?.stateOf === 'function') {
    try {
      const projected = sessionProjections.stateOf(session, 'workspaceId');
      if (typeof projected === 'string' && projected.trim()) {
        return projected.trim();
      }
    } catch {
      /* fail open */
    }
  }
  return null;
}

export function createTurnUiRoutingOrchestrator(ctx, config = {}) {
  const stage1DefaultMs = toPositiveInt(config.stage1TimeoutMs, TURN_UI_ROUTING_TIMEOUT_MS, 30_000);
  const turnUiTimeoutMs = toPositiveInt(
    config.turnUiTimeoutMs,
    Math.min(TURN_UI_ROUTING_TIMEOUT_MS, stage1DefaultMs),
    TURN_UI_ROUTING_TIMEOUT_MS,
  );
  const enabled = config.enableTurnUiRouting !== false;
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, 384, 1024);
  const renderTurnUiHintFn = typeof config.renderTurnUiHint === 'function'
    ? config.renderTurnUiHint
    : renderTurnUiHint;

  async function ensureUnboundSessionSandboxRoot(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
    const scopeId = buildSessionArtifactScopeId(sessionId);
    const parsed = parseSessionArtifactScopeId(scopeId);
    if (!parsed) return null;

    if (typeof config.generativeArtifactsService?.ensureSessionSandboxRoot === 'function') {
      try {
        const ensured = await config.generativeArtifactsService.ensureSessionSandboxRoot(parsed.sessionId);
        if (ensured && typeof ensured.sandboxRoot === 'string' && ensured.sandboxRoot.trim()) {
          return ensured.sandboxRoot.trim();
        }
      } catch {
        /* fall through */
      }
    }

    if (typeof config.generativeArtifactsService?.resolveScopeRoot === 'function') {
      try {
        const root = await config.generativeArtifactsService.resolveScopeRoot(scopeId, { createIfSession: true });
        if (typeof root === 'string' && root.trim()) {
          await mkdir(join(root.trim(), '.phytory', 'artifacts'), { recursive: true });
          return root.trim();
        }
      } catch {
        /* fall through */
      }
    }

    if (typeof config.stateDir === 'string' && config.stateDir.trim()) {
      try {
        const sandboxRoot = join(
          resolve(config.stateDir.trim()),
          'generative-session-sandboxes',
          parsed.sessionId,
        );
        await mkdir(join(sandboxRoot, '.phytory', 'artifacts'), { recursive: true, mode: 0o700 });
        return sandboxRoot;
      } catch {
        return null;
      }
    }

    return null;
  }

  async function prepareTurnContext(request = {}) {
    const normalizedStageViews = normalizeActiveStageViews(request.activeStageViews, {
      focusedStageViewId: request.focusedStageViewId,
    });
    const focusedStageViewId = normalizedStageViews.find((v) => v.focused)?.viewId ?? null;
    const sessionId = typeof request.sessionId === 'string' && request.sessionId.trim()
      ? request.sessionId.trim()
      : null;
    const boundWorkspaceId = resolveBoundWorkspaceId(ctx, {
      workspaceId: request.workspaceId ?? null,
      sessionId,
    });

    const sessionSandboxRoot = !boundWorkspaceId && sessionId
      ? await ensureUnboundSessionSandboxRoot(sessionId)
      : null;

    return {
      normalizedStageViews,
      focusedStageViewId,
      boundWorkspaceId,
      sessionSandboxRoot,
    };
  }

  function buildDecisionRequest({
    prompt,
    turnContext,
    strategy,
    decisionModel,
    customEndpoint,
    fallbackModelOverride,
    budgetMs,
  }) {
    if (!enabled) return null;
    const effectiveBudgetMs = Math.min(turnUiTimeoutMs, budgetMs, TURN_UI_ROUTING_TIMEOUT_MS);
    if (effectiveBudgetMs <= 0) return null;
    const normalizedStageViews = turnContext?.normalizedStageViews ?? [];
    const focusedStageViewId = turnContext?.focusedStageViewId ?? null;

    return {
      strategy,
      ...(decisionModel ? { decisionModel } : {}),
      ...(customEndpoint ? { customEndpoint } : {}),
      ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
      totalTimeoutMs: effectiveBudgetMs,
      callTimeoutMs: effectiveBudgetMs,
      maxInputBytes: TURN_UI_ROUTING_MAX_INPUT_BYTES,
      maxOutputTokens,
      decisions: {
        buildRequest: ({ model, maxInputBytes }) => buildTurnUiDecisionsRequest({
          model,
          prompt,
          activeStageViews: normalizedStageViews,
          focusedStageViewId,
          maxInputBytes,
        }),
        validate: (payload) => parseTurnUiDecisionResponse(payload, normalizedStageViews),
      },
      systemone: {
        buildRequest: ({ model, maxInputBytes }) => buildTurnUiSystemOneRequest({
          model,
          prompt,
          activeStageViews: normalizedStageViews,
          focusedStageViewId,
          maxInputBytes,
        }),
        validate: (payload) => parseTurnUiDecisionResponse(payload, normalizedStageViews),
      },
      llm: {
        buildPrompt: ({ maxInputBytes }) => buildTurnUiLlmPrompt({
          prompt,
          activeStageViews: normalizedStageViews,
          focusedStageViewId,
          maxInputBytes,
        }),
        validate: (parsedObj) => parseTurnUiLlmResponse(parsedObj, normalizedStageViews),
      },
    };
  }

  function resolveOutcome(turnUiRes, turnContext) {
    if (!turnUiRes || !turnUiRes.ok || !turnUiRes.value) {
      return { turnUiHint: null, renderedTurnUiHint: null };
    }
    const decision = turnUiRes.value;
    const normalizedStageViews = turnContext?.normalizedStageViews ?? [];
    const matchedView = decision.target?.mode === 'edit'
      ? (normalizedStageViews.find((v) => v.viewId === decision.target.viewId) ?? null)
      : null;
    let rendered = null;
    try {
      const text = renderTurnUiHintFn(
        decision,
        matchedView,
        turnContext?.sessionSandboxRoot
          ? { sessionSandboxRoot: turnContext.sessionSandboxRoot }
          : undefined,
      );
      rendered = typeof text === 'string' && text.trim() ? text : null;
    } catch {
      rendered = null;
    }
    return {
      turnUiHint: decision,
      renderedTurnUiHint: rendered,
    };
  }

  async function decideStandalone({
    decisionClient,
    prompt,
    turnContext,
    strategy,
    decisionModel,
    customEndpoint,
    fallbackModelOverride,
    totalTimeoutMs,
    parentSignal,
  }) {
    if (!enabled) return { turnUiHint: null, renderedTurnUiHint: null };
    const uiBudget = createDecisionBudget(
      Math.min(turnUiTimeoutMs, totalTimeoutMs, TURN_UI_ROUTING_TIMEOUT_MS),
      parentSignal,
    );
    try {
      const uiRem = uiBudget.remainingMs();
      if (uiRem <= 0 || uiBudget.signal.aborted) {
        return { turnUiHint: null, renderedTurnUiHint: null };
      }
      const uiReq = buildDecisionRequest({
        prompt,
        turnContext,
        strategy,
        decisionModel,
        customEndpoint,
        fallbackModelOverride,
        budgetMs: uiRem,
      });
      if (!uiReq) return { turnUiHint: null, renderedTurnUiHint: null };
      const uiRes = await decisionClient.decide({
        ...uiReq,
        signal: uiBudget.signal,
      });
      return resolveOutcome(uiRes, turnContext);
    } catch {
      return { turnUiHint: null, renderedTurnUiHint: null };
    } finally {
      uiBudget.dispose();
    }
  }

  return Object.freeze({
    enabled,
    turnUiTimeoutMs,
    ensureUnboundSessionSandboxRoot,
    prepareTurnContext,
    buildDecisionRequest,
    resolveOutcome,
    decideStandalone,
  });
}
