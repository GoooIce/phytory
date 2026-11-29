/**
 * Shared background automation guardrail & global emergency-stop contract (ADR-0006).
 *
 * Reused across Ticket #50 (`/loop-me` lightweight read-only periodic loops) and
 * Ticket #51 (`/software-factory` local sandbox factory runs):
 *   - Shared independent background concurrency cap (default `<= 2`)
 *   - Per-source consecutive-failure circuit breaker (default `2` consecutive failures or timeout/over-budget -> `paused`)
 *   - Compact `decision-brief/1` alert emission for bottom-left Top Layer display
 *   - Always-visible global emergency stop ("暂停全部后台循环/工厂")
 */
import { createDecisionBrief } from './phytory-chief-contract.mjs';

export const PHYTORY_BG_GUARD_API_BASE = '/thoughtdag/api/phytory-bg-guard';
export const DEFAULT_BACKGROUND_CONCURRENCY_LIMIT = 2;
export const DEFAULT_CIRCUIT_BREAKER_FAILURES = 2;
export const BACKGROUND_JOB_KINDS = Object.freeze(['periodic-loop', 'factory-run']);
export const BACKGROUND_CIRCUIT_STATES = Object.freeze(['closed', 'open']);

export function phytoryBgGuardBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag';
  return `${base}/api/phytory-bg-guard`;
}

/**
 * Evaluate whether a background run may proceed under the shared guardrail.
 */
export function evaluateBackgroundRunGuard({
  emergencyStopped = false,
  activeBackgroundCount = 0,
  concurrencyLimit = DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
  consecutiveFailures = 0,
  failureThreshold = DEFAULT_CIRCUIT_BREAKER_FAILURES,
  timedOut = false,
  overBudget = false,
} = {}) {
  const limit = Math.max(1, Number(concurrencyLimit) || DEFAULT_BACKGROUND_CONCURRENCY_LIMIT);
  const threshold = Math.max(1, Number(failureThreshold) || DEFAULT_CIRCUIT_BREAKER_FAILURES);
  const active = Math.max(0, Number(activeBackgroundCount) || 0);
  const failures = Math.max(0, Number(consecutiveFailures) || 0);

  if (emergencyStopped === true) {
    return {
      allowed: false,
      shouldTripCircuitBreaker: false,
      code: 'EMERGENCY_STOP_ACTIVE',
      message: '后台全局急停已开启，已阻断新的后台循环或工厂调度。',
    };
  }

  if (timedOut === true || overBudget === true) {
    const cause = timedOut && overBudget
      ? '超时且超出单次预算'
      : timedOut
        ? '执行超时'
        : '超出单次预算';
    return {
      allowed: false,
      shouldTripCircuitBreaker: true,
      code: 'BUDGET_OR_TIMEOUT_TRIP',
      message: `后台任务${cause}，已触发自动熔断并切回暂停态，请人工排查后再恢复。`,
    };
  }

  if (failures >= threshold) {
    return {
      allowed: false,
      shouldTripCircuitBreaker: true,
      code: 'CIRCUIT_BREAKER_OPEN',
      message: `该后台任务已连续失败 ${failures} 次（达到熔断阈值 ${threshold} 次），已自动切回 paused，请排查后人工恢复。`,
    };
  }

  if (active >= limit) {
    return {
      allowed: false,
      shouldTripCircuitBreaker: false,
      code: 'CONCURRENCY_LIMIT_REACHED',
      message: `后台并发池已满（当前 ${active}/${limit}），本次触发将排队等待空闲槽位。`,
    };
  }

  return {
    allowed: true,
    shouldTripCircuitBreaker: false,
    code: 'ALLOWED',
    message: '已通过后台并发与熔断检查。',
  };
}

/**
 * Build a compact `decision-brief/1` alert surfaced in the bottom-left Top Layer
 * when a periodic loop or factory run trips its circuit breaker or hits emergency stop.
 */
export function createBackgroundAlertDecisionBrief({
  source = 'periodic-loop',
  sourceId = null,
  title = '后台任务已自动熔断暂停',
  reason = '连续失败 2 次，已自动切回 paused 状态。',
  consecutiveFailures = DEFAULT_CIRCUIT_BREAKER_FAILURES,
  findings = [],
  pointers = [],
  decisionsNeeded = null,
  createdAt = null,
} = {}) {
  const safeSource = source === 'factory-blueprint' ? 'factory-blueprint' : 'periodic-loop';
  const normalizedFindings = [
    ...(typeof reason === 'string' && reason.trim() ? [reason.trim()] : []),
    ...(Array.isArray(findings) ? findings : []),
  ].filter(Boolean);

  const defaultDecisions = [
    {
      id: `resume-${sourceId || 'bg'}`,
      prompt: '排查异常原因后，是否由你人工恢复该后台任务？',
      recommended: '先查看成品与日志指针，确认恢复条件后再显式启用',
      options: ['查看详情', '保持暂停'],
      targetSkill: null,
      actionKind: 'bg-circuit-resume',
    },
  ];

  const headline = typeof reason === 'string' && reason.trim()
    ? `${reason.trim()}（已自动切回 paused，等待人工排查恢复）`
    : `连续失败 ${consecutiveFailures} 次，已自动切回 paused 状态。`;

  return createDecisionBrief({
    source: safeSource,
    sourceId,
    title,
    status: 'alert',
    headline,
    findings: normalizedFindings,
    decisionsNeeded: Array.isArray(decisionsNeeded) && decisionsNeeded.length > 0
      ? decisionsNeeded
      : defaultDecisions,
    pointers,
    ...(createdAt ? { createdAt } : {}),
  });
}
