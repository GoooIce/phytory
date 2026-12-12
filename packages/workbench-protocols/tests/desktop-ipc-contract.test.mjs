import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DESKTOP_MENU_STATE,
  DESKTOP_APP_NAME,
  DESKTOP_APP_ORIGIN,
  DESKTOP_APP_SCHEME,
  DESKTOP_BUNDLE_ID,
  DESKTOP_DATA_SCHEMA_VERSION,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_MENU_COMMAND_IDS,
  DESKTOP_MENU_FALLBACK_EDIT_ACTIONS,
  DESKTOP_MENU_LOCALES,
  DESKTOP_MENU_ROUTES,
  DESKTOP_MENU_STATE_KEYS,
  DESKTOP_MENU_SURFACES,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_PYTHON_MINOR,
  DESKTOP_SHELL_ORIGIN,
  DESKTOP_SIDECAR_STATUSES,
  DESKTOP_TASK_KINDS,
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
  parseDesktopMenuState,
  resolveDesktopMenuEnablement,
  toSafeCredentialInfo,
} from '../src/desktop-ipc-contract.mjs';

test('locks desktop identity and manual release IPC contract constants', () => {
  assert.equal(DESKTOP_HOST_CONTRACT_VERSION, '2.0.0');
  assert.deepEqual(DESKTOP_TASK_KINDS, ['research_turn', 'queued_draft', 'python_tool', 'forma_tool']);
  assert.deepEqual(DESKTOP_SIDECAR_STATUSES, ['starting', 'ready', 'restarting', 'degraded', 'stopped']);
  assert.equal(DESKTOP_PYTHON_MINOR, '3.13');
  assert.equal(DESKTOP_APP_NAME, 'Phytory');
  assert.equal(DESKTOP_BUNDLE_ID, 'org.phytory.desktop');
  assert.equal(DESKTOP_APP_SCHEME, 'phytory-app');
  assert.equal(DESKTOP_APP_ORIGIN, 'phytory-app://app');
  assert.equal(DESKTOP_SHELL_ORIGIN, 'phytory-app://shell');
  assert.equal(DESKTOP_DATA_SCHEMA_VERSION, 1);
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO, 'phytory:release:info');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE, 'phytory:release:open-page');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_OPEN_PATH, 'phytory:workspace:open-path');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_RESOLVE_DROPPED_PATH, 'phytory:workspace:resolve-dropped-path');
  assert.ok(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_IMPORT);
});

