/**
 * Pure updater state machine, URL/YAML validators, semver helpers, and sanitized trace builder
 * implementing ADR 0042 + ADR 0043 boundaries.
 */

export const TRACE_ALLOWED_KEYS = Object.freeze([
  'ts',
  'event',
  'channel',
  'currentVersion',
  'targetVersion',
  'sourceTier',
  'progressPct',
  'errorCode',
]);

export const ERROR_CODES = Object.freeze({
  OK: 'OK',
  ERR_INSECURE_FEED: 'ERR_UPDATER_INSECURE_FEED',
  ERR_FEED_TIMEOUT: 'ERR_FEED_TIMEOUT',
  ERR_FEED_HTTP: 'ERR_FEED_HTTP',
  ERR_FEED_INVALID_YAML: 'ERR_FEED_INVALID_YAML',
  ERR_FEED_PRERELEASE_ON_STABLE: 'ERR_FEED_PRERELEASE_ON_STABLE',
  ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN: 'ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN',
  ERR_PAYLOAD_TIMEOUT: 'ERR_PAYLOAD_TIMEOUT',
  ERR_PAYLOAD_HTTP: 'ERR_PAYLOAD_HTTP',
  ERR_PAYLOAD_SHA512_MISMATCH: 'ERR_PAYLOAD_SHA512_MISMATCH',
  ERR_BLOCKMAP_FALLBACK_FULL: 'ERR_BLOCKMAP_FALLBACK_FULL',
  ERR_ALL_SOURCES_FAILED: 'ERR_ALL_SOURCES_FAILED',
  ERR_DRAFT_FLUSH_FAILED: 'ERR_DRAFT_FLUSH_FAILED',
  ERR_TASK_FAILED_IN_SAFE_WINDOW: 'ERR_TASK_FAILED_IN_SAFE_WINDOW',
  ERR_INSTALL_NOT_APPLIED: 'ERR_INSTALL_NOT_APPLIED',
  ERR_BOOT_HEALTH_TIMEOUT: 'ERR_BOOT_HEALTH_TIMEOUT',
  ERR_BOOT_RECOVERY_TRIGGERED: 'ERR_BOOT_RECOVERY_TRIGGERED',
  ERR_POLICY_UNREACHABLE_FAIL_OPEN: 'ERR_POLICY_UNREACHABLE_FAIL_OPEN',
  ERR_POLICY_URL_REJECTED: 'ERR_POLICY_URL_REJECTED',
});

const ERROR_CODE_SET = new Set(Object.values(ERROR_CODES));

