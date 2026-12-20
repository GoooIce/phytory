import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  DEFAULT_DESKTOP_MENU_STATE,
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  DESKTOP_APP_NAME,
  DESKTOP_APP_ORIGIN,
  DESKTOP_APP_SCHEME,
  DESKTOP_BUNDLE_ID,
  DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
  DESKTOP_DATA_SCHEMA_VERSION,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_MENU_COMMAND_IDS,
  DESKTOP_MENU_FALLBACK_EDIT_ACTIONS,
  DESKTOP_MENU_LOCALES,
  DESKTOP_MENU_ROUTES,
  DESKTOP_MENU_STATE_KEYS,
  DESKTOP_MENU_SURFACES,
  DESKTOP_PERMISSION_SETTINGS_TARGETS,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_PYTHON_MINOR,
  DESKTOP_SHELL_ORIGIN,
  DESKTOP_TASK_KINDS,
  DESKTOP_VOICE_ASR_PROVIDERS,
  DESKTOP_VOICE_SUBMIT_MODES,
  areDesktopMenuStatesEqual,
  isValidActiveTaskSummary,
  isValidDesktopMenuCommandId,
  isValidDesktopMenuFallbackEditAction,
  isValidDesktopMenuLocale,
  isValidDesktopMenuRoute,
  isValidDesktopMenuState,
  isValidDesktopMenuSurface,
  isValidHostToMainMessage,
  isValidMainToHostMessage,
  isValidScreenInkShortcut,
  normalizeDesktopCapabilitiesPrefs,
  parseDesktopMenuState,
  resolveDesktopMenuEnablement,
  resolveEffectiveDesktopCapabilities,
  sanitizeDesktopCapabilitiesPatch,
  toSafeCredentialInfo,
} from '../src/desktop-ipc-contract.mjs';

