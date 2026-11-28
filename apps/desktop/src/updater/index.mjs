/**
 * Public D7 Auto-Updater exports.
 */
export { createUpdaterController } from './controller.mjs';
export {
  DEFAULT_POLL_BASE_INTERVAL_MS,
  DEFAULT_POLL_INITIAL_DELAY_MS,
  DEFAULT_POLL_JITTER_RATIO,
  DEFAULT_POLL_MAX_BACKOFF_MS,
  computeBackoffDelayMs,
  createPollScheduler,
} from './coordinator.mjs';
export {
  appendUpdateTrace,
  clearUpdateCache,
  clearUpdateIntent,
  loadUpdateIntent,
  loadUpdatePrefs,
  saveUpdateIntent,
  saveUpdatePrefs,
} from './persistence.mjs';
export {
  ERROR_CODES,
  TRACE_ALLOWED_KEYS,
  applyManifestCheckResult,
  cancelSafeWindowUpdate,
  compareSemver,
  createInitialUpdaterState,
  createSanitizedTraceEntry,
  evaluateBootIntent,
  evaluateStaticPolicy,
  feedFileNameFor,
  handleExplicitQuitInSafeWindow,
  handleTaskAdmission,
  isPrerelease,
  onBootFailure,
  onBootReady,
  onTaskEvent,
  parseGenericFeedYaml,
  parseSemver,
  requestInstallUpdate,
  resolvePayloadUrlForSource,
  semverGt,
  semverLt,
  switchUpdateChannel,
  validateAllowedPageUrl,
  validateTransportUrl,
} from './state-machine.mjs';
export {
  downloadPayloadWithFallback,
  fetchManifestWithFallback,
  fetchStaticPolicy,
  loadMirrorsConfig,
  strictFetch,
} from './transport.mjs';