/** Parse strict semver: major.minor.patch[-prerelease] */
export function parseSemver(version) {
  if (typeof version !== 'string') return null;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version.trim());
  if (!match) return null;
  return {
    raw: version.trim(),
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

export function isPrerelease(version) {
  const parsed = parseSemver(version);
  return parsed !== null && parsed.prerelease.length > 0;
}

/** Returns >0 if a > b, <0 if a < b, 0 if equal. Throws on invalid semver. */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Invalid semver comparison: ${String(a)} vs ${String(b)}`);
  }
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] - pb[key];
  }
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

export function semverGt(a, b) {
  return compareSemver(a, b) > 0;
}

export function semverLt(a, b) {
  return compareSemver(a, b) < 0;
}

/** Validate feed/payload URL: HTTPS only in production; loopback http allowed only with allowLoopbackTest=true. */
export function validateTransportUrl(rawUrl, { allowLoopbackTest = false } = {}) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    return { ok: false, errorCode: ERROR_CODES.ERR_INSECURE_FEED };
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, errorCode: ERROR_CODES.ERR_INSECURE_FEED };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, errorCode: ERROR_CODES.ERR_INSECURE_FEED };
  }
  const isHttps = url.protocol === 'https:';
  const isLoopbackHttp =
    allowLoopbackTest &&
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (!isHttps && !isLoopbackHttp) {
    return { ok: false, errorCode: ERROR_CODES.ERR_INSECURE_FEED };
  }
  return { ok: true, url };
}

/** Validate external browser download/recovery page URL against build-time origin whitelist. */
export function validateAllowedPageUrl(rawUrl, allowedOrigins, { allowLoopbackTest = false } = {}) {
  const checked = validateTransportUrl(rawUrl, { allowLoopbackTest });
  if (!checked.ok) return null;
  const originList = Array.isArray(allowedOrigins) ? allowedOrigins : [];
  if (!originList.includes(checked.url.origin)) return null;
  return checked.url.href;
}

/** Map Phytory channel + target to electron-updater generic YAML filename. */
export function feedFileNameFor(channel, platform) {
  const base = channel === 'beta' ? 'beta' : 'latest';
  return platform === 'darwin' ? `${base}-mac.yml` : `${base}.yml`;
}

/**
 * Minimal strict parser for electron-builder generic YAML (`latest.yml` / `latest-mac.yml`).
 * Only accepts the exact schema fields used by electron-updater.
 */
export function parseGenericFeedYaml(yamlText) {
  if (typeof yamlText !== 'string' || yamlText.trim().length === 0) {
    return { ok: false, errorCode: ERROR_CODES.ERR_FEED_INVALID_YAML };
  }
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  let version = null;
  let pathVal = null;
  let sha512 = null;
  let releaseDate = null;
  const files = [];
  let inFiles = false;
  let currentFile = null;

  const stripQuotes = (v) => {
    const t = v.trim();
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
      return t.slice(1, -1);
    }
    return t;
  };

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    if (inFiles) {
      const itemStart = /^\s+-\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(rawLine);
      if (itemStart) {
        currentFile = {};
        files.push(currentFile);
        const k = itemStart[1];
        const v = stripQuotes(itemStart[2]);
        currentFile[k] = k === 'size' || k === 'blockMapSize' ? Number(v) : v;
        continue;
      }
      const itemProp = /^\s{4,}([A-Za-z0-9_]+):\s*(.*)$/.exec(rawLine);
      if (itemProp && currentFile) {
        const k = itemProp[1];
        const v = stripQuotes(itemProp[2]);
        currentFile[k] = k === 'size' || k === 'blockMapSize' ? Number(v) : v;
        continue;
      }
      if (!/^\s/.test(rawLine)) {
        inFiles = false;
        currentFile = null;
      }
    }
    const topMatch = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(rawLine);
    if (!topMatch) continue;
    const key = topMatch[1];
    const val = stripQuotes(topMatch[2]);
    if (key === 'version') version = val;
    else if (key === 'path') pathVal = val;
    else if (key === 'sha512') sha512 = val;
    else if (key === 'releaseDate') releaseDate = val;
    else if (key === 'files') inFiles = true;
  }

  if (!parseSemver(version)) {
    return { ok: false, errorCode: ERROR_CODES.ERR_FEED_INVALID_YAML };
  }
  const primary = files[0] || (pathVal ? { url: pathVal, sha512 } : null);
  if (!primary || typeof primary.url !== 'string' || !primary.url) {
    return { ok: false, errorCode: ERROR_CODES.ERR_FEED_INVALID_YAML };
  }
  const resolvedSha = primary.sha512 || sha512;
  if (typeof resolvedSha !== 'string' || resolvedSha.length < 32) {
    return { ok: false, errorCode: ERROR_CODES.ERR_FEED_INVALID_YAML };
  }
  return {
    ok: true,
    manifest: {
      version,
      path: pathVal || primary.url,
      sha512: resolvedSha,
      size: Number.isFinite(primary.size) ? primary.size : undefined,
      releaseDate: releaseDate || undefined,
      files: files.length > 0 ? files : [{ url: primary.url, sha512: resolvedSha }],
    },
  };
}

/**
 * Rewrite an official GitHub Release payload URL to a configured HTTPS Mirror URL
 * while keeping the official trusted sha512 pinned in memory.
 */
export function resolvePayloadUrlForSource(manifestPayloadUrl, officialFeedBaseUrl, source) {
  const officialResolved = new URL(manifestPayloadUrl, officialFeedBaseUrl).href;
  if (!source || source.tier === 'official') {
    return officialResolved;
  }
  if (typeof source.rewritePayloadUrl === 'function') {
    return source.rewritePayloadUrl(officialResolved);
  }
  if (typeof source.payloadPrefix === 'string' && source.payloadPrefix.length > 0) {
    const prefix = source.payloadPrefix.endsWith('/') ? source.payloadPrefix : `${source.payloadPrefix}/`;
    return `${prefix}${officialResolved}`;
  }
  if (typeof source.payloadBaseUrl === 'string' && source.payloadBaseUrl.length > 0) {
    const parsed = new URL(officialResolved);
    const filename = parsed.pathname.split('/').filter(Boolean).pop() || 'payload.bin';
    const base = source.payloadBaseUrl.endsWith('/') ? source.payloadBaseUrl : `${source.payloadBaseUrl}/`;
    return new URL(filename, base).href;
  }
  return officialResolved;
}

/**
 * Build a strictly whitelisted, sanitized JSONL trace entry.
 * Strips any URL, credential, stack trace, or arbitrary message text.
 */
export function createSanitizedTraceEntry(raw = {}, nowIso = () => new Date().toISOString()) {
  const safeEvent = String(raw.event || 'unknown')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 64);
  const tier = raw.sourceTier === 'official' || raw.sourceTier === 'mirror' ? raw.sourceTier : null;
  const entry = {
    ts: typeof raw.ts === 'string' ? raw.ts : nowIso(),
    event: safeEvent || 'unknown',
    channel: raw.channel === 'beta' ? 'beta' : 'stable',
    currentVersion: parseSemver(raw.currentVersion)?.raw || '0.0.0',
    targetVersion: raw.targetVersion ? (parseSemver(raw.targetVersion)?.raw || null) : null,
    sourceTier: tier,
    progressPct:
      typeof raw.progressPct === 'number' && Number.isFinite(raw.progressPct)
        ? Math.max(0, Math.min(100, Math.round(raw.progressPct)))
        : null,
    errorCode: ERROR_CODE_SET.has(raw.errorCode) ? raw.errorCode : null,
  };
  const clean = {};
  for (const key of TRACE_ALLOWED_KEYS) {
    clean[key] = entry[key];
  }
  return clean;
}

/**
 * Evaluate optional static `policy.json` with strict Fail-Open & never-lock-data guarantees.
 */
export function evaluateStaticPolicy({
  currentVersion,
  policyJson,
  allowedPageOrigins,
  lastFailedUpdateVersion = null,
  allowLoopbackTest = false,
}) {
  const empty = {
    active: false,
    locksLocalData: false,
    minSupportedVersion: null,
    messageZh: null,
    downloadUrl: null,
    urlRejected: false,
    suppressedByFailureNote: false,
  };
  if (!policyJson || typeof policyJson !== 'object' || Array.isArray(policyJson)) {
    return empty;
  }
  const minVer = typeof policyJson.minSupportedVersion === 'string' ? policyJson.minSupportedVersion.trim() : null;
  if (!minVer || !parseSemver(minVer) || !semverLt(currentVersion, minVer)) {
    return {
      ...empty,
      minSupportedVersion: minVer && parseSemver(minVer) ? minVer : null,
    };
  }
  const rawLink = typeof policyJson.downloadUrl === 'string' ? policyJson.downloadUrl.trim() : null;
  const safeLink = rawLink
    ? validateAllowedPageUrl(rawLink, allowedPageOrigins, { allowLoopbackTest })
    : null;
  const urlRejected = Boolean(rawLink && !safeLink);
  const messageZh =
    typeof policyJson.messageZh === 'string' && policyJson.messageZh.trim().length > 0
      ? policyJson.messageZh.trim().slice(0, 512)
      : `当前版本（v${currentVersion}）低于建议最低版本（v${minVer}），建议尽快升级；本地画布与研究数据仍可正常访问。`;

  return {
    active: true,
    locksLocalData: false,
    minSupportedVersion: minVer,
    messageZh,
    downloadUrl: safeLink,
    urlRejected,
    suppressedByFailureNote: Boolean(lastFailedUpdateVersion && lastFailedUpdateVersion === minVer),
  };
}

export function createInitialUpdaterState({
  currentVersion = '0.1.0',
  channel = 'stable',
  platform = 'win32',
  signingMode = 'win-unsigned',
  safeMode = false,
  lastFailedUpdateVersion = null,
  updateIntent = null,
} = {}) {
  return {
    currentVersion,
    channel: channel === 'beta' ? 'beta' : 'stable',
    platform,
    signingMode,
    safeMode,
    allowDowngrade: false,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    detectUpdateChannel: false,
    phase: 'idle',
    candidate: null,
    downloadedPath: null,
    progressPct: 0,
    hostTasksLocked: false,
    activeTasks: [],
    dirtyDrafts: false,
    updateIntent,
    lastFailedUpdateVersion,
    suppressedAutoCheckVersion: null,
    recoveryWindow: null,
    bannerNotice: null,
    policyBanner: {
      active: false,
      locksLocalData: false,
      minSupportedVersion: null,
      messageZh: null,
      downloadUrl: null,
      urlRejected: false,
      suppressedByFailureNote: false,
    },
    localDataAccessible: true,
    lastErrorCode: null,
    lastTransitionSummary: '初始空闲态',
    trace: [],
  };
}

export function appendTrace(state, event, extra = {}) {
  const entry = createSanitizedTraceEntry({
    event,
    channel: state.channel,
    currentVersion: state.currentVersion,
    targetVersion: extra.targetVersion ?? state.candidate?.version ?? state.updateIntent?.targetVersion ?? null,
    sourceTier: extra.sourceTier ?? state.candidate?.downloadSourceTier ?? state.candidate?.manifestSourceTier ?? null,
    progressPct: extra.progressPct ?? null,
    errorCode: extra.errorCode ?? null,
    ts: extra.ts,
  });
  return [...state.trace.slice(-49), entry];
}

function buildCandidate(manifest, sourceTier, previouslyFailedOnDevice) {
  return {
    version: manifest.version,
    sha512: manifest.sha512,
    size: manifest.size ?? null,
    officialPayloadUrl: manifest.files?.[0]?.url || manifest.path,
    manifestSourceTier: sourceTier,
    downloadSourceTier: null,
    differentialUsed: false,
    previouslyFailedOnDevice,
  };
}

/**
 * Evaluate a fetched manifest against channel, semver non-downgrade, and lastFailedUpdateVersion rules.
 */
export function applyManifestCheckResult(
  state,
  { manifest, sourceTier, manual = false, nowIso = () => new Date().toISOString() },
) {
  if (!manifest || !parseSemver(manifest.version)) {
    return {
      ...state,
      phase: manual ? 'error' : state.phase === 'checking' ? 'idle' : state.phase,
      lastErrorCode: ERROR_CODES.ERR_FEED_INVALID_YAML,
      lastTransitionSummary: manual ? '手动检查失败：更新清单格式无效' : '后台检查失败：清单无效（静默忽略）',
      trace: appendTrace(state, 'check_failed', {
        sourceTier,
        errorCode: ERROR_CODES.ERR_FEED_INVALID_YAML,
        ts: nowIso(),
      }),
    };
  }

  if (state.channel === 'stable' && isPrerelease(manifest.version)) {
    return {
      ...state,
      phase: manual ? 'error' : 'idle',
      candidate: null,
      lastErrorCode: ERROR_CODES.ERR_FEED_PRERELEASE_ON_STABLE,
      lastTransitionSummary: `稳定版频道拒绝预发布号 v${manifest.version}（ERR_FEED_PRERELEASE_ON_STABLE）`,
      trace: appendTrace(state, 'check_rejected_prerelease', {
        targetVersion: manifest.version,
        sourceTier,
        errorCode: ERROR_CODES.ERR_FEED_PRERELEASE_ON_STABLE,
        ts: nowIso(),
      }),
    };
  }

  if (!semverGt(manifest.version, state.currentVersion)) {
    return {
      ...state,
      phase: 'idle',
      candidate: null,
      suppressedAutoCheckVersion: null,
      lastErrorCode: null,
      lastTransitionSummary: `远端 v${manifest.version} 不高于当前 v${state.currentVersion}（allowDowngrade=false，保持现状）`,
      trace: appendTrace(state, 'check_up_to_date', {
        targetVersion: manifest.version,
        sourceTier,
        ts: nowIso(),
      }),
    };
  }

  if (state.lastFailedUpdateVersion && manifest.version === state.lastFailedUpdateVersion) {
    if (!manual) {
      return {
        ...state,
        phase: 'idle',
        candidate: null,
        suppressedAutoCheckVersion: manifest.version,
        lastErrorCode: null,
        lastTransitionSummary: `自动轮询检测到此前故障版本 v${manifest.version}，静默跳过不再催更`,
        trace: appendTrace(state, 'check_suppressed_failed_version', {
          targetVersion: manifest.version,
          sourceTier,
          ts: nowIso(),
        }),
      };
    }
    return {
      ...state,
      phase: 'available',
      candidate: buildCandidate(manifest, sourceTier, true),
      suppressedAutoCheckVersion: null,
      bannerNotice: {
        kind: 'previously_failed_version',
        title: `发现 v${manifest.version}（该版本此前在本机启动异常）`,
        detail: '自动轮询已静默跳过此版本；您仍可在排查环境后手动下载重试，或等待更高版本发布。',
      },
      lastErrorCode: null,
      lastTransitionSummary: `手动检查展示 v${manifest.version} 并标注「该版本此前在本机启动异常」`,
      trace: appendTrace(state, 'check_available_with_failure_warning', {
        targetVersion: manifest.version,
        sourceTier,
        ts: nowIso(),
      }),
    };
  }

  const resumedAfterHigher =
    Boolean(state.lastFailedUpdateVersion) && semverGt(manifest.version, state.lastFailedUpdateVersion);

  return {
    ...state,
    phase: 'available',
    candidate: buildCandidate(manifest, sourceTier, false),
    suppressedAutoCheckVersion: null,
    lastErrorCode: null,
    lastTransitionSummary: resumedAfterHigher
      ? `发现更高版本 v${manifest.version}（高于故障版本 v${state.lastFailedUpdateVersion}），自动恢复更新提醒`
      : `发现新版本 v${manifest.version}（来源：${sourceTier}，autoDownload=false 等待用户确认）`,
    trace: appendTrace(state, 'check_available', {
      targetVersion: manifest.version,
      sourceTier,
      ts: nowIso(),
    }),
  };
}

/**
 * Switch runtime update channel (`stable` <-> `beta`).
 * Locked during downloading/verifying/queued_safe_window/installing; invalidates stale candidates on switch.
 */
export function switchUpdateChannel(state, nextChannel, { nowIso = () => new Date().toISOString() } = {}) {
  if (nextChannel !== 'stable' && nextChannel !== 'beta') {
    return state;
  }
  if (['downloading', 'verifying', 'queued_safe_window', 'installing'].includes(state.phase)) {
    return {
      ...state,
      lastTransitionSummary: `当前处于 ${state.phase} 阶段，禁止切换更新频道`,
    };
  }
  const invalidatedCandidate = Boolean(state.candidate || state.downloadedPath);
  return {
    ...state,
    channel: nextChannel,
    allowDowngrade: false,
    detectUpdateChannel: false,
    phase: 'idle',
    candidate: null,
    downloadedPath: null,
    progressPct: 0,
    lastErrorCode: null,
    lastTransitionSummary: invalidatedCandidate
      ? `已切换频道为 ${nextChannel}（重置 allowDowngrade=false，作废旧频道候选与未应用缓存）`
      : `已切换频道为 ${nextChannel}（重置 allowDowngrade=false）`,
    trace: appendTrace(state, 'channel_switched', { ts: nowIso() }),
  };
}

/**
 * Request update restart/install when `phase === 'ready'`.
 */
export function requestInstallUpdate(
  state,
  {
    strategy = 'auto',
    flushDirtyDraftsOk = true,
    nowIso = () => new Date().toISOString(),
  } = {},
) {
  if ((state.phase !== 'ready' && state.phase !== 'queued_safe_window') || !state.candidate) {
    return {
      ...state,
      lastTransitionSummary: '尚未有下载校验就绪的候选版本，无法触发安装',
    };
  }
  if (state.signingMode === 'mac-adhoc') {
    return {
      ...state,
      lastTransitionSummary: 'macOS 本地 ad-hoc 构建禁止调用 Squirrel.Mac 原位安装（仅允许检测与手动 DMG）',
    };
  }

  const runningTasks = state.activeTasks.filter((t) => t.status === 'running' || t.status === 'awaiting_approval');
  if (runningTasks.length > 0 && strategy !== 'abort_and_install') {
    return {
      ...state,
      phase: 'queued_safe_window',
      hostTasksLocked: true,
      lastTransitionSummary: `检测到 ${runningTasks.length} 项活跃任务，进入更新安全窗口并锁定新任务`,
      trace: appendTrace(state, 'safe_window_entered', { ts: nowIso() }),
    };
  }

  if (!flushDirtyDraftsOk) {
    return {
      ...state,
      phase: 'ready',
      hostTasksLocked: false,
      lastErrorCode: ERROR_CODES.ERR_DRAFT_FLUSH_FAILED,
      bannerNotice: {
        kind: 'flush_failed',
        title: '草稿落盘失败，已中止本次更新重启',
        detail: '已解除任务锁并保留已下载更新包，请检查磁盘空间后重试。',
      },
      lastTransitionSummary: 'flushDirtyDrafts() 落盘校验失败：已中止重启并立即解锁 update-tasks',
      trace: appendTrace(state, 'install_aborted_flush_failed', {
        errorCode: ERROR_CODES.ERR_DRAFT_FLUSH_FAILED,
        ts: nowIso(),
      }),
    };
  }

  const intent = {
    schemaVersion: 1,
    fromVersion: state.currentVersion,
    targetVersion: state.candidate.version,
    channel: state.channel,
    signingMode: state.signingMode,
    createdAt: nowIso(),
    bootAttempts: 0,
    status: 'pending_install',
  };

  return {
    ...state,
    phase: 'installing',
    hostTasksLocked: true,
    activeTasks: strategy === 'abort_and_install' ? [] : state.activeTasks,
    dirtyDrafts: false,
    updateIntent: intent,
    lastErrorCode: null,
    lastTransitionSummary: `草稿落盘校验通过，写入 update-intent.json（v${intent.fromVersion} → v${intent.targetVersion}）并交接安装`,
    trace: appendTrace(state, 'install_handoff', {
      targetVersion: intent.targetVersion,
      ts: nowIso(),
    }),
  };
}

/** Evaluate `update-intent.json` at process launch BEFORE starting host/domain packs. */
export function evaluateBootIntent(state, { nowIso = () => new Date().toISOString() } = {}) {
  const intent = state.updateIntent;
  if (!intent) {
    return {
      ...state,
      lastTransitionSummary: '正常冷启动（无待核验 update-intent.json）',
      trace: appendTrace(state, 'boot_normal', { ts: nowIso() }),
    };
  }

  if (state.currentVersion === intent.fromVersion) {
    if (intent.status === 'pending_install' && (intent.bootAttempts || 0) === 0) {
      return {
        ...state,
        updateIntent: null,
        bannerNotice: {
          kind: 'install_not_applied',
          title: `上次更新至 v${intent.targetVersion} 未生效`,
          detail: `当前仍运行 v${state.currentVersion}，可能被系统安全策略（如 Defender/SmartScreen）静默拦截或安装器中止。可重新下载更新，或通过受控白名单下载页手动安装。`,
        },
        lastErrorCode: ERROR_CODES.ERR_INSTALL_NOT_APPLIED,
        lastTransitionSummary: `检测到重启后版本未变（v${state.currentVersion}），识别为安装未生效并清理 intent（不误写 lastFailedUpdateVersion）`,
        trace: appendTrace(state, 'boot_install_not_applied', {
          targetVersion: intent.targetVersion,
          errorCode: ERROR_CODES.ERR_INSTALL_NOT_APPLIED,
          ts: nowIso(),
        }),
      };
    }

    return {
      ...state,
      updateIntent: null,
      lastFailedUpdateVersion: state.lastFailedUpdateVersion || intent.targetVersion,
      bannerNotice: {
        kind: 'rollback_confirmed',
        title: `已回退至上一稳定版 v${state.currentVersion}`,
        detail: `已记录 v${intent.targetVersion} 启动异常；后台自动更新将跳过该故障版本，待更高版本发布后自动恢复提醒。`,
      },
      lastTransitionSummary: `识别为主动回退至 v${state.currentVersion}，清理 intent 并保留 lastFailedUpdateVersion=v${intent.targetVersion}`,
      trace: appendTrace(state, 'boot_rollback_confirmed', {
        targetVersion: intent.targetVersion,
        ts: nowIso(),
      }),
    };
  }

  if (state.currentVersion === intent.targetVersion) {
    if (state.safeMode) {
      const nextIntent = { ...intent, status: 'verifying_safe_mode' };
      return {
        ...state,
        updateIntent: nextIntent,
        bannerNotice: {
          kind: 'safe_mode',
          title: `安全模式运行中（v${state.currentVersion}，已禁用全部领域包）`,
          detail: '若安全模式下工作台正常，请检查或回滚最近启用的领域包，或恢复 ADR 0039 迁移前快照。',
        },
        lastTransitionSummary: `安全模式启动 v${state.currentVersion}（禁用全部领域包，保留 intent 待正常模式复核）`,
        trace: appendTrace(state, 'boot_safe_mode_start', {
          targetVersion: intent.targetVersion,
          ts: nowIso(),
        }),
      };
    }

    const nextAttempts = (intent.bootAttempts || 0) + 1;
    const nextIntent = {
      ...intent,
      bootAttempts: nextAttempts,
      status: 'verifying_boot',
    };
    return {
      ...state,
      updateIntent: nextIntent,
      lastTransitionSummary: `升级后首启核验开始（v${state.currentVersion}，第 ${nextAttempts} 次尝试）`,
      trace: appendTrace(state, 'boot_verify_start', {
        targetVersion: intent.targetVersion,
        ts: nowIso(),
      }),
    };
  }

  return {
    ...state,
    updateIntent: null,
    lastTransitionSummary: `检测到手动安装的第三版本 v${state.currentVersion}，清理过期 update-intent.json`,
    trace: appendTrace(state, 'boot_intent_superseded', {
      targetVersion: state.currentVersion,
      ts: nowIso(),
    }),
  };
}

/** Host reports `ready` within 30s health gate. */
export function onBootReady(state, { nowIso = () => new Date().toISOString() } = {}) {
  const intent = state.updateIntent;
  if (!intent) {
    return {
      ...state,
      lastTransitionSummary: `宿主就绪（v${state.currentVersion}）`,
      trace: appendTrace(state, 'boot_ready', { ts: nowIso() }),
    };
  }

  if (state.safeMode && intent.status === 'verifying_safe_mode') {
    const nextIntent = {
      ...intent,
      status: 'safe_mode_verified',
      bootAttempts: 1,
    };
    return {
      ...state,
      phase: 'idle',
      recoveryWindow: null,
      updateIntent: nextIntent,
      lastTransitionSummary: `安全模式就绪（v${state.currentVersion}）：底座正常，保留 safe_mode_verified`,
      trace: appendTrace(state, 'boot_safe_mode_ready', {
        targetVersion: intent.targetVersion,
        ts: nowIso(),
      }),
    };
  }

  const clearedFailed =
    state.lastFailedUpdateVersion &&
    (state.lastFailedUpdateVersion === state.currentVersion ||
      semverGt(state.currentVersion, state.lastFailedUpdateVersion))
      ? null
      : state.lastFailedUpdateVersion;

  return {
    ...state,
    phase: 'idle',
    recoveryWindow: null,
    updateIntent: null,
    lastFailedUpdateVersion: clearedFailed,
    lastTransitionSummary: `升级后首启就绪（v${state.currentVersion}），已清理 update-intent.json`,
    trace: appendTrace(state, 'boot_upgrade_verified', {
      targetVersion: state.currentVersion,
      ts: nowIso(),
    }),
  };
}

/** Host crashes or exceeds 30s without reaching `ready`. */
export function onBootFailure(state, { reason = 'timeout_30s', nowIso = () => new Date().toISOString() } = {}) {
  const intent = state.updateIntent;
  if (!intent || state.currentVersion !== intent.targetVersion) {
    return {
      ...state,
      lastErrorCode: ERROR_CODES.ERR_BOOT_HEALTH_TIMEOUT,
      lastTransitionSummary: `常规启动异常（${reason}），未处于升级核验窗口`,
      trace: appendTrace(state, 'boot_failed_normal', {
        errorCode: ERROR_CODES.ERR_BOOT_HEALTH_TIMEOUT,
        ts: nowIso(),
      }),
    };
  }

  const attempts = intent.bootAttempts || 1;
  if (attempts < 2) {
    return {
      ...state,
      lastErrorCode: ERROR_CODES.ERR_BOOT_HEALTH_TIMEOUT,
      lastTransitionSummary: `升级后第 ${attempts} 次启动未达 ready（${reason}），保留 update-intent.json 等待下次启动复核`,
      trace: appendTrace(state, 'boot_verify_attempt_failed', {
        targetVersion: intent.targetVersion,
        errorCode: ERROR_CODES.ERR_BOOT_HEALTH_TIMEOUT,
        ts: nowIso(),
      }),
    };
  }

  const nextIntent = { ...intent, status: 'recovery_triggered' };
  return {
    ...state,
    phase: 'recovery_window',
    updateIntent: nextIntent,
    lastFailedUpdateVersion: intent.targetVersion,
    lastErrorCode: ERROR_CODES.ERR_BOOT_RECOVERY_TRIGGERED,
    recoveryWindow: {
      failedVersion: intent.targetVersion,
      previousVersion: intent.fromVersion,
      bootAttempts: attempts,
      title: `升级至 v${intent.targetVersion} 后启动异常（连续 ${attempts} 次未就绪）`,
      options: [
        '安全模式重启（禁用全部领域包）',
        '隔离当前数据并恢复 ADR 0039 迁移前快照',
        `打开上一已知稳定版（v${intent.fromVersion}）下载页并导出脱敏崩溃日志`,
      ],
    },
    lastTransitionSummary: `连续 ${attempts} 次首启失败，弹出原生恢复窗并立即写入 lastFailedUpdateVersion=v${intent.targetVersion}`,
    trace: appendTrace(state, 'boot_recovery_triggered', {
      targetVersion: intent.targetVersion,
      errorCode: ERROR_CODES.ERR_BOOT_RECOVERY_TRIGGERED,
      ts: nowIso(),
    }),
  };
}

/**
 * Admit new tasks or handle in-flight approval responses while `hostTasksLocked` may be true.
 */
export function handleTaskAdmission(state, { action, taskId, kind = 'research_turn', label }) {
  if (action === 'submit_new') {
    if (state.hostTasksLocked) {
      return {
        ...state,
        lastTransitionSummary: `update-tasks: lock 生效中，已拒绝新任务「${label || taskId}」`,
      };
    }
    if (state.activeTasks.some((t) => t.id === taskId)) return state;
    return {
      ...state,
      activeTasks: [...state.activeTasks, { id: taskId, kind, label: label || taskId, status: 'running' }],
      lastTransitionSummary: `已启动活跃任务「${label || taskId}」`,
    };
  }
  if (action === 'approve_inflight') {
    const exists = state.activeTasks.find((t) => t.id === taskId && t.status === 'awaiting_approval');
    if (!exists) {
      return { ...state, lastTransitionSummary: `未找到待审批的在途任务 ${taskId}` };
    }
    return {
      ...state,
      activeTasks: state.activeTasks.map((t) => (t.id === taskId ? { ...t, status: 'running' } : t)),
      lastTransitionSummary: `安全窗口锁内放行在途人工审批「${exists.label}」`,
    };
  }
  return state;
}

/** Handle tracked task lifecycle events from host IPC (`started`, `awaiting_approval`, `resumed`, `completed`, `failed`, `aborted`). */
export function onTaskEvent(
  state,
  { taskId, kind = 'research_turn', label = taskId, event, flushDirtyDraftsOk = true, nowIso = () => new Date().toISOString() },
) {
  if (event === 'started') {
    return handleTaskAdmission(state, { action: 'submit_new', taskId, kind, label });
  }
  const target = state.activeTasks.find((t) => t.id === taskId);
  if (!target) return state;

  if (event === 'awaiting_approval') {
    const nextTasks = state.activeTasks.map((t) =>
      t.id === taskId ? { ...t, status: 'awaiting_approval' } : t,
    );
    return {
      ...state,
      activeTasks: nextTasks,
      bannerNotice:
        state.phase === 'queued_safe_window'
          ? {
              kind: 'approval_needed',
              title: `任务「${target.label}」正在等待您确认/授权`,
              detail: '安全窗口不会自动批准或中止任务；请完成确认后继续等待自动重启。',
            }
          : state.bannerNotice,
      lastTransitionSummary: `任务「${target.label}」进入等待人工审批；安全窗口维持排队`,
      trace: appendTrace(state, 'safe_window_awaiting_approval', { ts: nowIso() }),
    };
  }

  if (event === 'resumed') {
    return {
      ...state,
      activeTasks: state.activeTasks.map((t) => (t.id === taskId ? { ...t, status: 'running' } : t)),
      lastTransitionSummary: `任务「${target.label}」已恢复执行`,
    };
  }

  if (event === 'failed' || event === 'aborted') {
    const remaining = state.activeTasks.filter((t) => t.id !== taskId);
    if (state.phase === 'queued_safe_window') {
      return {
        ...state,
        phase: 'ready',
        hostTasksLocked: false,
        activeTasks: remaining,
        lastErrorCode: ERROR_CODES.ERR_TASK_FAILED_IN_SAFE_WINDOW,
        bannerNotice: {
          kind: 'safe_window_paused',
          title: `任务「${target.label}」异常终止，已暂停自动重启`,
          detail: '为避免冲掉报错现场，已退出更新安全窗口并解除任务锁；已下载的更新包仍保留为就绪态。',
        },
        lastTransitionSummary: `任务「${target.label}」以 ${event} 终结：自动解锁并退回就绪态`,
        trace: appendTrace(state, 'safe_window_paused_on_task_error', {
          errorCode: ERROR_CODES.ERR_TASK_FAILED_IN_SAFE_WINDOW,
          ts: nowIso(),
        }),
      };
    }
    return {
      ...state,
      activeTasks: remaining,
      lastTransitionSummary: `任务「${target.label}」以 ${event} 结束`,
    };
  }

  if (event === 'completed') {
    const remaining = state.activeTasks.filter((t) => t.id !== taskId);
    const updated = { ...state, activeTasks: remaining };
    if (state.phase === 'queued_safe_window' && remaining.length === 0) {
      return requestInstallUpdate(updated, {
        strategy: 'auto',
        flushDirtyDraftsOk,
        nowIso,
      });
    }
    return {
      ...updated,
      lastTransitionSummary: `任务「${target.label}」正常完成（剩余 ${remaining.length} 项）`,
    };
  }

  return state;
}

export function cancelSafeWindowUpdate(state, { nowIso = () => new Date().toISOString() } = {}) {
  if (state.phase !== 'queued_safe_window') return state;
  return {
    ...state,
    phase: 'ready',
    hostTasksLocked: false,
    lastTransitionSummary: '已取消更新安全窗口排队并解锁任务接纳',
    trace: appendTrace(state, 'safe_window_cancelled', { ts: nowIso() }),
  };
}

/** Explicit app quit (`Cmd+Q` / tray Quit) while in Safe Window. */
export function handleExplicitQuitInSafeWindow(
  state,
  choice,
  { flushDirtyDraftsOk = true, nowIso = () => new Date().toISOString() } = {},
) {
  if (state.phase !== 'queued_safe_window') return state;
  if (choice === 'keep_waiting') {
    return {
      ...state,
      lastTransitionSummary: '用户选择继续等待安全窗口完成',
    };
  }
  if (choice === 'abort_and_install') {
    return requestInstallUpdate(
      { ...state, phase: 'ready' },
      { strategy: 'abort_and_install', flushDirtyDraftsOk, nowIso },
    );
  }
  if (choice === 'abort_and_quit_only') {
    return {
      ...state,
      phase: 'ready',
      hostTasksLocked: false,
      activeTasks: [],
      updateIntent: null,
      lastTransitionSummary: '用户选择中止任务仅退出不安装（解锁且不写 update-intent.json）',
      trace: appendTrace(state, 'safe_window_quit_without_install', { ts: nowIso() }),
    };
  }
  return state;
}