test('locks desktop identity and manual release IPC contract constants', () => {
  assert.equal(DESKTOP_HOST_CONTRACT_VERSION, '2.0.0');
  assert.deepEqual(DESKTOP_TASK_KINDS, ['research_turn', 'queued_draft', 'python_tool', 'forma_tool']);
  assert.equal(DESKTOP_PYTHON_MINOR, '3.13');
  assert.equal(DESKTOP_APP_NAME, 'Phytory');
  assert.equal(DESKTOP_BUNDLE_ID, 'org.phytory.desktop');
  assert.equal(DESKTOP_APP_SCHEME, 'phytory-app');
  assert.equal(DESKTOP_APP_ORIGIN, 'phytory-app://app');
  assert.equal(DESKTOP_SHELL_ORIGIN, 'phytory-app://shell');
  assert.equal(DESKTOP_DATA_SCHEMA_VERSION, 1);
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO, 'phytory:release:info');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE, 'phytory:release:open-page');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS, 'phytory:recovery:status');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RECOVERY_RETRY_BOOT, 'phytory:recovery:retry-boot');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RECOVERY_SANITIZE_AND_RETRY, 'phytory:recovery:sanitize-and-retry');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_LOGS_DIR, 'phytory:recovery:open-logs-dir');
  assert.equal('RECOVERY_QUARANTINE_AND_RESTORE' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal('RECOVERY_OPEN_BACKUP_DIR' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal('RECOVERY_RESTART_SAFE_MODE' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal('CREDENTIALS_DESCRIBE' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal('CREDENTIALS_SET' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal('CREDENTIALS_UNSET' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal('WIZARD_WRITE_SECRET' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal('WIZARD_PROBE_KEYS' in DESKTOP_PRELOAD_CHANNELS, false);
  assert.equal(DESKTOP_PRELOAD_CHANNELS.WIZARD_OPEN_EXTERNAL_URL, 'phytory:wizard:open-external-url');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_OPEN_PATH, 'phytory:workspace:open-path');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_RESOLVE_DROPPED_PATH, 'phytory:workspace:resolve-dropped-path');
  assert.deepEqual(
    Object.keys(DESKTOP_PRELOAD_CHANNELS).filter((key) => key.startsWith('DOMAIN_PACKS_')),
    [],
  );
});

test('validates shared Main <-> Host IPC messages cleanly and rejects retired sidecar IPC messages', () => {
  assert.equal(isValidMainToHostMessage({ type: 'quit-inspection', requestId: 1 }), true);
  assert.equal(isValidMainToHostMessage({ type: 'quit-inspection', requestId: 'bad' }), false);
  assert.equal(isValidMainToHostMessage({ type: 'set-cua-enabled', requestId: 3, enabled: true }), true);
  assert.equal(isValidMainToHostMessage({ type: 'set-cua-enabled', requestId: 3, enabled: 'yes' }), false);
  assert.equal(isValidMainToHostMessage({ type: 'revoke-all-cua', requestId: 4 }), true);
  assert.equal(isValidHostToMainMessage({ type: 'set-cua-enabled-result', requestId: 3, ok: true, enabled: true }), true);
  assert.equal(isValidHostToMainMessage({ type: 'set-cua-enabled-result', requestId: 3, ok: 'yes' }), false);
  assert.equal(isValidHostToMainMessage({ type: 'revoke-all-cua-result', requestId: 4, ok: true }), true);
  assert.equal(
    isValidMainToHostMessage({
      type: 'sidecar-endpoint-update',
      requestId: 2,
      packId: 'retired-pack',
      baseUrl: 'http://127.0.0.1:41234',
      status: 'ready',
    }),
    false,
  );
  assert.equal(
    isValidHostToMainMessage({
      type: 'sidecar-endpoint-ack',
      requestId: 2,
      packId: 'retired-pack',
      baseUrl: null,
      ok: true,
    }),
    false,
  );
  assert.equal(
    isValidHostToMainMessage({
      type: 'quit-inspection',
      requestId: 1,
      activeTasks: true,
      scheduledTasks: false,
      tasks: [
        { id: 't1', kind: 'research_turn', label: 'turn 1', status: 'awaiting_approval' },
        { id: 'f1', kind: 'forma_tool', label: 'forma eval', status: 'running' },
      ],
    }),
    true,
  );
  assert.equal(
    isValidActiveTaskSummary({ id: 'f2', kind: 'forma_tool', label: 'forma render', status: 'awaiting_approval' }),
    true,
  );
  assert.equal(
    isValidActiveTaskSummary({ id: '', kind: 'forma_tool', label: 'forma eval', status: 'running' }),
    false,
  );
  assert.equal(
    isValidActiveTaskSummary({ id: 'f3', kind: 'forma_tool', label: 'forma eval', status: 'completed' }),
    false,
  );
  assert.equal(
    isValidHostToMainMessage({
      type: 'credentials-rpc',
      requestId: 7,
      op: 'resolve',
      ref: 'DEEPSEEK_API_KEY',
    }),
    false,
  );
  assert.equal(
    isValidMainToHostMessage({
      type: 'credentials-rpc-result',
      requestId: 7,
      ok: true,
      result: null,
    }),
    false,
  );
  assert.equal(
    isValidActiveTaskSummary({ id: 'x', kind: 'unknown', label: 'bad', status: 'running' }),
    false,
  );
});

test('toSafeCredentialInfo strips plaintext values and returns minimal metadata', () => {
  assert.deepEqual(
    toSafeCredentialInfo({ configured: true, source: 'vault', writable: true, value: 'sk-secret' }),
    { configured: true, source: 'vault', writable: true },
  );
  assert.deepEqual(toSafeCredentialInfo({ configured: false, writable: true, source: '' }), {
    configured: false,
    writable: true,
  });
});

test('locks ADR-0031/0035/0039 desktop menu channels, 13 allowlisted commands, and strict 6-field menuState validation', () => {
  assert.equal(DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, 'phytory:menu:command');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, 'phytory:menu:sync-state');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, 'phytory:menu:fallback-edit-action');

  assert.deepEqual(DESKTOP_MENU_COMMAND_IDS, [
    'new-canvas',
    'new-session',
    'import-reference-sources',
    'export-canvas-json',
    'export-canvas-html',
    'open-settings',
    'undo',
    'redo',
    'quick-search',
    'toggle-sidebar',
    'switch-canvas-mode',
    'switch-session-mode',
    'fit-canvas-view',
    'toggle-voice-listening',
    'start-screen-ink',
    'pause-all-perception',
  ]);
  assert.equal(Object.isFrozen(DESKTOP_MENU_COMMAND_IDS), true);
  assert.deepEqual(DESKTOP_MENU_LOCALES, ['zh', 'en']);
  assert.deepEqual(DESKTOP_MENU_ROUTES, ['canvas', 'session', 'aux']);
  assert.deepEqual(DESKTOP_MENU_SURFACES, ['app', 'shell']);
  assert.deepEqual(DESKTOP_MENU_FALLBACK_EDIT_ACTIONS, ['undo', 'redo']);
  assert.deepEqual(DESKTOP_MENU_STATE_KEYS, [
    'locale',
    'route',
    'readOnly',
    'hasActiveCanvas',
    'canWriteCanvas',
    'sidebarCollapsed',
  ]);

  for (const id of DESKTOP_MENU_COMMAND_IDS) {
    assert.equal(isValidDesktopMenuCommandId(id), true);
  }
  assert.equal(isValidDesktopMenuCommandId('toggle-presentation'), false);
  assert.equal(isValidDesktopMenuCommandId('open-guided-tutorial'), false);
  assert.equal(isValidDesktopMenuCommandId('import-domain-pack'), false);
  assert.equal(isValidDesktopMenuCommandId('eval-arbitrary'), false);
  assert.equal(isValidDesktopMenuCommandId(''), false);
  assert.equal(isValidDesktopMenuCommandId(null), false);

  assert.equal(isValidDesktopMenuLocale('zh'), true);
  assert.equal(isValidDesktopMenuLocale('en'), true);
  assert.equal(isValidDesktopMenuLocale('zh-CN'), false);

  assert.equal(isValidDesktopMenuRoute('canvas'), true);
  assert.equal(isValidDesktopMenuRoute('session'), true);
  assert.equal(isValidDesktopMenuRoute('aux'), true);
  assert.equal(isValidDesktopMenuRoute('ledger'), false);
  assert.equal(isValidDesktopMenuRoute('sessions'), false);

  assert.equal(isValidDesktopMenuSurface('app'), true);
  assert.equal(isValidDesktopMenuSurface('shell'), true);
  assert.equal(isValidDesktopMenuSurface('other'), false);

  assert.equal(isValidDesktopMenuFallbackEditAction('undo'), true);
  assert.equal(isValidDesktopMenuFallbackEditAction('redo'), true);
  assert.equal(isValidDesktopMenuFallbackEditAction('delete'), false);

  assert.equal(isValidDesktopMenuState(DEFAULT_DESKTOP_MENU_STATE), true);
  const validState = {
    locale: 'en',
    route: 'session',
    readOnly: false,
    hasActiveCanvas: true,
    canWriteCanvas: false,
    sidebarCollapsed: true,
  };
  assert.equal(isValidDesktopMenuState(validState), true);
  const parsed = parseDesktopMenuState(validState);
  assert.deepEqual(parsed, validState);
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(areDesktopMenuStatesEqual(parsed, { ...validState }), true);
  assert.equal(areDesktopMenuStatesEqual(parsed, { ...validState, sidebarCollapsed: false }), false);

  // Reject deprecated presentation fields and unknown extra keys
  assert.equal(isValidDesktopMenuState({ ...validState, presentation: true }), false);
  assert.equal(isValidDesktopMenuState({ ...validState, recordPresentation: false }), false);
  assert.equal(isValidDesktopMenuState({ ...validState, stagePresentation: false }), false);
  assert.equal(parseDesktopMenuState({ ...validState, presentation: false }), null);
  assert.equal(isValidDesktopMenuState({ ...validState, tutorialActive: false }), false);
  assert.equal(isValidDesktopMenuState({ ...validState, extra: 1 }), false);

  // Reject missing or wrong-typed fields
  for (const key of DESKTOP_MENU_STATE_KEYS) {
    const missing = { ...validState };
    delete missing[key];
    assert.equal(isValidDesktopMenuState(missing), false, `expected missing ${key} to fail`);
  }
  assert.equal(isValidDesktopMenuState({ ...validState, locale: 'fr' }), false);
  assert.equal(isValidDesktopMenuState({ ...validState, route: 'unknown' }), false);
  assert.equal(isValidDesktopMenuState({ ...validState, canWriteCanvas: 'yes' }), false);
  assert.equal(isValidDesktopMenuState(null), false);
  assert.equal(isValidDesktopMenuState([]), false);
});

test('resolveDesktopMenuEnablement derives frozen command and check states across routes, readOnly, and fail-closed surfaces', () => {
  // 1. Writable Canvas Mode on app surface
  const canvasWritable = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'canvas',
      hasActiveCanvas: true,
      canWriteCanvas: true,
    },
  });
  assert.equal(Object.isFrozen(canvasWritable), true);
  assert.equal(Object.isFrozen(canvasWritable.commands), true);
  assert.equal(Object.isFrozen(canvasWritable.checked), true);
  assert.equal(canvasWritable.isApp, true);
  assert.equal(canvasWritable.effectiveReadOnly, false);
  assert.equal(canvasWritable.commands['new-canvas'], true);
  assert.equal(canvasWritable.commands['new-session'], true);
  assert.equal(canvasWritable.commands['import-reference-sources'], true);
  assert.equal(canvasWritable.commands['export-canvas-json'], true);
  assert.equal(canvasWritable.commands['export-canvas-html'], true);
  assert.equal(canvasWritable.commands['toggle-sidebar'], true);
  assert.equal(canvasWritable.commands['fit-canvas-view'], true);
  assert.equal(canvasWritable.commands['toggle-voice-listening'], true);
  assert.equal(canvasWritable.commands['start-screen-ink'], true);
  assert.equal(canvasWritable.commands['pause-all-perception'], true);
  assert.deepEqual(canvasWritable.checked, {
    canvasMode: true,
    sessionMode: false,
  });

  // 2. Read-only snapshot
  const genuineReadOnly = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'canvas',
      readOnly: true,
      hasActiveCanvas: true,
      canWriteCanvas: false,
    },
  });
  assert.equal(genuineReadOnly.effectiveReadOnly, true);
  assert.equal(genuineReadOnly.commands['new-canvas'], false);
  assert.equal(genuineReadOnly.commands['new-session'], false);
  assert.equal(genuineReadOnly.commands['open-settings'], false);
  assert.equal(genuineReadOnly.commands['switch-session-mode'], false);
  assert.equal(genuineReadOnly.commands['toggle-voice-listening'], false);
  assert.equal(genuineReadOnly.commands['start-screen-ink'], false);
  assert.equal(genuineReadOnly.commands['pause-all-perception'], false);
  assert.equal(genuineReadOnly.commands['export-canvas-json'], true);
  assert.equal(genuineReadOnly.commands['switch-canvas-mode'], true);

  // 3. Session and aux routes
  const sessionStage = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'session',
      hasActiveCanvas: true,
    },
  });
  assert.equal(sessionStage.commands['fit-canvas-view'], false);
  assert.equal(sessionStage.commands['toggle-sidebar'], true);
  assert.deepEqual(sessionStage.checked, {
    canvasMode: false,
    sessionMode: true,
  });

  const auxState = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'aux',
    },
  });
  assert.equal(auxState.commands['fit-canvas-view'], false);

  // 4. Shell surface and unknown/invalid surfaces fail closed on all 13 commands
  for (const nonAppSurface of ['shell', 'evil', '', null]) {
    const shellResult = resolveDesktopMenuEnablement({
      surface: nonAppSurface,
      menuState: {
        ...DEFAULT_DESKTOP_MENU_STATE,
        route: 'canvas',
        hasActiveCanvas: true,
        canWriteCanvas: true,
      },
    });
    assert.equal(shellResult.isApp, false, `surface ${String(nonAppSurface)} must fail closed`);
    for (const id of DESKTOP_MENU_COMMAND_IDS) {
      assert.equal(shellResult.commands[id], false, `command ${id} must be disabled on surface ${String(nonAppSurface)}`);
    }
    assert.deepEqual(shellResult.checked, {
      canvasMode: false,
      sessionMode: false,
    });
  }

  // 5. Malformed menuState or non-object options fall back safely to DEFAULT_DESKTOP_MENU_STATE
  const malformed = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, presentation: true },
  });
  assert.equal(malformed.isApp, true);
  assert.equal(malformed.commands['new-canvas'], true);
  assert.equal(malformed.commands['import-reference-sources'], false);

  const nullOpts = resolveDesktopMenuEnablement(null);
  assert.equal(nullOpts.isApp, true);
  assert.equal(nullOpts.commands['new-canvas'], true);
  assert.equal(nullOpts.commands['toggle-voice-listening'], true);
  assert.equal(nullOpts.commands['start-screen-ink'], true);
  assert.equal(nullOpts.commands['pause-all-perception'], true);
});

