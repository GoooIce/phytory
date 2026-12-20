import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_PRELOAD_CHANNELS,
  PERMISSION_GUIDE_OVERLAY_CHANNELS,
} from '../src/desktop-ipc-contract.mjs';
import {
  PERMISSION_GUIDE_DEFAULT_HEIGHT,
  PERMISSION_GUIDE_DEFAULT_WIDTH,
  computePermissionGuideBounds,
  createPermissionGuideState,
  isPermissionGuideTarget,
  normalizePermissionSettingsOpenRequest,
  resolveMacAppBundlePath,
} from '../src/permission-guide-contract.mjs';

test('PERMISSION_GUIDE_OVERLAY_CHANNELS stays strictly disjoint from DESKTOP_PRELOAD_CHANNELS', () => {
  const preloadValues = new Set(Object.values(DESKTOP_PRELOAD_CHANNELS));
  const overlayValues = Object.values(PERMISSION_GUIDE_OVERLAY_CHANNELS);
  assert.equal(overlayValues.length, 6);
  for (const ch of overlayValues) {
    assert.equal(preloadValues.has(ch), false, `Overlay channel leaked into preload channels: ${ch}`);
    assert.match(ch, /^phytory:permission-guide-overlay:/);
  }
});

test('normalizePermissionSettingsOpenRequest supports string targets, options, and object payloads', () => {
  assert.deepEqual(normalizePermissionSettingsOpenRequest('accessibility'), {
    target: 'accessibility',
    locale: null,
    theme: null,
    showDragGuide: true,
  });

  assert.deepEqual(
    normalizePermissionSettingsOpenRequest('screen', {
      locale: 'en',
      theme: 'precision-dark',
      showDragGuide: false,
    }),
    {
      target: 'screen',
      locale: 'en',
      theme: 'precision-dark',
      showDragGuide: false,
    },
  );

  assert.deepEqual(
    normalizePermissionSettingsOpenRequest({
      target: 'accessibility',
      locale: 'zh',
      theme: 'command-dark',
    }),
    {
      target: 'accessibility',
      locale: 'zh',
      theme: 'command-dark',
      showDragGuide: true,
    },
  );

  assert.equal(normalizePermissionSettingsOpenRequest(''), null);
  assert.equal(normalizePermissionSettingsOpenRequest(null), null);
  assert.equal(isPermissionGuideTarget('accessibility'), true);
  assert.equal(isPermissionGuideTarget('screen'), true);
  assert.equal(isPermissionGuideTarget('microphone'), false);
});

test('resolveMacAppBundlePath extracts outermost macOS .app bundle and rejects non-bundle paths', () => {
  assert.equal(
    resolveMacAppBundlePath('/Applications/Phytory.app/Contents/MacOS/Phytory'),
    '/Applications/Phytory.app',
  );
  assert.equal(
    resolveMacAppBundlePath('/Users/alice/Phytory.app/Contents/Frameworks/Phytory Helper.app/Contents/MacOS/Phytory Helper'),
    '/Users/alice/Phytory.app',
  );
  assert.equal(
    resolveMacAppBundlePath('/Users/alice/repo/apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    '/Users/alice/repo/apps/desktop/node_modules/electron/dist/Electron.app',
  );
  assert.equal(resolveMacAppBundlePath('/Applications/Phytory.app/'), '/Applications/Phytory.app');
  assert.equal(resolveMacAppBundlePath('/usr/local/bin/node'), null);
  assert.equal(resolveMacAppBundlePath('relative/Phytory.app/Contents/MacOS/Phytory'), null);
  assert.equal(resolveMacAppBundlePath('/Applications/Phytory.app\0/Contents/MacOS/Phytory'), null);
});

test('computePermissionGuideBounds places card right -> left -> bottom -> top -> fallback and tracks multi-monitor display', () => {
  const primary = {
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 25, width: 1440, height: 875 },
    primary: true,
  };
  const secondary = {
    bounds: { x: 1440, y: 0, width: 1920, height: 1080 },
    workArea: { x: 1440, y: 25, width: 1920, height: 1055 },
    primary: false,
  };

  // Centered Settings -> prefers right edge
  const rightBounds = computePermissionGuideBounds({
    settingsBounds: { x: 320, y: 120, width: 715, height: 640 },
    displays: [primary],
  });
  assert.equal(rightBounds.placement, 'right');
  assert.equal(rightBounds.x, 320 + 715 + 10);
  assert.equal(rightBounds.width, PERMISSION_GUIDE_DEFAULT_WIDTH);
  assert.equal(rightBounds.height, PERMISSION_GUIDE_DEFAULT_HEIGHT);

  // Settings pinned to right edge -> flips to left edge
  const leftBounds = computePermissionGuideBounds({
    settingsBounds: { x: 700, y: 120, width: 715, height: 640 },
    displays: [primary],
  });
  assert.equal(leftBounds.placement, 'left');
  assert.equal(leftBounds.x, 700 - 10 - PERMISSION_GUIDE_DEFAULT_WIDTH);

  // Wide Settings filling horizontal space -> falls back to bottom then top
  const bottomBounds = computePermissionGuideBounds({
    settingsBounds: { x: 100, y: 60, width: 1240, height: 420 },
    displays: [primary],
  });
  assert.equal(bottomBounds.placement, 'bottom');
  assert.equal(bottomBounds.y, 60 + 420 + 10);

  const topBounds = computePermissionGuideBounds({
    settingsBounds: { x: 100, y: 420, width: 1240, height: 450 },
    displays: [primary],
  });
  assert.equal(topBounds.placement, 'top');
  assert.equal(topBounds.y, 420 - 10 - PERMISSION_GUIDE_DEFAULT_HEIGHT);

  // Settings on secondary monitor -> places on secondary monitor
  const secondDisplayBounds = computePermissionGuideBounds({
    settingsBounds: { x: 1800, y: 160, width: 715, height: 640 },
    displays: [primary, secondary],
  });
  assert.equal(secondDisplayBounds.placement, 'right');
  assert.ok(secondDisplayBounds.x >= secondary.workArea.x);
  assert.ok(secondDisplayBounds.x + secondDisplayBounds.width <= secondary.workArea.x + secondary.workArea.width);

  // Missing settings bounds -> clamped fallback on primary display
  const fallbackBounds = computePermissionGuideBounds({
    settingsBounds: null,
    displays: [primary],
  });
  assert.equal(fallbackBounds.placement, 'fallback');
  assert.ok(fallbackBounds.x >= primary.workArea.x);
  assert.ok(fallbackBounds.x + fallbackBounds.width <= primary.workArea.x + primary.workArea.width);
});

test('createPermissionGuideState sanitizes fields and applies safe defaults', () => {
  const state = createPermissionGuideState({
    target: 'screen',
    locale: 'en',
    theme: 'command-dark',
    placement: 'left',
    appName: '  Phytory.app\n',
    draggable: true,
    granted: false,
  });
  assert.deepEqual(state, {
    target: 'screen',
    locale: 'en',
    theme: 'command-dark',
    placement: 'left',
    appName: 'Phytory.app',
    draggable: true,
    granted: false,
    showRevealInFinder: true,
  });

  const defaults = createPermissionGuideState({ target: 'evil', theme: 'unknown', placement: 'nope' });
  assert.equal(defaults.target, 'accessibility');
  assert.equal(defaults.locale, 'zh');
  assert.equal(defaults.theme, 'archival-light');
  assert.equal(defaults.placement, 'fallback');
});