test('validates shared Main <-> Host IPC messages cleanly', () => {
  assert.equal(isValidMainToHostMessage({ type: 'quit-inspection', requestId: 1 }), true);
  assert.equal(isValidMainToHostMessage({ type: 'quit-inspection', requestId: 'bad' }), false);
  for (const status of ['starting', 'ready', 'restarting', 'degraded', 'stopped']) {
    assert.equal(
      isValidMainToHostMessage({
        type: 'sidecar-endpoint-update',
        requestId: 2,
        packId: 'smoke-fixture-pack',
        baseUrl: status === 'ready' ? 'http://127.0.0.1:41234' : null,
        status,
      }),
      true,
      `expected 5-state sidecar status "${status}" to validate`,
    );
  }
  assert.equal(
    isValidMainToHostMessage({
      type: 'sidecar-endpoint-update',
      requestId: 2,
      packId: 'smoke-fixture-pack',
      baseUrl: null,
      status: 'circuit_open',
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
    true,
  );
  assert.equal(
    isValidActiveTaskSummary({ id: 'x', kind: 'unknown', label: 'bad', status: 'running' }),
    false,
  );
});

test('domain pack IPC exposes only the local kernel operations and status events', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(DESKTOP_PRELOAD_CHANNELS).filter(([key]) => key.startsWith('DOMAIN_PACKS_'))),
    {
      DOMAIN_PACKS_LIST: 'phytory:domain-packs:list',
      DOMAIN_PACKS_IMPORT: 'phytory:domain-packs:import',
      DOMAIN_PACKS_SET_ENABLED: 'phytory:domain-packs:set-enabled',
      DOMAIN_PACKS_BIND_DATASET: 'phytory:domain-packs:bind-dataset',
      DOMAIN_PACKS_SET_MCP_SERVER_STATE: 'phytory:domain-packs:set-mcp-server-state',
      DOMAIN_PACKS_RESTART_ENGINE: 'phytory:domain-packs:restart-engine',
      DOMAIN_PACKS_STATUS_CHANGED: 'phytory:domain-packs:status-changed',
    },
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

test('locks ADR-0031 desktop menu channels, 16 allowlisted commands, and strict 9-field menuState validation', () => {
  assert.equal(DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, 'phytory:menu:command');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, 'phytory:menu:sync-state');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, 'phytory:menu:fallback-edit-action');

  assert.deepEqual(DESKTOP_MENU_COMMAND_IDS, [
    'new-canvas',
    'new-session',
    'import-reference-sources',
    'import-domain-pack',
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
    'toggle-presentation',
    'open-guided-tutorial',
  ]);
  assert.equal(Object.isFrozen(DESKTOP_MENU_COMMAND_IDS), true);
  assert.deepEqual(DESKTOP_MENU_LOCALES, ['zh', 'en']);
  assert.deepEqual(DESKTOP_MENU_ROUTES, ['canvas', 'session', 'aux', 'ledger']);
  assert.deepEqual(DESKTOP_MENU_SURFACES, ['app', 'shell']);
  assert.deepEqual(DESKTOP_MENU_FALLBACK_EDIT_ACTIONS, ['undo', 'redo']);
  assert.deepEqual(DESKTOP_MENU_STATE_KEYS, [
    'locale',
    'route',
    'readOnly',
    'recordPresentation',
    'stagePresentation',
    'tutorialActive',
    'hasActiveCanvas',
    'canWriteCanvas',
    'sidebarCollapsed',
  ]);

  for (const id of DESKTOP_MENU_COMMAND_IDS) {
    assert.equal(isValidDesktopMenuCommandId(id), true);
  }
  assert.equal(isValidDesktopMenuCommandId('eval-arbitrary'), false);
  assert.equal(isValidDesktopMenuCommandId(''), false);
  assert.equal(isValidDesktopMenuCommandId(null), false);

  assert.equal(isValidDesktopMenuLocale('zh'), true);
  assert.equal(isValidDesktopMenuLocale('en'), true);
  assert.equal(isValidDesktopMenuLocale('zh-CN'), false);

  assert.equal(isValidDesktopMenuRoute('canvas'), true);
  assert.equal(isValidDesktopMenuRoute('session'), true);
  assert.equal(isValidDesktopMenuRoute('aux'), true);
  assert.equal(isValidDesktopMenuRoute('ledger'), true);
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
    recordPresentation: false,
    stagePresentation: true,
    tutorialActive: false,
    hasActiveCanvas: true,
    canWriteCanvas: false,
    sidebarCollapsed: true,
  };
  assert.equal(isValidDesktopMenuState(validState), true);
  const parsed = parseDesktopMenuState(validState);
  assert.deepEqual(parsed, validState);
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(areDesktopMenuStatesEqual(parsed, { ...validState }), true);
  assert.equal(areDesktopMenuStatesEqual(parsed, { ...validState, stagePresentation: false }), false);

  // Reject deprecated single `presentation` field and unknown extra keys
  assert.equal(isValidDesktopMenuState({ ...validState, presentation: true }), false);
  assert.equal(parseDesktopMenuState({ ...validState, presentation: false }), null);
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

test('resolveDesktopMenuEnablement derives frozen command and check states across routes, readOnly, tutorial, presentations, and fail-closed surfaces', () => {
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
  assert.equal(canvasWritable.presenting, false);
  assert.equal(canvasWritable.presentationKind, 'canvas-record');
  assert.equal(canvasWritable.commands['new-canvas'], true);
  assert.equal(canvasWritable.commands['new-session'], true);
  assert.equal(canvasWritable.commands['import-reference-sources'], true);
  assert.equal(canvasWritable.commands['import-domain-pack'], true);
  assert.equal(canvasWritable.commands['export-canvas-json'], true);
  assert.equal(canvasWritable.commands['export-canvas-html'], true);
  assert.equal(canvasWritable.commands['toggle-sidebar'], true);
  assert.equal(canvasWritable.commands['fit-canvas-view'], true);
  assert.equal(canvasWritable.commands['toggle-presentation'], true);
  assert.deepEqual(canvasWritable.checked, {
    canvasMode: true,
    sessionMode: false,
    presentation: false,
  });

  // 2. Canvas recordPresentation locks import-reference-sources and toggle-sidebar while keeping fit/presentation active
  const canvasPresenting = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'canvas',
      recordPresentation: true,
      hasActiveCanvas: true,
      canWriteCanvas: false,
    },
  });
  assert.equal(canvasPresenting.presenting, true);
  assert.equal(canvasPresenting.commands['import-reference-sources'], false);
  assert.equal(canvasPresenting.commands['toggle-sidebar'], false);
  assert.equal(canvasPresenting.commands['fit-canvas-view'], true);
  assert.equal(canvasPresenting.commands['toggle-presentation'], true);
  assert.equal(canvasPresenting.checked.presentation, true);

  // 3. Genuine readOnly snapshot vs guided tutorialActive
  const genuineReadOnly = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'canvas',
      readOnly: true,
      tutorialActive: false,
      hasActiveCanvas: true,
      canWriteCanvas: false,
    },
  });
  assert.equal(genuineReadOnly.effectiveReadOnly, true);
  assert.equal(genuineReadOnly.commands['new-canvas'], false);
  assert.equal(genuineReadOnly.commands['new-session'], false);
  assert.equal(genuineReadOnly.commands['import-domain-pack'], false);
  assert.equal(genuineReadOnly.commands['open-settings'], false);
  assert.equal(genuineReadOnly.commands['switch-session-mode'], false);
  assert.equal(genuineReadOnly.commands['export-canvas-json'], true);
  assert.equal(genuineReadOnly.commands['switch-canvas-mode'], true);
  assert.equal(genuineReadOnly.commands['toggle-presentation'], true);

  const guidedTutorial = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'canvas',
      readOnly: true,
      tutorialActive: true,
      hasActiveCanvas: false,
      canWriteCanvas: false,
    },
  });
  assert.equal(guidedTutorial.effectiveReadOnly, false);
  assert.equal(guidedTutorial.commands['new-canvas'], true);
  assert.equal(guidedTutorial.commands['new-session'], true);
  assert.equal(guidedTutorial.commands['import-domain-pack'], true);
  assert.equal(guidedTutorial.commands['open-settings'], true);
  assert.equal(guidedTutorial.commands['switch-session-mode'], true);
  assert.equal(guidedTutorial.commands['import-reference-sources'], false);
  assert.equal(guidedTutorial.commands['export-canvas-json'], false);
  assert.equal(guidedTutorial.commands['export-canvas-html'], false);
  assert.equal(guidedTutorial.commands['toggle-presentation'], false);
  assert.equal(guidedTutorial.checked.presentation, false);

  // 4. Session, ledger, and aux routes
  const sessionStage = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'session',
      stagePresentation: true,
      hasActiveCanvas: true,
    },
  });
  assert.equal(sessionStage.presentationKind, 'stage');
  assert.equal(sessionStage.commands['fit-canvas-view'], false);
  assert.equal(sessionStage.commands['toggle-sidebar'], false);
  assert.equal(sessionStage.commands['toggle-presentation'], true);
  assert.deepEqual(sessionStage.checked, {
    canvasMode: false,
    sessionMode: true,
    presentation: true,
  });

  const auxState = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'aux',
      stagePresentation: false,
    },
  });
  assert.equal(auxState.presentationKind, 'none');
  assert.equal(auxState.commands['fit-canvas-view'], false);
  assert.equal(auxState.commands['toggle-presentation'], false);
  assert.equal(auxState.checked.presentation, false);

  // 5. Shell surface and unknown/invalid surfaces fail closed on all 16 commands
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
      presentation: false,
    });
  }

  // 6. Malformed menuState or non-object options fall back safely to DEFAULT_DESKTOP_MENU_STATE
  const malformed = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, presentation: true },
  });
  assert.equal(malformed.isApp, true);
  assert.equal(malformed.presentationKind, 'canvas-record');
  assert.equal(malformed.commands['new-canvas'], true);
  assert.equal(malformed.commands['import-reference-sources'], false);

  const nullOpts = resolveDesktopMenuEnablement(null);
  assert.equal(nullOpts.isApp, true);
  assert.equal(nullOpts.commands['new-canvas'], true);
});