test('locks ADR-0040 desktop capability IPC channels, default-off prefs, immutable blockSystemInput, and ADR-0031 shortcut guard', async () => {
  assert.equal(DESKTOP_CUA_BLOCK_SYSTEM_INPUT, true);
  assert.equal(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET, 'phytory:capabilities:get');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, 'phytory:capabilities:update');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL, 'phytory:capabilities:pause-all');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_ON_CHANGE, 'phytory:capabilities:on-change');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_MEDIA_STATUS, 'phytory:permissions:media-status');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, 'phytory:permissions:open-system-settings');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC, 'phytory:subtitle-bar:sync');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_ON_EVENT, 'phytory:subtitle-bar:on-event');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH, 'phytory:screen-ink:dispatch');
  assert.deepEqual(DESKTOP_VOICE_SUBMIT_MODES, ['auto-countdown', 'draft-only']);
  assert.deepEqual(DESKTOP_VOICE_ASR_PROVIDERS, ['auto', 'sensevoice-local', 'deepseek-asr']);
  assert.deepEqual(DESKTOP_PERMISSION_SETTINGS_TARGETS, ['microphone', 'screen', 'accessibility']);

  // Defaults are strictly opt-in (all 3 false) with 7d / 2GB retention, no 4th master switch, and no writable blockSystemInput
  assert.equal('PERMISSION_GUIDE_OVERLAY_CHANNELS' in (await import('../src/desktop-ipc-contract.mjs')), false);
  assert.deepEqual(DEFAULT_DESKTOP_CAPABILITIES_PREFS, {
    voiceListeningEnabled: false,
    timelineMemoryEnabled: false,
    cuaEnabled: false,
    voiceSubmitMode: 'auto-countdown',
    voiceAsrProvider: 'auto',
    voiceModelDirectory: null,
    voiceVadModelPath: null,
    timelineAppWhitelist: [],
    timelineRetentionDays: DEFAULT_TIMELINE_RETENTION_DAYS,
    timelineMaxBytes: DEFAULT_TIMELINE_MAX_BYTES,
    screenInkShortcut: null,
  });
  assert.equal(DEFAULT_TIMELINE_RETENTION_DAYS, 7);
  assert.equal(DEFAULT_TIMELINE_MAX_BYTES, 2 * 1024 * 1024 * 1024);
  assert.equal('experimentalDesktopCapabilitiesEnabled' in DEFAULT_DESKTOP_CAPABILITIES_PREFS, false);
  assert.equal('blockSystemInput' in DEFAULT_DESKTOP_CAPABILITIES_PREFS, false);

  // Patch sanitizer strips retired experimentalDesktopCapabilitiesEnabled, blockSystemInput, unknown keys, null bytes, and ADR-0031 conflicting shortcuts
  const patch = sanitizeDesktopCapabilitiesPatch({
    experimentalDesktopCapabilitiesEnabled: true,
    voiceListeningEnabled: true,
    cuaEnabled: true,
    blockSystemInput: false,
    unknownField: 'evil',
    voiceSubmitMode: 'draft-only',
    voiceAsrProvider: 'sensevoice-local',
    voiceModelDirectory: '/opt/models/sensevoice',
    voiceVadModelPath: '/opt/models/bad\0path',
    timelineAppWhitelist: [' Zotero ', 'Preview', 'Zotero', ''],
    timelineRetentionDays: 14,
    timelineMaxBytes: 1024 * 1024 * 1024,
    screenInkShortcut: 'CommandOrControl+Shift+I',
  });
  assert.equal('experimentalDesktopCapabilitiesEnabled' in patch, false);
  assert.equal('blockSystemInput' in patch, false);
  assert.equal('unknownField' in patch, false);
  assert.equal('voiceVadModelPath' in patch, false);
  assert.deepEqual(patch, {
    voiceListeningEnabled: true,
    cuaEnabled: true,
    voiceSubmitMode: 'draft-only',
    voiceAsrProvider: 'sensevoice-local',
    voiceModelDirectory: '/opt/models/sensevoice',
    timelineAppWhitelist: ['Zotero', 'Preview'],
    timelineRetentionDays: 14,
    timelineMaxBytes: 1024 * 1024 * 1024,
    screenInkShortcut: 'CommandOrControl+Shift+I',
  });

  // ADR-0031 forbidden Screen Ink shortcuts rejected cleanly
  assert.equal(isValidScreenInkShortcut(null), true);
  assert.equal(isValidScreenInkShortcut('CommandOrControl+Shift+I'), true);
  assert.equal(isValidScreenInkShortcut('Escape'), false);
  assert.equal(isValidScreenInkShortcut('Esc'), false);
  assert.equal(isValidScreenInkShortcut('Alt+D'), false);
  assert.equal(isValidScreenInkShortcut('Option+D'), false);

  // Legacy experimentalDesktopCapabilitiesEnabled: false is ignored and never blocks the 3 independent capabilities
  const legacyPrefs = normalizeDesktopCapabilitiesPrefs({
    experimentalDesktopCapabilitiesEnabled: false,
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    cuaEnabled: true,
  });
  assert.equal('experimentalDesktopCapabilitiesEnabled' in legacyPrefs, false);
  assert.deepEqual(resolveEffectiveDesktopCapabilities(legacyPrefs), {
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    cuaEnabled: true,
    blockSystemInput: true,
  });

  const singleOn = normalizeDesktopCapabilitiesPrefs({
    voiceListeningEnabled: true,
    timelineMemoryEnabled: false,
    cuaEnabled: true,
  });
  assert.deepEqual(resolveEffectiveDesktopCapabilities(singleOn), {
    voiceListeningEnabled: true,
    timelineMemoryEnabled: false,
    cuaEnabled: true,
    blockSystemInput: true,
  });
  // Legacy safeMode option is retired and no longer suppresses effective capabilities
  assert.deepEqual(resolveEffectiveDesktopCapabilities(singleOn, { safeMode: true }), {
    voiceListeningEnabled: true,
    timelineMemoryEnabled: false,
    cuaEnabled: true,
    blockSystemInput: true,
  });
});
