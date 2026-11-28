/**
 * Background update poll scheduler (30s initial + 4h interval + exponential backoff up to 24h + jitter).
 */

export const DEFAULT_POLL_INITIAL_DELAY_MS = 30_000;
export const DEFAULT_POLL_BASE_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const DEFAULT_POLL_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_POLL_JITTER_RATIO = 0.1;

export function computeBackoffDelayMs(
  consecutiveFailures = 0,
  {
    baseIntervalMs = DEFAULT_POLL_BASE_INTERVAL_MS,
    maxBackoffMs = DEFAULT_POLL_MAX_BACKOFF_MS,
    jitterRatio = DEFAULT_POLL_JITTER_RATIO,
    random = Math.random,
  } = {},
) {
  const exponent = Math.max(0, Math.min(10, consecutiveFailures));
  const raw = Math.min(maxBackoffMs, baseIntervalMs * 2 ** exponent);
  if (jitterRatio <= 0) return raw;
  const jitterOffset = (random() * 2 - 1) * raw * jitterRatio;
  return Math.max(1, Math.min(maxBackoffMs, Math.round(raw + jitterOffset)));
}

export function createPollScheduler({
  onPoll,
  initialDelayMs = DEFAULT_POLL_INITIAL_DELAY_MS,
  baseIntervalMs = DEFAULT_POLL_BASE_INTERVAL_MS,
  maxBackoffMs = DEFAULT_POLL_MAX_BACKOFF_MS,
  jitterRatio = DEFAULT_POLL_JITTER_RATIO,
  random = Math.random,
} = {}) {
  let timer = null;
  let running = false;
  let consecutiveFailures = 0;

  function clearActiveTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleNext(delayMs) {
    clearActiveTimer();
    if (!running) return;
    timer = setTimeout(async () => {
      if (!running) return;
      let ok = false;
      try {
        const res = await onPoll?.();
        ok = res !== false;
      } catch {
        ok = false;
      }
      consecutiveFailures = ok ? 0 : consecutiveFailures + 1;
      if (running) {
        const nextDelay = computeBackoffDelayMs(consecutiveFailures, {
          baseIntervalMs,
          maxBackoffMs,
          jitterRatio,
          random,
        });
        scheduleNext(nextDelay);
      }
    }, delayMs);
    timer.unref?.();
  }

  return {
    start() {
      if (running) return;
      running = true;
      scheduleNext(initialDelayMs);
    },
    stop() {
      running = false;
      clearActiveTimer();
    },
    getStatus() {
      return { running, consecutiveFailures };
    },
  };
}
